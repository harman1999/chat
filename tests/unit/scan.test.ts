import { createServer, type AddressInfo, type Server } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { checkUpload, scanBuffer, scanConfig } from "@server/lib/scan";
import { EICAR, SCANNER_ERROR_MARKER, startFakeClamd } from "../integration/fake-clamd";

const servers: Server[] = [];
afterAll(() => {
  for (const server of servers) server.close(); // not awaited: an idle connection would hold it open
});
// Port 0: the operating system picks a free port. A random number picked here could be taken by something else on a busy machine
// (EADDRINUSE, which failed a CI run).
const portOf = (server: Server) => (server.address() as AddressInfo).port;
async function scanner() {
  const server = await startFakeClamd(0);
  servers.push(server);
  return { host: "127.0.0.1", port: portOf(server), timeoutMs: 3_000 };
}

describe("malware scanning client (clamd INSTREAM)", () => {
  it("is off unless a host is configured, and reads its settings from the environment", () => {
    expect(scanConfig({} as NodeJS.ProcessEnv)).toBeNull();
    expect(scanConfig({ CLAMAV_HOST: " " } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(scanConfig({ CLAMAV_HOST: "clamav" } as unknown as NodeJS.ProcessEnv)).toEqual({ host: "clamav", port: 3310, timeoutMs: 30_000, onError: "closed" });
    expect(scanConfig({ CLAMAV_HOST: "h", CLAMAV_PORT: "9", UPLOAD_SCAN_ON_ERROR: "OPEN", CLAMAV_TIMEOUT_MS: "5000" } as unknown as NodeJS.ProcessEnv)).toEqual({ host: "h", port: 9, timeoutMs: 5000, onError: "open" });
  });

  it("calls a clean file clean, including empty and multi-chunk ones", async () => {
    const config = await scanner();
    expect(await scanBuffer(Buffer.from("just some text"), config)).toEqual({ status: "clean" });
    expect(await scanBuffer(Buffer.alloc(0), config)).toEqual({ status: "clean" });
    expect(await scanBuffer(Buffer.alloc(300_000, 7), config)).toEqual({ status: "clean" }); // several 64 KiB chunks
  });

  it("names what it finds, even when the signature spans chunk boundaries", async () => {
    const config = await scanner();
    expect(await scanBuffer(Buffer.from(EICAR), config)).toEqual({ status: "infected", signature: "Eicar-Test-Signature" });
    const padded = Buffer.concat([Buffer.alloc(65_536 - 10, 1), Buffer.from(EICAR), Buffer.alloc(70_000, 2)]);
    expect(await scanBuffer(padded, config)).toEqual({ status: "infected", signature: "Eicar-Test-Signature" });
  });

  it("reports a scanner error, an unreachable scanner and a silent scanner as errors — never as clean", async () => {
    const config = await scanner();
    const broken = await scanBuffer(Buffer.from(SCANNER_ERROR_MARKER), config);
    expect(broken.status).toBe("error");
    const refused = await scanBuffer(Buffer.from("x"), { host: "127.0.0.1", port: 1, timeoutMs: 2_000 });
    expect(refused).toMatchObject({ status: "error", reason: expect.stringMatching(/could not reach/) });

    const silent = createServer(() => undefined); // accepts, never answers
    servers.push(silent);
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const slow = await scanBuffer(Buffer.from("x"), { host: "127.0.0.1", port: portOf(silent), timeoutMs: 400 });
    expect(slow).toMatchObject({ status: "error", reason: expect.stringMatching(/in time/) });
  });

  it("decides: clean → allow; infected → refuse; scanner trouble → refuse by default, allow if configured open; off → allow", async () => {
    const live = await scanner();
    const closed = { ...live, onError: "closed" as const };
    const open = { ...live, onError: "open" as const };
    expect(await checkUpload(Buffer.from("fine"), null)).toEqual({ allow: true, scanned: false });
    expect(await checkUpload(Buffer.from("fine"), closed)).toEqual({ allow: true, scanned: true });
    expect(await checkUpload(Buffer.from(EICAR), closed)).toEqual({ allow: false, reason: "infected", signature: "Eicar-Test-Signature" });
    expect(await checkUpload(Buffer.from(EICAR), open)).toMatchObject({ allow: false, reason: "infected" }); // open is only about errors
    expect(await checkUpload(Buffer.from(SCANNER_ERROR_MARKER), closed)).toEqual({ allow: false, reason: "unavailable" });
    expect(await checkUpload(Buffer.from(SCANNER_ERROR_MARKER), open)).toEqual({ allow: true, scanned: false });
  });
});
