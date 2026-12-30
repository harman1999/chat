import { createServer, type IncomingMessage, type Server } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createS3Storage, signRequest, withFallback } from "@server/lib/s3";
import type { ObjectStorage } from "@server/lib/storage";

describe("request signing", () => {
  it("matches the example in AWS's own documentation (GET Object with a Range header)", () => {
    const headers = signRequest({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      now: new Date("2013-05-24T00:00:00Z"),
      headers: { Range: "bytes=0-9" },
    });
    expect(headers.Authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });
});

/** A tiny S3: stores objects in memory and refuses any request whose signature it cannot reproduce. */
describe("against a server that checks signatures", () => {
  const objects = new Map<string, Buffer>();
  const seen: string[] = [];
  let server: Server;
  let endpoint = "";
  const KEY = { accessKeyId: "AKIATESTKEY", secretAccessKey: "secret/with+odd=chars" };

  const bodyOf = (req: IncomingMessage) => new Promise<Buffer>((resolve) => { const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => resolve(Buffer.concat(chunks))); });

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const body = await bodyOf(req);
      const url = new URL(req.url ?? "/", endpoint);
      const sent = String(req.headers.authorization ?? "");
      const payloadHash = createHash("sha256").update(body).digest("hex");
      const expected = signRequest({
        method: req.method ?? "GET", url: new URL(`http://${req.headers.host}${url.pathname}${url.search}`), region: "eu-west-2", ...KEY, payloadHash,
        now: new Date(String(req.headers["x-amz-date"]).replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z")),
        headers: {
          ...(req.headers["content-type"] ? { "content-type": String(req.headers["content-type"]) } : {}),
          ...(req.headers["x-amz-copy-source"] ? { "x-amz-copy-source": String(req.headers["x-amz-copy-source"]) } : {}),
        },
      }).Authorization;
      if (sent !== expected || req.headers["x-amz-content-sha256"] !== payloadHash) { res.writeHead(403).end("<Error><Code>SignatureDoesNotMatch</Code></Error>"); return; }
      seen.push(`${req.method} ${url.pathname}`);
      const key = decodeURIComponent(url.pathname);
      const copySource = req.headers["x-amz-copy-source"];
      if (req.method === "PUT" && copySource) {
        // Stored keys here are the full request path (leading slash and bucket included, same as `key`
        // below), and so is this header's value, so it is looked up the same way without rewriting it.
        const sourceKey = decodeURIComponent(String(copySource));
        const source = objects.get(sourceKey);
        if (!source) { res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>"); return; }
        objects.set(key, source);
        res.writeHead(200).end();
      } else if (req.method === "PUT") { objects.set(key, body); res.writeHead(200).end(); }
      else if (req.method === "DELETE") { objects.delete(key); res.writeHead(204).end(); }
      else if (!objects.has(key)) res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
      else res.writeHead(200).end(req.method === "HEAD" ? undefined : objects.get(key));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const store = () => createS3Storage({ bucket: "helix-data", region: "eu-west-2", endpoint, ...KEY });

  it("stores, reads, checks and deletes an object, with keys that need escaping", async () => {
    const s3 = store();
    const key = "ab/att_1234-my report (final)!.pdf";
    const data = Buffer.from("héllo\u0000bytes");
    expect(await s3.exists(key)).toBe(false);
    await s3.put(key, data);
    expect(await s3.exists(key)).toBe(true);
    expect((await s3.get(key)).equals(data)).toBe(true);
    await s3.remove(key);
    expect(await s3.exists(key)).toBe(false);
    await s3.remove(key); // already gone: not an error
    expect(seen).toContain("PUT /helix-data/ab/att_1234-my%20report%20%28final%29%21.pdf");
  });

  it("reports a refused signature as an error naming the S3 code, never as 'not found'", async () => {
    const wrong = createS3Storage({ bucket: "helix-data", region: "eu-west-2", endpoint, accessKeyId: "AKIATESTKEY", secretAccessKey: "wrong" });
    await expect(wrong.put("a/b", Buffer.from("x"))).rejects.toThrow(/403 SignatureDoesNotMatch/);
    await expect(wrong.exists("a/b")).rejects.toThrow(/403/);
    await expect(wrong.get("a/b")).rejects.toThrow(/403/);
  });

  it("moves an object by copying it to the new key and deleting the old one", async () => {
    const s3 = store();
    await s3.put("from/a.txt", Buffer.from("content"));
    await s3.move("from/a.txt", "to/b.txt");
    expect(await s3.exists("from/a.txt")).toBe(false);
    expect(await s3.exists("to/b.txt")).toBe(true);
    expect((await s3.get("to/b.txt")).toString()).toBe("content");
  });

  it("refuses keys that climb out or are empty", async () => {
    const s3 = store();
    for (const key of ["", "/abs", "a/../b", "../x", "a//b", "./a"]) await expect(s3.put(key, Buffer.from("x"))).rejects.toThrow(/Invalid storage key/);
  });
});

describe("keeping files from before S3", () => {
  const memory = (): ObjectStorage & { map: Map<string, Buffer> } => {
    const map = new Map<string, Buffer>();
    return {
      map,
      put: async (k, d) => void map.set(k, d),
      get: async (k) => { const v = map.get(k); if (!v) throw new Error("missing"); return v; },
      remove: async (k) => void map.delete(k),
      exists: async (k) => map.has(k),
      move: async (from, to) => { const v = map.get(from); if (!v) throw new Error("missing"); map.set(to, v); map.delete(from); },
    };
  };
  it("writes to S3, reads either place, and deletes from both", async () => {
    const s3 = memory(); const local = memory();
    const both = withFallback(s3, local);
    local.map.set("old", Buffer.from("old file"));
    expect(await both.exists("old")).toBe(true);
    expect((await both.get("old")).toString()).toBe("old file");
    await both.put("new", Buffer.from("new file"));
    expect(s3.map.has("new")).toBe(true);
    expect(local.map.has("new")).toBe(false);
    await both.remove("old");
    expect(local.map.has("old")).toBe(false);
    expect(await both.exists("old")).toBe(false);
  });

  it("moves a file already on S3 within S3, and a leftover local one across to S3", async () => {
    const s3 = memory(); const local = memory();
    const both = withFallback(s3, local);
    s3.map.set("files/x/pending/a.txt", Buffer.from("on s3 already"));
    await both.move("files/x/pending/a.txt", "files/x/real/a.txt");
    expect(s3.map.has("files/x/pending/a.txt")).toBe(false);
    expect(s3.map.get("files/x/real/a.txt")?.toString()).toBe("on s3 already");

    local.map.set("old/b.txt", Buffer.from("from before S3"));
    await both.move("old/b.txt", "new/b.txt");
    expect(local.map.has("old/b.txt")).toBe(false);
    expect(s3.map.get("new/b.txt")?.toString()).toBe("from before S3");
  });
});
