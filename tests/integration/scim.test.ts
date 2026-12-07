import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, clearPasswordLimits, createUser, db, mailAvailable, mailbox, newIp, owner, request, signIn, unique, type Client } from "./helpers";

const SCIM = "/api/v1/scim/v2";
const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const ENTERPRISE = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
const PATCH_OP = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

let token = "";
const ip = newIp();
const scim = (method: string, path: string, body?: unknown, bearer: string | null = token) =>
  request(method, `${SCIM}${path}`, { body, ip, origin: null, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });

/** What Okta sends to create someone. */
const oktaUser = (userName: string, extra: Record<string, unknown> = {}) => ({
  schemas: [USER],
  userName,
  name: { givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace" },
  displayName: "Ada Lovelace",
  emails: [{ value: userName, type: "work", primary: true }],
  externalId: unique("00u"),
  active: true,
  ...extra,
});

const email = (label: string) => `${unique(label)}@scim.test.invalid`;
const createdIds: string[] = [];
async function provision(userName = email("ada"), extra: Record<string, unknown> = {}) {
  const reply = await scim("POST", "/Users", oktaUser(userName, extra));
  expect(reply.status, JSON.stringify(reply.data)).toBe(201);
  createdIds.push(reply.data.id);
  return reply.data as { id: string; userName: string; externalId?: string };
}

describe("SCIM provisioning", () => {
  let boss: Client;
  beforeAll(async () => {
    boss = await owner();
    // Starts switched off: no token exists until an administrator makes one.
    await db().query(`DELETE FROM scim_tokens`);
  });
  afterAll(async () => {
    if (createdIds.length) await db().query(`DELETE FROM users WHERE id = ANY($1)`, [createdIds]);
    await db().query(`DELETE FROM scim_tokens`);
  });

  describe("the token", () => {
    it("is off until an administrator makes one — nothing works without it", async () => {
      expect((await boss.get("/admin/scim")).data).toMatchObject({ enabled: false, tokenPrefix: null });
      expect((await scim("GET", "/Users", undefined, "hlx_scim_" + "a".repeat(43))).status).toBe(401);
    });

    it("is made by an administrator, shown once, and stored only as a hash", async () => {
      const made = await boss.post("/admin/scim");
      expect(made.status).toBe(201);
      expect(made.data.token).toMatch(/^hlx_scim_[A-Za-z0-9_-]{43}$/);
      expect(made.data.baseUrl).toMatch(/\/api\/v1\/scim\/v2$/);
      expect(made.headers.get("cache-control")).toBe("no-store");
      token = made.data.token;

      const status = (await boss.get("/admin/scim")).data;
      expect(status.enabled).toBe(true);
      expect(status.tokenPrefix).toBe(token.slice(0, 12));
      expect(JSON.stringify(status)).not.toContain(token);
      const stored = await db().query(`SELECT token_hash FROM scim_tokens`);
      expect(stored.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.rows[0].token_hash).not.toContain(token);
    });

    it("is for people who can manage authentication", async () => {
      const member = await (await createUser("member")).signIn();
      for (const call of [() => member.get("/admin/scim"), () => member.post("/admin/scim"), () => member.delete("/admin/scim")]) {
        expect((await call()).status).toBe(403);
      }
    });

    it("can be one for each identity provider: each works alone, and removing one leaves the others", async () => {
      const first = token;
      const second = await boss.post("/admin/scim", { label: "Entra" });
      expect(second.status).toBe(201);
      expect(second.data.token).not.toBe(first);
      expect((await scim("GET", "/Users", undefined, first)).status).toBe(200);
      expect((await scim("GET", "/Users", undefined, second.data.token)).status).toBe(200);

      const listed = (await boss.get("/admin/scim")).data;
      expect(listed.tokens).toHaveLength(2);
      expect(listed.tokens.map((t: { label: string }) => t.label)).toEqual(["", "Entra"]);
      expect(JSON.stringify(listed)).not.toContain(second.data.token);

      const entra = listed.tokens[1];
      expect((await boss.delete(`/admin/scim?id=${entra.id}`)).status).toBe(204);
      expect((await scim("GET", "/Users", undefined, second.data.token)).status).toBe(401);
      expect((await scim("GET", "/Users", undefined, first)).status).toBe(200);
      expect((await boss.delete(`/admin/scim?id=${entra.id}`)).status).toBe(404);
      expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'scim.token_revoked' AND target LIKE '%Entra%'`)).rowCount).toBe(1);
    });

    it("is limited to five, and a label is kept short and plain", async () => {
      await clearPasswordLimits();
      for (let n = 0; n < 4; n++) expect((await boss.post("/admin/scim", { label: `p${n}` })).status).toBe(201);
      await clearPasswordLimits();
      const sixth = await boss.post("/admin/scim", { label: "one too many" });
      expect(sixth.status).toBe(409);
      expect(sixth.data.code).toBe("too_many_tokens");
      expect((await boss.get("/admin/scim")).data.tokens).toHaveLength(5);
      await clearPasswordLimits();
      for (const t of (await boss.get("/admin/scim")).data.tokens.slice(1)) expect((await boss.delete(`/admin/scim?id=${t.id}`)).status).toBe(204);
      await clearPasswordLimits();
      expect((await boss.post("/admin/scim", { label: "x".repeat(61) })).status).toBe(422);
      expect((await scim("GET", "/Users")).status).toBe(200); // the first token is untouched
    });

    it("is revoked by turning provisioning off — and the people already created stay", async () => {
      const person = await provision();
      expect((await boss.delete("/admin/scim")).status).toBe(204);
      expect((await scim("GET", "/Users")).status).toBe(401);
      expect((await db().query(`SELECT 1 FROM users WHERE id = $1`, [person.id])).rowCount).toBe(1);
      token = (await boss.post("/admin/scim")).data.token; // back on for the rest
    });

    it("records who made it and when it was last used", async () => {
      await scim("GET", "/Users");
      await db().query(`UPDATE scim_tokens SET last_used_at = NULL`);
      await scim("GET", "/Users");
      const status = (await boss.get("/admin/scim")).data;
      expect(status.lastUsedAt).not.toBeNull();
      expect(status.createdBy).toBeTruthy();
      expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'scim.token_created'`)).rowCount).toBeGreaterThanOrEqual(1);
    });
  });

  describe("authentication", () => {
    it("refuses a missing, malformed or wrong token in the SCIM error format, naming how to authenticate", async () => {
      for (const bearer of [null, "", "nonsense", "hlx_scim_short", "hlx_scim_" + "z".repeat(43), "hlx_pat_" + "a".repeat(43)]) {
        const reply = await scim("GET", "/Users", undefined, bearer);
        expect(reply.status, String(bearer)).toBe(401);
        expect(reply.data.schemas).toContain("urn:ietf:params:scim:api:messages:2.0:Error");
        expect(reply.headers.get("www-authenticate")).toMatch(/^Bearer/);
        expect(reply.headers.get("content-type")).toMatch(/application\/scim\+json/);
      }
    });

    it("ignores a signed-in session entirely — a browser cookie is not a credential here", async () => {
      const boss2 = await owner();
      const reply = await request("GET", `${SCIM}/Users`, { cookie: boss2.cookie, ip, headers: {} });
      expect(reply.status).toBe(401);
      // and a cookie next to a good token changes nothing about who is acting
      expect((await request("GET", `${SCIM}/Users`, { cookie: "helix_session=junk", ip, headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    });

    it("answers a flood of wrong tokens with 429, never a 500", async () => {
      const own = newIp();
      const statuses: number[] = [];
      for (let i = 0; i < 40; i++) {
        statuses.push((await request("GET", `${SCIM}/Users`, { ip: own, origin: null, headers: { authorization: `Bearer hlx_scim_${"q".repeat(43)}` } })).status);
      }
      expect(new Set(statuses)).toEqual(new Set([401, 429]));
      expect((await scim("GET", "/Users")).status).toBe(200); // the real provider, from its own address, is unaffected
    });

    it("is not a route into anything else: the token is useless on the normal API", async () => {
      for (const path of ["/users", "/auth/me", "/admin/users", "/channels/x"]) {
        expect((await request("GET", `/api/v1${path}`, { ip, headers: { authorization: `Bearer ${token}` } })).status, path).toBe(401);
      }
    });
  });

  describe("discovery", () => {
    it("describes what it supports", async () => {
      const config = (await scim("GET", "/ServiceProviderConfig")).data;
      expect(config.patch.supported).toBe(true);
      expect(config.filter.supported).toBe(true);
      expect(config.bulk.supported).toBe(false);
      expect(config.authenticationSchemes[0].type).toBe("oauthbearertoken");
      const types = (await scim("GET", "/ResourceTypes")).data;
      expect(types.Resources.map((r: { id: string }) => r.id)).toEqual(["User"]);
      const schemas = (await scim("GET", "/Schemas")).data;
      expect(schemas.Resources[0].id).toBe(USER);
      expect(schemas.Resources[0].attributes.map((a: { name: string }) => a.name)).toContain("userName");
    });

    it("requires the token even for discovery", async () => {
      for (const path of ["/ServiceProviderConfig", "/ResourceTypes", "/Schemas", "/Groups"]) {
        expect((await scim("GET", path, undefined, null)).status, path).toBe(401);
      }
    });
  });

  describe("creating a person", () => {
    it("makes a Member from an Okta-style request, and answers with the SCIM resource", async () => {
      const userName = email("ada");
      const reply = await scim("POST", "/Users", oktaUser(userName, { title: "Engineer", [ENTERPRISE]: { department: "Research" } }));
      expect(reply.status).toBe(201);
      createdIds.push(reply.data.id);
      expect(reply.headers.get("content-type")).toMatch(/application\/scim\+json/);
      expect(reply.headers.get("location")).toBe(reply.data.meta.location);
      expect(reply.data.meta.location).toMatch(new RegExp(`/api/v1/scim/v2/Users/${reply.data.id}$`));
      expect(reply.data).toMatchObject({
        userName, displayName: "Ada Lovelace", title: "Engineer", active: true,
        name: { givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace" },
        emails: [{ value: userName, type: "work", primary: true }],
        [ENTERPRISE]: { department: "Research" },
        meta: { resourceType: "User" },
      });
      expect(reply.data.schemas).toEqual(expect.arrayContaining([USER, ENTERPRISE]));

      const row = (await db().query(`SELECT role, role_id, department, title, account_status, external_id FROM users WHERE id = $1`, [reply.data.id])).rows[0];
      expect(row).toMatchObject({ role: "member", department: "Research", title: "Engineer", account_status: "active" });
      expect(row.external_id).toBeTruthy();
    });

    it("gives them no password anyone knows, joins #general, and shows them in the admin list as a Member", async () => {
      const person = await provision();
      const row = (await db().query(`SELECT password_hash FROM users WHERE id = $1`, [person.id])).rows[0];
      expect(row.password_hash).toMatch(/^scrypt\$/);
      const channel = await db().query(`SELECT 1 FROM channel_members m JOIN channels c ON c.id = m.channel_id WHERE m.user_id = $1 AND c.name = 'general'`, [person.id]);
      expect(channel.rowCount).toBe(1);
      const listed = ((await boss.get("/admin/users")).data as { id: string; roleId: string }[]).find((entry) => entry.id === person.id);
      const memberRole = ((await boss.get("/admin/roles")).data as { id: string; kind: string }[]).find((role) => role.kind === "member")!;
      expect(listed?.roleId).toBe(memberRole.id);
      // and they cannot sign in with a guessed password
      expect((await api("POST", "/auth/login", { body: { email: person.userName, password: "password-guess-123" }, ip: newIp() })).status).toBe(401);
    });

    it("normalises the user name, and ignores roles, groups and anything else it does not model", async () => {
      const userName = email("Mixed.Case");
      const reply = await scim("POST", "/Users", oktaUser(userName.toUpperCase(), { roles: [{ value: "owner" }], groups: [{ value: "admins" }], phoneNumbers: [{ value: "1" }], password: "hunter2hunter2" }));
      expect(reply.status).toBe(201);
      createdIds.push(reply.data.id);
      expect(reply.data.userName).toBe(userName.toLowerCase());
      expect((await db().query(`SELECT role FROM users WHERE id = $1`, [reply.data.id])).rows[0].role).toBe("member");
      // the supplied password was not adopted
      expect((await api("POST", "/auth/login", { body: { email: userName, password: "hunter2hunter2" }, ip: newIp() })).status).toBe(401);
    });

    it("can create someone who is already inactive", async () => {
      const person = await provision(email("inactive"), { active: false });
      expect((await scim("GET", `/Users/${person.id}`)).data.active).toBe(false);
    });

    it("refuses a duplicate user name or external id (409 uniqueness), whatever the case", async () => {
      const person = await provision();
      const dup = await scim("POST", "/Users", oktaUser(person.userName.toUpperCase()));
      expect(dup.status).toBe(409);
      expect(dup.data.scimType).toBe("uniqueness");
      const sameExternal = await scim("POST", "/Users", oktaUser(email("other"), { externalId: person.externalId }));
      expect(sameExternal.status).toBe(409);
      // an account that already exists in Helix counts too
      const existing = await createUser("member");
      expect((await scim("POST", "/Users", oktaUser(existing.email))).status).toBe(409);
    });

    it("refuses bad input in the SCIM error format", async () => {
      for (const [label, body] of [
        ["no user name", { schemas: [USER], displayName: "X" }],
        ["not an email", oktaUser("not-an-email")],
        ["a name with control characters", oktaUser(email("x"), { displayName: "bad\u0000name" })],
        ["an overlong name", oktaUser(email("x"), { displayName: "x".repeat(300) })],
        ["a non-boolean active", oktaUser(email("x"), { active: "maybe" })],
      ] as const) {
        const reply = await scim("POST", "/Users", body);
        expect(reply.status, label).toBe(400);
        expect(reply.data.schemas, label).toContain("urn:ietf:params:scim:api:messages:2.0:Error");
        expect(reply.data.status, label).toBe("400");
      }
      expect((await scim("POST", "/Users", "not json" as never)).status).toBe(400);
      const garbage = await request("POST", `${SCIM}/Users`, { raw: "{not json", ip, origin: null, headers: { authorization: `Bearer ${token}`, "content-type": "application/scim+json" } });
      expect(garbage.status).toBe(400);
      expect(garbage.data.scimType).toBe("invalidSyntax");
    });

    it("refuses an oversized body", async () => {
      const huge = JSON.stringify({ schemas: [USER], userName: email("big"), displayName: "x".repeat(2 * 1024 * 1024) });
      const reply = await request("POST", `${SCIM}/Users`, { raw: huge, ip, origin: null, headers: { authorization: `Bearer ${token}` } });
      expect(reply.status).toBe(413);
    });

    it("records who did it in the audit log, as SCIM", async () => {
      const person = await provision();
      const audit = await db().query(`SELECT target FROM audit_log WHERE action = 'scim.user_created' AND target = $1`, [`SCIM: ${person.userName}`]);
      expect(audit.rowCount).toBe(1);
    });
  });

  describe("finding people", () => {
    it("filters by user name (any case), external id, email and id", async () => {
      const person = await provision();
      const byName = await scim("GET", `/Users?filter=${encodeURIComponent(`userName eq "${person.userName.toUpperCase()}"`)}`);
      expect(byName.data).toMatchObject({ totalResults: 1, startIndex: 1, itemsPerPage: 1 });
      expect(byName.data.schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:ListResponse"]);
      expect(byName.data.Resources[0].id).toBe(person.id);
      for (const filter of [`externalId eq "${person.externalId}"`, `emails.value eq "${person.userName}"`, `id eq "${person.id}"`]) {
        expect((await scim("GET", `/Users?filter=${encodeURIComponent(filter)}`)).data.Resources[0].id, filter).toBe(person.id);
      }
      expect((await scim("GET", `/Users?filter=${encodeURIComponent('userName eq "nobody@scim.test.invalid"')}`)).data).toMatchObject({ totalResults: 0, Resources: [] });
    });

    it("pages with a 1-based start index and a page size capped at 100", async () => {
      for (let i = 0; i < 3; i++) await provision();
      const all = (await scim("GET", "/Users?count=100")).data;
      expect(all.totalResults).toBeGreaterThanOrEqual(4);
      const first = (await scim("GET", "/Users?startIndex=1&count=2")).data;
      const second = (await scim("GET", "/Users?startIndex=3&count=2")).data;
      expect(first.itemsPerPage).toBe(2);
      expect(first.Resources[0].id).toBe(all.Resources[0].id);
      expect(second.Resources[0].id).toBe(all.Resources[2].id);
      expect((await scim("GET", "/Users?count=100000")).data.itemsPerPage).toBeLessThanOrEqual(100);
      expect((await scim("GET", "/Users?count=0")).data).toMatchObject({ itemsPerPage: 0, Resources: [] });
      expect((await scim("GET", "/Users?startIndex=-4&count=abc")).status).toBe(200);
    });

    it("refuses filters it does not support, plainly — and is not open to injection through them", async () => {
      for (const filter of ['userName co "a"', 'userName eq "a" and active eq true', "garbage", 'unknownAttr eq "x"']) {
        const reply = await scim("GET", `/Users?filter=${encodeURIComponent(filter)}`);
        expect(reply.status, filter).toBe(400);
        expect(reply.data.scimType).toBe("invalidFilter");
      }
      const hostile = await scim("GET", `/Users?filter=${encodeURIComponent(`userName eq "x\\" or 1=1 --"`)}`);
      expect(hostile.status).toBe(200);
      expect(hostile.data.totalResults).toBe(0);
      expect((await db().query(`SELECT count(*) FROM users`)).rows[0].count).not.toBe("0"); // and nothing was dropped
    });

    it("does not list bots, or people in another workspace", async () => {
      const bots = await db().query(`SELECT id FROM users WHERE is_bot LIMIT 1`);
      if (bots.rowCount) expect((await scim("GET", `/Users/${bots.rows[0].id}`)).status).toBe(404);
      expect((await scim("GET", "/Users/u_does-not-exist")).status).toBe(404);
      expect((await scim("GET", "/Users?count=100")).data.Resources.every((resource: { id: string }) => !resource.id.startsWith("u_bot"))).toBe(true);
    });

    it("sees administrators and the owner (so a provider can link to them) but returns them like anyone", async () => {
      const found = (await scim("GET", `/Users?filter=${encodeURIComponent('userName eq "owner@test.helix.invalid"')}`)).data;
      expect(found.totalResults).toBe(1);
      expect(found.Resources[0]).toMatchObject({ userName: "owner@test.helix.invalid", active: true });
    });
  });

  describe("changing a person", () => {
    it("deactivates the way Okta does (path-less replace) — signing them out at once", async () => {
      const existing = await createUser("member"); // someone created in Helix, then linked by the provider
      const session = await existing.signIn();
      expect((await session.get("/auth/me")).status).toBe(200);

      const found = (await scim("GET", `/Users?filter=${encodeURIComponent(`userName eq "${existing.email}"`)}`)).data.Resources[0];
      const reply = await scim("PATCH", `/Users/${found.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", value: { active: false } }] });
      expect(reply.status).toBe(200);
      expect(reply.data.active).toBe(false);
      expect((await session.get("/auth/me")).status).toBe(401);
      const refused = await api("POST", "/auth/login", { body: { email: existing.email, password: existing.password }, ip: newIp() });
      expect(refused.status).toBe(403);
      expect(refused.data.code).toBe("account_deactivated");
      expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'scim.user_deactivated' AND target = $1`, [`SCIM: ${existing.email}`])).rowCount).toBe(1);

      // and back
      expect((await scim("PATCH", `/Users/${found.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "active", value: true }] })).data.active).toBe(true);
      expect((await signIn(existing.email, existing.password, {}, existing.ip)).userId).toBe(existing.id);
    });

    it("deactivates the way Microsoft Entra ID does (capitalised op, the string \"False\")", async () => {
      const person = await provision();
      const reply = await scim("PATCH", `/Users/${person.id}`, { schemas: [PATCH_OP], Operations: [{ op: "Replace", path: "active", value: "False" }] });
      expect(reply.status).toBe(200);
      expect(reply.data.active).toBe(false);
    });

    it("updates names, title, department and email by path, filter path, and object", async () => {
      const person = await provision();
      const next = email("moved");
      const reply = await scim("PATCH", `/Users/${person.id}`, {
        schemas: [PATCH_OP],
        Operations: [
          { op: "Replace", path: "name.givenName", value: "Augusta" },
          { op: "Replace", path: "name.familyName", value: "King" },
          { op: "replace", path: "displayName", value: "Augusta King" },
          { op: "add", path: "title", value: "Countess" },
          { op: "replace", path: `${ENTERPRISE}:department`, value: "Mathematics" },
          { op: "replace", path: 'emails[type eq "work"].value', value: next.toUpperCase() },
        ],
      });
      expect(reply.status).toBe(200);
      expect(reply.data).toMatchObject({
        userName: next, displayName: "Augusta King", title: "Countess", name: { givenName: "Augusta", familyName: "King" },
        [ENTERPRISE]: { department: "Mathematics" },
      });
      expect((await scim("PATCH", `/Users/${person.id}`, { schemas: [PATCH_OP], Operations: [{ op: "remove", path: "title" }] })).data.title).toBeUndefined();
    });

    it("tells the OLD address when the email is changed through the provider", async () => {
      if (!(await mailAvailable())) return;
      const existing = await createUser("member");
      const found = (await scim("GET", `/Users?filter=${encodeURIComponent(`userName eq "${existing.email}"`)}`)).data.Resources[0];
      await mailbox.clear();
      await scim("PATCH", `/Users/${found.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "userName", value: email("renamed") }] });
      expect(mailbox.has(await mailbox.all(), "email address on your", existing.email)).toBe(true);
    });

    it("refuses an email that someone else already has, and keeps the person unchanged", async () => {
      const a = await provision();
      const b = await provision();
      const reply = await scim("PATCH", `/Users/${b.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "userName", value: a.userName }] });
      expect(reply.status).toBe(409);
      expect(reply.data.scimType).toBe("uniqueness");
      expect((await scim("GET", `/Users/${b.id}`)).data.userName).toBe(b.userName);
    });

    it("refuses malformed patches, and ignores paths it does not know", async () => {
      const person = await provision();
      for (const body of [{}, { Operations: [] }, { Operations: [{ op: "explode", path: "title", value: "x" }] }, { Operations: [{ op: "replace", path: "active", value: "maybe" }] }, { Operations: [{ op: "remove", path: "userName" }] }]) {
        expect((await scim("PATCH", `/Users/${person.id}`, body)).status, JSON.stringify(body)).toBe(400);
      }
      expect((await scim("PATCH", `/Users/${person.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "preferredLanguage", value: "en" }] })).status).toBe(200);
    });

    it("replaces a person with PUT, clearing optional attributes that are left out", async () => {
      const person = await provision(email("put"), { title: "Old title", [ENTERPRISE]: { department: "Old dept" } });
      const reply = await scim("PUT", `/Users/${person.id}`, oktaUser(person.userName, { externalId: person.externalId, displayName: "Replaced Name", name: { givenName: "New", familyName: "Name" } }));
      expect(reply.status).toBe(200);
      expect(reply.data).toMatchObject({ displayName: "Replaced Name", name: { givenName: "New", familyName: "Name" } });
      expect(reply.data.title).toBeUndefined();
      expect(reply.data[ENTERPRISE]).toBeUndefined();
      expect((await scim("PUT", `/Users/${person.id}`, { schemas: [USER], displayName: "no user name" })).status).toBe(400);
    });

    it("answers 404 for someone who does not exist — and for someone in another workspace", async () => {
      expect((await scim("PATCH", "/Users/u_nobody", { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "active", value: false }] })).status).toBe(404);
      expect((await scim("PUT", "/Users/u_nobody", oktaUser(email("x")))).status).toBe(404);
      expect((await scim("DELETE", "/Users/u_nobody")).status).toBe(404);

      const { workspacesRepo } = await import("@server/repo/workspaces");
      const ownerId = (await db().query(`SELECT id FROM users WHERE email = 'owner@test.helix.invalid'`)).rows[0].id;
      const other = await workspacesRepo.create({ name: `Other ${Date.now()}`, creatorId: ownerId });
      try {
        const theirs = (await db().query(`SELECT id FROM users WHERE workspace_id = $1`, [other.workspaceId])).rows[0].id;
        for (const [method, body] of [["GET", undefined], ["PATCH", { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "active", value: false }] }], ["DELETE", undefined]] as const) {
          expect((await scim(method, `/Users/${theirs}`, body)).status, method).toBe(404);
        }
        expect((await scim("GET", "/Users?count=100")).data.Resources.some((resource: { id: string }) => resource.id === theirs)).toBe(false);
      } finally {
        await db().query(`DELETE FROM workspaces WHERE id = $1`, [other.workspaceId]);
      }
    });
  });

  describe("deleting", () => {
    it("deactivates and signs out — nothing is destroyed", async () => {
      const existing = await createUser("member");
      const session = await existing.signIn();
      const found = (await scim("GET", `/Users?filter=${encodeURIComponent(`userName eq "${existing.email}"`)}`)).data.Resources[0];
      expect((await scim("DELETE", `/Users/${found.id}`)).status).toBe(204);
      expect((await session.get("/auth/me")).status).toBe(401);
      const row = (await db().query(`SELECT account_status FROM users WHERE id = $1`, [existing.id])).rows[0];
      expect(row.account_status).toBe("deactivated");
      expect((await scim("DELETE", `/Users/${found.id}`)).status).toBe(204); // again: still fine
      expect((await scim("GET", `/Users/${found.id}`)).data.active).toBe(false);
    });
  });

  describe("owners and administrators", () => {
    it("are never changed through SCIM — a stolen provider token cannot lock the administrators out", async () => {
      const admin = await createUser("admin");
      const adminSession = await admin.signIn();
      const adminRow = (await scim("GET", `/Users?filter=${encodeURIComponent(`userName eq "${admin.email}"`)}`)).data.Resources[0];
      const ownerRow = (await scim("GET", `/Users?filter=${encodeURIComponent('userName eq "owner@test.helix.invalid"')}`)).data.Resources[0];

      for (const target of [adminRow, ownerRow]) {
        const deactivate = await scim("PATCH", `/Users/${target.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "active", value: false }] });
        expect(deactivate.status, target.userName).toBe(403);
        expect(deactivate.data.scimType).toBe("mutability");
        expect((await scim("PUT", `/Users/${target.id}`, oktaUser(target.userName, { displayName: "Hijacked" }))).status).toBe(403);
        expect((await scim("PATCH", `/Users/${target.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "userName", value: email("takeover") }] })).status).toBe(403);
        expect((await scim("DELETE", `/Users/${target.id}`)).status).toBe(403);
      }
      expect((await adminSession.get("/auth/me")).status).toBe(200);
      expect((await (await owner()).get("/auth/me")).status).toBe(200);
      expect((await db().query(`SELECT display_name, email FROM users WHERE email = 'owner@test.helix.invalid'`)).rows[0].display_name).not.toBe("Hijacked");
    });

    it("cannot be created, or made, through SCIM either", async () => {
      const person = await provision();
      const before = (await db().query(`SELECT role, role_id FROM users WHERE id = $1`, [person.id])).rows[0];
      await scim("PATCH", `/Users/${person.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "roles", value: [{ value: "owner" }] }, { op: "add", path: "groups", value: [{ value: "admin" }] }] });
      await scim("PUT", `/Users/${person.id}`, oktaUser(person.userName, { externalId: person.externalId, roles: [{ value: "admin" }] }));
      expect((await db().query(`SELECT role, role_id FROM users WHERE id = $1`, [person.id])).rows[0]).toEqual(before);
    });
  });

  describe("groups", () => {
    it("are not supported: an empty list for the providers that ask, and a clear refusal to create one", async () => {
      const list = await scim("GET", "/Groups");
      expect(list.status).toBe(200);
      expect(list.data).toMatchObject({ totalResults: 0, Resources: [] });
      const made = await scim("POST", "/Groups", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"], displayName: "Admins" });
      expect(made.status).toBe(501);
      expect(made.data.schemas).toContain("urn:ietf:params:scim:api:messages:2.0:Error");
    });
  });
});
