/**
 * Request-body helpers. Plain web-standard code with no framework import, so
 * the server tools that bundle it (image checks, bootstrap) do not drag Next.js
 * into the bundle.
 */

/**
 * Reads and throws away a refused request's body, up to a cap.
 *
 * Answering 413 and leaving the body unread strands the connection: the next
 * request on it was reset about five seconds later. Chunks are dropped as they
 * arrive, so nothing is buffered, and past the cap the rest is cancelled.
 */
export async function discardBody(request: Request, cap = 16 * 1024 * 1024): Promise<void> {
  const reader = request.body?.getReader();
  if (reader) await drain(reader, cap);
}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>, cap = 16 * 1024 * 1024): Promise<void> {
  let seen = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      seen += value.byteLength;
      if (seen > cap) return void (await reader.cancel());
    }
  } catch {
    /* the client went away; nothing left to drain */
  }
}

/**
 * Reads a request body, refusing it as soon as it passes `maxBytes`.
 *
 * Counted as the bytes arrive, not taken from Content-Length: a client that
 * sends the body in chunks declares no length, and trusting the header let a
 * 60 MB "JSON" body past a 1 MB limit. Returns null when it is too large (the
 * rest is drained, so the connection stays usable for the 413 to be read).
 */
export async function readBytes(request: Request, maxBytes: number): Promise<Buffer | null> {
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await drain(reader);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
