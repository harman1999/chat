import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, db, newIp, owner, request, unique, type Client, type TestUser } from "./helpers";

/** Findings of the pre-production security review (2026-12-14), each with the case that fails without its fix. */

describe("OAuth refresh tokens belong to the app they were issued to", () => {
  let boss: Client;
  const redirect = "https://client.example.test/callback";
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  const makeApp = async () => {
    const created = await boss.post("/admin/integrations/oauth-apps", { name: unique("app"), description: "t", redirectUris: [redirect], scopes: ["profile"] });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    return created.data as { clientId: string; clientSecret: string };
  };
  const token = (form: Record<string, string>) =>
    request("POST", "/api/v1/oauth/token", { raw: new URLSearchParams(form).toString(), headers: { "content-type": "application/x-www-form-urlencoded" }, origin: null, ip: newIp() });

  beforeAll(async () => { boss = await owner(); });

  it("another app presenting a stolen refresh token does not burn it, and gets nothing", async () => {
    const a = await makeApp();
    const b = await makeApp();
    const authorized = await boss.post(`/oauth/authorize?${new URLSearchParams({ client_id: a.clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", scope: "profile" })}`);
    expect(authorized.status, JSON.stringify(authorized.data)).toBe(200);
    const issued = await token({ grant_type: "authorization_code", client_id: a.clientId, client_secret: a.clientSecret, code: authorized.data.code, code_verifier: verifier, redirect_uri: redirect });
    expect(issued.status, JSON.stringify(issued.data)).toBe(200);
    const refresh = issued.data.refresh_token as string;
    expect(refresh).toBeTruthy();

    const stolen = await token({ grant_type: "refresh_token", client_id: b.clientId, client_secret: b.clientSecret, refresh_token: refresh });
    expect(stolen.status).toBe(400);
    expect(stolen.data.access_token).toBeUndefined();

    // The rightful app can still use it: the other app's attempt spent nothing.
    const rightful = await token({ grant_type: "refresh_token", client_id: a.clientId, client_secret: a.clientSecret, refresh_token: refresh });
    expect(rightful.status, JSON.stringify(rightful.data)).toBe(200);
    expect(rightful.data.access_token).toBeTruthy();
  });
});

describe("outgoing webhooks and slash commands", () => {
  let boss: Client;
  let admin: TestUser;
  let adminClient: Client;
  let privateChannel = "";
  let adminsPrivate = "";
  let publicChannel = "";
  const url = "http://127.0.0.1:9/hook";
  const hookFor = (client: Client, extra: Record<string, unknown>) => client.post("/admin/integrations/outgoing-webhooks", { name: unique("rv"), targetUrl: url, triggerWords: [], ...extra });

  beforeAll(async () => {
    boss = await owner();
    admin = await createUser("admin");
    adminClient = await admin.signIn();
    privateChannel = (await boss.post("/channels", { name: unique("rvpriv"), kind: "private" })).data.id;
    adminsPrivate = (await adminClient.post("/channels", { name: unique("rvmine"), kind: "private" })).data.id;
    publicChannel = (await boss.post("/channels", { name: unique("rvpub"), kind: "public" })).data.id;
  });

  it("an administrator cannot have a private channel they are not in sent to an address of their choosing", async () => {
    const refused = await hookFor(adminClient, { channelId: privateChannel });
    expect(refused.status, JSON.stringify(refused.data)).toBe(404);
    expect((await hookFor(adminClient, { channelId: adminsPrivate })).status).toBe(201); // one they are in
    expect((await hookFor(adminClient, { channelId: publicChannel })).status).toBe(201); // a public one anyone may read
    expect((await hookFor(boss, { channelId: privateChannel })).status).toBe(201); // the Owner is in the channel they made
  });

  it("only the Owner can send a stored connection's access token to an address (webhook and slash command)", async () => {
    const fakeConnection = "conn_does_not_exist";
    const webhook = await hookFor(adminClient, { connectionId: fakeConnection });
    expect(webhook.status, JSON.stringify(webhook.data)).toBe(403);
    expect(webhook.data.error?.code ?? webhook.data.code).toBe("owner_only");
    const command = await adminClient.post("/admin/integrations/slash-commands", { command: unique("rv").replace(/[^a-z0-9]/g, "").slice(0, 20), name: "Review command", description: "t", targetUrl: url, connectionId: fakeConnection });
    expect(command.status, JSON.stringify(command.data)).toBe(403);
    // the Owner gets as far as the connection itself being looked up
    expect((await hookFor(boss, { connectionId: fakeConnection })).status).toBe(404);
  });
});


describe("second pass: what the attacker views found", () => {
  let boss: Client;
  beforeAll(async () => { boss = await owner(); });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("the workflow webhook refuses a large body before anything else (no credential needed, so none may make the server buffer it)", async () => {
    const big = JSON.stringify({ text: "x".repeat(200_000) });
    const refused = await request("POST", "/api/v1/hooks/workflow/not-a-real-secret", { raw: big, headers: { "content-type": "application/json" }, origin: null, ip: newIp() });
    expect(refused.status).toBe(413);
    // a small body for an unknown address is still just "not found"
    const small = await request("POST", "/api/v1/hooks/workflow/not-a-real-secret", { body: { text: "hi" }, origin: null, ip: newIp() });
    expect(small.status).toBe(404);
  });

  it("a made-up reset link is refused before any password is hashed (a weak password is not what is answered)", async () => {
    const reply = await request("POST", "/api/v1/auth/reset-password", { body: { token: "x".repeat(40), newPassword: "password1234" }, origin: null, ip: newIp() });
    expect(reply.status, JSON.stringify(reply.data)).toBe(400);
    expect(reply.data.code).toBe("invalid_token");
  });

  it("a malformed sign-in cookie is 'expired', not a server error", async () => {
    const reply = await request("GET", "/api/v1/auth/sso/callback?state=a&code=b", { headers: { cookie: "helix_sso=%zz" }, ip: newIp() });
    expect(reply.status).toBeLessThan(500);
  });

  it("a message deleted under a legal hold is not served to the channel's members, though it is kept", async () => {
    const author = await createUser("member");
    const reader = await createUser("member");
    const authorClient = await author.signIn();
    const readerClient = await reader.signIn();
    const channel = (await authorClient.post("/channels", { name: unique("lhold"), kind: "public" })).data.id as string;
    expect((await authorClient.post(`/channels/${channel}/members`, { userIds: [reader.id] })).status).toBeLessThan(300);
    const posted = await authorClient.post(`/channels/${channel}/messages`, { body: "a password is hunter2-and-more" });
    expect(posted.status).toBe(201);
    const id = posted.data.id as string;
    const hold = await boss.post("/admin/legal-holds", { name: unique("case"), scope: "channels", channelIds: [channel] });
    expect(hold.status, JSON.stringify(hold.data)).toBeLessThan(300);

    expect((await readerClient.get(`/messages/${id}`)).status).toBe(200);
    expect((await authorClient.delete(`/messages/${id}`)).status).toBe(204);
    expect((await readerClient.get(`/messages/${id}`)).status).toBe(404);
    expect((await readerClient.post(`/messages/${id}/reactions`, { emoji: "👍" })).status).toBe(404);
    expect((await db().query(`SELECT 1 FROM messages WHERE id = $1`, [id])).rowCount).toBe(1); // kept for the hold
    await boss.delete(`/admin/legal-holds/${hold.data.id}`);
  });

  it("access that ends at a set time ends on the next request, without waiting for the hourly job", async () => {
    const guest = await createUser("member");
    const client = await guest.signIn();
    expect((await client.get("/auth/me")).status).toBe(200);
    await db().query(`UPDATE users SET access_expires_at = now() - interval '1 minute' WHERE id = $1`, [guest.id]);
    await (await import("@server/lib/redis")).redis.del(`session:${(await import("@server/lib/session-token")).sessionIdFor(client.cookie.split("=").slice(1).join("="))}`).catch(() => 0);
    expect((await client.get("/auth/me")).status).toBe(401);
  });

  it("a notification does not keep a message's words once the person has left the channel", async () => {
    const author = await createUser("member");
    const target = await createUser("member");
    const authorClient = await author.signIn();
    const targetClient = await target.signIn();
    const handle = (await db().query(`SELECT username FROM users WHERE id = $1`, [target.id])).rows[0].username as string;
    const channel = (await authorClient.post("/channels", { name: unique("nleave"), kind: "private" })).data.id as string;
    expect((await authorClient.post(`/channels/${channel}/members`, { userIds: [target.id] })).status).toBeLessThan(300);
    const marker = unique("mention-words");
    expect((await authorClient.post(`/channels/${channel}/messages`, { body: `@${handle} ${marker}` })).status).toBe(201);
    const seen = async () => JSON.stringify((await targetClient.get("/notifications")).data).includes(marker);
    for (let i = 0; i < 20 && !(await seen()); i++) await sleep(250);
    expect(await seen(), "the mention reaches them while they are in the channel").toBe(true);
    expect((await authorClient.delete(`/channels/${channel}/members/${target.id}`)).status).toBeLessThan(300);
    expect(await seen(), "and not after they have left").toBe(false);
  });

  it("an incoming webhook stops posting once its bot is no longer in the channel", async () => {
    const channel = (await boss.post("/channels", { name: unique("hookgone"), kind: "private" })).data.id as string;
    const bot = await boss.post("/admin/integrations/bots", { displayName: "Gone bot", username: unique("gonebot") });
    const hook = await boss.post("/admin/integrations/incoming-webhooks", { name: "t", channelId: channel, botUserId: bot.data.bot.id });
    expect(hook.status, JSON.stringify(hook.data)).toBe(201);
    const path = new URL(hook.data.url ?? hook.data.webhookUrl ?? hook.data.postUrl).pathname;
    const post = () => request("POST", path, { body: { text: "hello from a hook" }, origin: null, ip: newIp() });
    expect((await post()).status).toBe(201);
    expect((await boss.delete(`/channels/${channel}/members/${bot.data.bot.id}`)).status).toBeLessThan(300);
    expect((await post()).status).toBe(404);
  });

  it("an administrator cannot mint a token for a bot that sits in a private channel they are not in", async () => {
    const admin = await createUser("admin");
    const adminClient = await admin.signIn();
    const secret = (await boss.post("/channels", { name: unique("botpriv"), kind: "private" })).data.id as string;
    const bot = await boss.post("/admin/integrations/bots", { displayName: "Reader bot", username: unique("readerbot") });
    const botId = bot.data.bot.id as string;
    expect((await boss.post(`/channels/${secret}/members`, { userIds: [botId] })).status, "the bot is put in the private channel").toBeLessThan(300);
    const refused = await adminClient.post(`/admin/integrations/bots/${botId}/tokens`, { name: "snoop" });
    expect(refused.status, JSON.stringify(refused.data)).toBe(403);
    expect((await boss.post(`/admin/integrations/bots/${botId}/tokens`, { name: "owner's" })).status).toBe(201);
    // an administrator who is in that channel may
    expect((await boss.post(`/channels/${secret}/members`, { userIds: [admin.id] })).status).toBeLessThan(300);
    expect((await adminClient.post(`/admin/integrations/bots/${botId}/tokens`, { name: "member's" })).status).toBe(201);
  });

  it("testing directory settings uses the saved service-account password, so it is the Owner's", async () => {
    const admin = await createUser("admin");
    const adminClient = await admin.signIn();
    for (const path of ["/admin/ldap/test", "/admin/ldap/test-user"]) {
      const reply = await adminClient.post(path, { settings: { url: "ldaps://directory.example.test", bindDn: "cn=svc", userBase: "dc=x", userFilter: "(uid={{username}})" }, username: "someone" });
      expect(reply.status, `${path}: ${JSON.stringify(reply.data)}`).toBe(403);
      expect(reply.data.code ?? reply.data.error?.code).toBe("owner_only");
    }
  });

  it("only the listed email domains may join by invite when the workspace restricts sign-up", async () => {
    const before = (await boss.get("/admin/settings")).data;
    try {
      expect((await boss.patch("/admin/settings", { restrictSignupDomain: true, signupDomains: ["corp.test"] })).status).toBeLessThan(300);
      const made = await boss.post("/invites", { maxUses: 5, emails: [] });
      const token = (made.data.token ?? String(made.data.url ?? made.data.link ?? "").split("/").pop()) as string;
      const join = (email: string) => request("POST", `/api/v1/join/${token}`, { body: { fullName: "New Person", email, password: "tangerine-harbour-quietly-7" }, ip: newIp() });
      const refused = await join(`someone-${Date.now()}@elsewhere.test`);
      expect(refused.status, JSON.stringify(refused.data)).toBe(403);
      expect(refused.data.code).toBe("domain_not_allowed");
      const allowed = await join(`someone-${Date.now()}@corp.test`);
      expect(allowed.status, JSON.stringify(allowed.data)).toBe(201);
      await db().query(`DELETE FROM users WHERE email LIKE $1`, [`someone-%@corp.test`]);
    } finally {
      await boss.patch("/admin/settings", { restrictSignupDomain: before.restrictSignupDomain ?? false, signupDomains: before.signupDomains ?? [] });
    }
  });

  it("an archived channel is read-only (pin, react, edit, delete), a deleted message cannot be pinned, and a guest cannot add emoji", async () => {
    const member = await createUser("member");
    const client = await member.signIn();
    const channel = (await boss.post("/channels", { name: unique("arch"), kind: "public" })).data.id as string;
    expect((await boss.post(`/channels/${channel}/members`, { userIds: [member.id] })).status).toBeLessThan(300);
    const id = (await client.post(`/channels/${channel}/messages`, { body: "before the archive" })).data.id as string;
    const gone = (await client.post(`/channels/${channel}/messages`, { body: "to delete" })).data.id as string;
    expect((await client.delete(`/messages/${gone}`)).status).toBe(204);
    expect((await client.put(`/messages/${gone}/pin`, { isPinned: true })).status).toBe(404);

    expect((await boss.put(`/channels/${channel}/archive`, { isArchived: true })).status).toBeLessThan(300);
    expect((await client.put(`/messages/${id}/pin`, { isPinned: true })).status).toBe(403);
    expect((await client.post(`/messages/${id}/reactions`, { emoji: "👍" })).status).toBe(403);
    expect((await client.patch(`/messages/${id}`, { body: "changed" })).status).toBe(403);
    expect((await client.delete(`/messages/${id}`)).status).toBe(403);

    const before = (await boss.get("/admin/settings")).data.allowGuestAccounts as boolean;
    expect((await boss.patch("/admin/settings", { allowGuestAccounts: true })).status).toBeLessThan(300);
    try {
    const guest = await (await createUser("guest")).signIn();
    const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64"));
    const emoji = await request("POST", `/api/v1/emoji?name=${unique("g").replace(/[^a-z0-9_]/g, "_").toLowerCase().slice(0, 20)}`, { raw: png, cookie: guest.cookie, ip: guest.ip, headers: { "content-type": "image/png" } });
    expect(emoji.status).toBe(403);
    } finally {
      await boss.patch("/admin/settings", { allowGuestAccounts: before });
    }
  });
});
