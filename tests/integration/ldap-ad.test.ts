import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, clearPasswordLimits, createUser, db, newIp, owner, unique, type Client } from "./helpers";

/**
 * LDAP against Active Directory's own behaviour, using Samba as the domain controller (a real AD implementation):
 * sAMAccountName and userPrincipalName sign-in, disabled accounts, and nested groups. Slow (it starts a domain
 * controller), so it runs only when asked:
 *
 *   LDAP_AD=1 npm run test:integration -- ldap-ad
 *
 * Needs Docker. Builds tests/ldap/samba into the image `helix-samba-ad` the first time.
 */
const ON = process.env.LDAP_AD === "1";
const NAME = "helix-samba-ad-test";
const PORT = 39000 + Math.floor(Math.random() * 500);
const BASE_DN = "DC=helix,DC=test";
const USERS = `CN=Users,${BASE_DN}`;
const ADMIN = `CN=Administrator,${USERS}`;
const ADMIN_PASSWORD = "Adm1n-Interop-pw!";

const tool = (...args: string[]) => execFileSync("docker", ["exec", NAME, "samba-tool", ...args], { stdio: ["ignore", "pipe", "pipe"] }).toString();
const strongPassword = () => `Zx9!-${randomBytes(6).toString("hex")}-Qw`;
const login = (address: string, password: string) => api("POST", "/auth/login", { body: { email: address, password }, ip: newIp() });

const FILTER = "(&(objectClass=user)(objectCategory=person)(|(sAMAccountName={{username}})(userPrincipalName={{username}})(mail={{username}})))";
const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true, enforced: false, autoCreate: false, url: `ldap://127.0.0.1:${PORT}`, startTls: false, caPem: null,
  bindDn: ADMIN, bindPassword: ADMIN_PASSWORD, userBase: USERS, userFilter: FILTER, emailAttribute: "mail", nameAttribute: "displayName",
  titleAttribute: "title", departmentAttribute: "department", sessionHours: 24, groupBase: USERS, ...over,
});

describe.skipIf(!ON)("LDAP with Active Directory (Samba)", () => {
  let boss: Client;
  const roles: Record<string, string> = {};
  const made: string[] = [];
  const configure = async (over: Record<string, unknown> = {}) => {
    const reply = await boss.put("/admin/ldap", settings(over));
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
  };
  const roleOf = async (userId: string) => (await db().query(`SELECT r.kind FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [userId])).rows[0]?.kind as string | null;

  /** A person in the domain and an account of ours on the same address. */
  async function person() {
    const user = await createUser("member");
    const account = unique("ad").replace(/[^a-z0-9]/gi, "").slice(0, 18);
    const password = strongPassword();
    tool("user", "create", account, password, `--mail-address=${user.email}`, `--given-name=Domain`, `--surname=${account}`, "--use-username-as-cn");
    made.push(account);
    return { user, account, password };
  }

  beforeEach(clearPasswordLimits);
  beforeAll(async () => {
    execFileSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
    try { execFileSync("docker", ["image", "inspect", "helix-samba-ad"], { stdio: "ignore" }); }
    catch { execFileSync("docker", ["build", "-t", "helix-samba-ad", "tests/ldap/samba"], { stdio: "ignore" }); }
    execFileSync("docker", ["run", "-d", "--name", NAME, "--privileged", "-p", `127.0.0.1:${PORT}:389`, "helix-samba-ad"], { stdio: "ignore" });
    let up = false;
    for (let i = 0; i < 120 && !up; i += 1) {
      try { execFileSync("docker", ["exec", NAME, "ldbsearch", "-H", "ldap://127.0.0.1", "-U", `administrator%${ADMIN_PASSWORD}`, "-b", BASE_DN, "-s", "base", "dn"], { stdio: "ignore" }); up = true; } catch { await new Promise((r) => setTimeout(r, 2000)); }
    }
    if (!up) throw new Error(`the domain controller did not start: ${execFileSync("docker", ["logs", "--tail", "15", NAME]).toString()}`);
    boss = await owner();
    await db().query(`DELETE FROM ldap_providers`);
    for (const role of (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[]) if (role.kind) roles[role.kind] = role.id;
  }, 240_000);
  afterAll(async () => {
    execFileSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
    await db().query(`DELETE FROM ldap_providers`);
  });

  it("connects, binds as the administrator, and reports what it found", async () => {
    const reply = await boss.post("/admin/ldap/test", { settings: settings() });
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
  });

  it("signs a person in by short name and by email — and only with the right password", async () => {
    await configure();
    const who = await person();
    for (const name of [who.account, who.user.email]) {
      const ok = await login(name, who.password);
      expect(ok.status, `${name}: ${JSON.stringify(ok.data)}`).toBe(200);
      expect(JSON.stringify(ok.data).toLowerCase()).toContain(who.user.email.toLowerCase());
    }
    expect((await login(who.account, `${who.password}x`)).status).toBe(401);
    expect((await login(who.account.toUpperCase(), who.password)).status, "AD names are not case-sensitive").toBe(200);
  });

  it("signs a person in by their user principal name even when it differs from their mail address", async () => {
    await configure();
    const who = await person();
    const upn = `${who.account}@helix.test`;
    expect(upn.toLowerCase()).not.toBe(who.user.email.toLowerCase());
    const ok = await login(upn, who.password);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(JSON.stringify(ok.data).toLowerCase()).toContain(who.user.email.toLowerCase());
    expect((await login(upn, `${who.password}x`)).status, "the wrong password").toBe(401);
    // A principal name for someone with no account here gets nothing (the directory vouches, but nothing makes them an account).
    tool("user", "create", `${who.account}z`, strongPassword(), "--mail-address", `nobody-${who.account}@test.helix.invalid`);
    made.push(`${who.account}z`);
    expect((await login(`${who.account}z@helix.test`, who.password)).status).toBe(401);
  }, 60_000);

  it("refuses an account that the domain has disabled, and lets it back in when it is enabled again", async () => {
    await configure();
    const who = await person();
    expect((await login(who.account, who.password)).status).toBe(200);
    tool("user", "disable", who.account);
    expect((await login(who.account, who.password)).status, "a disabled domain account must not sign in").toBe(401);
    tool("user", "enable", who.account);
    expect((await login(who.account, who.password)).status).toBe(200);
  });

  it("follows a password change made in the domain", async () => {
    await configure();
    const who = await person();
    const fresh = strongPassword();
    tool("user", "setpassword", who.account, `--newpassword=${fresh}`);
    // (Active Directory itself still accepts the previous password for a short while after a change, so that is not asserted.)
    expect((await login(who.account, fresh)).status).toBe(200);
    expect((await login(who.account, `${fresh}x`)).status).toBe(401);
  });

  it("gives a role from a group, including a group inside a group when that is switched on", async () => {
    const group = unique("HelixAdmins").replace(/[^a-z0-9]/gi, "");
    const inner = unique("TeamLeads").replace(/[^a-z0-9]/gi, "");
    tool("group", "add", group);
    tool("group", "add", inner);
    tool("group", "addmembers", group, inner); // the team leads are inside the administrators group
    const mappings = { roleMappings: [{ group: `CN=${group},${USERS}`, roleId: roles.admin }], defaultRoleId: roles.member };
    const lead = await person();
    tool("group", "addmembers", inner, lead.account);
    const direct = await person();
    tool("group", "addmembers", group, direct.account);

    await configure({ ...mappings, nestedGroups: false });
    expect((await login(direct.account, direct.password)).status).toBe(200);
    expect(await roleOf(direct.user.id), "a direct member of the group").toBe("admin");
    expect((await login(lead.account, lead.password)).status).toBe(200);
    expect(await roleOf(lead.user.id), "a member of the inner group only: not without nesting").toBe("member");

    await configure({ ...mappings, nestedGroups: true });
    expect((await login(lead.account, lead.password)).status).toBe(200);
    expect(await roleOf(lead.user.id), "with nesting on, the inner group's members count").toBe("admin");
  }, 60_000);
});
