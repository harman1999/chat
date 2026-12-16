import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hotp,
  matchingStep,
  normaliseRecoveryCode,
  otpauthUrl,
  stepAt,
} from "@server/lib/totp";

// RFC 6238 appendix B, SHA-1, secret "12345678901234567890" (the last six of the eight digits).
const RFC_SECRET = Buffer.from("12345678901234567890");
const RFC_VECTORS: [seconds: number, code: string][] = [
  [59, "287082"],
  [1111111109, "081804"],
  [1111111111, "050471"],
  [1234567890, "005924"],
  [2000000000, "279037"],
];

describe("TOTP (RFC 6238)", () => {
  it.each(RFC_VECTORS)("gives the published code at t=%i", (seconds, code) => {
    expect(hotp(RFC_SECRET, Math.floor(seconds / 30))).toBe(code);
  });

  it("encodes and decodes base32 both ways", () => {
    expect(base32Encode(RFC_SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").equals(RFC_SECRET)).toBe(true);
    expect(() => base32Decode("not-base32!")).toThrow();
  });

  it("generates a fresh 160-bit secret each time", () => {
    const a = generateTotpSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret()).not.toBe(a);
  });

  const secret = base32Encode(RFC_SECRET);
  const now = 1234567890_000;

  it("accepts the current step and one step either side (clock drift)", () => {
    const step = stepAt(now);
    expect(matchingStep(secret, hotp(RFC_SECRET, step), now)).toBe(step);
    expect(matchingStep(secret, hotp(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(matchingStep(secret, hotp(RFC_SECRET, step + 1), now)).toBe(step + 1);
  });

  it("refuses codes two steps away, wrong codes and malformed input", () => {
    const step = stepAt(now);
    expect(matchingStep(secret, hotp(RFC_SECRET, step - 2), now)).toBeNull();
    expect(matchingStep(secret, hotp(RFC_SECRET, step + 2), now)).toBeNull();
    expect(matchingStep(secret, "000000", now)).toBeNull();
    for (const bad of ["12345", "1234567", "abcdef", "", " 123456", "12 3456"]) {
      expect(matchingStep(secret, bad, now)).toBeNull();
    }
    expect(matchingStep("!!!", "123456", now)).toBeNull();
  });

  it("returns the step, so the caller can refuse a replay of the same one", () => {
    // The replay guard (accept only a step newer than the last) depends on this value.
    const step = stepAt(now);
    const first = matchingStep(secret, hotp(RFC_SECRET, step), now);
    const again = matchingStep(secret, hotp(RFC_SECRET, step), now);
    expect(first).toBe(again);
    expect(first).toBe(step);
  });

  it("builds an otpauth address with SHA1, 6 digits and 30 seconds", () => {
    const url = new URL(otpauthUrl({ secret, account: "ada@example.com", issuer: "Acme (Helix)" }));
    expect(url.protocol).toBe("otpauth:");
    expect(url.host).toBe("totp");
    expect(url.searchParams.get("secret")).toBe(secret);
    expect(url.searchParams.get("digits")).toBe("6");
    expect(url.searchParams.get("period")).toBe("30");
    expect(url.searchParams.get("algorithm")).toBe("SHA1");
    expect(decodeURIComponent(url.pathname)).toContain("ada@example.com");
  });
});

describe("recovery codes", () => {
  it("makes ten distinct codes without look-alike characters", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
      expect(code).not.toMatch(/[ILO01]/);
    }
  });

  it("forgives case, spaces and a missing dash — and nothing else", () => {
    const [code] = generateRecoveryCodes(1);
    expect(normaliseRecoveryCode(code.toLowerCase())).toBe(code);
    expect(normaliseRecoveryCode(code.replace("-", " "))).toBe(code);
    expect(normaliseRecoveryCode(code.replace("-", ""))).toBe(code);
    expect(normaliseRecoveryCode("123456")).toBeNull(); // a TOTP code is not a recovery code
    expect(normaliseRecoveryCode("AAAAA-AAAA")).toBeNull();
    expect(normaliseRecoveryCode("AAAAA-AAAAI")).toBeNull();
    expect(normaliseRecoveryCode("IIIII-OOOOO")).toBeNull(); // characters never issued
  });
});
