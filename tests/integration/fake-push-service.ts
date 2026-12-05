import { createECDH, randomBytes, type ECDH } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:https";

const require = createRequire(import.meta.url);
const ece = require("http_ece") as { decrypt(body: Buffer, params: { version: string; privateKey: ECDH; authSecret: string }): Buffer };

export interface Received {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** A browser's side of a subscription: the keys it would hand the server, and the means to read what comes back. */
export function makeBrowserKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16).toString("base64url");
  return {
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth,
    /** Decrypts a push body exactly as a browser would (RFC 8291). */
    decrypt: (body: Buffer) => JSON.parse(ece.decrypt(body, { version: "aes128gcm", privateKey: ecdh, authSecret: auth }).toString("utf8")) as Record<string, string>,
  };
}

/**
 * A stand-in for a browser's push service (Google's, Mozilla's, Apple's): an https server on this
 * machine, trusted by the app under test through NODE_EXTRA_CA_CERTS, that records what it is sent and
 * answers by path — `/gone-…` with 410 (the subscription has ended), `/broken-…` with 500, anything else 201.
 */
export function startFakePushService(port: number, certDir: string): Promise<{ server: Server; received: Received[]; endpoint: (name: string) => string }> {
  const received: Received[] = [];
  const server = createServer({ key: readFileSync(`${certDir}/key.pem`), cert: readFileSync(`${certDir}/cert.pem`) }, (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ path: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks) });
      const path = request.url ?? "";
      response.statusCode = path.startsWith("/gone") ? 410 : path.startsWith("/broken") ? 500 : 201;
      response.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, received, endpoint: (name) => `https://localhost:${port}/${name}` }));
  });
}
