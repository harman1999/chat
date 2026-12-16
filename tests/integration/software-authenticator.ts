import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";

/**
 * A stand-in for a phone or a security key, for tests: it makes real WebAuthn
 * registration and sign-in responses (ES256 keys, "none" attestation) that the server
 * checks exactly as it would a browser's. Every knob a real device could get wrong —
 * origin, challenge, user verification, counter, signing key — can be set, so the
 * tests can show each being refused.
 */

/* ---- the little CBOR needed for the authenticator data ---- */
type Cbor = number | string | Buffer | Cbor[] | Map<Cbor, Cbor>;
function head(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 256) return Buffer.from([(major << 5) | 24, length]);
  if (length < 65536) return Buffer.from([(major << 5) | 25, length >> 8, length & 255]);
  throw new Error("too long for this helper");
}
function cbor(value: Cbor): Buffer {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();
const b64 = (data: Buffer) => data.toString("base64url");

export interface AuthenticatorOptions {
  /** The site the authenticator believes it is talking to. Defaults to PUBLIC_URL. */
  origin?: string;
  rpId?: string;
  /** Pretend the person was not verified (no fingerprint/PIN). */
  userVerified?: boolean;
}

export class SoftwareAuthenticator {
  readonly credentialId = randomBytes(32);
  private keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  counter = 0;

  constructor(public userHandle: string = "") {}

  get id() {
    return b64(this.credentialId);
  }

  private defaults(options: AuthenticatorOptions) {
    const origin = options.origin ?? new URL(process.env.PUBLIC_URL ?? "https://localhost:3300").origin;
    const rpId = options.rpId ?? new URL(origin).hostname;
    return { origin, rpId, userVerified: options.userVerified ?? true };
  }

  private coseKey(): Buffer {
    const jwk = this.keys.publicKey.export({ format: "jwk" }) as { x: string; y: string };
    return cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, "base64url")], [-3, Buffer.from(jwk.y, "base64url")]]));
  }

  /** The response a browser sends after `navigator.credentials.create()`. */
  register(creationOptions: { challenge: string; user: { id: string } }, options: AuthenticatorOptions = {}) {
    const { origin, rpId, userVerified } = this.defaults(options);
    this.userHandle = creationOptions.user.id;
    const flags = 0x01 | (userVerified ? 0x04 : 0) | 0x40; // present, verified, attested credential data included
    const counter = Buffer.alloc(4);
    const credentialIdLength = Buffer.alloc(2);
    credentialIdLength.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([sha256(rpId), Buffer.from([flags]), counter, Buffer.alloc(16), credentialIdLength, this.credentialId, this.coseKey()]);
    const attestationObject = cbor(new Map<Cbor, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: creationOptions.challenge, origin, crossOrigin: false }));
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: { clientDataJSON: b64(clientData), attestationObject: b64(attestationObject), transports: ["internal"] },
    };
  }

  /** The response a browser sends after `navigator.credentials.get()`. */
  sign(requestOptions: { challenge: string }, options: AuthenticatorOptions & { counter?: number; signWith?: KeyObject } = {}) {
    const { origin, rpId, userVerified } = this.defaults(options);
    this.counter = options.counter ?? this.counter + 1;
    const flags = 0x01 | (userVerified ? 0x04 : 0);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(rpId), Buffer.from([flags]), counter]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: requestOptions.challenge, origin, crossOrigin: false }));
    const signature = createSign("sha256").update(Buffer.concat([authData, sha256(clientData)])).sign(options.signWith ?? this.keys.privateKey);
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature), userHandle: this.userHandle || undefined },
    };
  }

  /** A different key pair, for signing as if by an impostor. */
  static impostorKey(): KeyObject {
    return generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  }
}
