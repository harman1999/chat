import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api, clearPasswordLimits, createUser, db, newIp, owner, unique, type Client } from "./helpers";
import { addGroup, addPerson, ADMIN_DN, ADMIN_PASSWORD, BASE, directoryAvailable, ensureGroupsUnit, ensurePeopleUnit, GROUPS, PEOPLE, removeAddedPeople, setGroupMembers } from "./ldap-directory";

/** Directory groups give roles at sign-in. */

const FILTER = "(&(objectClass=inetOrgPerson)(|(mail={{username}})(uid={{username}})))";
const settings = (over: Record<string, unknown> = {}) => ({
  enabled: true, enforced: false, autoCreate: false, url: "ldap://127.0.0.1:1389", startTls: false, caPem: null,
  bindDn: ADMIN_DN, bindPassword: ADMIN_PASSWORD, userBase: PEOPLE, userFilter: FILTER, emailAttribute: "mail", nameAttribute: "cn",
  titleAttribute: "title", departmentAttribute: "departmentNumber", sessionHours: 24, ...over,
});
const available = await directoryAvailable();
const email = (label: string) => `${unique(label)}@ldap.test.helix.invalid`;
const login = (address: string, password: string) => api("POST", "/auth/login", { body: { email: address, password }, ip: newIp() });
const roleOf = async (userId: string) => (await db().query(`SELECT r.name, r.kind FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [userId])).rows[0] as { name: string; kind: string | null };

describe.skipIf(!available)("LDAP group to role mapping", () => {
  let boss: Client;
  const roles: Record<string, string> = {};
  let custom = "";
  const configure = async (over: Record<string, unknown> = {}) => {
    const reply = await boss.put("/admin/ldap", settings({ groupBase: GROUPS, ...over }));
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
  };
  /** A person in the directory with a Helix account on the same address. */
  async function member(groupsOf: string[] = []) {
    const user = await createUser("member");
    const person = await addPerson({ mail: user.email });
    void groupsOf;
    return { user, person };
  }

  beforeEach(clearPasswordLimits);
  beforeAll(async () => {
    boss = await owner();
    await ensurePeopleUnit();
    await ensureGroupsUnit();
    await db().query(`DELETE FROM ldap_providers`);
    for (const role of (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[]) if (role.kind) roles[role.kind] = role.id;
    const made = await boss.post("/admin/roles", { name: unique("Support"), description: "" });
    expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
    custom = made.data.id;
  });
  afterAll(async () => {
    await db().query(`DELETE FROM ldap_providers`);
    await db().query(`DELETE FROM users WHERE email LIKE '%@ldap.test.helix.invalid'`);
    await removeAddedPeople();
    if (custom) await boss.delete(`/admin/roles/${custom}`);
  });

  describe("the settings", () => {
    it("need a group base, valid and distinct groups, and roles that exist and are not the Owner's", async () => {
      const refused = async (over: Record<string, unknown>, text: RegExp, base: string | null = GROUPS) => {
        const reply = await boss.put("/admin/ldap", settings({ groupBase: base, ...over }));
        expect(reply.status, JSON.stringify(over)).toBe(422);
        expect(reply.data.message).toMatch(text);
      };
      const g = `cn=a,${GROUPS}`;
      await refused({ roleMappings: [{ group: g, roleId: roles.admin }] }, /group base/i, null);
      await refused({ roleMappings: [{ group: "admins", roleId: roles.admin }] }, /distinguished name/);
      await refused({ roleMappings: [{ group: g, roleId: roles.admin }, { group: g.toUpperCase().replace("OU=", "ou="), roleId: roles.member }] }, /twice/);
      await refused({ roleMappings: [{ group: g, roleId: roles.owner }] }, /Owner/);
      await refused({ roleMappings: [{ group: g, roleId: "role_nope" }] }, /no longer exists/);
      await refused({ defaultRoleId: roles.owner }, /Owner/);
      await refused({ defaultRoleId: roles.member }, /group base/i, null);
      expect((await boss.put("/admin/ldap", settings({ groupBase: GROUPS, roleMappings: [{ group: g, roleId: roles.admin }], defaultRoleId: roles.member }))).status).toBe(200);
      expect((await boss.get("/admin/ldap")).data.settings).toMatchObject({ groupBase: GROUPS, roleMappings: [{ group: g, roleId: roles.admin }], defaultRoleId: roles.member });
    });

    it("cannot be used by an administrator to hand out Administrator", async () => {
      await configure(); // saved with no mappings
      const admin = await (await createUser("admin")).signIn();
      const g = `cn=a,${GROUPS}`;
      const refused = await admin.put("/admin/ldap", settings({ groupBase: GROUPS, roleMappings: [{ group: g, roleId: roles.admin }] }));
      expect(refused.status).toBe(422);
      expect(refused.data.message).toMatch(/below your own level/);
      expect((await admin.put("/admin/ldap", settings({ groupBase: GROUPS, roleMappings: [{ group: g, roleId: roles.member }] }))).status).toBe(200);
      // An existing Administrator mapping (made by the Owner) can stay when an administrator saves something else.
      await configure({ roleMappings: [{ group: g, roleId: roles.admin }] });
      expect((await admin.put("/admin/ldap", settings({ groupBase: GROUPS, sessionHours: 12, roleMappings: [{ group: g, roleId: roles.admin }] }))).status).toBe(200);
    });
  });

  describe("at sign-in", () => {
    it("gives the highest role among their groups, and takes it back when they leave the group", async () => {
      const { user, person } = await member();
      const staff = await addGroup(unique("staff"), [person.dn]);
      const admins = await addGroup(unique("admins"), [person.dn]);
      await configure({ roleMappings: [{ group: staff, roleId: custom }, { group: admins, roleId: roles.admin }], defaultRoleId: roles.member });

      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("admin");
      await setGroupMembers(admins, [(await member()).person.dn]); // out of the admins, still in staff
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).name).toMatch(/^Support/);
      await setGroupMembers(staff, [(await member()).person.dn]); // out of both: the default
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("member");
      const audit = (await db().query(`SELECT target FROM audit_log WHERE action = 'ldap.role_changed' AND target LIKE $1`, [`${user.email}%`])).rows;
      expect(audit).toHaveLength(3);
    });

    it("follows groups inside groups only when asked, through several levels, and survives a loop", async () => {
      const { user, person } = await member();
      const inner = await addGroup(unique("inner"), [person.dn]);
      const middle = await addGroup(unique("middle"), [inner]);
      const outer = await addGroup(unique("outer"), [middle]);
      await setGroupMembers(inner, [person.dn, outer]); // a loop: inner is in outer, outer reaches inner
      const mappings = { roleMappings: [{ group: outer, roleId: roles.admin }], defaultRoleId: roles.member };

      await configure({ ...mappings, nestedGroups: false });
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("member"); // only the direct group counts

      await configure({ ...mappings, nestedGroups: true });
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("admin");
      expect((await boss.get("/admin/ldap")).data.settings.nestedGroups).toBe(true);

      await setGroupMembers(middle, [(await member()).person.dn]); // the chain is cut
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("member");
    });

    it("leaves the role alone when they are in no mapped group and there is no default", async () => {
      const { user, person } = await member();
      await db().query(`UPDATE users SET role_id = $2, role = 'admin' WHERE id = $1`, [user.id, roles.admin]);
      const other = await addGroup(unique("other"), [(await member()).person.dn]);
      await configure({ roleMappings: [{ group: other, roleId: custom }] });
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("admin");
    });

    it("reads uniqueMember groups too", async () => {
      const { user, person } = await member();
      const group = await addGroup(unique("uniq"), [person.dn], true);
      await configure({ roleMappings: [{ group, roleId: custom }] });
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).name).toMatch(/^Support/);
    });

    it("changes nothing, and still signs them in, when the groups cannot be read", async () => {
      const { user, person } = await member();
      const group = await addGroup(unique("g"), [person.dn]);
      await configure({ groupBase: `ou=no-such-unit,${BASE}`, roleMappings: [{ group, roleId: roles.admin }], defaultRoleId: custom });
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("member");
    });

    it("never changes an Owner: the directory does not sign them in at all, whatever their group says", async () => {
      const { user, person } = await member();
      await db().query(`UPDATE users SET role_id = $2, role = 'owner' WHERE id = $1`, [user.id, roles.owner]);
      const group = await addGroup(unique("g"), [person.dn]);
      await configure({ roleMappings: [{ group, roleId: roles.member }] });
      expect((await login(user.email, person.password)).status).toBe(401); // the owner signs in with a password
      expect((await roleOf(user.id)).kind).toBe("owner");
    });

    it("ignores a mapping whose role was deleted since", async () => {
      const { user, person } = await member();
      const gone = await boss.post("/admin/roles", { name: unique("Temp"), description: "" });
      const group = await addGroup(unique("g"), [person.dn]);
      await configure({ roleMappings: [{ group, roleId: gone.data.id }] });
      await db().query(`UPDATE ldap_providers SET role_mappings = role_mappings`); // (kept as saved)
      await boss.delete(`/admin/roles/${gone.data.id}`);
      expect((await login(user.email, person.password)).status).toBe(200);
      expect((await roleOf(user.id)).kind).toBe("member");
    });

    it("gives an account made at first sign-in its mapped role", async () => {
      const person = await addPerson({ mail: email("fresh"), name: "Fresh Admin" });
      const group = await addGroup(unique("g"), [person.dn]);
      await configure({ autoCreate: true, roleMappings: [{ group, roleId: roles.admin }] });
      expect((await login(person.mail, person.password)).status).toBe(200);
      const id = (await db().query(`SELECT id FROM users WHERE email = $1`, [person.mail])).rows[0].id;
      expect((await roleOf(id)).kind).toBe("admin");
      await configure({ autoCreate: false });
    });
  });

  it("test-a-sign-in shows the groups and the role they would give, changing nothing", async () => {
    const { user, person } = await member();
    const group = await addGroup(unique("g"), [person.dn]);
    const draft = settings({ groupBase: GROUPS, roleMappings: [{ group, roleId: roles.admin }] });
    const reply = await boss.post("/admin/ldap/test-user", { settings: draft, username: person.mail });
    expect(reply.data.found).toBe(true);
    expect(reply.data.groups).toEqual([group]);
    expect(reply.data.roleName).toBe("Administrator");
    expect((await roleOf(user.id)).kind).toBe("member");
  });
});
