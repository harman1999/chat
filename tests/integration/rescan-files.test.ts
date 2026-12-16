import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createUser, db, request, type Client } from "./helpers";
import { EICAR, SCANNER_ERROR_MARKER } from "./fake-clamd";

const root = resolve(process.cwd(), process.env.STORAGE_DIR ?? "./.tmp-test-storage");

/** Runs the real script against the test database and storage, with the test scanner. */
function rescan(env: Record<string, string> = {}, ...flags: string[]) {
  const run = spawnSync("npx", ["tsx", "scripts/rescan-files.ts", ...flags], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000 });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

/** A stored file as an older version of the app (or an unscanned install) would have left it. */
async function storedBefore(client: Client, name: string, bytes: Buffer) {
  const ticket = await client.post("/files/upload-ticket", { fileName: name, mimeType: "application/octet-stream", sizeBytes: bytes.length });
  const id = ticket.data.attachmentId as string;
  const key = (await db().query(`SELECT storage_key FROM attachments WHERE id = $1`, [id])).rows[0].storage_key as string;
  mkdirSync(dirname(join(root, key)), { recursive: true });
  writeFileSync(join(root, key), bytes);
  await db().query(`UPDATE attachments SET scan_status = NULL, scanned_at = NULL WHERE id = $1`, [id]);
  return { id, key };
}
const status = async (id: string) => (await db().query(`SELECT scan_status, scan_signature FROM attachments WHERE id = $1`, [id])).rows[0] as { scan_status: string | null; scan_signature: string | null } | undefined;

describe("scanning files that are already stored (scripts/rescan-files)", () => {
  it("records new uploads as scanned", async () => {
    const user = await (await createUser("member")).signIn();
    const ticket = await user.post("/files/upload-ticket", { fileName: "fresh.txt", mimeType: "text/plain", sizeBytes: 5 });
    const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from("fresh")), cookie: user.cookie, ip: user.ip });
    expect(put.status).toBe(204);
    expect((await status(ticket.data.attachmentId))?.scan_status).toBe("clean");
  });

  it("looks without changing anything, then blocks infected files and marks clean ones with --apply", async () => {
    const user = await (await createUser("member")).signIn();
    const good = await storedBefore(user, "minutes.txt", Buffer.from("meeting minutes"));
    const bad = await storedBefore(user, "invoice.pdf", Buffer.from(`%PDF-1.4 ${EICAR}`));

    const look = rescan();
    expect(look.code).toBe(1);
    expect(look.out).toContain("INFECTED invoice.pdf");
    expect(look.out).toContain("Nothing changed");
    expect((await status(good.id))?.scan_status).toBeNull();
    expect((await status(bad.id))?.scan_status).toBeNull();
    expect((await user.get(`/files/${bad.id}/content`)).status).toBe(200); // still served: nothing recorded yet

    const applied = rescan({}, "--apply");
    expect(applied.code).toBe(1);
    expect(applied.out).toContain("blocked");
    expect(await status(good.id)).toMatchObject({ scan_status: "clean" });
    expect(await status(bad.id)).toMatchObject({ scan_status: "infected", scan_signature: "Eicar-Test-Signature" });

    const served = await user.get(`/files/${bad.id}/content`);
    expect(served.status).toBe(403);
    expect(served.data.code).toBe("malware_detected");
    expect(existsSync(join(root, bad.key))).toBe(true); // kept for the administrator to look at
    expect(String((await user.get(`/files/${good.id}/content`)).data)).toBe("meeting minutes");

    // Nothing is left to scan, so a second run is quiet and clean.
    const again = rescan({}, "--apply");
    expect(again.out).toContain("0 file(s) to scan");
  });

  it("--delete removes the infected file and its record", async () => {
    const user = await (await createUser("member")).signIn();
    const bad = await storedBefore(user, "setup-notes.txt", Buffer.from(`notes ${EICAR}`));
    expect(rescan({}, "--apply", "--delete").out).toContain("deleted");
    expect(await status(bad.id)).toBeUndefined();
    expect(existsSync(join(root, bad.key))).toBe(false);
    expect(rescan({}, "--delete").code).toBe(1); // --delete alone is refused
  });

  it("never calls a file clean when the scanner cannot judge it, and never touches it", async () => {
    const user = await (await createUser("member")).signIn();
    const odd = await storedBefore(user, "huge.bin", Buffer.from(`x ${SCANNER_ERROR_MARKER}`));
    const run = rescan({}, "--apply");
    expect(run.code).toBe(1);
    expect(run.out).toContain("could not scan huge.bin");
    expect((await status(odd.id))?.scan_status).toBeNull();
  });

  it("stops when the scanner is down, and refuses to run with no scanner configured", async () => {
    const user = await (await createUser("member")).signIn();
    for (let i = 0; i < 6; i++) await storedBefore(user, `f${i}.txt`, Buffer.from(`file ${i}`));
    const down = rescan({ CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: "1" }, "--apply");
    expect(down.code).toBe(1);
    expect(down.out).toContain("failed on 5 files in a row");
    const none = rescan({ CLAMAV_HOST: "" });
    expect(none.code).toBe(1);
    expect(none.out).toContain("No scanner is configured");
    // Clean up so a later run of the whole suite is not slowed by these.
    expect(rescan({}, "--apply").out).toContain("Clean:");
  });
});
