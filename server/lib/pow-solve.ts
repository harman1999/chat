import { createHash } from "node:crypto";

/** The pure half of the sign-in puzzle (no Redis), so tests and tools can use it. See pow.ts. */
export interface PowChallenge {
  id: string;
  prefix: string;
  bits: number;
}

export function leadingZeroBits(hash: Buffer): number {
  let bits = 0;
  for (const byte of hash) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

/** Finds a solution by counting up. The browser has its own copy (src/lib/pow.ts). */
export function solve(challenge: Pick<PowChallenge, "prefix" | "bits">): string {
  for (let nonce = 0; ; nonce++) {
    if (leadingZeroBits(createHash("sha256").update(`${challenge.prefix}:${nonce}`).digest()) >= challenge.bits) return String(nonce);
  }
}
