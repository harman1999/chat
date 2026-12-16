import { describe, expect, it } from "vitest";
import { chooseRole, normaliseDn } from "@server/lib/ldap-roles";

const rank = (id: string) => ({ admin: 2, member: 1, custom: 1, guest: 1 }[id] ?? 1);
const mappings = [
  { group: "cn=staff,ou=groups,dc=x", roleId: "custom" },
  { group: "cn=admins,ou=groups,dc=x", roleId: "admin" },
  { group: "cn=guests,ou=groups,dc=x", roleId: "guest" },
];

describe("comparing group names", () => {
  it("ignores case and the spaces around commas and equals signs, as a directory does", () => {
    expect(normaliseDn(" CN=Admins , OU=Groups,DC=X ")).toBe("cn=admins,ou=groups,dc=x");
    expect(normaliseDn("cn = a + sn = b,dc=x")).toBe("cn=a+sn=b,dc=x");
  });
});

describe("choosing a role from groups", () => {
  it("gives the highest-ranked mapped role, and the first listed among equals", () => {
    expect(chooseRole(mappings, null, ["CN=admins,OU=groups,DC=x", "cn=staff,ou=groups,dc=x"], rank)).toBe("admin");
    expect(chooseRole(mappings, null, ["cn=guests,ou=groups,dc=x", "cn=staff,ou=groups,dc=x"], rank)).toBe("custom");
    expect(chooseRole(mappings, null, ["cn=staff, ou=groups, dc=x"], rank)).toBe("custom");
  });
  it("falls back to the default, or to 'leave them' when there is none", () => {
    expect(chooseRole(mappings, "member", ["cn=other,dc=x"], rank)).toBe("member");
    expect(chooseRole(mappings, null, ["cn=other,dc=x"], rank)).toBeNull();
    expect(chooseRole(mappings, null, [], rank)).toBeNull();
  });
  it("concludes nothing when the groups could not be read, whatever the default says", () => {
    expect(chooseRole(mappings, "member", null, rank)).toBeNull();
  });
  it("matches whole names only, not part of one", () => {
    expect(chooseRole(mappings, null, ["cn=admins,ou=groups,dc=x,dc=evil"], rank)).toBeNull();
    expect(chooseRole(mappings, null, ["cn=superadmins,ou=groups,dc=x"], rank)).toBeNull();
  });
});
