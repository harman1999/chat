import { createServer, type Server } from "node:http";

/** Anything containing this makes the fake translator answer as an unreachable one would. */
export const TRANSLATOR_ERROR_MARKER = "SIMULATE-TRANSLATOR-ERROR";

/**
 * A stand-in for DeepL's REST API: same request shape (`{ text, target_lang }`, a
 * `DeepL-Auth-Key` header) and response shape (`{ translations: [{ text, detected_source_language }] }`),
 * but deterministic — translating is just `"<TARGET>: <text>"`, detected as English — so
 * tests can assert on the exact result without a real provider or network access.
 */
export function startFakeDeepl(port: number, host = "127.0.0.1"): Promise<Server> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { text?: string[]; target_lang?: string };
        const text = body.text?.[0] ?? "";
        if (text.includes(TRANSLATOR_ERROR_MARKER)) {
          response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ message: "simulated outage" }));
          return;
        }
        const targetLang = body.target_lang ?? "EN";
        response.writeHead(200, { "content-type": "application/json" }).end(
          JSON.stringify({ translations: [{ detected_source_language: "EN", text: `${targetLang}: ${text}` }] }),
        );
      } catch {
        response.writeHead(400).end();
      }
    });
    request.on("error", () => undefined);
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
