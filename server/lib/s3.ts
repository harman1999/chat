import { createHash, createHmac } from "node:crypto";
import type { ObjectStorage } from "./storage";

/**
 * An S3 adapter for the object storage interface, with no SDK: the four calls it needs (PUT, GET, HEAD,
 * DELETE on one object) are signed here with AWS Signature Version 4. Works with AWS S3 and with
 * S3-compatible servers (MinIO, R2, Spaces…) when an endpoint is given.
 */

export interface S3Config {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** For a non-AWS server, e.g. "https://minio.internal:9000". Objects are then addressed by path. */
  endpoint?: string;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding, as SigV4 wants it (`encodeURIComponent` leaves ! ' ( ) * alone). */
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers that sign a request: Authorization, x-amz-date and x-amz-content-sha256 (plus `headers`, signed too). */
export function signRequest(input: {
  method: string;
  url: URL;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  payloadHash: string;
  now?: Date;
  headers?: Record<string, string>;
}): Record<string, string> {
  const stamp = (input.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, ""); // 20130524T000000Z
  const date = stamp.slice(0, 8);
  const signed: Record<string, string> = {
    host: input.url.host,
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": stamp,
    ...Object.fromEntries(Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
  };
  const names = Object.keys(signed).sort();
  const canonical = [
    input.method,
    input.url.pathname,
    input.url.searchParams.size ? [...input.url.searchParams].map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join("&") : "",
    names.map((n) => `${n}:${signed[n]}\n`).join(""),
    names.join(";"),
    input.payloadHash,
  ].join("\n");
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, date), input.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  const { host: _host, ...rest } = signed;
  void _host;
  return { ...rest, Authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

/** Rejects a key that is empty, absolute or climbs out with "..", like the local adapter does. */
function checkKey(key: string): void {
  if (!key || key.startsWith("/") || key.split("/").some((part) => part === ".." || part === "." || part === "")) throw new Error("Invalid storage key");
}

const TIMEOUT_MS = 60_000;

export function createS3Storage(config: S3Config, fetchImpl: typeof fetch = fetch): ObjectStorage {
  const base = config.endpoint
    ? `${config.endpoint.replace(/\/+$/, "")}/${encode(config.bucket)}`
    : `https://${config.bucket}.s3.${config.region}.amazonaws.com`;

  const call = async (method: string, key: string, body?: Buffer, headers: Record<string, string> = {}) => {
    checkKey(key);
    const url = new URL(`${base}/${key.split("/").map(encode).join("/")}`);
    const signed = signRequest({ method, url, region: config.region, accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, payloadHash: sha256(body ?? ""), headers });
    return fetchImpl(url, { method, headers: signed, body: body ? new Uint8Array(body) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  };
  const fail = async (what: string, response: Response) => {
    const detail = (await response.text().catch(() => "")).match(/<Code>([^<]+)<\/Code>/)?.[1];
    return new Error(`S3 ${what} failed: ${response.status}${detail ? ` ${detail}` : ""}`);
  };

  return {
    async put(key, data) {
      const response = await call("PUT", key, data, { "content-type": "application/octet-stream" });
      if (!response.ok) throw await fail("put", response);
    },
    async get(key) {
      const response = await call("GET", key);
      if (!response.ok) throw await fail("get", response);
      return Buffer.from(await response.arrayBuffer());
    },
    async remove(key) {
      const response = await call("DELETE", key);
      // Deleting what is not there is fine (S3 answers 204 anyway).
      if (!response.ok && response.status !== 404) throw await fail("delete", response);
    },
    async exists(key) {
      const response = await call("HEAD", key);
      if (response.ok) return true;
      if (response.status === 404) return false;
      throw new Error(`S3 head failed: ${response.status}`);
    },
    async move(fromKey, toKey) {
      checkKey(fromKey);
      const response = await call("PUT", toKey, undefined, {
        "x-amz-copy-source": `/${encode(config.bucket)}/${fromKey.split("/").map(encode).join("/")}`,
      });
      if (!response.ok) throw await fail("copy", response);
      const removed = await call("DELETE", fromKey);
      if (!removed.ok && removed.status !== 404) throw await fail("delete (after copy)", removed);
    },
  };
}

/**
 * Writes go to S3. Reads and deletes also look at the previous (local) storage, so files uploaded
 * before S3 was switched on keep working until `scripts/migrate-storage-to-s3.ts` has copied them.
 */
export function withFallback(primary: ObjectStorage, previous: ObjectStorage): ObjectStorage {
  return {
    put: (key, data) => primary.put(key, data),
    async get(key) {
      return (await primary.exists(key)) ? primary.get(key) : previous.get(key);
    },
    async remove(key) {
      await Promise.all([primary.remove(key), previous.remove(key)]);
    },
    async exists(key) {
      return (await primary.exists(key)) || previous.exists(key);
    },
    async move(fromKey, toKey) {
      if (await primary.exists(fromKey)) {
        await primary.move(fromKey, toKey);
      } else {
        // Only in the previous storage (pre-S3 local file): read it across, then drop the old one.
        await primary.put(toKey, await previous.get(fromKey));
        await previous.remove(fromKey);
      }
    },
  };
}
