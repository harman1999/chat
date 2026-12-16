/**
 * The browser's half of the sign-in puzzle (the server's is in server/lib/pow.ts): find a
 * number that, joined to the server's string, makes a SHA-256 hash start with `bits` zero
 * bits. Uses the browser's own crypto in parallel batches and yields between them, so the
 * page stays responsive. About a second at the lowest setting.
 */
const BATCH = 512;

function leadingZeroBits(bytes: Uint8Array): number {
  let bits = 0;
  for (const byte of bytes) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

export async function solvePuzzle(prefix: string, bits: number, signal?: AbortSignal): Promise<string> {
  const encoder = new TextEncoder();
  for (let start = 0; ; start += BATCH) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const hashes = await Promise.all(
      Array.from({ length: BATCH }, (_, offset) => crypto.subtle.digest("SHA-256", encoder.encode(`${prefix}:${start + offset}`))),
    );
    for (let offset = 0; offset < BATCH; offset++) {
      if (leadingZeroBits(new Uint8Array(hashes[offset])) >= bits) return String(start + offset);
    }
  }
}
