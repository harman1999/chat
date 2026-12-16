import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hashSecret } from "@server/lib/secrets";
import { createUser, db, owner, request, unique, type Client } from "./helpers";

/** Regression tests for the issues an independent review of the code found. */

const root = resolve(process.cwd(), process.env.STORAGE_DIR ?? "./.tmp-test-storage");
async function privateChannel(maker: Client, memberIds: string[]) {
  const made = await maker.post("/channels", { name: unique("sec"), kind: "private", memberIds });
  expect(made.status).toBe(201);
  return made.data.id as string;
}

describe("role permissions cannot be used to escalate", () => {
  it("refuses an administrator granting their own role a permission they do not hold, one at a time", async () => {
    const boss = await owner();
    const admin = await (await createUser("admin")).signIn();
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const adminRole = roles.find((r) => r.kind === "admin")!.id;
    const held = (await db().query(`SELECT permission_id FROM role_permissions WHERE role_id = $1`, [adminRole])).rows.map((r) => r.permission_id as string);
    expect(held).toContain("p_user_manage_roles"); // otherwise this would be refused for another reason
    const all = (await db().query(`SELECT id FROM permissions`)).rows.map((r) => r.id as string);
    const missing = all.find((p) => !held.includes(p));
    if (!missing) return; // the administrator already holds everything
    const grant = await admin.put(`/admin/roles/${adminRole}/permissions/${missing}`);
    expect(grant.status).toBe(403);
    expect(grant.data.code).toBe("above_your_level");
    const had = await db().query(`SELECT 1 FROM role_permissions WHERE role_id = $1 AND permission_id = $2`, [adminRole, missing]);
    expect(had.rowCount).toBe(0);
    const revoke = await admin.delete(`/admin/roles/${adminRole}/permissions/p_user_manage_roles`);
    expect(revoke.status).toBe(403);
  });
});

describe("mentions stay inside the channel", () => {
  it("do not notify someone who is not a member of the channel", async () => {
    const author = await createUser("member");
    const insider = await createUser("member");
    const outsider = await createUser("member");
    const a = await author.signIn();
    const channelId = await privateChannel(a, [insider.id]);
    const out = await (await outsider.signIn()).get("/auth/me");
    const inn = await (await insider.signIn()).get("/auth/me");
    const sent = await a.post(`/channels/${channelId}/messages`, { body: `@${out.data.username} and @${inn.data.username} the private numbers are 12345` });
    expect(sent.status).toBe(201);
    const rows = (await db().query(`SELECT user_id FROM message_mentions WHERE message_id = $1`, [sent.data.id])).rows.map((r) => r.user_id);
    expect(rows).toEqual([inn.data.id]);
    const outsiderBell = await (await outsider.signIn()).get("/notifications");
    expect(JSON.stringify(outsiderBell.data)).not.toContain("12345");
  });
});

describe("files and messages", () => {
  it("deleting a message deletes its files (they are no longer downloadable)", async () => {
    const user = await createUser("member");
    const c = await user.signIn();
    const channelId = await privateChannel(c, []);
    const ticket = await c.post("/files/upload-ticket", { fileName: "secret.txt", mimeType: "text/plain", sizeBytes: 6 });
    const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from("secret")), cookie: c.cookie, ip: c.ip });
    expect(put.status).toBe(204);
    const key = (await db().query(`SELECT storage_key FROM attachments WHERE id = $1`, [ticket.data.attachmentId])).rows[0].storage_key as string;
    const sent = await c.post(`/channels/${channelId}/messages`, { body: "here", attachmentIds: [ticket.data.attachmentId] });
    expect((await c.get(`/files/${ticket.data.attachmentId}/content`)).status).toBe(200);
    expect((await c.delete(`/messages/${sent.data.id}`)).status).toBe(204);
    expect((await c.get(`/files/${ticket.data.attachmentId}/content`)).status).toBe(404);
    expect(existsSync(join(root, key))).toBe(false);
  });

  it("an upload cannot be replaced by a second PUT", async () => {
    const user = await createUser("member");
    const c = await user.signIn();
    const ticket = await c.post("/files/upload-ticket", { fileName: "once.txt", mimeType: "text/plain", sizeBytes: 5 });
    const first = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from("first")), cookie: c.cookie, ip: c.ip });
    expect(first.status).toBe(204);
    const second = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from("other")), cookie: c.cookie, ip: c.ip });
    expect(second.status).toBe(409);
    expect(String((await c.get(`/files/${ticket.data.attachmentId}/content`)).data)).toBe("first");
  });

  it("a person can only hold so many unsent uploads", async () => {
    const user = await createUser("member");
    const c = await user.signIn();
    for (let i = 0; i < 40; i++) {
      await db().query(`INSERT INTO attachments (id, uploaded_by, name, kind, mime_type, size_bytes, storage_key) VALUES ($1,$2,'x','document','text/plain',1,$3)`, [`att_pending_${unique("p")}`, user.id, `zz/pending-${i}`]);
    }
    const refused = await c.post("/files/upload-ticket", { fileName: "one-more.txt", mimeType: "text/plain", sizeBytes: 1 });
    expect(refused.status).toBe(429);
    expect(refused.data.code).toBe("too_many_pending_uploads");
  });

  it("unsent uploads older than a day are swept away, newer ones and sent ones stay", async () => {
    const user = await createUser("member");
    const c = await user.signIn();
    const make = async (name: string, bytes: string) => {
      const t = await c.post("/files/upload-ticket", { fileName: name, mimeType: "text/plain", sizeBytes: bytes.length });
      await request("PUT", t.data.uploadUrl, { raw: new Uint8Array(Buffer.from(bytes)), cookie: c.cookie, ip: c.ip });
      const key = (await db().query(`SELECT storage_key FROM attachments WHERE id = $1`, [t.data.attachmentId])).rows[0].storage_key as string;
      return { id: t.data.attachmentId as string, key };
    };
    const old = await make("old.txt", "old");
    const fresh = await make("fresh.txt", "fresh");
    await db().query(`UPDATE attachments SET uploaded_at = now() - interval '2 days' WHERE id = $1`, [old.id]);
    const run = spawnSync("npx", ["tsx", "-e", "import('./server/jobs/retention.ts').then((m) => m.sweepOrphanUploads(24)).then((n) => { console.log('swept=' + n); process.exit(0); })"], { env: process.env, encoding: "utf8", timeout: 120_000 });
    expect(run.stdout).toMatch(/swept=\d+/);
    expect((await db().query(`SELECT 1 FROM attachments WHERE id = $1`, [old.id])).rowCount).toBe(0);
    expect(existsSync(join(root, old.key))).toBe(false);
    expect((await db().query(`SELECT 1 FROM attachments WHERE id = $1`, [fresh.id])).rowCount).toBe(1);
    expect(existsSync(join(root, fresh.key))).toBe(true);
  });
});

describe("writes are checked against the channel as it is now", () => {
  it("an archived channel accepts no new messages", async () => {
    const boss = await owner();
    const made = await boss.post("/channels", { name: unique("arch"), kind: "public" });
    const channelId = made.data.id as string;
    expect((await boss.post(`/channels/${channelId}/messages`, { body: "before" })).status).toBe(201);
    expect((await boss.put(`/channels/${channelId}/archive`, { isArchived: true })).status).toBe(204);
    const refused = await boss.post(`/channels/${channelId}/messages`, { body: "after" });
    expect(refused.status).toBe(403);
    expect(refused.data.code).toBe("channel_archived");
  });

  it("someone removed from a channel can no longer edit or delete what they wrote there", async () => {
    const user = await createUser("member");
    const c = await user.signIn();
    const channelId = await privateChannel(c, []);
    const sent = await c.post(`/channels/${channelId}/messages`, { body: "mine" });
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channelId, user.id]);
    expect((await c.patch(`/messages/${sent.data.id}`, { body: "changed" })).status).toBe(404);
    expect((await c.delete(`/messages/${sent.data.id}`)).status).toBe(404);
  });

  it("opening a conversation from both sides at once gives one conversation", async () => {
    const a = await createUser("member");
    const b = await createUser("member");
    const [ca, cb] = [await a.signIn(), await b.signIn()];
    const replies = await Promise.all([ca.post("/dms", { userId: b.id }), cb.post("/dms", { userId: a.id }), ca.post("/dms", { userId: b.id }), cb.post("/dms", { userId: a.id })]);
    const ids = new Set(replies.map((r) => r.data.id));
    expect(replies.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(ids.size).toBe(1);
  });
});

describe("a deactivated bot's webhook stops working", () => {
  it("accepts posts while the bot is active, refuses them after it is deactivated", async () => {
    const boss = await owner();
    const channel = await boss.post("/channels", { name: unique("hook"), kind: "public" });
    const bot = await boss.post("/admin/integrations/bots", { displayName: "Hook bot", username: unique("hookbot") });
    expect(bot.status).toBe(201);
    const hook = await boss.post("/admin/integrations/incoming-webhooks", { name: "t", channelId: channel.data.id, botUserId: bot.data.bot.id });
    expect(hook.status).toBe(201);
    const url = new URL(hook.data.url ?? hook.data.webhookUrl ?? hook.data.postUrl);
    const post = () => request("POST", url.pathname, { body: { text: "hello from outside" }, ip: "10.9.9.9" });
    expect((await post()).status).toBe(201);
    expect((await boss.put(`/admin/integrations/bots/${bot.data.bot.id}`, { isActive: false })).status).toBe(204);
    expect((await post()).status).toBe(404);
  });
});

describe("OAuth tokens are held to their scopes", () => {
  afterAll(async () => {
    await db().query(`DELETE FROM oauth_apps WHERE name LIKE 'scope-test-%'`);
  });
  async function tokenWith(scopes: string[]) {
    const user = await createUser("member");
    const c = await user.signIn();
    const workspaceId = (await db().query(`SELECT workspace_id FROM users WHERE id = $1`, [user.id])).rows[0].workspace_id as string;
    const appId = `app_${randomBytes(6).toString("hex")}`;
    await db().query(
      `INSERT INTO oauth_apps (id, workspace_id, name, client_id, client_secret_hash, client_secret_prefix, redirect_uris, scopes, created_by) VALUES ($1,$2,$3,$4,'x','x','{}',$5,$6)`,
      [appId, workspaceId, `scope-test-${appId}`, `cid_${appId}`, scopes, user.id],
    );
    const token = `hlx_oat_${randomBytes(24).toString("base64url")}`;
    await db().query(`INSERT INTO oauth_access_tokens (id, app_id, user_id, token_hash, scopes, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '1 hour')`, [`tok_${appId}`, appId, user.id, hashSecret(token), scopes]);
    const channelId = await privateChannel(c, []);
    return { token, channelId };
  }
  const withBearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

  it("a read-only token can read but not post", async () => {
    const { token, channelId } = await tokenWith(["messages:read"]);
    expect((await request("GET", `/api/v1/channels/${channelId}/messages`, withBearer(token))).status).toBe(200);
    const post = await request("POST", `/api/v1/channels/${channelId}/messages`, { ...withBearer(token), body: { body: "as you" } });
    expect(post.status).toBe(403);
    expect(post.data.code).toBe("insufficient_scope");
  });

  it("a read-only token cannot write by padding the header (two spaces, a tab) either", async () => {
    const { token, channelId } = await tokenWith(["messages:read"]);
    for (const padded of [`Bearer  ${token}`, `Bearer \t${token}`, `Bearer ${token} `]) {
      const post = await request("POST", `/api/v1/channels/${channelId}/messages`, { headers: { authorization: padded }, body: { body: "as you" } });
      expect(post.status, JSON.stringify(padded.slice(0, 12))).not.toBe(201);
      expect([401, 403]).toContain(post.status);
    }
  });

  it("a token with a write scope can post", async () => {
    const { token, channelId } = await tokenWith(["messages:write"]);
    const post = await request("POST", `/api/v1/channels/${channelId}/messages`, { ...withBearer(token), body: { body: "allowed" } });
    expect(post.status).toBe(201);
  });
});

describe("the metrics endpoint for a scraper", () => {
  const path = "/api/v1/admin/metrics/prometheus";
  it("accepts the METRICS_TOKEN secret, and nothing else", async () => {
    const good = await request("GET", path, { headers: { authorization: `Bearer ${process.env.METRICS_TOKEN}` } });
    expect(good.status).toBe(200);
    expect(String(good.data)).toContain("helix_process_uptime_seconds");
    expect((await request("GET", path, { headers: { authorization: "Bearer wrong-wrong-wrong-wrong-wrong-wrong-0001" } })).status).toBe(401);
    expect((await request("GET", path)).status).toBe(401);
    const member = await (await createUser("member")).signIn();
    expect((await member.get("/admin/metrics/prometheus")).status).toBe(403);
  });
});
