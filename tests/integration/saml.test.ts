import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, cache, clearAddressLimits, clearPasswordLimits, createUser, db, newIp, owner, request, unique, type Client } from "./helpers";
import { buildResponse, makeIdentity, requestIdFrom, type ResponseOptions } from "./saml-idp";

const IDP = "https://idp.test.helix.invalid/entity";
const idp = makeIdentity();
const stranger = makeIdentity(); // a key the server has never been told about
const DOMAIN = "saml.test.helix.invalid";
/** The session cookie a reply started, if any (the reply also carries the deletion of the state cookie). */
const sess = (reply: { setCookie: string }) => reply.setCookie.match(/helix_session=([^;,\s]+)/)?.[0] ?? "";
const email = (label: string) => `${unique(label)}@${DOMAIN}`;

const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  label: "Test IdP",
  idpEntityId: IDP,
  ssoUrl: "https://idp.test.helix.invalid/sso",
  idpCerts: [idp.cert],
  emailAttribute: "email",
  nameAttribute: "name",
  allowedDomains: [],
  autoCreate: false,
  enforced: false,
  ...over,
});

describe("SAML single sign-on", () => {
  let boss: Client;
  let sp: { entityId: string; acsUrl: string };
  const configure = async (over: Record<string, unknown> = {}) => {
    const reply = await boss.put("/admin/saml", settings(over));
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
  };

  /** Starts a sign-in the way a browser does, and says what the provider would have to answer. */
  const begin = async (next = "/workspace") => {
    const reply = await api("GET", `/auth/saml/start?next=${encodeURIComponent(next)}`, { ip: newIp() });
    expect(reply.status).toBe(307);
    const location = reply.headers.get("location") as string;
    const relay = new URL(location).searchParams.get("RelayState") as string;
    return { reply, location, relay, requestId: requestIdFrom(location), cookie: `helix_saml=${relay}` };
  };

  /** What the provider's page does at the end: the browser POSTs the response back. */
  const deliver = (samlResponse: string, flow: { relay: string; cookie: string }, over: { cookie?: string; relay?: string } = {}) =>
    request("POST", "/api/v1/auth/saml/acs", {
      raw: new URLSearchParams({ SAMLResponse: samlResponse, RelayState: over.relay ?? flow.relay }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      cookie: over.cookie ?? flow.cookie,
      origin: "https://idp.test.helix.invalid",
      ip: newIp(),
    });

  const answer = (flow: { requestId: string }, over: Partial<ResponseOptions> = {}) =>
    buildResponse({ key: idp.key, cert: idp.cert, issuer: IDP, audience: sp.entityId, recipient: sp.acsUrl, inResponseTo: flow.requestId, ...over });

  /** A full sign-in; resolves to the reply from the consumer. */
  const signInWith = async (over: Partial<ResponseOptions> = {}) => {
    const flow = await begin();
    return { flow, reply: await deliver(answer(flow, over), flow) };
  };
  const failure = (reply: { status: number; headers: Headers; setCookie: string }) => {
    expect(reply.status).toBe(303);
    expect(sess(reply), "no session may start").toBe("");
    return new URL(reply.headers.get("location") as string, "http://x").searchParams.get("sso_error");
  };

  beforeEach(async () => {
    await clearAddressLimits();
    await clearPasswordLimits();
  });
  beforeAll(async () => {
    boss = await owner();
    sp = (await boss.get("/admin/saml")).data.sp;
    await db().query(`DELETE FROM saml_providers`);
  });
  afterAll(async () => {
    await db().query(`DELETE FROM saml_providers`);
    await db().query(`DELETE FROM sso_identities WHERE issuer = $1`, [IDP]);
    await db().query(`DELETE FROM users WHERE email LIKE '%@${DOMAIN}'`);
    const keys = await cache().keys("saml:*");
    if (keys.length) await cache().del(...keys);
  });

  describe("what this server tells the provider", () => {
    it("publishes metadata without a login, naming its entity id and where responses go", async () => {
      const reply = await api("GET", "/auth/saml/metadata");
      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-type")).toContain("xml");
      expect(reply.data).toContain(sp.entityId);
      expect(reply.data).toContain(sp.acsUrl);
    });
  });

  describe("the settings", () => {
    it("are for people who can manage authentication", async () => {
      const member = await (await createUser("member")).signIn();
      expect((await member.get("/admin/saml")).status).toBe(403);
      expect((await member.put("/admin/saml", settings())).status).toBe(403);
      expect((await api("GET", "/admin/saml")).status).toBe(401);
    });

    it("refuse a sign-in address that is not https, and anything that is not a certificate", async () => {
      expect((await boss.put("/admin/saml", settings({ ssoUrl: "http://idp.example/sso" }))).status).toBe(422);
      expect((await boss.put("/admin/saml", settings({ ssoUrl: "javascript:alert(1)" }))).status).toBeGreaterThanOrEqual(400);
      expect((await boss.put("/admin/saml", settings({ idpCerts: ["not a certificate"] }))).status).toBeGreaterThanOrEqual(400);
      expect((await boss.put("/admin/saml", settings({ idpCerts: [] }))).status).toBeGreaterThanOrEqual(400);
    });

    it("refuse to create accounts without a domain list, and to require what is not on", async () => {
      const open = await boss.put("/admin/saml", settings({ autoCreate: true }));
      expect(open.status).toBe(422);
      expect(open.data.code).toBe("domain_required");
      const off = await boss.put("/admin/saml", settings({ enabled: false, enforced: true }));
      expect(off.status).toBe(422);
      expect(off.data.code).toBe("not_enabled");
    });

    it("refuse to require SAML before the person asking has signed in with it", async () => {
      const admin = await (await createUser("admin")).signIn();
      const reply = await admin.put("/admin/saml", settings({ enforced: true }));
      expect(reply.status).toBe(422);
      expect(reply.data.code).toBe("try_first");
      // the owner is not asked: they sign in with a password, never through the provider, so cannot be locked out
      expect((await boss.put("/admin/saml", settings({ enforced: true }))).status).toBeLessThan(300);
    });

    it("are saved, and the sign-in page then offers the button", async () => {
      await configure();
      const saved = (await boss.get("/admin/saml")).data.settings;
      expect(saved).toMatchObject({ enabled: true, label: "Test IdP", idpEntityId: IDP });
      const options = (await api("GET", "/auth/sso/options")).data;
      expect(options.providers).toContainEqual({ kind: "saml", label: "Test IdP" });
    });
  });

  describe("starting", () => {
    it("says not configured when it is off", async () => {
      await configure({ enabled: false });
      const reply = await api("GET", "/auth/saml/start", { ip: newIp() });
      expect(reply.headers.get("location")).toContain("sso_error=not_configured");
      await configure();
    });

    it("sends the browser to the provider with a request, and binds it to that browser with a cookie", async () => {
      await configure();
      const flow = await begin("/workspace");
      expect(flow.location.startsWith("https://idp.test.helix.invalid/sso?")).toBe(true);
      expect(flow.reply.setCookie).toMatch(/helix_saml=/);
      expect(flow.reply.setCookie).toMatch(/HttpOnly/i);
      expect(flow.reply.setCookie).toMatch(/Secure/i);
      expect(flow.reply.setCookie).toMatch(/SameSite=none/i);
      expect(flow.reply.setCookie).toMatch(/Path=\/api\/v1\/auth\/saml/i);
    });
  });

  describe("a good sign-in", () => {
    beforeAll(() => configure());

    it("signs in the person whose email the provider vouches for, and goes where they were headed", async () => {
      const person = await createUser("member");
      const flow = await begin("/workspace");
      const reply = await deliver(answer(flow, { email: person.email, name: "Someone" }), flow);
      expect(reply.status).toBe(303);
      expect(new URL(reply.headers.get("location") as string, "http://x").pathname).toBe("/workspace");
      expect(sess(reply)).not.toBe("");
      const me = await request("GET", "/api/v1/auth/me", { cookie: sess(reply), ip: newIp() });
      expect(me.data.email).toBe(person.email);
    });

    it("accepts a signature on the whole response as well as on the assertion", async () => {
      const person = await createUser("member");
      for (const sign of ["response", "both"] as const) {
        const { reply } = await signInWith({ email: person.email, sign });
        expect(sess(reply), sign).not.toBe("");
      }
    });

    it("never sends a person to another site", async () => {
      const person = await createUser("member");
      const flow = await begin("https://evil.example/steal");
      const reply = await deliver(answer(flow, { email: person.email }), flow);
      expect(new URL(reply.headers.get("location") as string, "https://x").host).not.toBe("evil.example");
    });

    it("records the sign-in in the audit log", async () => {
      const person = await createUser("member");
      await signInWith({ email: person.email });
      const rows = await db().query(`SELECT 1 FROM audit_log WHERE action = 'auth.saml_login' AND target LIKE $1`, [`${person.email}%`]);
      expect(rows.rowCount).toBeGreaterThan(0);
    });

    it("recognises the same person by provider identity afterwards, even if their email attribute changes case", async () => {
      const person = await createUser("member");
      expect(sess((await signInWith({ email: person.email, nameId: "stable-id-1", nameIdFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent" })).reply)).not.toBe("");
      expect(sess((await signInWith({ email: person.email.toUpperCase(), nameId: "stable-id-1", nameIdFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent" })).reply)).not.toBe("");
    });
  });

  describe("people the workspace does not know", () => {
    it("never sign in the owner, even when the provider vouches for the owner's address", async () => {
      await configure();
      const boss = await owner();
      const ownerEmail = (await boss.get("/auth/me")).data.email as string;
      const { reply } = await signInWith({ email: ownerEmail });
      expect(failure(reply)).toBe("owner_password");
      expect(sess(reply)).toBe("");
      // not linked, either: a later change of provider settings cannot turn this into a sign-in
      expect((await db().query(`SELECT 1 FROM sso_identities WHERE user_id = $1`, [boss.userId])).rowCount).toBe(0);
    });

    it("do not link to an account whose address was only claimed, until an administrator confirms it", async () => {
      await configure();
      const squatter = await createUser("member");
      const squatterClient = await squatter.signIn();
      const claimed = email("newhire");
      const changed = await squatterClient.put("/users/me/email", { email: claimed, password: squatter.password });
      expect(changed.status, JSON.stringify(changed.data)).toBe(200);
      // the real new hire signs in through the provider: not into the squatter's account
      const refused = await signInWith({ email: claimed });
      expect(failure(refused.reply)).toBe("email_unverified");
      expect(sess(refused.reply)).toBe("");
      expect((await db().query(`SELECT 1 FROM sso_identities WHERE user_id = $1`, [squatter.id])).rowCount).toBe(0);
      // an administrator who knows whose address it is confirms it (not the person who claimed it)
      const admin = await (await createUser("admin")).signIn();
      expect((await squatterClient.put(`/admin/users/${squatter.id}/email-verified`, { verified: true })).status).toBeGreaterThanOrEqual(403);
      expect((await admin.put(`/admin/users/${squatter.id}/email-verified`, { verified: true })).status).toBe(204);
      expect(sess((await signInWith({ email: claimed })).reply)).not.toBe("");
    });

    it("do not link to an account made through an invite link either", async () => {
      await configure();
      const boss = await owner();
      const invite = await boss.post("/invites", { maxUses: 1, emails: [] });
      expect(invite.status, JSON.stringify(invite.data)).toBeLessThan(300);
      const token = (invite.data.token ?? String(invite.data.url ?? invite.data.link ?? "").split("/").pop()) as string;
      const claimed = email("invitee");
      const joined = await api("POST", `/join/${token}`, { body: { email: claimed, fullName: "Typed Anything", password: `quiet-harbour-${Date.now()}` }, ip: newIp() });
      expect(joined.status, JSON.stringify(joined.data)).toBeLessThan(300);
      expect(failure((await signInWith({ email: claimed })).reply)).toBe("email_unverified");
    });

    it("are refused when accounts are not created automatically", async () => {
      await configure();
      const { reply } = await signInWith({ email: email("new") });
      expect(failure(reply)).toBe("no_account");
    });

    it("get a Member account when it is allowed, only for the named domains", async () => {
      await configure({ autoCreate: true, allowedDomains: [DOMAIN] });
      const address = email("fresh");
      const { reply } = await signInWith({ email: address, name: "Fresh Person" });
      expect(reply.status).toBe(303);
      expect(sess(reply)).not.toBe("");
      const row = await db().query(`SELECT u.full_name, r.kind FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = $1`, [address]);
      expect(row.rows[0]).toMatchObject({ full_name: "Fresh Person", kind: "member" });
      const { reply: other } = await signInWith({ email: `x@elsewhere.test.helix.invalid` });
      expect(failure(other)).toBe("domain_not_allowed");
      await configure();
    });

    it("cannot become an administrator by claiming an administrator's address", async () => {
      // The provider is trusted for who someone is, not for what they may do: a new account is a Member.
      await configure({ autoCreate: true, allowedDomains: [DOMAIN] });
      const address = email("claimsadmin");
      await signInWith({ email: address });
      const row = await db().query(`SELECT r.kind FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = $1`, [address]);
      expect(row.rows[0].kind).toBe("member");
      await configure();
    });

    it("are not let in when the account is deactivated", async () => {
      const person = await createUser("member");
      await boss.post(`/admin/users/${person.id}/deactivate`).catch(() => undefined);
      await db().query(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, [person.id]);
      const { reply } = await signInWith({ email: person.email });
      expect(failure(reply)).toBe("deactivated");
    });
  });

  describe("a forged or mistaken response", () => {
    let person: Awaited<ReturnType<typeof createUser>>;
    beforeAll(async () => {
      await configure();
      person = await createUser("member");
    });
    const refused = async (over: Partial<ResponseOptions>, code = "failed") => {
      const { reply } = await signInWith({ email: person.email, ...over });
      expect(failure(reply)).toBe(code);
    };

    it("is refused when nothing is signed", () => refused({ sign: "none" }));
    it("is refused when signed with a key the server was not told about", () => refused({ key: stranger.key, cert: stranger.cert }));
    it("is refused when signed with the older SHA-1 algorithm", () => refused({ algorithm: "sha1" }));
    it("is refused when it is for another audience", () => refused({ audience: "https://someone-else.example/sp" }));
    it("is refused when it comes from another issuer", () => refused({ issuer: "https://other-idp.example/entity" }));
    it("is refused when it has expired", () => refused({ notBefore: -900, notOnOrAfter: -600 }));
    it("is refused when it is not valid yet", () => refused({ notBefore: 900, notOnOrAfter: 1200 }));
    it("is refused when it is addressed to a different place", () => refused({ recipient: "https://elsewhere.example/acs" }));
    it("is refused when the provider reports a failure", () => refused({ status: "urn:oasis:names:tc:SAML:2.0:status:AuthnFailed" }, "denied"));
    it("is refused when it carries no email", () => refused({ email: null, nameId: "opaque" }, "no_email"));

    it("is refused when it answers a request this server never made", async () => {
      const flow = await begin();
      const reply = await deliver(answer({ requestId: "_never-asked" }, { email: person.email }), flow);
      expect(failure(reply)).toBe("failed");
    });

    it("is refused when altered after signing", async () => {
      const flow = await begin();
      const xml = Buffer.from(answer(flow, { email: person.email }), "base64").toString("utf8").replace(person.email, email("victim"));
      expect(failure(await deliver(Buffer.from(xml).toString("base64"), flow))).toBe("failed");
    });

    it("is refused when it declares an entity (the door to XML bombs and file reads)", () =>
      refused({ prolog: `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>` }));

    it("cannot slip an unsigned assertion in beside a signed one", async () => {
      const victim = await createUser("member");
      const flow = await begin();
      const forged =
        `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_forged" Version="2.0" IssueInstant="${new Date().toISOString()}">` +
        `<saml:Issuer>${IDP}</saml:Issuer><saml:Subject><saml:NameID>${victim.email}</saml:NameID></saml:Subject>` +
        `<saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>${victim.email}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`;
      const reply = await deliver(answer(flow, { email: person.email, extraAssertion: forged }), flow);
      if (sess(reply)) {
        const me = await request("GET", "/api/v1/auth/me", { cookie: sess(reply), ip: newIp() });
        expect(me.data.email, "must be the signed identity, never the unsigned one").toBe(person.email);
      } else {
        expect(failure(reply)).toBe("failed");
      }
    });

    it("works once only: a captured response cannot be played again", async () => {
      const flow = await begin();
      const response = answer(flow, { email: person.email });
      expect(sess(await deliver(response, flow))).not.toBe("");
      expect(failure(await deliver(response, flow))).toBe("expired");
    });

    it("cannot be replayed with a fresh start either, because the assertion itself is remembered", async () => {
      const first = await begin();
      const assertionId = `_${unique("once")}`;
      expect(sess(await deliver(answer(first, { email: person.email, assertionId }), first))).not.toBe("");
      const second = await begin();
      expect(failure(await deliver(answer(second, { email: person.email, assertionId }), second))).toBe("failed");
    });
  });

  describe("the browser delivering it", () => {
    beforeAll(() => configure());

    it("must be the one that started the sign-in (login CSRF)", async () => {
      const person = await createUser("member");
      const flow = await begin();
      const victimsResponse = answer(flow, { email: person.email });
      // An attacker's browser has no cookie, or has its own.
      expect(failure(await deliver(victimsResponse, flow, { cookie: "" }))).toBe("expired");
      const other = await begin();
      expect(failure(await deliver(victimsResponse, flow, { cookie: other.cookie }))).toBe("expired");
    });

    it("must present the RelayState it was given", async () => {
      const person = await createUser("member");
      const flow = await begin();
      expect(failure(await deliver(answer(flow, { email: person.email }), flow, { relay: "made-up" }))).toBe("expired");
    });

    it("gets nothing from a garbled or empty post", async () => {
      const flow = await begin();
      expect(failure(await deliver("", flow))).not.toBeNull();
      expect(failure(await deliver("%%%not-base64%%%", await begin()))).not.toBeNull();
    });
  });

  describe("requiring it", () => {
    afterAll(async () => {
      await configure({ enforced: false });
    });

    it("switches passwords off for members once the administrator has proved it works, and never for the owner", async () => {
      await configure();
      const ownerEmail = (await db().query(`SELECT email FROM users WHERE email = 'owner@test.helix.invalid'`)).rows[0].email;
      // an administrator proves it works by signing in through the provider; the owner never does
      const admin = await createUser("admin");
      expect(sess((await signInWith({ email: admin.email })).reply)).not.toBe("");
      const adminClient = await admin.signIn();
      expect((await adminClient.put("/admin/saml", settings({ enforced: true }))).status).toBeLessThan(300);

      const member = await createUser("member");
      const blocked = await api("POST", "/auth/login", { body: { email: member.email, password: member.password }, ip: newIp() });
      expect(blocked.status).toBe(403);
      expect(blocked.data.code).toBe("sso_required");

      const ownerLogin = await api("POST", "/auth/login", { body: { email: ownerEmail, password: "owner-test-password-1" }, ip: newIp() });
      expect(ownerLogin.status).toBe(200);
      expect((await api("GET", "/auth/sso/options")).data.enforced).toBe(true);
    });
  });
});
