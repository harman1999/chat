import { describe, expect, it } from "vitest";
import { readBytes } from "@server/lib/body";

/** A request whose body arrives in chunks with NO declared length, as a hostile client would send it. */
function chunked(chunks: Uint8Array[]): Request {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
}

describe("reading a request body within a limit", () => {
  it("returns what arrived when it is small enough", async () => {
    const data = await readBytes(chunked([Buffer.from("hello "), Buffer.from("world")]), 100);
    expect(data?.toString()).toBe("hello world");
  });

  it("counts bytes as they arrive — a chunked body cannot slip past by declaring nothing", async () => {
    const big = new Uint8Array(1024);
    const request = chunked(Array.from({ length: 2000 }, () => big)); // ~2 MB, no Content-Length
    expect(request.headers.get("content-length")).toBeNull();
    expect(await readBytes(request, 1024 * 1024)).toBeNull();
  });

  it("accepts a body exactly at the limit, and refuses one byte over", async () => {
    expect(await readBytes(chunked([new Uint8Array(10)]), 10)).toHaveLength(10);
    expect(await readBytes(chunked([new Uint8Array(11)]), 10)).toBeNull();
  });

  it("treats no body as empty", async () => {
    expect(await readBytes(new Request("http://localhost/x"), 10)).toHaveLength(0);
  });
});
