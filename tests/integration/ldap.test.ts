import { spawnSync } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { base32Decode, hotp } from "@server/lib/totp";
import { api, clearPasswordLimits, clearSecurityCounters, createUser, db, lockAccount, newIp, owner, request, signIn, unique, Client } from "./helpers";
import { addPerson, ADMIN_DN, ADMIN_PASSWORD, BASE, changePassword, directoryAdmin, directoryAvailable, directoryCa, ensurePeopleUnit, PEOPLE, removeAddedPeople, removePerson, unrelatedCa } from "./ldap-directory";

const FILTER = "(&(objectClass=inetOrgPerson)(|(mail={{username}})(uid={{username}})))";
const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  enforced: false,
  autoCreate: false,
  url: "ldap://127.0.0.1:1389",
  startTls: false,
  caPem: null,
  bindDn: ADMIN_DN,
  bindPassword: ADMIN_PASSWORD,
  userBase: PEOPLE,
  userFilter: FILTER,
  emailAttribute: "mail",
  nameAttribute: "cn",
  titleAttribute: "title",
  departmentAttribute: "departmentNumber",
  sessionHours: 24,
  ...over,
});

const available = await directoryAvailable();
const email = (label: string) => `${unique(label)}@ldap.test.helix.invalid`;
const login = (address: string, password: string, ip = newIp()) => api("POST", "/auth/login", { body: { email: address, password }, ip });

describe.skipIf(!available)("LDAP sign-in", () => {
  let boss: Client;
  const configure = async (over: Record<string, unknown> = {}) => {
    const reply = await boss.put("/admin/ldap", settings(over));
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
  };

  beforeEach(clearPasswordLimits);

  beforeAll(async () => {
    boss = await owner();
    await ensurePeopleUnit();
    await db().query(`DELETE FROM ldap_providers`);
  });
  afterAll(async () => {
    await db().query(`DELETE FROM ldap_providers`);
    await db().query(`DELETE FROM users WHERE email LIKE '%@ldap.test.helix.invalid'`);
    await removeAddedPeople();
    await clearSecurityCounters();
  });

  describe("the settings", () => {
    it("start empty, and are for people who can manage authentication", async () => {
      expect((await boss.get("/admin/ldap")).data.settings).toBeNull();
      const member = await (await createUser("member")).signIn();
      for (const call of [() => member.get("/admin/ldap"), () => member.put("/admin/ldap", settings()), () => member.post("/admin/ldap/test", { settings: settings() }), () => member.post("/admin/ldap/test-user", { settings: settings(), username: "x" })]) {
        expect((await call()).status).toBe(403);
      }
    });

    it("are checked: address, encryption, filter, names, certificate", async () => {
      const refused = async (over: Record<string, unknown>, status = 422) => {
        const reply = await boss.put("/admin/ldap", settings(over));
        expect(reply.status, JSON.stringify(over)).toBe(status);
        return reply.data.message as string;
      };
      expect(await refused({ url: "http://dir.example.com" })).toMatch(/ldaps:\/\/|ldap:\/\//);
      expect(await refused({ url: "ldap://user:pw@dir.example.com" })).toMatch(/address/);
      expect(await refused({ userFilter: "(mail=ada)" })).toMatch(/\{\{username\}\}/);
      expect(await refused({ userFilter: "(mail={{username}}" })).toMatch(/parenthes/);
      expect(await refused({ bindDn: "admin" })).toMatch(/distinguished name/);
      expect(await refused({ userBase: "people" })).toMatch(/distinguished name/);
      expect(await refused({ url: "ldaps://dir.example.com", startTls: true })).toMatch(/STARTTLS/);
      expect(await refused({ caPem: "not a certificate" })).toMatch(/PEM/);
      expect(await refused({ enabled: false, enforced: true })).toMatch(/Turn on/);
      await refused({ emailAttribute: "mail; drop" }, 400);
      await refused({ sessionHours: 0 }, 400);
      await refused({ sessionHours: 5000 }, 400);
      expect((await boss.get("/admin/ldap")).data.settings).toBeNull(); // nothing was saved by any of that
    });

    it("need the service account's password the first time", async () => {
      const { bindPassword, ...withoutPassword } = settings();
      void bindPassword;
      const reply = await boss.put("/admin/ldap", withoutPassword);
      expect(reply.status).toBe(422);
      expect(reply.data.message).toMatch(/password/i);
    });

    it("are saved with the password encrypted — and never sent back", async () => {
      await configure();
      const got = (await boss.get("/admin/ldap")).data;
      expect(got.settings).toMatchObject({ enabled: true, url: "ldap://127.0.0.1:1389", hasBindPassword: true, userBase: PEOPLE });
      expect(JSON.stringify(got)).not.toContain(ADMIN_PASSWORD);
      const stored = (await db().query(`SELECT bind_password_enc FROM ldap_providers`)).rows[0].bind_password_enc as string;
      expect(stored).toMatch(/^v2\./);
      expect(stored).not.toContain(ADMIN_PASSWORD);
      const audit = (await db().query(`SELECT target FROM audit_log WHERE action = 'ldap.settings_updated' ORDER BY created_at DESC LIMIT 1`)).rows[0].target as string;
      expect(audit).not.toContain(ADMIN_PASSWORD);
    });

    it("do not reuse the saved password for another directory: a new address needs the password typed again", async () => {
      const { bindPassword, ...elsewhere } = settings({ url: "ldaps://elsewhere.invalid:636" });
      void bindPassword;
      const saved = await boss.put("/admin/ldap", elsewhere);
      expect(saved.status).toBe(422);
      const tried = await boss.post("/admin/ldap/test", { settings: elsewhere });
      expect(tried.status).toBe(422);
      expect(tried.data.message).toMatch(/password/i);
      const triedUser = await boss.post("/admin/ldap/test-user", { settings: elsewhere, username: "anyone" });
      expect(triedUser.status).toBe(422);
      // another service account on the same address is another credential too
      const { bindPassword: p2, ...otherAccount } = settings({ bindDn: "cn=someone-else,dc=example,dc=org" });
      void p2;
      expect((await boss.put("/admin/ldap", otherAccount)).status).toBe(422);
      await configure();
    });

    it("keep the saved password when it is left blank", async () => {
      const { bindPassword, ...blank } = settings({ sessionHours: 12 });
      void bindPassword;
      expect((await boss.put("/admin/ldap", blank)).status).toBe(200);
      const person = await addPerson({ mail: email("keep") });
      const reply = await boss.post("/admin/ldap/test-user", { settings: blank, username: person.mail });
      expect(reply.data.found).toBe(true); // still able to search: the saved password was used
      await configure();
    });
  });

  describe("testing from the admin screen", () => {
    it("reaches the directory, signs in the service account and finds the base", async () => {
      const reply = await boss.post("/admin/ldap/test", { settings: settings() });
      expect(reply.status).toBe(200);
      expect(reply.data.ok).toBe(true);
    });

    it("says what is wrong, without ever echoing a password", async () => {
      const cases: [Record<string, unknown>, number, RegExp][] = [
        [{ bindPassword: "definitely-not-it" }, 422, /service account/],
        [{ bindDn: "cn=nobody,dc=helix,dc=test" }, 422, /service account/],
        [{ url: "ldap://127.0.0.1:1" }, 502, /connect/i],
        [{ url: "ldap://169.254.169.254:389" }, 422, /not allowed/],
        [{ url: "ldap://0.0.0.0:389" }, 422, /not allowed/],
        [{ userBase: "ou=nowhere,dc=helix,dc=test" }, 422, /search base/i],
      ];
      for (const [over, status, message] of cases) {
        const reply = await boss.post("/admin/ldap/test", { settings: settings(over) });
        expect(reply.status, JSON.stringify(over)).toBe(status);
        expect(reply.data.message, JSON.stringify(over)).toMatch(message);
        expect(JSON.stringify(reply.data)).not.toContain(ADMIN_PASSWORD);
        expect(JSON.stringify(reply.data)).not.toContain("definitely-not-it");
      }
    });

    it("shows what would be read from a person, and whether their password works", async () => {
      const person = await addPerson({ mail: email("show"), name: "Grace Hopper", title: "Admiral", department: "Navy" });
      const found = (await boss.post("/admin/ldap/test-user", { settings: settings(), username: person.mail })).data;
      expect(found).toMatchObject({ found: true, dn: person.dn, email: person.mail, name: "Grace Hopper", title: "Admiral", department: "Navy", passwordOk: null });
      expect((await boss.post("/admin/ldap/test-user", { settings: settings(), username: person.uid, password: person.password })).data.passwordOk).toBe(true);
      expect((await boss.post("/admin/ldap/test-user", { settings: settings(), username: person.uid, password: "wrong-password-1" })).data.passwordOk).toBe(false);
      expect((await boss.post("/admin/ldap/test-user", { settings: settings(), username: "nobody-0000" })).data).toEqual({ found: false });
      expect(JSON.stringify(found)).not.toContain(person.password);
    });

    it("refuses to guess when two people match one name", async () => {
      const mail = email("twin");
      await addPerson({ mail });
      await addPerson({ mail });
      const reply = await boss.post("/admin/ldap/test-user", { settings: settings(), username: mail });
      expect(reply.status).toBe(502);
      expect(reply.data.code).toBe("ldap_ambiguous");
    });

    it("cannot be steered by what is typed: injection attempts match nobody", async () => {
      await addPerson({ mail: email("a") });
      await addPerson({ mail: email("b") });
      for (const attack of ["*", "*)(uid=*", "x)(|(mail=*", "a*", ")(objectClass=*))(|(uid=*", "\\2a", "*)(&", "uid=*", "*)(|(userPassword=*"]) {
        const reply = await boss.post("/admin/ldap/test-user", { settings: settings(), username: attack });
        expect(reply.status, attack).toBe(200);
        expect(reply.data, attack).toEqual({ found: false });
      }
    });
  });

  describe("encryption", () => {
    const ca = directoryCa();

    it("works with STARTTLS and the right CA", async () => {
      const reply = await boss.post("/admin/ldap/test", { settings: settings({ url: "ldap://localhost:1389", startTls: true, caPem: ca }) });
      expect(reply.status, JSON.stringify(reply.data)).toBe(200);
    });

    it("works with ldaps:// and the right CA", async () => {
      const reply = await boss.post("/admin/ldap/test", { settings: settings({ url: "ldaps://localhost:1636", caPem: ca }) });
      expect(reply.status, JSON.stringify(reply.data)).toBe(200);
    });

    it("refuses a certificate from an authority it was not told to trust", async () => {
      for (const over of [{ url: "ldap://localhost:1389", startTls: true }, { url: "ldaps://localhost:1636" }, { url: "ldaps://localhost:1636", caPem: unrelatedCa() }]) {
        const reply = await boss.post("/admin/ldap/test", { settings: settings(over) });
        expect(reply.status, JSON.stringify(Object.keys(over))).toBe(502);
        expect(reply.data.message).toMatch(/certificate/i);
      }
    });

    it("refuses a certificate made for a different name", async () => {
      const reply = await boss.post("/admin/ldap/test", { settings: settings({ url: "ldaps://127.0.0.1:1636", caPem: ca }) });
      expect(reply.status).toBe(502);
      expect(reply.data.message).toMatch(/certificate|name/i);
    });
  });

  describe("signing in", () => {
    it("never signs in the owner through the directory, even when it vouches for the owner's address", async () => {
      await configure();
      const boss = await owner();
      const ownerEmail = (await boss.get("/auth/me")).data.email as string;
      const person = await addPerson({ mail: ownerEmail, name: "Not The Owner" });
      // the directory's password for that address does not sign anyone in as the owner (no auth, no link, no change of name)
      expect((await login(ownerEmail, person.password)).status).toBe(401);
      const row = (await db().query(`SELECT auth_source, display_name FROM users WHERE id = $1`, [boss.userId])).rows[0];
      expect(row.auth_source).not.toBe("ldap");
      expect(row.display_name).not.toBe("Not The Owner");
    });

    it("does not link the directory to an account whose address was only claimed, until an administrator confirms it", async () => {
      await configure();
      const squatter = await createUser("member");
      const squatterClient = await squatter.signIn();
      const person = await addPerson({ mail: `${unique("newhire")}@test.helix.invalid`, name: "The Real Hire" });
      expect((await squatterClient.put("/users/me/email", { email: person.mail, password: squatter.password })).status).toBe(200);
      // the real person types the directory password for their address: it is not the squatter's account they get
      expect((await login(person.mail, person.password)).status).toBe(401);
      expect((await db().query(`SELECT auth_source, display_name FROM users WHERE id = $1`, [squatter.id])).rows[0].auth_source).not.toBe("ldap");
      const admin = await (await createUser("admin")).signIn();
      expect((await admin.put(`/admin/users/${squatter.id}/email-verified`, { verified: true })).status).toBe(204);
      expect((await login(person.mail, person.password)).status).toBe(200);
    });

    it("checks the directory's password for an existing account, links it, and never stores that password", async () => {
      await configure();
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email, name: "Linked Person", title: "Analyst", department: "Finance" });
      // An older, cheaper local hash: the kind a sign-in normally redoes at the current cost using the password
      // just typed. For a directory sign-in that password is the DIRECTORY's, and must never be hashed into here.
      const salt = randomBytes(16);
      const legacy = `scrypt$${salt.toString("hex")}$${scryptSync(user.password, salt, 64).toString("hex")}`;
      await db().query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [user.id, legacy]);
      const before = legacy;

      const reply = await login(user.email, person.password);
      expect(reply.status).toBe(200);
      expect(reply.data.user.email).toBe(user.email);
      expect(reply.cookie).toMatch(/^helix_session=./);

      const row = (await db().query(`SELECT auth_source, password_hash, display_name, title, department FROM users WHERE id = $1`, [user.id])).rows[0];
      expect(row).toMatchObject({ auth_source: "ldap", display_name: "Linked Person", title: "Analyst", department: "Finance" });
      expect(row.password_hash).toBe(before); // untouched: the directory password was not stored or hashed
      // the audit entry is written just after the reply, so wait for it rather than race it
      let audited = 0;
      for (let attempt = 0; attempt < 20 && audited === 0; attempt++) {
        audited = (await db().query(`SELECT 1 FROM audit_log WHERE action = 'auth.ldap_login' AND target = $1`, [user.email])).rowCount ?? 0;
        if (audited === 0) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(audited).toBe(1);
      // the local password still works while LDAP is optional (and is upgraded by THAT sign-in, as usual)
      expect((await user.signIn()).userId).toBe(user.id);
    });

    it("answers a wrong password, an unknown person and an empty password without revealing which", async () => {
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      const wrong = await login(user.email, "not-the-password-xx");
      const unknown = await login(email("ghost"), "not-the-password-xx");
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.data).toEqual(unknown.data);
      expect(wrong.cookie).toBe("");
      expect((await login(user.email, "")).status).toBe(400); // an empty password is never sent to the directory
      expect((await login(user.email, " ")).status).toBe(401);
      expect((await login(user.email, "x".repeat(600))).status).toBe(400);
      expect(person.password).toBeTruthy();
    });

    it("cannot be steered by what is typed as an address", async () => {
      const mail = email("target");
      await addPerson({ mail });
      for (const attack of ["*@ldap.test.helix.invalid", "t*@ldap.test.helix.invalid", `${mail.split("@")[0]}*@ldap.test.helix.invalid`]) {
        const reply = await login(attack, "whatever-password-1");
        expect(reply.status, attack).toBeGreaterThanOrEqual(400);
        expect(reply.status, attack).toBeLessThan(500);
        expect(reply.cookie, attack).toBe("");
      }
    });

    it("makes an account for someone the directory vouches for — when the workspace says so", async () => {
      await configure({ autoCreate: false });
      const stranger = await addPerson({ mail: email("new") });
      expect((await login(stranger.mail, stranger.password)).status).toBe(401);
      expect((await db().query(`SELECT 1 FROM users WHERE email = $1`, [stranger.mail])).rowCount).toBe(0);

      await configure({ autoCreate: true });
      const person = await addPerson({ mail: email("Fresh").toUpperCase().replace("@LDAP.TEST.HELIX.INVALID", "@ldap.test.helix.invalid"), name: "Fresh Hire", title: "Designer", department: "Design" });
      const reply = await login(person.mail.toLowerCase(), person.password);
      expect(reply.status, JSON.stringify(reply.data)).toBe(200);
      const row = (await db().query(`SELECT id, role, auth_source, display_name, title, department, email FROM users WHERE lower(email) = $1`, [person.mail.toLowerCase()])).rows[0];
      expect(row).toMatchObject({ role: "member", auth_source: "ldap", display_name: "Fresh Hire", title: "Designer", department: "Design" });
      expect((await db().query(`SELECT 1 FROM channel_members m JOIN channels c ON c.id = m.channel_id WHERE m.user_id = $1 AND c.name = 'general'`, [row.id])).rowCount).toBe(1);
      expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'ldap.user_created' AND target LIKE $1`, [`${person.mail.toLowerCase()}%`])).rowCount).toBe(1);

      // The directory's password was not kept: with LDAP off, it opens nothing.
      await configure({ enabled: false, autoCreate: false });
      expect((await login(person.mail.toLowerCase(), person.password)).status).toBe(401);
      await configure({ autoCreate: false });
    });

    it("signs a deactivated account out of reach — after the password is proven, like any other", async () => {
      await configure();
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      await boss.put(`/admin/users/${user.id}/status`, { status: "deactivated" });
      const reply = await login(user.email, person.password);
      expect(reply.status).toBe(403);
      expect(reply.data.code).toBe("account_deactivated");
      expect(reply.cookie).toBe("");
    });

    it("follows the directory: a changed password works, the old one does not, a removed person cannot sign in", async () => {
      await configure({ enforced: true });
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      expect((await login(user.email, person.password)).status).toBe(200);
      const old = person.password;
      await changePassword(person, "a-new-directory-password-7");
      expect((await login(user.email, old)).status).toBe(401);
      expect((await login(user.email, person.password)).status).toBe(200);
      await removePerson(person.dn);
      expect((await login(user.email, person.password)).status).toBe(401);
      expect((await login(user.email, user.password)).status).toBe(401); // enforced: the local password is not an alternative
      await configure();
    });

    it("does not let a name that points at someone else's entry sign into this account", async () => {
      await configure();
      const user = await createUser("member");
      // the directory entry found for this address belongs to a person whose mail is different
      const imposter = await addPerson({ mail: email("someone-else"), uid: user.email });
      expect((await login(user.email, imposter.password)).status).toBe(401);
      expect((await user.signIn()).userId).toBe(user.id); // and the real account is untouched
    });

    it("limits guessing with the same lockout as any password — then an administrator unlocks", async () => {
      await configure();
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      await lockAccount(user.email);
      expect((await login(user.email, person.password)).status).toBe(429);
      expect((await boss.post(`/admin/users/${user.id}/unlock`)).status).toBe(204);
      expect((await login(user.email, person.password)).status).toBe(200);
    });

    it("still asks for the second factor, and still obeys the workspace requirement", async () => {
      await configure();
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      const session = await user.signIn();
      const setup = await session.post("/users/me/two-factor/setup", { password: user.password });
      await session.post("/users/me/two-factor/enable", { code: hotp(base32Decode(setup.data.secret), Math.floor(Date.now() / 30000)) });
      const reply = await login(user.email, person.password);
      expect(reply.status).toBe(403);
      expect(reply.data.code).toBe("two_factor_required");
      expect(reply.cookie).toBe("");
    });
  });

  describe("protecting the people in the directory", () => {
    it("stops asking the directory after four wrong passwords, so a flood cannot lock someone out of the company", async () => {
      await configure({ enforced: true });
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      for (let i = 0; i < 4; i++) expect((await login(user.email, `wrong-password-${i}`)).status).toBe(401);
      // The directory has had its allowance of wrong guesses for this person. It is not contacted again —
      // so even the right password is refused for now, and nothing more reaches their directory account.
      const countBefore = (await db().query(`SELECT 1 FROM audit_log WHERE action = 'auth.ldap_login' AND target = $1`, [user.email])).rowCount;
      expect((await login(user.email, person.password)).status).toBe(401);
      expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'auth.ldap_login' AND target = $1`, [user.email])).rowCount).toBe(countBefore);

      // an administrator's unlock gives the allowance back
      expect((await boss.post(`/admin/users/${user.id}/unlock`)).status).toBe(409); // not locked by Helix's own (more generous) limit yet
      await clearSecurityCounters();
      expect((await login(user.email, person.password)).status).toBe(200);
      await configure();
    });

    it("counts only wrong passwords — not unknown people, and not an outage", async () => {
      await configure({ enforced: true });
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      await configure({ enforced: true, url: "ldap://127.0.0.1:1" });
      for (let i = 0; i < 6; i++) expect((await login(user.email, "whatever-password-1")).status).toBe(503);
      await configure({ enforced: true });
      expect((await login(user.email, person.password)).status).toBe(200); // the outage used up none of the allowance
      await configure();
    });

    it("a correct sign-in clears the count", async () => {
      await configure({ enforced: true });
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < 3; i++) await login(user.email, `wrong-${round}-${i}-password`);
        expect((await login(user.email, person.password)).status).toBe(200);
      }
      await configure();
    });
  });

  describe("requiring the directory", () => {
    it("turns off a member's local password — but the owner always keeps theirs", async () => {
      await configure({ enforced: true });
      const member = await createUser("member");
      const person = await addPerson({ mail: member.email });
      const local = await login(member.email, member.password);
      expect(local.status).toBe(401);
      expect(local.cookie).toBe("");
      expect((await login(member.email, person.password)).status).toBe(200);
      expect((await signIn("owner@test.helix.invalid", "owner-test-password-1", {}, newIp())).userId).toBeTruthy();
      await configure();
    });

    it("says so when the directory cannot be reached — for members; the owner is unaffected; without the requirement, local passwords still work", async () => {
      await configure({ enforced: true, url: "ldap://127.0.0.1:1" });
      const member = await createUser("member");
      await addPerson({ mail: member.email });
      const down = await login(member.email, member.password);
      expect(down.status).toBe(503);
      expect(down.data.code).toBe("directory_unavailable");
      expect(down.cookie).toBe("");
      expect((await signIn("owner@test.helix.invalid", "owner-test-password-1", {}, newIp())).userId).toBeTruthy();
      // an outage is not a wrong password: it does not count toward a lockout
      for (let i = 0; i < 12; i++) await login(member.email, member.password);
      await configure({ enforced: true, url: "ldap://127.0.0.1:1389" });
      expect((await login(member.email, member.password)).status).toBe(401); // refused as a wrong password would be — but NOT locked out (that would be 429)

      await configure({ enforced: false, url: "ldap://127.0.0.1:1" });
      expect((await login(member.email, member.password)).status).toBe(200); // optional: falls back to the local password
      await configure();
    });

    it("works over STARTTLS with real certificate checking — and fails closed with the wrong authority", async () => {
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      await configure({ enforced: true, url: "ldap://localhost:1389", startTls: true, caPem: directoryCa() });
      expect((await login(user.email, person.password)).status).toBe(200);
      await configure({ enforced: true, url: "ldap://localhost:1389", startTls: true, caPem: unrelatedCa() });
      expect((await login(user.email, person.password)).status).toBe(503);
      await configure();
    });
  });

  describe("sessions", () => {
    it("last no longer than the directory check interval — for directory-managed people only", async () => {
      await configure({ sessionHours: 2 });
      const managed = await createUser("member");
      const person = await addPerson({ mail: managed.email });
      const reply = await login(managed.email, person.password);
      expect(reply.status).toBe(200);
      // the newest session is the one just made
      const hours = async () => Number((await db().query(`SELECT extract(epoch FROM expires_at - now())/3600 AS h FROM sessions ORDER BY created_at DESC LIMIT 1`)).rows[0].h);
      expect(await hours()).toBeLessThanOrEqual(2.01);
      expect(await hours()).toBeGreaterThan(1.9);

      const plain = await createUser("member"); // not in the directory: the workspace's own length
      await plain.signIn();
      expect(await hours()).toBeGreaterThan(24);
      await configure();
    });
  });

  describe("signing in with a username", () => {
    it("finds the account through the directory, with the same checks as an email", async () => {
      await configure({ autoCreate: false });
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email, name: "Named Person" });
      const ok = await login(person.uid, person.password);
      expect(ok.status, JSON.stringify(ok.data)).toBe(200);
      expect(ok.data.user.email).toBe(user.email);
      expect((await db().query(`SELECT auth_source FROM users WHERE id = $1`, [user.id])).rows[0].auth_source).toBe("ldap");

      // wrong password, unknown name and a name with no account all look the same
      const wrong = await login(person.uid, "not-the-password");
      const unknown = await login("nobody-here", "whatever-pass");
      const noAccount = await addPerson({ mail: email("noacct") });
      const none = await login(noAccount.uid, noAccount.password); // vouched for, but the workspace does not make accounts
      for (const reply of [wrong, unknown, none]) {
        expect(reply.status).toBe(401);
        expect(reply.data.message).toBe(wrong.data.message);
      }
      expect((await db().query(`SELECT 1 FROM users WHERE email = $1`, [noAccount.mail])).rowCount).toBe(0);
    });

    it("makes the account when the workspace says so, and does nothing with the directory off", async () => {
      await configure({ autoCreate: true });
      const person = await addPerson({ mail: email("byname"), name: "By Name" });
      expect((await login(person.uid, person.password)).status).toBe(200);
      expect((await db().query(`SELECT auth_source FROM users WHERE email = $1`, [person.mail])).rows[0].auth_source).toBe("ldap");
      await configure({ enabled: false, autoCreate: false });
      expect((await login(person.uid, person.password)).status).toBe(401);
      await configure({ autoCreate: false });
    });

    it("never lets a username open a local password, and refuses odd names", async () => {
      await configure({ enabled: false });
      const user = await createUser("member");
      const local = user.email.split("@")[0];
      expect((await login(local, user.password)).status).toBe(401);
      for (const odd of ["a b", "x*", "a)(uid=*", "a@", ""]) {
        expect((await login(odd, "password-x")).status, odd).toBe(400);
      }
      await configure();
    });
  });

  describe("several servers", () => {
    it("uses the next one when the first is down, for sign-in and for the test button", async () => {
      await configure({ enforced: true, url: "ldap://127.0.0.1:1 ldap://127.0.0.1:1389" }); // nothing listens on port 1
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      expect((await login(user.email, person.password)).status).toBe(200);
      const tested = await boss.post("/admin/ldap/test", { settings: settings({ url: "ldap://127.0.0.1:1, ldap://127.0.0.1:1389" }) });
      expect(tested.status, JSON.stringify(tested.data)).toBe(200);
      await configure();
    });

    it("says the directory is unavailable when every server is down, and refuses a list that is too long", async () => {
      await configure({ enforced: true, url: "ldap://127.0.0.1:1 ldap://127.0.0.1:2" });
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      const reply = await login(user.email, person.password);
      expect(reply.status).toBe(503); // "directory unavailable", not a wrong password
      const many = Array.from({ length: 6 }, (_, i) => `ldaps://d${i}.example.com`).join(" ");
      const refused = await boss.put("/admin/ldap", settings({ url: many }));
      expect(refused.status).toBe(422);
      expect(refused.data.message).toMatch(/at most 5/);
      await configure();
    });
  });

  describe("people who leave the directory", () => {
    /** Runs the real background check, once, against the test database and directory. */
    const sync = () => {
      const run = spawnSync("npx", ["tsx", "-e", "import('./server/jobs/directory-sync.ts').then((m) => m.runDirectorySync()).then((r) => { console.log('RESULT ' + JSON.stringify(r)); process.exit(0); })"], { env: process.env, encoding: "utf8", timeout: 120_000 });
      const found = /RESULT (.*)/.exec(`${run.stdout}${run.stderr}`);
      expect(found, `${run.stdout}${run.stderr}`).toBeTruthy();
      return JSON.parse((found as RegExpExecArray)[1]) as { checked: number; signedOut: number; skipped: string[] };
    };
    const signedInVia = async (over: Record<string, unknown> = {}) => {
      await configure(over);
      const user = await createUser("member");
      const person = await addPerson({ mail: user.email });
      const reply = await login(user.email, person.password);
      expect(reply.status).toBe(200);
      return { user, person, client: new Client(reply.cookie, reply.data.user.id) };
    };

    it("are signed out at the next check, and the others are left alone", async () => {
      const leaver = await signedInVia();
      const stayer = await signedInVia();
      expect((await leaver.client.get("/auth/me")).status).toBe(200);
      await removePerson(leaver.person.dn);

      const result = sync();
      expect(result.signedOut).toBeGreaterThanOrEqual(1);
      expect((await leaver.client.get("/auth/me")).status).toBe(401);
      expect((await stayer.client.get("/auth/me")).status).toBe(200);
      const audit = await db().query(`SELECT target FROM audit_log WHERE action = 'ldap.signed_out_removed' AND actor_id = $1`, [leaver.user.id]);
      expect(audit.rows[0].target).toContain("no longer in the directory");
      // the account itself is untouched
      expect((await db().query(`SELECT account_status FROM users WHERE id = $1`, [leaver.user.id])).rows[0].account_status).not.toBe("deactivated");
      await configure();
    });

    it("never signs out the owner, or someone who is not managed by the directory", async () => {
      await configure();
      const local = await (await createUser("member")).signIn(); // local password, not linked to the directory
      const bossClient = await owner();
      sync();
      expect((await local.get("/auth/me")).status).toBe(200);
      expect((await bossClient.get("/auth/me")).status).toBe(200);
    });

    it("concludes nothing when the directory cannot be reached or read", async () => {
      const person = await signedInVia();
      // Only this person has a live directory session, so the "too many missing" safety stop cannot be what saves them.
      await db().query(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE auth_source = 'ldap' AND id <> $1)`, [person.user.id]);
      await removePerson(person.person.dn);
      await configure({ url: "ldap://127.0.0.1:1" });
      const down = sync();
      expect(down.signedOut).toBe(0);
      expect(down.skipped.join(" ")).toMatch(/could not connect/i);
      expect((await person.client.get("/auth/me")).status).toBe(200); // still signed in: nobody knows
      await configure({ userBase: "ou=nowhere,dc=example,dc=org" });
      expect(sync().signedOut).toBe(0);
      expect((await person.client.get("/auth/me")).status).toBe(200);
      await configure();
    });
  });

  it("is reachable from the test helper without a session being needed (sanity)", async () => {
    expect((await request("GET", "/api/v1/admin/ldap")).status).toBe(401);
    expect((await (await directoryAdmin()).search(BASE, { scope: "base", filter: "(objectClass=*)" })).searchEntries.length).toBe(1);
  });
});
