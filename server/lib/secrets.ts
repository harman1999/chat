import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { env } from "../env";

/**
 * Credentials for integrations.
 *
 * Deliberately separate from `password.ts`. A password is low-entropy and needs
 * a slow hash; these are 256-bit random values, where a slow hash buys nothing
 * against guessing and costs a scrypt on the authentication path of every bot
 * request. SHA-256 over a full-entropy secret is the right tool.
 */

const TOKEN_BYTES = 32;

export interface GeneratedSecret {
  /** Returned to the caller once and never stored. */
  plaintext: string;
  hash: string;
  /** Enough to recognise the credential in a list, not enough to use it. */
  prefix: string;
}

/** `hlx_<kind>_<43 url-safe chars>` — the kind makes a leaked token greppable. */
export function generateSecret(kind: string): GeneratedSecret {
  const plaintext = `hlx_${kind}_${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  return { plaintext, hash: hashSecret(plaintext), prefix: plaintext.slice(0, 12) };
}

export function hashSecret(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}

/**
 * Compares in constant time.
 *
 * Both sides are hex of the same length, so this cannot leak length; the
 * comparison itself must not leak position either, which `===` on a string
 * would.
 */
export function secretMatches(plaintext: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashSecret(plaintext), "hex");
  const expected = Buffer.from(storedHash, "hex");
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

/* -------------------------------------------------------------------------- */
/*  Reversible encryption                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Stored credentials that must be read back (an outgoing OAuth secret, the single sign-on and
 * directory secrets, two-factor secrets), so they cannot be hashed.
 *
 * KEY ROTATION. Each ciphertext names the key that made it (`v2.<key id>…`; the id is a short
 * hash of the secret and reveals nothing about it). New values are always written with
 * ENCRYPTION_SECRET; ENCRYPTION_SECRET_PREVIOUS (comma-separated) lists older secrets that may
 * still be needed to READ what was written before. To rotate: set a new ENCRYPTION_SECRET, move
 * the old one into ENCRYPTION_SECRET_PREVIOUS, restart, run `rotate-secrets --apply` to re-encrypt
 * what is stored, and drop the old key once nothing (including old backups you may restore) needs it.
 * `v1.…` values from before rotation existed have no key id and are read by trying each key.
 */
const keyCache = new Map<string, Buffer>();
function deriveKey(secret: string): Buffer {
  // Derived from the configured secret so the stored ciphertext does not depend on the raw
  // value's length or encoding. Cached: scrypt is deliberately slow, and this sits on the
  // sign-in path of everyone with two-factor.
  let key = keyCache.get(secret);
  if (!key) {
    key = scryptSync(secret, "helix-integration-secrets", 32);
    keyCache.set(secret, key);
  }
  return key;
}

/** A short, non-reversible name for a secret: which key made a ciphertext. */
export function keyIdOf(secret: string): string {
  return createHash("sha256").update(`helix-key-id:${secret}`).digest("hex").slice(0, 8);
}

function gcmEncrypt(key: Buffer, plaintext: string): { iv: string; tag: string; data: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), data: data.toString("base64url") };
}

function gcmDecrypt(key: Buffer, iv: string, tag: string, data: string): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  // GCM authenticates as well as encrypts: a tampered ciphertext, or the wrong key, throws here
  // rather than decrypting to something else.
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

export interface KeyRing {
  /** Id of the key new values are written with. */
  currentId: string;
  encrypt(plaintext: string): string;
  decrypt(stored: string): string;
  /** Which of the ring's keys opens this value ("current" if it is the current one); null if none does. */
  keyFor(stored: string): { id: string; isCurrent: boolean } | null;
}

export function createKeyRing(current: string, previous: string[] = []): KeyRing {
  const secrets = [current, ...previous.filter((secret) => secret && secret !== current)];
  const byId = new Map(secrets.map((secret) => [keyIdOf(secret), secret]));
  const currentId = keyIdOf(current);

  const open = (stored: string): { plaintext: string; id: string } => {
    const parts = stored.split(".");
    if (parts[0] === "v2" && parts.length === 5) {
      const [, id, iv, tag, data] = parts;
      const secret = byId.get(id);
      if (!secret) throw new Error(`This value was encrypted with key ${id}, which is not configured (put its secret in ENCRYPTION_SECRET_PREVIOUS).`);
      return { plaintext: gcmDecrypt(deriveKey(secret), iv, tag, data), id };
    }
    if (parts[0] === "v1" && parts.length === 4) {
      // From before key ids: no way to tell which key, so try each.
      const [, iv, tag, data] = parts;
      for (const secret of secrets) {
        try {
          return { plaintext: gcmDecrypt(deriveKey(secret), iv, tag, data), id: keyIdOf(secret) };
        } catch {
          /* not this key */
        }
      }
      throw new Error("This value could not be decrypted with any configured key (ENCRYPTION_SECRET changed without keeping the old one in ENCRYPTION_SECRET_PREVIOUS?).");
    }
    throw new Error("Unrecognised ciphertext format");
  };

  return {
    currentId,
    encrypt(plaintext) {
      const { iv, tag, data } = gcmEncrypt(deriveKey(current), plaintext);
      return ["v2", currentId, iv, tag, data].join(".");
    },
    decrypt: (stored) => open(stored).plaintext,
    keyFor(stored) {
      try {
        const { id } = open(stored);
        return { id, isCurrent: id === currentId && stored.startsWith("v2.") };
      } catch {
        return null;
      }
    },
  };
}

let ring: KeyRing | undefined;
function currentRing(): KeyRing {
  ring ??= createKeyRing(env.encryptionSecret, env.encryptionSecretsPrevious);
  return ring;
}

/** AES-256-GCM with the current key. Format: v2.<key id>.<iv>.<authTag>.<ciphertext>, parts base64url. */
export function encryptSecret(plaintext: string): string {
  return currentRing().encrypt(plaintext);
}

export function decryptSecret(stored: string): string {
  return currentRing().decrypt(stored);
}

/* -------------------------------------------------------------------------- */
/*  Delivery signatures                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Signs an outgoing delivery so the receiver can tell it came from here.
 *
 * The timestamp is inside the signed material, not merely alongside it —
 * otherwise a captured delivery can be replayed forever with its own headers
 * intact.
 */
export function signPayload(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
}
