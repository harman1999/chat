import { describe, expect, it } from "vitest";
import { createKeyRing, keyIdOf } from "@server/lib/secrets";
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";

const OLD = "old-secret-old-secret-old-secret-0001";
const NEW = "new-secret-new-secret-new-secret-0002";

/** What the app wrote before key ids existed: v1.<iv>.<tag>.<data>, key derived from one secret. */
function legacyV1(secret: string, plaintext: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", scryptSync(secret, "helix-integration-secrets", 32), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

describe("encrypted secrets and key rotation", () => {
  it("round-trips, writes the key id, and never repeats a ciphertext", () => {
    const ring = createKeyRing(OLD);
    const a = ring.encrypt("hunter2-correct-horse");
    expect(a.startsWith(`v2.${keyIdOf(OLD)}.`)).toBe(true);
    expect(ring.decrypt(a)).toBe("hunter2-correct-horse");
    expect(ring.encrypt("hunter2-correct-horse")).not.toBe(a); // fresh random IV
    expect(a).not.toContain("hunter2");
  });

  it("the key id names the key without revealing it", () => {
    expect(keyIdOf(OLD)).toMatch(/^[0-9a-f]{8}$/);
    expect(keyIdOf(OLD)).not.toBe(keyIdOf(NEW));
    expect(OLD).not.toContain(keyIdOf(OLD));
  });

  it("after rotation, reads what the old key wrote and writes with the new one", () => {
    const before = createKeyRing(OLD).encrypt("stored-secret");
    const rotated = createKeyRing(NEW, [OLD]);
    expect(rotated.decrypt(before)).toBe("stored-secret");
    expect(rotated.keyFor(before)).toEqual({ id: keyIdOf(OLD), isCurrent: false });
    const fresh = rotated.encrypt("stored-secret");
    expect(fresh.startsWith(`v2.${keyIdOf(NEW)}.`)).toBe(true);
    expect(rotated.keyFor(fresh)).toEqual({ id: keyIdOf(NEW), isCurrent: true });
    // Once re-encrypted, the old key is no longer needed.
    expect(createKeyRing(NEW).decrypt(fresh)).toBe("stored-secret");
  });

  it("refuses, with a clear reason, a value whose key is not configured", () => {
    const before = createKeyRing(OLD).encrypt("x");
    expect(() => createKeyRing(NEW).decrypt(before)).toThrow(/not configured.*ENCRYPTION_SECRET_PREVIOUS/);
    expect(createKeyRing(NEW).keyFor(before)).toBeNull();
  });

  it("still reads values from before key ids existed (v1), with the right key among several", () => {
    const old = legacyV1(OLD, "legacy-value");
    expect(createKeyRing(OLD).decrypt(old)).toBe("legacy-value");
    expect(createKeyRing(NEW, [OLD]).decrypt(old)).toBe("legacy-value");
    expect(createKeyRing(NEW, [OLD]).keyFor(old)).toEqual({ id: keyIdOf(OLD), isCurrent: false }); // a v1 value is never "current": it gets rewritten as v2
    expect(createKeyRing(OLD).keyFor(old)).toEqual({ id: keyIdOf(OLD), isCurrent: false });
    expect(() => createKeyRing(NEW).decrypt(old)).toThrow(/could not be decrypted/);
  });

  it("detects tampering and wrong keys instead of returning junk", () => {
    const ring = createKeyRing(OLD);
    const parts = ring.encrypt("tamper-me").split(".");
    parts[4] = Buffer.from("not the same bytes at all").toString("base64url");
    expect(() => ring.decrypt(parts.join("."))).toThrow();
    expect(() => ring.decrypt("v3.abc.def.ghi.jkl")).toThrow(/Unrecognised/);
    expect(() => ring.decrypt("garbage")).toThrow(/Unrecognised/);
    // Same key id claimed with another key's secret cannot decrypt.
    const forged = createKeyRing(NEW).encrypt("y").replace(keyIdOf(NEW), keyIdOf(OLD));
    expect(() => ring.decrypt(forged)).toThrow();
  });

  it("ignores a previous key equal to the current one", () => {
    expect(createKeyRing(OLD, [OLD, OLD]).keyFor(createKeyRing(OLD).encrypt("z"))?.isCurrent).toBe(true);
  });
});
