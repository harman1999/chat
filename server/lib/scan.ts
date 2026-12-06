import { createConnection } from "node:net";
import { log } from "./log";
import { increment } from "./metrics";

/**
 * Malware scanning of uploaded files with ClamAV (the `clamd` daemon).
 *
 * Off unless CLAMAV_HOST is set. When on, every file is streamed to clamd (the INSTREAM
 * command — nothing is written to a shared disk, and the file never leaves this network) before
 * it is stored. Outcomes:
 *   - clean      → stored.
 *   - infected   → refused (422), not stored; the attempt is audited.
 *   - scanner error, timeout or unreachable → by default REFUSED (503, "try again"), because a
 *     scanner that is down must not turn into "everything is clean". UPLOAD_SCAN_ON_ERROR=open
 *     stores the file anyway and logs a warning, for people who prefer availability.
 *
 * Settings: CLAMAV_HOST, CLAMAV_PORT (3310), CLAMAV_TIMEOUT_MS (30000), UPLOAD_SCAN_ON_ERROR (closed | open).
 */
export interface ScanConfig {
  host: string;
  port: number;
  timeoutMs: number;
  onError: "closed" | "open";
}

export function scanConfig(env: NodeJS.ProcessEnv = process.env): ScanConfig | null {
  const host = env.CLAMAV_HOST?.trim();
  if (!host) return null;
  return {
    host,
    port: Number(env.CLAMAV_PORT) || 3310,
    timeoutMs: Number(env.CLAMAV_TIMEOUT_MS) || 30_000,
    onError: (env.UPLOAD_SCAN_ON_ERROR ?? "").toLowerCase() === "open" ? "open" : "closed",
  };
}

export type ScanResult = { status: "clean" } | { status: "infected"; signature: string } | { status: "error"; reason: string };

const CHUNK = 64 * 1024;

/** Streams `data` to clamd and reads its verdict. Never throws. */
export function scanBuffer(data: Buffer, config: Pick<ScanConfig, "host" | "port" | "timeoutMs">): Promise<ScanResult> {
  return new Promise((resolve) => {
    let reply = "";
    let settled = false;
    const done = (result: ScanResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    const socket = createConnection({ host: config.host, port: config.port });
    socket.setTimeout(config.timeoutMs, () => done({ status: "error", reason: "the scanner did not answer in time" }));
    socket.on("error", (error) => done({ status: "error", reason: `could not reach the scanner: ${error.message}` }));
    socket.on("data", (chunk) => {
      reply += chunk.toString("utf8");
    });
    socket.on("close", () => {
      const text = reply.replace(/\0/g, "").trim();
      const found = /^stream:\s*(.+?)\s+FOUND$/i.exec(text);
      if (found) return done({ status: "infected", signature: found[1].slice(0, 120) });
      if (/^stream:\s*OK$/i.test(text)) return done({ status: "clean" });
      return done({ status: "error", reason: text ? `the scanner answered: ${text.slice(0, 160)}` : "the scanner closed the connection without an answer" });
    });
    socket.on("connect", () => {
      // clamd's INSTREAM: "zINSTREAM\0", then chunks of <4-byte big-endian length><bytes>, ended by a zero length.
      socket.write("zINSTREAM\0");
      for (let offset = 0; offset < data.length; offset += CHUNK) {
        const part = data.subarray(offset, offset + CHUNK);
        const length = Buffer.alloc(4);
        length.writeUInt32BE(part.length);
        socket.write(length);
        socket.write(part);
      }
      socket.write(Buffer.alloc(4)); // end of stream
    });
  });
}

export type UploadVerdict = { allow: true; scanned: boolean } | { allow: false; reason: "infected"; signature: string } | { allow: false; reason: "unavailable" };

/**
 * What to do with an upload. With scanning off, always allow. Counts outcomes in the metrics
 * (`upload.scanned`, `upload.infected`, `upload.scan_failed`).
 */
export async function checkUpload(data: Buffer, config: ScanConfig | null = scanConfig()): Promise<UploadVerdict> {
  if (!config) return { allow: true, scanned: false };
  const result = await scanBuffer(data, config);
  if (result.status === "clean") {
    increment("upload.scanned", "clean");
    return { allow: true, scanned: true };
  }
  if (result.status === "infected") {
    increment("upload.infected", result.signature);
    return { allow: false, reason: "infected", signature: result.signature };
  }
  increment("upload.scan_failed", config.onError);
  log.warn(`[scan] malware scan failed (${config.onError === "open" ? "the file was stored unscanned" : "the upload was refused"}): ${result.reason}`);
  return config.onError === "open" ? { allow: true, scanned: false } : { allow: false, reason: "unavailable" };
}
