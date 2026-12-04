import { afterAll, describe, expect, it } from "vitest";
import { createUser, db, owner, request, type Client } from "./helpers";
import { EICAR, SCANNER_ERROR_MARKER } from "./fake-clamd";

/** Reserve a ticket, then PUT the bytes — returning both answers. */
async function tryUpload(client: Client, name: string, bytes: Buffer) {
  const ticket = await client.post("/files/upload-ticket", { fileName: name, mimeType: "application/octet-stream", sizeBytes: bytes.length });
  if (ticket.status !== 200) return { ticket, put: null, id: null };
  const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(bytes), cookie: client.cookie, ip: client.ip, headers: { "content-type": "application/octet-stream" } });
  return { ticket, put, id: ticket.data.attachmentId as string };
}
const rowExists = async (id: string) => ((await db().query(`SELECT 1 FROM attachments WHERE id = $1`, [id])).rowCount ?? 0) > 0;
const MZ = Buffer.concat([Buffer.from("MZ\x90\x00\x03\x00\x00\x00", "latin1"), Buffer.alloc(64)]);
const ELF = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), Buffer.alloc(64)]);

describe("uploads are scanned for malware before they are stored", () => {
  it("stores a clean file and serves it back", async () => {
    const user = await (await createUser("member")).signIn();
    const { put, id } = await tryUpload(user, "notes.txt", Buffer.from("perfectly ordinary notes"));
    expect(put!.status).toBe(204);
    const back = await user.get(`/files/${id}/content`);
    expect(back.status).toBe(200);
    expect(String(back.data)).toBe("perfectly ordinary notes");
  });

  it("refuses an infected file, keeps nothing, and records the attempt", async () => {
    const person = await createUser("member");
    const user = await person.signIn();
    const { put, id } = await tryUpload(user, "invoice.pdf", Buffer.from(`%PDF-1.4 ${EICAR}`));
    expect(put!.status).toBe(422);
    expect(put!.data.code).toBe("malware_detected");
    expect(await rowExists(id!)).toBe(false);
    expect((await user.get(`/files/${id}/content`)).status).toBe(404);
    const audit = await db().query(`SELECT severity, target FROM audit_log WHERE action = 'upload.malware_blocked' AND actor_id = $1`, [person.id]);
    expect(audit.rows[0]).toMatchObject({ severity: "critical" });
    expect(audit.rows[0].target).toContain("Eicar-Test-Signature");
  });

  it("refuses to guess when the scanner cannot answer (503), and the same upload can be retried", async () => {
    const user = await (await createUser("member")).signIn();
    const first = await tryUpload(user, "report.docx", Buffer.from(`data ${SCANNER_ERROR_MARKER}`));
    expect(first.put!.status).toBe(503);
    expect(first.put!.data.code).toBe("scan_unavailable");
    expect(first.put!.headers.get("retry-after")).toBeTruthy();
    expect(await rowExists(first.id!)).toBe(true); // kept, so a retry works
    expect((await user.get(`/files/${first.id}/content`)).status).toBe(404); // but nothing was stored
    const retry = await request("PUT", `/api/v1/files/${first.id}/content`, { raw: new Uint8Array(Buffer.from("clean now")), cookie: user.cookie, ip: user.ip });
    expect(retry.status).toBe(204);
  });
});

describe("programs and scripts", () => {
  afterAll(async () => {
    const boss = await owner();
    await boss.patch("/admin/settings", { blockExecutableUploads: true });
  });

  it("are refused by name before anything is uploaded", async () => {
    const user = await (await createUser("member")).signIn();
    for (const name of ["setup.exe", "deploy.sh", "tool.JAR", "x.ps1"]) {
      const { ticket } = await tryUpload(user, name, Buffer.from("x"));
      expect(ticket.status, name).toBe(422);
      expect(ticket.data.code).toBe("blocked_file_type");
    }
  });

  it("are refused by what they really are, so renaming does not help (and nothing is kept)", async () => {
    const user = await (await createUser("member")).signIn();
    for (const [label, bytes] of [["a Windows program", MZ], ["a Linux program", ELF], ["a shell script", Buffer.from("#!/bin/sh\nrm -rf /tmp/x\n")]] as const) {
      const { put, id } = await tryUpload(user, "holiday-photo.txt", bytes);
      expect(put!.status, label).toBe(422);
      expect(put!.data.code).toBe("blocked_file_type");
      expect(await rowExists(id!), label).toBe(false);
    }
  });

  it("are allowed when an administrator switches the rule off — and refused again when it is back on", async () => {
    const boss = await owner();
    const user = await (await createUser("member")).signIn();
    expect((await boss.patch("/admin/settings", { blockExecutableUploads: false })).status).toBe(204);
    const allowed = await tryUpload(user, "build.sh", Buffer.from("#!/bin/sh\necho ok\n"));
    expect(allowed.ticket.status).toBe(200);
    expect(allowed.put!.status).toBe(204);
    expect((await boss.patch("/admin/settings", { blockExecutableUploads: true })).status).toBe(204);
    expect((await tryUpload(user, "build2.sh", Buffer.from("x"))).ticket.status).toBe(422);
  });

  it("the rule is for people who manage settings, and the page can tell whether scanning is on", async () => {
    const member = await (await createUser("member")).signIn();
    expect((await member.patch("/admin/settings", { blockExecutableUploads: false })).status).toBe(403);
    expect((await member.get("/admin/storage/scanning")).status).toBe(403);
    const boss = await owner();
    const status = await boss.get("/admin/storage/scanning");
    expect(status.data).toMatchObject({ enabled: true, engine: "ClamAV", onError: "closed" });
    expect(JSON.stringify(status.data)).not.toContain("127.0.0.1"); // never the scanner's address
  });
});
