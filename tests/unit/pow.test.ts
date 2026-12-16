import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bitsForFailures } from "@server/lib/pow";
import { leadingZeroBits, solve } from "@server/lib/pow-solve";
import { solvePuzzle } from "@/lib/pow";

describe("the sign-in puzzle", () => {
  it("counts leading zero bits", () => {
    expect(leadingZeroBits(Buffer.from([0x80]))).toBe(0);
    expect(leadingZeroBits(Buffer.from([0x40]))).toBe(1);
    expect(leadingZeroBits(Buffer.from([0x00, 0x01]))).toBe(15);
    expect(leadingZeroBits(Buffer.from([0x00, 0x00]))).toBe(16);
    expect(leadingZeroBits(Buffer.from([0x0f, 0xff]))).toBe(4);
  });

  it("starts after three wrong passwords and gets harder, up to a cap", () => {
    expect([0, 1, 2].map(bitsForFailures)).toEqual([0, 0, 0]);
    expect(bitsForFailures(3)).toBe(16);
    expect(bitsForFailures(5)).toBe(17);
    expect(bitsForFailures(9)).toBe(19);
    expect(bitsForFailures(500)).toBe(20);
  });

  it("is solved the same way by the server's tool and by the browser's code", async () => {
    const challenge = { prefix: "abc-prefix", bits: 12 };
    for (const nonce of [solve(challenge), await solvePuzzle(challenge.prefix, challenge.bits)]) {
      const hash = createHash("sha256").update(`${challenge.prefix}:${nonce}`).digest();
      expect(leadingZeroBits(hash)).toBeGreaterThanOrEqual(12);
    }
    // Both count up from zero, so they agree on the first solution.
    expect(await solvePuzzle(challenge.prefix, challenge.bits)).toBe(solve(challenge));
  });
});
