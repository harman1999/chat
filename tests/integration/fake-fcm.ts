import { createVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";

export interface FcmCall {
  path: string;
  authorization: string | undefined;
  body: Record<string, any>;
}

/**
 * A stand-in for Google's token endpoint and Firebase Cloud Messaging: records what it is sent, checks the signed
 * assertion against the service account's public key, and answers by the device token — `gone-…` with 404
 * UNREGISTERED, `broken-…` with 500, anything else 200. `tokensIssued` counts how often the app asked for a token.
 */
export function startFakeFcm(port: number, publicKeyFile: string): Promise<{ server: Server; calls: FcmCall[]; state: { tokensIssued: number; badSignatures: number; rejectNextBearer: boolean } }> {
  const calls: FcmCall[] = [];
  const state = { tokensIssued: 0, badSignatures: 0, rejectNextBearer: false };
  const publicKey = readFileSync(publicKeyFile, "utf8");
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const path = request.url ?? "";
      if (path === "/token") {
        const assertion = new URLSearchParams(raw).get("assertion") ?? "";
        const [header, claims, signature] = assertion.split(".");
        const valid = Boolean(signature) && createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, "base64url"));
        const scope = valid ? JSON.parse(Buffer.from(claims, "base64url").toString()).scope : "";
        if (!valid || scope !== "https://www.googleapis.com/auth/firebase.messaging") {
          state.badSignatures++;
          response.statusCode = 400;
          return response.end(JSON.stringify({ error: "invalid_grant" }));
        }
        state.tokensIssued++;
        response.setHeader("content-type", "application/json");
        return response.end(JSON.stringify({ access_token: `fake-access-${state.tokensIssued}`, expires_in: 3600 }));
      }
      const body = raw ? JSON.parse(raw) : {};
      calls.push({ path, authorization: request.headers.authorization, body });
      if (state.rejectNextBearer) {
        state.rejectNextBearer = false;
        response.statusCode = 401;
        return response.end("{}");
      }
      const token: string = body.message?.token ?? "";
      response.setHeader("content-type", "application/json");
      if (token.startsWith("gone")) {
        response.statusCode = 404;
        return response.end(JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }));
      }
      if (token.startsWith("broken")) {
        response.statusCode = 500;
        return response.end("{}");
      }
      response.end(JSON.stringify({ name: "projects/helix-test/messages/1" }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, calls, state }));
  });
}
