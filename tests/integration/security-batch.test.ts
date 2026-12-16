import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, newIp, owner, request, signIn, unique, OWNER, type Client } from "./helpers";

/** The fourth security pass: everything that used to be "known and accepted" in docs/security-scan.md, now fixed. */

const TAG = unique("zzsb");
const roleIds: string[] = [];
const userIds: string[] = [];
const channels: string[] = [];

/** A person whose role holds exactly these permissions. */
async function userWithPermissions(boss: Client, permissions: string[]) {
  const role = await boss.post("/admin/roles", { name: unique("sb-role"), description: "" });
  expect(role.status, JSON.stringify(role.data)).toBeLessThan(300);
  roleIds.push(role.data.id);
  for (const permission of permissions) expect((await boss.put(`/admin/roles/${role.data.id}/permissions/${permission}`)).status).toBeLessThan(300);
  const email = `${unique("sb")}@test.helix.invalid`;
  const password = `quiet-harbour-${randomBytes(6).toString("hex")}`;
  const made = await boss.post("/admin/users", { email, fullName: `Role ${randomBytes(4).toString("hex")}`, password, roleId: role.data.id });
  expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
  userIds.push(made.data.id);
  return { id: made.data.id as string, email, client: await signIn(email, password), roleId: role.data.id as string };
}

describe("fourth security pass", () => {
  let boss: Client;
  beforeAll(async () => { boss = await owner(); });
  afterAll(async () => {
    await db().query(`DELETE FROM dlp_rules WHERE name LIKE $1`, [`${TAG}%`]);
    if (channels.length) await db().query(`DELETE FROM channels WHERE id = ANY($1)`, [channels]);
    if (userIds.length) await db().query(`DELETE FROM users WHERE id = ANY($1)`, [userIds]);
    if (roleIds.length) await db().query(`DELETE FROM roles WHERE id = ANY($1)`, [roleIds]);
  });
  const newChannel = async (name = "sb", kind = "private") => {
    const made = await boss.post("/channels", { name: unique(name), kind });
    expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
    channels.push(made.data.id);
    return made.data.id as string;
  };

  it("legal holds, the compliance export and the retention settings are the Owner's, not any administrator's", async () => {
    const admin = await (await createUser("admin")).signIn();
    const channel = await newChannel("hold");
    expect((await admin.post("/admin/legal-holds", { name: unique("case"), scope: "channels", channelIds: [channel] })).status).toBe(403);
    const hold = await boss.post("/admin/legal-holds", { name: unique("case"), scope: "channels", channelIds: [channel] });
    expect(hold.status, JSON.stringify(hold.data)).toBe(201);
    expect((await admin.delete(`/admin/legal-holds/${hold.data.id}`)).status).toBe(403);
    expect((await boss.delete(`/admin/legal-holds/${hold.data.id}`)).status).toBe(204);
    expect((await admin.get("/admin/compliance-export")).status).toBe(403);
    expect((await admin.patch("/admin/settings", { messageRetentionDays: 30 })).status).toBe(403);
    expect((await admin.patch("/admin/settings", { fileRetentionDays: 30 })).status).toBe(403);
  });

  it("the data policy covers board cards, their comments and playbooks", async () => {
    const made = await boss.post("/admin/dlp", { name: `${TAG}-card`, action: "block", builtin: "credit_card" });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const channel = await newChannel("board");
    const column = (await boss.get(`/channels/${channel}/board`)).data.columns[0].id as string;
    const card = "4111 1111 1111 1111";
    const refused = await boss.post(`/channels/${channel}/board/cards`, { columnId: column, title: `pay ${card}` });
    expect(refused.status, JSON.stringify(refused.data)).toBe(422);
    expect(refused.data.code).toBe("dlp_blocked");
    expect((await boss.post(`/channels/${channel}/board/cards`, { columnId: column, title: "ok", description: card })).status).toBe(422);
    const fine = await boss.post(`/channels/${channel}/board/cards`, { columnId: column, title: "fine" });
    expect(fine.status).toBe(201);
    expect((await boss.patch(`/channels/${channel}/board/cards/${fine.data.id}`, { description: card })).status).toBe(422);
    expect((await boss.post(`/channels/${channel}/board/cards/${fine.data.id}/comments`, { body: `see ${card}` })).status).toBe(422);
    expect((await boss.post(`/channels/${channel}/board/cards/${fine.data.id}/comments`, { body: "fine" })).status).toBe(201);
    const playbook = await boss.post("/playbooks", { name: unique("pb"), steps: [`charge ${card}`] });
    expect(playbook.status, JSON.stringify(playbook.data)).toBe(422);
    await boss.delete(`/admin/dlp/${made.data.id}`);
  });

  it("adding people to a channel is the permission to manage its members", async () => {
    const channel = await newChannel("members");
    const target = await createUser("member");
    const limited = await userWithPermissions(boss, ["p_msg_send"]);
    expect((await boss.post(`/channels/${channel}/members`, { userIds: [limited.id] })).status).toBeLessThan(300);
    const refused = await limited.client.post(`/channels/${channel}/members`, { userIds: [target.id] });
    expect(refused.status, JSON.stringify(refused.data)).toBe(403);
    expect((await boss.put(`/admin/roles/${limited.roleId}/permissions/p_ch_manage_members`)).status).toBeLessThan(300);
    expect((await limited.client.post(`/channels/${channel}/members`, { userIds: [target.id] })).status).toBeLessThan(300);
  });

  it("changing the email ends every other session", async () => {
    const user = await createUser("member");
    const first = await user.signIn();
    const second = await user.signIn();
    expect((await second.get("/auth/me")).status).toBe(200);
    const next = `${unique("changed")}@test.helix.invalid`.toLowerCase();
    expect((await first.put("/users/me/email", { email: next, password: user.password })).status).toBe(200);
    expect((await second.get("/auth/me")).status).toBe(401);
    expect((await first.get("/auth/me")).status).toBe(200);
  });

  it("nobody takes a name someone here already goes by, or hides one in invisible characters", async () => {
    const [a, b] = [await createUser("member"), await createUser("member")];
    const client = await b.signIn();
    expect((await client.patch("/users/me", { displayName: a.name.toUpperCase() })).status).toBe(409);
    expect((await client.patch("/users/me", { displayName: `  ${a.name.replace(" ", "   ")}` })).status).toBe(409);
    expect((await client.patch("/users/me", { displayName: "Dana​Admin" })).status).toBe(400);
    expect((await client.patch("/users/me", { displayName: "Dana‮Admin" })).status).toBe(400);
    expect((await client.patch("/users/me", { displayName: `${b.name} Jr` })).status).toBe(204);
    expect((await client.patch("/users/me", { displayName: `${b.name} Jr` })).status).toBe(204); // keeping your own name is fine
  });

  it("the maximum upload size of the workspace is enforced", async () => {
    const before = (await boss.get("/admin/settings")).data.maxUploadMb as number;
    try {
      expect((await boss.patch("/admin/settings", { maxUploadMb: 1 })).status).toBeLessThan(300);
      const big = await boss.post("/files/upload-ticket", { fileName: "big.bin", mimeType: "application/octet-stream", sizeBytes: 2 * 1024 * 1024 });
      expect(big.status, JSON.stringify(big.data)).toBe(413);
      const small = await boss.post("/files/upload-ticket", { fileName: "small.txt", mimeType: "text/plain", sizeBytes: 100 });
      expect(small.status).toBe(200);
      await db().query(`DELETE FROM attachments WHERE id = $1`, [small.data.attachmentId]); // a reservation with no bytes is not left for other tests to count
      expect((await boss.patch("/admin/settings", { maxUploadMb: 5000 })).status).toBe(400); // more than the server reads
    } finally {
      await boss.patch("/admin/settings", { maxUploadMb: before ?? 50 });
    }
  });

  it("when anyone-can-invite is off, only administrators make invitations", async () => {
    const before = (await boss.get("/admin/settings")).data.allowPublicInvites as boolean;
    const inviter = await userWithPermissions(boss, ["p_msg_send", "p_user_invite"]);
    try {
      expect((await boss.patch("/admin/settings", { allowPublicInvites: false })).status).toBeLessThan(300);
      expect((await inviter.client.post("/invites", { maxUses: 1, emails: [] })).status).toBe(403);
      expect((await boss.post("/invites", { maxUses: 1, emails: [] })).status).toBe(201);
      expect((await boss.patch("/admin/settings", { allowPublicInvites: true })).status).toBeLessThan(300);
      expect((await inviter.client.post("/invites", { maxUses: 1, emails: [] })).status).toBe(201);
    } finally {
      await boss.patch("/admin/settings", { allowPublicInvites: before ?? false });
    }
  });

  it("a custom role that holds more than an Administrator cannot be taken over by one", async () => {
    const admin = await (await createUser("admin")).signIn();
    const rich = await userWithPermissions(boss, ["p_msg_send", "p_admin_billing"]); // the Administrator role has no billing
    const plain = await userWithPermissions(boss, ["p_msg_send"]);
    const refused = await admin.post(`/admin/users/${rich.id}/password`, {});
    expect(refused.status, JSON.stringify(refused.data)).toBe(403);
    expect((await admin.post(`/admin/users/${plain.id}/password`, {})).status).toBe(200); // an ordinary custom role is still the Administrator's to manage
    expect((await boss.post(`/admin/users/${rich.id}/password`, {})).status).toBe(200);
  });

  it("the file-retention window deletes old files and keeps the messages they were on", async () => {
    const user = await (await createUser("member")).signIn();
    const channel = (await user.post("/channels", { name: unique("fret"), kind: "private" })).data.id as string;
    channels.push(channel);
    const ticket = await user.post("/files/upload-ticket", { fileName: "old.txt", mimeType: "text/plain", sizeBytes: 3 });
    expect((await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from("abc")), cookie: user.cookie, ip: user.ip })).status).toBe(204);
    const fileId = ticket.data.attachmentId as string;
    const sent = await user.post(`/channels/${channel}/messages`, { body: "with an old file", attachmentIds: [fileId] });
    expect(sent.status).toBe(201);
    await db().query(`UPDATE attachments SET uploaded_at = now() - interval '10 years' WHERE id = $1`, [fileId]);
    const ws = (await db().query(`SELECT workspace_id FROM channels WHERE id = $1`, [channel])).rows[0].workspace_id as string;
    const code = "import('./server/jobs/retention.ts').then((m) => m.purgeFiles(process.env.WS, new Date(Date.now() - 5 * 365 * 86400000))).then(() => process.exit(0))";
    const run = spawnSync("npx", ["tsx", "-e", code], { env: { ...process.env, WS: ws }, encoding: "utf8", timeout: 120_000 });
    expect(run.status, run.stderr).toBe(0);
    expect((await db().query(`SELECT 1 FROM attachments WHERE id = $1`, [fileId])).rowCount).toBe(0);
    expect((await db().query(`SELECT 1 FROM messages WHERE id = $1`, [sent.data.id])).rowCount).toBe(1);
  });

  it("many wrong passwords sent at the same moment cannot all be checked: the guesses are counted before they are tried", async () => {
    const user = await createUser("member");
    const replies = await Promise.all(
      Array.from({ length: 24 }, () => request("POST", "/api/v1/auth/login", { body: { email: user.email, password: `wrong-guess-${randomBytes(4).toString("hex")}` }, ip: newIp() })),
    );
    const wrong = replies.filter((reply) => reply.status === 401).length;
    expect(wrong, `${replies.map((r) => r.status).join(",")}`).toBeLessThanOrEqual(10);
    expect(replies.some((reply) => reply.status === 429 || reply.status === 428), replies.map((r) => r.status).join(",")).toBe(true);
    await boss.post(`/admin/users/${user.id}/unlock`, {});
  });

  it("an app's narrow scope opens only its own area for reading", async () => {
    const user = await createUser("member");
    const client = await user.signIn();
    const workspaceId = (await db().query(`SELECT workspace_id FROM users WHERE id = $1`, [user.id])).rows[0].workspace_id as string;
    const channel = (await client.post("/channels", { name: unique("oscope"), kind: "private" })).data.id as string;
    channels.push(channel);
    const appId = `app_${randomBytes(6).toString("hex")}`;
    await db().query(
      `INSERT INTO oauth_apps (id, workspace_id, name, client_id, client_secret_hash, client_secret_prefix, redirect_uris, scopes, created_by) VALUES ($1,$2,$3,$4,'x','x','{}',$5,$6)`,
      [appId, workspaceId, `scope-batch-${appId}`, `cid_${appId}`, ["profile", "messages:read"], user.id],
    );
    const tokenFor = async (scopes: string[]) => {
      const token = `hlx_oat_${randomBytes(24).toString("base64url")}`;
      const { hashSecret } = await import("../../server/lib/secrets");
      await db().query(`INSERT INTO oauth_access_tokens (id, app_id, user_id, token_hash, scopes, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '1 hour')`, [`tok_${randomBytes(6).toString("hex")}`, appId, user.id, hashSecret(token), scopes]);
      return { headers: { authorization: `Bearer ${token}` } };
    };
    try {
      const profileOnly = await tokenFor(["profile"]);
      const refused = await request("GET", `/api/v1/channels/${channel}/messages`, profileOnly);
      expect(refused.status).toBe(403);
      expect(refused.data.code).toBe("insufficient_scope");
      expect((await request("GET", "/api/v1/notifications", profileOnly)).status).toBe(403);
      const messagesOnly = await tokenFor(["messages:read"]);
      expect((await request("GET", `/api/v1/channels/${channel}/messages`, messagesOnly)).status).toBe(200);
      const denied = await request("GET", "/api/v1/notifications", messagesOnly);
      expect(denied.status).toBe(403);
      expect(denied.data.code).toBe("insufficient_scope");
    } finally {
      await db().query(`DELETE FROM oauth_apps WHERE id = $1`, [appId]);
    }
  });

  it("webhook and slash-command signing secrets are stored encrypted, and still sign", async () => {
    const channel = await newChannel("sign", "public");
    const hook = await boss.post("/admin/integrations/outgoing-webhooks", { name: unique("sig"), channelId: channel, targetUrl: "https://example.com/hook", triggerWords: [] });
    expect(hook.status, JSON.stringify(hook.data)).toBe(201);
    expect(hook.data.signingSecret).toMatch(/^hlx_sign_/);
    const stored = (await db().query(`SELECT signing_secret FROM outgoing_webhooks WHERE id = $1`, [hook.data.id])).rows[0].signing_secret as string;
    expect(stored.startsWith("v2.")).toBe(true);
    expect(stored).not.toContain(hook.data.signingSecret);
    const { decryptSecret } = await import("../../server/lib/secrets");
    expect(decryptSecret(stored)).toBe(hook.data.signingSecret);
    const command = await boss.post("/admin/integrations/slash-commands", { command: `sb${randomBytes(3).toString("hex")}`, name: "sb", description: "", usageHint: "", targetUrl: "https://example.com/cmd" });
    expect(command.status, JSON.stringify(command.data)).toBe(201);
    const storedCommand = (await db().query(`SELECT signing_secret FROM slash_commands WHERE id = $1`, [command.data.id])).rows[0].signing_secret as string;
    expect(storedCommand.startsWith("v2.")).toBe(true);
    await db().query(`DELETE FROM outgoing_webhooks WHERE id = $1`, [hook.data.id]);
    await db().query(`DELETE FROM slash_commands WHERE id = $1`, [command.data.id]);
  });

  it("a shared channel shows the other side's people as names only, and a partner's hold on a person follows what they wrote", async () => {
    const { workspacesRepo } = await import("../../server/repo/workspaces");
    const { heldMessage } = await import("../../server/repo/legal-holds");
    const made = await workspacesRepo.create({ name: `Partner ${Date.now()}`, creatorId: boss.userId });
    try {
      const there = await signIn(OWNER.email, OWNER.password, { workspace: made.slug });
      const roles = (await there.get("/admin/roles")).data as { id: string; kind: string | null }[];
      const email = `${unique("pp")}@test.helix.invalid`;
      const password = `quiet-harbour-${randomBytes(6).toString("hex")}`;
      const partner = await there.post("/admin/users", { email, fullName: "Partner Person", password, roleId: roles.find((r) => r.kind === "member")!.id });
      expect(partner.status, JSON.stringify(partner.data)).toBeLessThan(300);
      const partnerClient = await signIn(email, password, { workspace: made.slug });
      const channel = await newChannel("shared");
      const offer = await boss.post("/shared-channels", { channelId: channel, workspace: made.slug });
      expect(offer.status, JSON.stringify(offer.data)).toBe(201);
      const incoming = ((await there.get("/shared-channels")).data as { id: string }[])[0];
      expect((await there.patch(`/shared-channels/${incoming.id}`, { accept: true })).status).toBeLessThan(300);
      expect((await there.post(`/channels/${channel}/members`, { userIds: [partner.data.id] })).status).toBeLessThan(300);

      const seenByPartner = (await partnerClient.get(`/channels/${channel}/members`)).data as { id: string; email: string; role: string; title: string; displayName: string }[];
      const hostPerson = seenByPartner.find((m) => m.id === boss.userId);
      expect(hostPerson, "the host's person is listed").toBeTruthy();
      expect(hostPerson!.displayName.length).toBeGreaterThan(0);
      expect(hostPerson!.email).toBe("");
      expect(hostPerson!.role).toBe("member");
      expect(seenByPartner.find((m) => m.id === partner.data.id)!.email).toBe(email); // their own side is shown in full
      const seenByHost = (await boss.get(`/channels/${channel}/members`)).data as { id: string; email: string }[];
      expect(seenByHost.find((m) => m.id === partner.data.id)!.email).toBe("");

      // The partner holds its person: what they wrote in the host's channel is held, though the host placed no hold.
      const posted = await partnerClient.post(`/channels/${channel}/messages`, { body: "from the partner" });
      expect(posted.status, JSON.stringify(posted.data)).toBe(201);
      const held = async () => ((await db().query(`SELECT ${heldMessage("m")} AS held FROM messages m WHERE m.id = $1`, [posted.data.id])).rows[0].held as boolean);
      expect(await held()).toBe(false);
      const hold = await there.post("/admin/legal-holds", { name: unique("case"), scope: "users", userIds: [partner.data.id] });
      expect(hold.status, JSON.stringify(hold.data)).toBe(201);
      expect(await held()).toBe(true);
      await there.delete(`/admin/legal-holds/${hold.data.id}`);
      expect(await held()).toBe(false);
    } finally {
      await db().query(`DELETE FROM workspaces WHERE id = $1`, [made.workspaceId]);
    }
  });
});
