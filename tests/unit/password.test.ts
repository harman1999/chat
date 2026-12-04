import { randomBytes, scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateTemporaryPassword, hashPassword, passwordNeedsRehash, verifyPassword } from "@server/lib/password";

describe("password hashing", () => {
  it("stores scrypt with its own parameters and a fresh salt, and verifies", async () => {
    const a = await hashPassword("correct horse battery staple");
    const b = await hashPassword("correct horse battery staple");
    expect(a).toMatch(/^scrypt\$65536\$8\$2\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(a).not.toBe(b); // salted
    expect(await verifyPassword("correct horse battery staple", a)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", a)).toBe(false);
    expect(await verifyPassword("", a)).toBe(false);
    expect(passwordNeedsRehash(a)).toBe(false);
  }, 20_000);

  it("still verifies the older 3-part hashes and asks for them to be upgraded", async () => {
    const salt = randomBytes(16);
    const legacy = `scrypt$${salt.toString("hex")}$${scryptSync("old password here", salt, 64).toString("hex")}`;
    expect(await verifyPassword("old password here", legacy)).toBe(true);
    expect(await verifyPassword("something else", legacy)).toBe(false);
    expect(passwordNeedsRehash(legacy)).toBe(true);
  });

  it("refuses malformed or absurd stored hashes instead of allocating for them", async () => {
    for (const stored of ["", "plain", "scrypt$", "scrypt$1$2", "bcrypt$a$b", "scrypt$999999999$8$2$aa$bb", "scrypt$65536$8$2$$"]) {
      expect(await verifyPassword("anything", stored)).toBe(false);
    }
  });

  it("makes temporary passwords of 16 characters without look-alikes", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const password = generateTemporaryPassword();
      expect(password).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{16}$/);
      seen.add(password);
    }
    expect(seen.size).toBe(50);
  });
});
