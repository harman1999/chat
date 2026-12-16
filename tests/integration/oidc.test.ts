import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, cache, clearAddressLimits, clearPasswordLimits, createUser, db, newIp, owner, unique, type Client } from "./helpers";
import { startFakeOidcProvider, type Scenario } from "./fake-oidc-idp";

const CLIENT_ID = "helix-test-client";
const CLIENT_SECRET = "oidc-test-client-secret-value";
const DOMAIN = "oidc.test.helix.invalid";
const email = (label: string) => `${unique(label)}@${DOMAIN}`;
const sessionOf = (reply: { setCookie: string }) => reply.setCookie.match(/helix_session=([^;,\s]+)/)?.[0] ?? "";

describe("OpenID Connect single sign-on", () => {
  let boss: Client;
  let idp: Awaited<ReturnType<typeof startFakeOidcProvider>>;

  const settings = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    label: "Test provider",
    issuer: idp.issuer,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    allowedDomains: [] as string[],
    autoCreate: false,
    enforced: false,
    ...over,
  });
  const configure = async (over: Record<string, unknown> = {}) => {
    const reply = await boss.put("/admin/sso", settings(over));
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
  };

  /**
   * A whole sign-in, played the way a browser plays it: start, follow the redirect to the provider, follow
   * the provider's redirect back, and arrive at the callback with the cookie the start set.
   */
  const signInWith = async (scenario: Scenario = {}, over: { next?: string; cookie?: (c: string, state: string) => string; state?: (s: string) => string; code?: (c: string) => string } = {}) => {
    idp.script(scenario);
    const start = await api("GET", `/auth/sso/start${over.next ? `?next=${encodeURIComponent(over.next)}` : ""}`, { ip: newIp() });
    expect(start.status, "start should redirect to the provider").toBe(307);
    const toProvider = start.headers.get("location") as string;
    const cookie = start.setCookie.match(/helix_sso=[^;]+/)?.[0] ?? "";
    const state = new URL(toProvider).searchParams.get("state") as string;
    const provider = await fetch(toProvider, { redirect: "manual" });
    expect(provider.status).toBe(302);
    const back = new URL(provider.headers.get("location") as string);
    const code = back.searchParams.get("code") ?? "";
    const query = new URLSearchParams(back.search);
    if (over.state) query.set("state", over.state(state));
    if (over.code) query.set("code", over.code(code));
    const callback = await api("GET", `/auth/sso/callback?${query}`, { cookie: over.cookie ? over.cookie(cookie, state) : cookie, ip: newIp() });
    return { start, toProvider, cookie, state, code, callback };
  };
  const failure = (reply: { status: number; headers: Headers; setCookie: string }) => {
    expect(reply.status).toBe(307);
    expect(sessionOf(reply), "no session may start").toBe("");
    return new URL(reply.headers.get("location") as string, "http://x").searchParams.get("sso_error");
  };
  const landedAt = (reply: { status: number; headers: Headers; setCookie: string }) => {
    expect(reply.status, `expected a redirect into the app, got ${reply.headers.get("location")}`).toBe(307);
    expect(sessionOf(reply), "a session must start").not.toBe("");
    return new URL(reply.headers.get("location") as string, "http://x").pathname;
  };

  beforeEach(async () => {
    await clearAddressLimits();
    await clearPasswordLimits();
    idp.reset();
  });
  beforeAll(async () => {
    boss = await owner();
    idp = await startFakeOidcProvider({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    await db().query(`DELETE FROM sso_providers`);
  });
  afterAll(async () => {
    await db().query(`DELETE FROM sso_providers`);
    await db().query(`DELETE FROM sso_identities WHERE issuer = $1`, [idp.issuer]);
    await db().query(`DELETE FROM users WHERE email LIKE '%@${DOMAIN}'`);
    const keys = await cache().keys("sso:*");
    if (keys.length) await cache().del(...keys);
    await idp.close();
  });

  describe("the settings", () => {
    it("are for people who can manage authentication, and never return the secret", async () => {
      const member = await (await createUser("member")).signIn();
      expect((await member.get("/admin/sso")).status).toBe(403);
      expect((await member.put("/admin/sso", settings())).status).toBe(403);
      expect((await api("GET", "/admin/sso")).status).toBe(401);
      await configure();
      const shown = await boss.get("/admin/sso");
      expect(shown.data.hasSecret).toBe(true);
      expect(JSON.stringify(shown.data)).not.toContain(CLIENT_SECRET);
      expect(shown.data.redirectUri).toMatch(/\/api\/v1\/auth\/sso\/callback$/);
    });

    it("keep the saved secret only for the same provider and client: another client id needs the secret typed again", async () => {
      await configure();
      expect((await boss.get("/admin/sso")).data.hasSecret).toBe(true);
      // the same provider and client, secret left blank: kept
      expect((await boss.put("/admin/sso", { ...settings(), clientSecret: undefined })).status).toBe(200);
      expect((await boss.get("/admin/sso")).data.hasSecret).toBe(true);
      // another client id, secret left blank, switched on: refused (the old secret must not be sent for a client it was not made for)
      const moved = await boss.put("/admin/sso", { ...settings({ clientId: "another-client" }), clientSecret: undefined });
      expect(moved.status).toBe(422);
      expect(moved.data.code).toBe("secret_required");
      // saved switched off: the old secret is dropped, not carried over
      expect((await boss.put("/admin/sso", { ...settings({ clientId: "another-client", enabled: false }), clientSecret: undefined })).status).toBe(200);
      expect((await boss.get("/admin/sso")).data.hasSecret).toBe(false);
      await configure();
    });

    it("refuse to switch on without a reachable provider, or without a secret", async () => {
      await db().query(`DELETE FROM sso_providers`);
      const noSecret = await boss.put("/admin/sso", { ...settings(), clientSecret: undefined });
      expect(noSecret.status).toBe(422);
      expect(noSecret.data.code).toBe("secret_required");
      const unreachable = await boss.put("/admin/sso", settings({ issuer: "http://127.0.0.1:1" }));
      expect(unreachable.status).toBe(422);
      expect(unreachable.data.code).toBe("provider_unreachable");
    });

    it("refuse to create accounts without a domain list, and to require what is not on", async () => {
      expect((await boss.put("/admin/sso", settings({ autoCreate: true }))).data.code).toBe("domain_required");
      expect((await boss.put("/admin/sso", settings({ enabled: false, enforced: true }))).data.code).toBe("not_enabled");
    });

    it("only the owner may change the provider: an administrator (who holds the authentication permission) is refused", async () => {
      await configure();
      const admin = await (await createUser("admin")).signIn();
      // otherwise an administrator could point sign-in at a provider they run, which then vouches for another administrator's address
      expect((await admin.get("/admin/sso")).status).toBe(200);
      for (const body of [settings({ enforced: true }), settings({ issuer: idp.issuer, clientId: "attacker" })]) {
        const refused = await admin.put("/admin/sso", body);
        expect(refused.status).toBe(403);
        expect(refused.data.code).toBe("owner_only");
      }
      expect((await boss.get("/admin/sso")).data.clientId).toBe(CLIENT_ID);
      // the owner is not asked to sign in that way first: they sign in with a password, never through the provider, so cannot be locked out
      expect((await boss.put("/admin/sso", settings({ enforced: true }))).status).toBeLessThan(300);
    });

    it("tell the sign-in page which buttons to show, and nothing else", async () => {
      await configure();
      const options = await api("GET", "/auth/sso/options");
      expect(options.data.providers).toContainEqual({ kind: "oidc", label: "Test provider" });
      expect(JSON.stringify(options.data)).not.toContain(idp.issuer);
      await configure({ enabled: false });
      expect((await api("GET", "/auth/sso/options")).data.providers.filter((p: { kind: string }) => p.kind === "oidc")).toHaveLength(0);
    });
  });

  describe("starting", () => {
    it("refuses when single sign-on is not on", async () => {
      await configure({ enabled: false });
      const reply = await api("GET", "/auth/sso/start", { ip: newIp() });
      expect(new URL(reply.headers.get("location") as string, "http://x").searchParams.get("sso_error")).toBe("not_configured");
    });

    it("sends the browser to the provider with PKCE, a state and a nonce, and a cookie only the callback can read", async () => {
      await configure();
      const { start, toProvider } = await signInWith();
      const sent = new URL(toProvider).searchParams;
      expect(toProvider.startsWith(`${idp.issuer}/authorize`)).toBe(true);
      expect(sent.get("response_type")).toBe("code");
      expect(sent.get("client_id")).toBe(CLIENT_ID);
      expect(sent.get("scope")).toBe("openid email profile");
      expect(sent.get("code_challenge_method")).toBe("S256");
      expect(sent.get("code_challenge")).toMatch(/^[\w-]{43}$/);
      expect(sent.get("state")).toMatch(/^[\w-]{20,}$/);
      expect(sent.get("nonce")).toMatch(/^[\w-]{20,}$/);
      expect(sent.get("redirect_uri")).toMatch(/\/api\/v1\/auth\/sso\/callback$/);
      expect(toProvider).not.toContain(CLIENT_SECRET);
      expect(start.setCookie).toMatch(/helix_sso=/);
      expect(start.setCookie).toMatch(/HttpOnly/i);
      expect(start.setCookie).toMatch(/SameSite=lax/i);
      expect(start.setCookie).toMatch(/Path=\/api\/v1\/auth\/sso/);
    });

    it("uses a fresh state, nonce and challenge every time", async () => {
      await configure();
      const a = new URL((await signInWith()).toProvider).searchParams;
      const b = new URL((await signInWith()).toProvider).searchParams;
      for (const key of ["state", "nonce", "code_challenge"]) expect(a.get(key)).not.toBe(b.get(key));
    });
  });

  describe("signing in", () => {
    it("signs in a person whose verified email matches, links them, and lands where they were going", async () => {
      await configure();
      const person = await createUser("member");
      const { callback } = await signInWith({ sub: unique("sub"), email: person.email, name: "Linked Person" }, { next: "/workspace/somewhere" });
      expect(landedAt(callback)).toBe("/workspace/somewhere");
      const cookie = sessionOf(callback);
      const me = await api("GET", "/auth/me", { cookie });
      expect(me.status).toBe(200);
      expect(me.data.user?.id ?? me.data.id).toBe(person.id);
      const link = await db().query(`SELECT 1 FROM sso_identities WHERE user_id = $1 AND issuer = $2`, [person.id, idp.issuer]);
      expect(link.rowCount).toBe(1);
    });

    it("proves the PKCE verifier and the client secret to the provider's token endpoint", async () => {
      await configure();
      const person = await createUser("member");
      await signInWith({ email: person.email, sub: unique("sub") });
      expect(idp.log.token).toHaveLength(1);
      expect(idp.log.token[0]).toMatchObject({ ok: true, usedBasicAuth: true });
    });

    it("recognises a returning person by their provider identity even after their email changed there", async () => {
      await configure();
      const person = await createUser("member");
      const sub = unique("sub");
      landedAt((await signInWith({ sub, email: person.email })).callback);
      landedAt((await signInWith({ sub, email: email("renamed"), email_verified: false })).callback);
    });

    it("writes the sign-in to the audit log", async () => {
      await configure();
      const person = await createUser("member");
      landedAt((await signInWith({ sub: unique("sub"), email: person.email })).callback);
      const rows = await db().query(`SELECT 1 FROM audit_log WHERE action = 'auth.sso_login' AND target LIKE $1`, [`${person.email}%`]);
      expect(rows.rowCount).toBeGreaterThan(0);
    });

    it("accepts the string \"true\" for email_verified, as some providers send", async () => {
      await configure();
      const person = await createUser("member");
      landedAt((await signInWith({ sub: unique("sub"), email: person.email, email_verified: "true" })).callback);
    });

    it("refuses an unverified or missing email for someone not yet linked", async () => {
      await configure();
      const person = await createUser("member");
      expect(failure((await signInWith({ sub: unique("sub"), email: person.email, email_verified: false })).callback)).toBe("no_email");
      expect(failure((await signInWith({ sub: unique("sub"), email: null })).callback)).toBe("no_email");
    });

    it("refuses someone with no account when accounts are not created automatically", async () => {
      await configure();
      expect(failure((await signInWith({ sub: unique("sub"), email: email("stranger") })).callback)).toBe("no_account");
    });

    it("creates a Member for a new person on an allowed domain, when that is switched on", async () => {
      await configure({ autoCreate: true, allowedDomains: [DOMAIN] });
      const address = email("newcomer");
      const { callback } = await signInWith({ sub: unique("sub"), email: address, name: "New Comer" });
      landedAt(callback);
      const row = await db().query(`SELECT u.full_name, r.kind FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = $1`, [address]);
      expect(row.rows[0]).toMatchObject({ full_name: "New Comer", kind: "member" });
    });

    it("refuses an address outside the domain list, even for an existing account that is not yet linked", async () => {
      await configure({ autoCreate: true, allowedDomains: ["only.this.domain.invalid"] });
      const person = await createUser("member");
      expect(failure((await signInWith({ sub: unique("sub"), email: person.email })).callback)).toBe("domain_not_allowed");
      expect(failure((await signInWith({ sub: unique("sub"), email: email("new") })).callback)).toBe("domain_not_allowed");
    });

    it("refuses a deactivated account, even one already linked", async () => {
      await configure();
      const person = await createUser("member");
      const sub = unique("sub");
      landedAt((await signInWith({ sub, email: person.email })).callback);
      expect((await boss.put(`/admin/users/${person.id}/status`, { status: "deactivated" })).status).toBe(204);
      expect(failure((await signInWith({ sub, email: person.email })).callback)).toBe("deactivated");
    });

    it("does not let the provider name a bot or service account", async () => {
      await configure();
      const bot = await db().query(`SELECT email FROM users WHERE is_bot LIMIT 1`);
      if (!bot.rowCount) return; // none in this workspace; nothing to try
      expect(failure((await signInWith({ sub: unique("sub"), email: bot.rows[0].email })).callback)).not.toBe(null);
    });

    it("shows the provider's refusal as 'denied'", async () => {
      await configure();
      const { callback } = await signInWith({ authorizeError: "access_denied" });
      expect(failure(callback)).toBe("denied");
    });

    it("fails safely when the token exchange fails", async () => {
      await configure();
      const person = await createUser("member");
      expect(failure((await signInWith({ email: person.email, tokenStatus: 500 })).callback)).toBe("failed");
    });
  });

  describe("forged and mistaken ID tokens", () => {
    const person = async () => {
      await configure();
      return createUser("member");
    };
    const rejected = async (over: Scenario) => {
      const who = await person();
      // A control first: the same flow with an honest token succeeds, so a refusal below is about the token, not a broken flow.
      const honest = await createUser("member");
      landedAt((await signInWith({ sub: unique("sub"), email: honest.email })).callback);
      const { callback } = await signInWith({ sub: unique("sub"), email: who.email, ...over });
      expect(failure(callback)).toBe("failed");
      const linked = await db().query(`SELECT 1 FROM sso_identities WHERE user_id = $1`, [who.id]);
      expect(linked.rowCount, "a rejected token must not link anyone").toBe(0);
    };

    it("rejects a token issued for another sign-in (wrong nonce)", () => rejected({ nonce: "a-nonce-from-some-other-login" }));
    it("rejects a token with no nonce", () => rejected({ nonce: null }));
    it("rejects a token issued to a different client (wrong audience)", () => rejected({ aud: "some-other-application" }));
    it("rejects a token from a different issuer", () => rejected({ iss: "https://evil.example/issuer" }));
    it("rejects an expired token", () => rejected({ expiresIn: -3600 }));
    it("rejects a token signed with a key the provider never published", () => rejected({ signedBy: "stranger" }));
    it("rejects an unsigned token (alg none)", () => rejected({ signedBy: "none" }));
    it("rejects a token 'signed' with the public key as an HMAC secret", () => rejected({ signedBy: "hmac-with-public-key" }));
  });

  describe("the callback", () => {
    it("refuses a browser that did not start the sign-in (no cookie, or someone else's)", async () => {
      await configure();
      const person = await createUser("member");
      const scenario = { sub: unique("sub"), email: person.email };
      expect(failure((await signInWith(scenario, { cookie: () => "" })).callback)).toBe("expired");
      expect(failure((await signInWith(scenario, { cookie: () => "helix_sso=somebody-elses-state" })).callback)).toBe("expired");
    });

    it("refuses a state it never issued", async () => {
      await configure();
      const person = await createUser("member");
      const { callback } = await signInWith({ sub: unique("sub"), email: person.email }, { state: () => "made-up-state", cookie: () => "helix_sso=made-up-state" });
      expect(failure(callback)).toBe("expired");
    });

    it("works once: replaying the same callback does not sign in again", async () => {
      await configure();
      const person = await createUser("member");
      const flow = await signInWith({ sub: unique("sub"), email: person.email });
      landedAt(flow.callback);
      const replay = await api("GET", `/auth/sso/callback?code=${flow.code}&state=${flow.state}`, { cookie: flow.cookie, ip: newIp() });
      expect(failure(replay)).toBe("expired");
    });

    it("refuses a code the provider did not issue", async () => {
      await configure();
      const person = await createUser("member");
      const { callback } = await signInWith({ sub: unique("sub"), email: person.email }, { code: () => "forged-code" });
      expect(failure(callback)).toBe("failed");
    });

    it("refuses a callback with no code or no state", async () => {
      await configure();
      expect(failure(await api("GET", "/auth/sso/callback", { ip: newIp() }))).toBe("expired");
      expect(failure(await api("GET", "/auth/sso/callback?code=x", { ip: newIp() }))).toBe("expired");
    });

    it("only lands on paths inside the app: a link cannot send a signed-in person elsewhere", async () => {
      await configure();
      const person = await createUser("member");
      for (const next of ["//evil.example/x", "https://evil.example/", "/\\evil.example", "javascript:alert(1)"]) {
        const { callback } = await signInWith({ sub: unique("sub"), email: person.email }, { next });
        expect(landedAt(callback), next).toBe("/workspace");
      }
    });
  });

  describe("when single sign-on is required", () => {
    it("switches passwords off for everyone but the owner, and says so", async () => {
      await configure();
      const member = await createUser("member");
      expect((await boss.put("/admin/sso", settings({ enforced: true }))).status).toBe(200);

      expect((await api("GET", "/auth/sso/options")).data.enforced).toBe(true);
      const refused = await api("POST", "/auth/login", { body: { email: member.email, password: member.password }, ip: newIp() });
      expect(refused.status).toBe(403);
      expect(refused.data.code).toBe("sso_required");
      // The owner can always get in with a password: the provider may be down.
      expect((await api("POST", "/auth/login", { body: { email: "owner@test.helix.invalid", password: "owner-test-password-1" }, ip: newIp() })).status).toBe(200);
      // And single sign-on itself still works for the member.
      landedAt((await signInWith({ sub: unique("sub"), email: member.email })).callback);
      await configure({ enforced: false });
    });
  });
});
