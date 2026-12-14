import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, newIp, owner, request, unique, type Client, type TestUser } from "./helpers";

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
