import { createServer, type Server } from "node:net";

/** The standard antivirus test string: every scanner flags it, and it does no harm. */
export const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
/** Anything containing this makes the fake scanner answer with an error, as a broken clamd would. */
export const SCANNER_ERROR_MARKER = "SIMULATE-SCANNER-ERROR";

/**
 * A stand-in for the `clamd` daemon that speaks its real INSTREAM protocol (chunks with 4-byte
 * lengths, a zero length to end) and answers like it: `stream: OK`, `stream: <name> FOUND`, or an
 * error. Lets the tests exercise the whole upload path without downloading virus signatures.
 */
export function startFakeClamd(port: number, host = "127.0.0.1"): Promise<Server> {
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let started = false;
    const content: Buffer[] = [];
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!started) {
        const command = buffer.toString("latin1", 0, 11);
        if (command.startsWith("zPING\0")) {
          socket.end("PONG\0");
          return;
        }
        if (!command.startsWith("zINSTREAM\0")) return;
        buffer = buffer.subarray(10);
        started = true;
      }
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0);
        if (length === 0) {
          const text = Buffer.concat(content).toString("latin1");
          if (text.includes(SCANNER_ERROR_MARKER)) socket.end("INSTREAM size limit exceeded. ERROR\0");
          else if (text.includes(EICAR)) socket.end("stream: Eicar-Test-Signature FOUND\0");
          else socket.end("stream: OK\0");
          return;
        }
        if (buffer.length < 4 + length) return;
        content.push(buffer.subarray(4, 4 + length));
        buffer = buffer.subarray(4 + length);
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
