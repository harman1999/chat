import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createUser, db, owner, request, unique, type Client } from "./helpers";

/** Legal holds: what a hold covers cannot be destroyed by retention, an edit, or a delete. */

const root = resolve(process.cwd(), process.env.STORAGE_DIR ?? "./.tmp-test-storage");
const ANCIENT = "now() - interval '10 years'";

async function channelFor(client: Client, memberIds: string[] = []) {
  const made = await client.post("/channels", { name: unique("hold"), kind: "private", memberIds });
  expect(made.status).toBe(201);
  return made.data.id as string;
}
async function send(client: Client, channelId: string, body: string, attachmentIds?: string[]) {
  const sent = await client.post(`/channels/${channelId}/messages`, { body, attachmentIds });
  expect(sent.status).toBe(201);
  return sent.data.id as string;
}
const age = (id: string) => db().query(`UPDATE messages SET created_at = ${ANCIENT} WHERE id = $1`, [id]);
const exists = async (id: string) => ((await db().query(`SELECT 1 FROM messages WHERE id = $1`, [id])).rowCount ?? 0) > 0;
const place = (boss: Client, body: Record<string, unknown>) => boss.post("/admin/legal-holds", { name: unique("case"), ...body });
// Everything older than five years: only the messages this file backdated.
function runRetention(): void {
  const code = "import('./server/jobs/retention.ts').then((m) => m.purgeMessages(process.env.WS, new Date(Date.now() - 5 * 365 * 86400000))).then(() => process.exit(0))";
  const run = spawnSync("npx", ["tsx", "-e", code], { env: process.env, encoding: "utf8", timeout: 120_000 });
  expect(run.status).toBe(0);
}
async function purge(channelId: string) {
  const ws = (await db().query(`SELECT workspace_id FROM channels WHERE id = $1`, [channelId])).rows[0].workspace_id as string;
  process.env.WS = ws;
  runRetention();
}

describe("a hold on a channel", () => {
  it("keeps old messages through retention, and they go once it is released", async () => {
    const boss = await owner();
    const user = await (await createUser("member")).signIn();
    const held = await channelFor(user);
    const free = await channelFor(user);
    const kept = await send(user, held, "keep me");
    const gone = await send(user, free, "delete me");
    await age(kept); await age(gone);
    const hold = await place(boss, { scope: "channels", channelIds: [held] });
    expect(hold.status).toBe(201);

    await purge(held);
    expect(await exists(kept)).toBe(true);
    expect(await exists(gone)).toBe(false);

    expect((await boss.delete(`/admin/legal-holds/${hold.data.id}`)).status).toBe(204);
    await purge(held);
    expect(await exists(kept)).toBe(false);
  });

  it("keeps the words and the file when the author deletes the message, and refuses to delete the file", async () => {
    const boss = await owner();
    const user = await (await createUser("member")).signIn();
    const channelId = await channelFor(user);
    const ticket = await user.post("/files/upload-ticket", { fileName: "evidence.txt", mimeType: "text/plain", sizeBytes: 3 });
    expect((await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from("abc")), cookie: user.cookie, ip: user.ip })).status).toBe(204);
    const id = await send(user, channelId, "original words", [ticket.data.attachmentId]);
    // Read after sending: attaching it to a message moves the file from its placeholder path (no
    // channel known yet) to its real one, which is what should still be there after the hold.
    const key = (await db().query(`SELECT storage_key FROM attachments WHERE id = $1`, [ticket.data.attachmentId])).rows[0].storage_key as string;
    const hold = await place(boss, { scope: "channels", channelIds: [channelId] });

    expect((await user.delete(`/files/${ticket.data.attachmentId}`)).status).toBe(409);
    expect((await user.patch(`/messages/${id}`, { body: "innocent words" })).status).toBe(204);
    expect((await user.delete(`/messages/${id}`)).status).toBe(204);

    // Gone for everyone who reads…
    const list = await user.get(`/channels/${channelId}/messages`);
    expect(JSON.stringify(list.data)).not.toContain("original words");
    expect(JSON.stringify(list.data)).not.toContain("innocent words");
    // …but kept for the hold.
    const row = (await db().query(`SELECT body, deleted_at FROM messages WHERE id = $1`, [id])).rows[0];
    expect(row.deleted_at).not.toBeNull();
    expect(row.body).toBe("innocent words");
    const versions = (await db().query(`SELECT body, reason FROM held_message_versions WHERE message_id = $1 ORDER BY saved_at`, [id])).rows;
    expect(versions.map((v) => `${v.reason}:${v.body}`)).toEqual(["edited:original words", "deleted:innocent words"]);
    expect((await db().query(`SELECT 1 FROM attachments WHERE id = $1`, [ticket.data.attachmentId])).rowCount).toBe(1);
    expect(existsSync(join(root, key))).toBe(true);
    await boss.delete(`/admin/legal-holds/${hold.data.id}`);
  });

  it("does not serve the file of a deleted message to the channel's other members (kept for the hold only)", async () => {
    const boss = await owner();
    const user = await (await createUser("member")).signIn();
    const colleagueAccount = await createUser("member");
    const colleague = await colleagueAccount.signIn();
    const channelId = await channelFor(user, [colleagueAccount.id]);
    const ticket = await user.post("/files/upload-ticket", { fileName: "gone.txt", mimeType: "text/plain", sizeBytes: 3 });
    expect((await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from("abc")), cookie: user.cookie, ip: user.ip })).status).toBe(204);
    const fileId = ticket.data.attachmentId as string;
    const id = await send(user, channelId, "with a file", [fileId]);
    const hold = await place(boss, { scope: "channels", channelIds: [channelId] });

    expect((await colleague.get(`/files/${fileId}/content`)).status).toBe(200);
    expect(JSON.stringify((await colleague.get(`/channels/${channelId}/files`)).data)).toContain(fileId);
    expect((await user.delete(`/messages/${id}`)).status).toBe(204);

    expect((await colleague.get(`/files/${fileId}/content`)).status).toBe(404);
    expect(JSON.stringify((await colleague.get(`/channels/${channelId}/files`)).data)).not.toContain(fileId);
    expect(JSON.stringify((await colleague.get(`/search?q=gone&type=file`)).data)).not.toContain(fileId);
    // still there for the hold
    expect((await db().query(`SELECT 1 FROM attachments WHERE id = $1`, [fileId])).rowCount).toBe(1);
    await boss.delete(`/admin/legal-holds/${hold.data.id}`);
  });

  it("does not change what happens outside the hold", async () => {
    const user = await (await createUser("member")).signIn();
    const channelId = await channelFor(user);
    const id = await send(user, channelId, "ordinary");
    expect((await user.patch(`/messages/${id}`, { body: "ordinary 2" })).status).toBe(204);
    expect((await user.delete(`/messages/${id}`)).status).toBe(204);
    expect((await db().query(`SELECT body FROM messages WHERE id = $1`, [id])).rows[0].body).toBe("");
    expect((await db().query(`SELECT 1 FROM held_message_versions WHERE message_id = $1`, [id])).rowCount).toBe(0);
  });
});

describe("other scopes", () => {
  it("a hold on a person covers their messages in any channel, and nobody else's", async () => {
    const boss = await owner();
    const a = await createUser("member");
    const b = await createUser("member");
    const ca = await a.signIn(); const cb = await b.signIn();
    const channelId = await channelFor(ca, [b.id]);
    const mine = await send(ca, channelId, "from a");
    const theirs = await send(cb, channelId, "from b");
    await age(mine); await age(theirs);
    const hold = await place(boss, { scope: "users", userIds: [a.id] });
    await purge(channelId);
    expect(await exists(mine)).toBe(true);
    expect(await exists(theirs)).toBe(false);
    await boss.delete(`/admin/legal-holds/${hold.data.id}`);
  });

  it("a held reply keeps its thread's first message, which would otherwise take it along", async () => {
    const boss = await owner();
    const a = await createUser("member");
    const b = await createUser("member");
    const ca = await a.signIn(); const cb = await b.signIn();
    const channelId = await channelFor(ca, [b.id]);
    const root = await send(ca, channelId, "root");
    const reply = (await cb.post(`/channels/${channelId}/messages`, { body: "reply", threadRootId: root })).data.id as string;
    await age(root); await age(reply);
    const hold = await place(boss, { scope: "users", userIds: [b.id] });
    await purge(channelId);
    expect(await exists(reply)).toBe(true);
    expect(await exists(root)).toBe(true);
    await boss.delete(`/admin/legal-holds/${hold.data.id}`);
  });
});

describe("managing holds", () => {
  it("needs the settings permission, validates scope, and is audited", async () => {
    const boss = await owner();
    const member = await (await createUser("member")).signIn();
    expect((await member.get("/admin/legal-holds")).status).toBe(403);
    expect((await place(member, { scope: "workspace" })).status).toBe(403);
    expect((await place(boss, { scope: "channels", channelIds: [] })).status).toBe(400);
    expect((await place(boss, { scope: "users", userIds: [] })).status).toBe(400);
    expect((await place(boss, { scope: "everything" })).status).toBe(400);

    const made = await place(boss, { scope: "workspace", reason: "case 42" });
    expect(made.status).toBe(201);
    const listed = (await boss.get("/admin/legal-holds")).data.holds as { id: string; releasedAt: string | null; reason: string }[];
    expect(listed.find((h) => h.id === made.data.id)).toMatchObject({ releasedAt: null, reason: "case 42" });
    expect((await member.delete(`/admin/legal-holds/${made.data.id}`)).status).toBe(403);
    expect((await boss.delete(`/admin/legal-holds/${made.data.id}`)).status).toBe(204);
    expect((await boss.delete(`/admin/legal-holds/${made.data.id}`)).status).toBe(404);
    const audits = (await db().query(`SELECT action FROM audit_log WHERE action LIKE 'legal_hold.%' ORDER BY created_at DESC LIMIT 20`)).rows.map((r) => r.action);
    expect(audits).toEqual(expect.arrayContaining(["legal_hold.placed", "legal_hold.released"]));
  });

  it("ignores channels from another workspace", async () => {
    const boss = await owner();
    const made = await place(boss, { scope: "channels", channelIds: ["c_not_here"] });
    expect(made.status).toBe(201);
    const hold = ((await boss.get("/admin/legal-holds")).data.holds as { id: string; channelIds: string[] }[]).find((h) => h.id === made.data.id);
    expect(hold?.channelIds).toEqual([]);
    await boss.delete(`/admin/legal-holds/${made.data.id}`);
  });
});
