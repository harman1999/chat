import { describe, expect, it } from "vitest";
import { createUser, db, owner, request, type Client } from "./helpers";
import { EICAR, SCANNER_ERROR_MARKER } from "./fake-clamd";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");

/** Uploads bytes the way the app does: reserve a ticket, then PUT the content. */
async function upload(client: Client, name: string, claimedType: string, bytes: Buffer) {
  const ticket = await client.post("/files/upload-ticket", { fileName: name, mimeType: claimedType, sizeBytes: bytes.length });
  expect(ticket.status).toBe(200);
  const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(bytes), cookie: client.cookie, ip: client.ip, headers: { "content-type": claimedType } });
  expect(put.status).toBe(204);
  return ticket.data.attachmentId as string;
}
const download = (client: Client, id: string) => client.get(`/files/${id}/content`);

describe("uploaded files cannot run as the app", () => {
  it.each([
    ["an HTML page", "page.html", "text/html", "<html><body><script>fetch('/api/v1/auth/me')</script></body></html>"],
    ["an SVG with a script", "pic.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>'],
    ["HTML that claims to be a PNG", "fake.png", "image/png", "<html><script>alert(1)</script></html>"],
    ["JavaScript", "run.js", "application/javascript", "alert(document.cookie)"],
    ["an XML document", "doc.xml", "text/xml", "<?xml version='1.0'?><x:script xmlns:x='http://www.w3.org/1999/xhtml'>alert(1)</x:script>"],
  ])("is sent as a download, never displayed: %s", async (_label, name, claimed, body) => {
    const user = await (await createUser("member")).signIn();
    const id = await upload(user, name, claimed, Buffer.from(body));
    const reply = await download(user, id);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")).toBe("application/octet-stream");
    expect(reply.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
    expect(reply.headers.get("content-security-policy")).toMatch(/sandbox/);
    expect(reply.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("shows a genuine PNG or GIF inline — decided by the bytes, not the name or claimed type", async () => {
    const user = await (await createUser("member")).signIn();
    const png = await download(user, await upload(user, "pixel.dat", "application/octet-stream", PNG));
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("content-disposition")).toMatch(/^inline/);
    const gif = await download(user, await upload(user, "anim.txt", "text/plain", GIF));
    expect(gif.headers.get("content-type")).toBe("image/gif");
    expect(gif.headers.get("content-disposition")).toMatch(/^inline/);
  });

  it("plays a genuine audio file inline when it is declared as audio and really is one — never by either alone", async () => {
    const user = await (await createUser("member")).signIn();
    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]); // the EBML header MediaRecorder's WebM output starts with
    const mp4Audio = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypM4A ")]); // Safari's MediaRecorder output

    const playable = await download(user, await upload(user, "voice-message.webm", "audio/webm", webm));
    expect(playable.headers.get("content-type")).toBe("audio/webm");
    expect(playable.headers.get("content-disposition")).toMatch(/^inline/);

    const playableM4a = await download(user, await upload(user, "voice-message.m4a", "audio/mp4", mp4Audio));
    expect(playableM4a.headers.get("content-type")).toBe("audio/mp4");
    expect(playableM4a.headers.get("content-disposition")).toMatch(/^inline/);

    // Real audio bytes, but not declared as audio: stays a download (the declared type still has to agree).
    const notDeclaredAudio = await download(user, await upload(user, "mystery.bin", "application/octet-stream", webm));
    expect(notDeclaredAudio.headers.get("content-type")).toBe("application/octet-stream");
    expect(notDeclaredAudio.headers.get("content-disposition")).toMatch(/^attachment/);

    // The same "ftyp" container claimed as a video: never relabelled as playable audio.
    const video = await download(user, await upload(user, "clip.mp4", "video/mp4", mp4Audio));
    expect(video.headers.get("content-type")).toBe("application/octet-stream");
    expect(video.headers.get("content-disposition")).toMatch(/^attachment/);

    // Audio declared, but the bytes are not really a recognised container: still just a download.
    const fakeAudio = await download(user, await upload(user, "fake.webm", "audio/webm", Buffer.from("not actually audio")));
    expect(fakeAudio.headers.get("content-type")).toBe("application/octet-stream");
    expect(fakeAudio.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("neutralises hostile file names in the download header", async () => {
    const user = await (await createUser("member")).signIn();
    const id = await upload(user, 'a"b\\c/../d\r\nSet-Cookie: x=1.txt', "text/plain", Buffer.from("hi"));
    const reply = await download(user, id);
    const header = reply.headers.get("content-disposition") ?? "";
    expect(header).not.toMatch(/[\r\n]/);
    expect(header).not.toMatch(/"/);
    expect(reply.headers.get("set-cookie")).toBeNull();
  });

  it("is private: someone else cannot read it or overwrite it", async () => {
    const mine = await (await createUser("member")).signIn();
    const theirs = await (await createUser("member")).signIn();
    const id = await upload(mine, "secret.txt", "text/plain", Buffer.from("secret"));
    expect((await download(theirs, id)).status).toBe(403);
    const hijack = await request("PUT", `/api/v1/files/${id}/content`, { raw: new Uint8Array(Buffer.from("changed")), cookie: theirs.cookie, ip: theirs.ip });
    expect(hijack.status).toBe(403);
    expect((await download(mine, id)).status).toBe(200);
  });

  it("is not readable without signing in", async () => {
    const user = await (await createUser("member")).signIn();
    const id = await upload(user, "a.txt", "text/plain", Buffer.from("x"));
    expect((await request("GET", `/api/v1/files/${id}/content`)).status).toBe(401);
  });

  it("refuses more bytes than were reserved — counted as they arrive", async () => {
    const user = await (await createUser("member")).signIn();
    const ticket = await user.post("/files/upload-ticket", { fileName: "small.bin", mimeType: "application/octet-stream", sizeBytes: 10 });
    const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(5000), cookie: user.cookie, ip: user.ip });
    expect(put.status).toBe(413);
  });

  it("takes a file above the old 50 MB cap, once the workspace allows it", async () => {
    const boss = await (await createUser("admin")).signIn();
    const before = (await boss.get("/admin/settings")).data.maxUploadMb as number;
    try {
      expect((await boss.patch("/admin/settings", { maxUploadMb: 100 })).status).toBeLessThan(300);
      const size = 60 * 1024 * 1024;
      const ticket = await boss.post("/files/upload-ticket", { fileName: "big.bin", mimeType: "application/octet-stream", sizeBytes: size });
      expect(ticket.status).toBeLessThan(300);
      const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(size), cookie: boss.cookie, ip: boss.ip });
      expect(put.status).toBeLessThan(300);
    } finally {
      await boss.patch("/admin/settings", { maxUploadMb: before ?? 50 });
    }
  });

  it("refuses an absurd reservation", async () => {
    const user = await (await createUser("member")).signIn();
    expect((await user.post("/files/upload-ticket", { fileName: "huge.bin", sizeBytes: 110 * 1024 * 1024 })).status).toBe(400);
    expect((await user.post("/files/upload-ticket", { fileName: "", sizeBytes: 1 })).status).toBe(400);
    expect((await user.post("/files/upload-ticket", { fileName: "neg.bin", sizeBytes: -1 })).status).toBe(400);
  });
});

describe("profile photos", () => {
  it("accept a real image and serve it with nosniff", async () => {
    const user = await (await createUser("member")).signIn();
    const put = await request("PUT", "/api/v1/users/me/avatar", { raw: new Uint8Array(PNG), cookie: user.cookie, ip: user.ip, headers: { "content-type": "image/png" } });
    expect(put.status).toBe(200);
    const shown = await user.get(put.data.avatarUrl.replace("/api/v1", ""));
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/png");
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it.each([
    ["HTML", "<html><script>alert(1)</script></html>"],
    ["SVG", '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
    ["nothing", ""],
    ["text", "just words"],
  ])("refuse %s that claims to be an image", async (_label, body) => {
    const user = await (await createUser("member")).signIn();
    const put = await request("PUT", "/api/v1/users/me/avatar", { raw: new Uint8Array(Buffer.from(body)), cookie: user.cookie, ip: user.ip, headers: { "content-type": "image/png" } });
    expect([400, 415]).toContain(put.status);
  });

  it("are scanned for malware like any other upload: infected is refused, a scanner that cannot answer means try again", async () => {
    const person = await createUser("member");
    const user = await person.signIn();
    const put = (extra: string) => request("PUT", "/api/v1/users/me/avatar", { raw: new Uint8Array(Buffer.concat([PNG, Buffer.from(extra)])), cookie: user.cookie, ip: user.ip, headers: { "content-type": "image/png" } });
    const infected = await put(EICAR);
    expect(infected.status).toBe(422);
    expect(infected.data.code).toBe("malware_detected");
    const broken = await put(SCANNER_ERROR_MARKER);
    expect(broken.status).toBe(503);
    expect(broken.data.code).toBe("scan_unavailable");
    expect((await user.get(`/users/${person.id}/avatar`)).status).toBe(404); // neither was stored
    const audit = await db().query(`SELECT target FROM audit_log WHERE action = 'upload.malware_blocked' AND actor_id = $1`, [person.id]);
    expect(audit.rows[0].target).toContain("profile photo");
    expect((await put("")).status).toBe(200); // a clean one still works
  });

  it("refuse a photo over 2 MB", async () => {
    const user = await (await createUser("member")).signIn();
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024 + 10)]);
    const put = await request("PUT", "/api/v1/users/me/avatar", { raw: new Uint8Array(big), cookie: user.cookie, ip: user.ip, headers: { "content-type": "image/png" } });
    expect(put.status).toBe(413);
  });
});

describe("workspace logo", () => {
  it("is scanned for malware too, and a clean one is accepted", async () => {
    const boss = await owner();
    const put = (extra: string) => request("PUT", "/api/v1/admin/workspace/logo", { raw: new Uint8Array(Buffer.concat([PNG, Buffer.from(extra)])), cookie: boss.cookie, ip: boss.ip, headers: { "content-type": "image/png" } });
    try {
      const infected = await put(EICAR);
      expect(infected.status).toBe(422);
      expect(infected.data.code).toBe("malware_detected");
      expect((await put(SCANNER_ERROR_MARKER)).status).toBe(503);
      expect((await put("")).status).toBe(200);
    } finally {
      await boss.delete("/admin/workspace/logo");
    }
  });
});

describe("where stored files are kept", () => {
  it("is in a folder for the day (YYYYMMDD, UTC), for files, profile photos and the logo", async () => {
    const today = new Date();
    const two = (n: number) => String(n).padStart(2, "0");
    const day = `${today.getUTCFullYear()}${two(today.getUTCMonth() + 1)}${two(today.getUTCDate())}`;
    const keyOf = async (sql: string, args: unknown[]) => (await db().query(sql, args)).rows[0]?.key as string;

    const user = await createUser("member");
    const client = await user.signIn();
    const id = await upload(client, "../../report final.png", "image/png", PNG);
    const fileKey = await keyOf(`SELECT storage_key AS key FROM attachments WHERE id = $1`, [id]);
    // Not yet attached to a message, so no channel is known yet: the placeholder path, grouped by
    // the uploader and the file's own id (see tests/integration/attachment-storage-path.test.ts for
    // where it moves to once it is actually sent).
    const prefix = `files/${day}/teams/none/channels/pending/users/${user.id}/${id}/`;
    expect(fileKey.startsWith(prefix)).toBe(true);
    // The hostile name cannot add a path level or climb out: "/" and " " become "_", everything else
    // (including the dots) is kept, so what is left is one plain segment, not a path.
    expect(fileKey.slice(prefix.length)).toBe(".._.._report_final.png");

    const put = await request("PUT", "/api/v1/users/me/avatar", { raw: new Uint8Array(PNG), cookie: client.cookie, ip: client.ip, headers: { "content-type": "image/png" } });
    expect(put.status).toBe(200);
    expect(await keyOf(`SELECT avatar_key AS key FROM users WHERE id = $1`, [user.id])).toMatch(new RegExp(`^avatars/${day}/${user.id}/`));

    const boss = await owner();
    const logo = await request("PUT", "/api/v1/admin/workspace/logo", { raw: new Uint8Array(PNG), cookie: boss.cookie, ip: boss.ip, headers: { "content-type": "image/png" } });
    expect(logo.status).toBe(200);
    expect(await keyOf(`SELECT logo_key AS key FROM workspaces LIMIT 1`, [])).toMatch(new RegExp(`^workspace-logos/${day}/`));
  });
});
