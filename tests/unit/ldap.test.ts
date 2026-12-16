import { describe, expect, it } from "vitest";
import {
  assertEncrypted,
  buildFilter,
  escapeFilterValue,
  ldapAddressBlocked,
  LdapError,
  parseLdapUrl,
  parseLdapUrls,
  resolveDirectoryHost,
  validateDn,
  validateFilterTemplate,
  validatePassword,
  validateUsername,
} from "@server/lib/ldap";

const kind = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as LdapError).kind;
  }
  return "no error";
};

describe("LDAP filter escaping (RFC 4515)", () => {
  it("escapes the five characters that can change a filter's meaning", () => {
    expect(escapeFilterValue("a*b")).toBe("a\\2ab");
    expect(escapeFilterValue("a(b)c")).toBe("a\\28b\\29c");
    expect(escapeFilterValue("back\\slash")).toBe("back\\5cslash");
    expect(escapeFilterValue("nul\u0000byte")).toBe("nul\\00byte");
    expect(escapeFilterValue("ada@example.com")).toBe("ada@example.com");
  });

  it("turns every injection attempt into a literal value", () => {
    for (const attack of ["*", "*)(uid=*", "ada)(|(uid=*", "ada*", ")(cn=*))(|(cn=*", "\\2a", "admin)(&)", "x\u0000)(uid=admin"]) {
      const filter = buildFilter("(|(mail={{username}})(uid={{username}}))", attack);
      // however hostile the input, the filter has exactly the structure the template has
      const stripped = filter.replace(/\\[0-9a-f]{2}/g, "");
      expect(stripped.match(/\(/g)?.length, attack).toBe(3);
      expect(stripped.match(/\)/g)?.length, attack).toBe(3);
      expect(filter, attack).not.toMatch(/(?<!\\)\*/); // no live wildcard
    }
  });

  it("puts the name in every place the template names", () => {
    expect(buildFilter("(|(mail={{username}})(uid={{username}}))", "ada")).toBe("(|(mail=ada)(uid=ada))");
  });
});

describe("what may be typed", () => {
  it("accepts a normal sign-in name and refuses empty, huge or control-character ones", () => {
    expect(validateUsername("  ada@example.com ")).toBe("ada@example.com");
    for (const bad of ["", "   ", "x".repeat(255), "ada\u0000", "ada\nlovelace", "ada\u007f"]) expect(kind(() => validateUsername(bad))).toBe("config");
  });

  it("never lets an empty or NUL-containing password reach the directory (an anonymous bind)", () => {
    expect(validatePassword("correct horse")).toBe("correct horse");
    for (const bad of ["", "ab\u0000cd", "x".repeat(513)]) expect(kind(() => validatePassword(bad))).toBe("bad_credentials");
  });
});

describe("the settings", () => {
  it("require a filter that has the name placeholder and balanced parentheses", () => {
    expect(validateFilterTemplate("(mail={{username}})")).toBeNull();
    expect(validateFilterTemplate("(&(objectClass=person)(|(mail={{username}})(uid={{username}})))")).toBeNull();
    for (const bad of ["(mail=x)", "mail={{username}}", "(mail={{username}}", "(mail={{username}}))", "((mail={{username}})", `(mail={{username}})${"x".repeat(600)}`, "(mail={{username}}\u0000)"]) {
      expect(validateFilterTemplate(bad), bad).toEqual(expect.any(String));
    }
    expect(validateFilterTemplate("(cn=a\\)b)(mail={{username}})")).toBeNull(); // an escaped parenthesis does not count
  });

  it("require distinguished names", () => {
    expect(validateDn("Base", "ou=people,dc=example,dc=com")).toBeNull();
    for (const bad of ["people", "", "x".repeat(600), "dc=a\u0000"]) expect(validateDn("Base", bad)).toEqual(expect.any(String));
  });

  it("parse the address, with the standard default ports", () => {
    expect(parseLdapUrl("ldaps://dir.example.com")).toEqual({ secure: true, host: "dir.example.com", port: 636 });
    expect(parseLdapUrl("ldap://dir.example.com:3389/")).toEqual({ secure: false, host: "dir.example.com", port: 3389 });
    expect(parseLdapUrl("ldap://[2001:db8::1]:389")).toEqual({ secure: false, host: "2001:db8::1", port: 389 });
    for (const bad of ["http://x", "ldap://", "dir.example.com", "ldap://a b", "ldap://user:pw@dir", "ldap://dir/path", "ldap://dir:99999", "ldap://dir:0", "ldapi:///"]) {
      expect(kind(() => parseLdapUrl(bad)), bad).toBe("config");
    }
  });
});

describe("encryption", () => {
  it("is required: ldaps://, or ldap:// that upgrades with STARTTLS", () => {
    expect(kind(() => assertEncrypted({ url: "ldaps://dir.example.com", startTls: false }, false))).toBe("no error");
    expect(kind(() => assertEncrypted({ url: "ldap://dir.example.com", startTls: true }, false))).toBe("no error");
    expect(kind(() => assertEncrypted({ url: "ldap://dir.example.com", startTls: false }, false))).toBe("insecure");
  });

  it("can be waived only by the explicit trial setting", () => {
    expect(kind(() => assertEncrypted({ url: "ldap://localhost", startTls: false }, true))).toBe("no error");
  });
});

describe("where a directory may be", () => {
  it.each(["169.254.169.254", "169.254.1.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::", "fe80::1", "ff02::1", "::ffff:169.254.169.254", "not-an-address"])(
    "is never at %s",
    (address) => {
      expect(ldapAddressBlocked(address, true)).toBe(true);
    },
  );

  it.each(["10.0.0.5", "172.16.4.4", "192.168.1.10", "100.64.0.1", "203.0.113.10", "2001:db8::10", "fd00::5"])("may be at %s (a directory is normally on the private network)", (address) => {
    expect(ldapAddressBlocked(address, false)).toBe(false);
  });

  it("may be on this machine only when the install allows private targets", () => {
    for (const loopback of ["127.0.0.1", "127.9.9.9", "::1", "::ffff:127.0.0.1"]) {
      expect(ldapAddressBlocked(loopback, false), loopback).toBe(true);
      expect(ldapAddressBlocked(loopback, true), loopback).toBe(false);
    }
  });

  it("is checked on every address a name resolves to, and pinned to one that passed", async () => {
    expect(await resolveDirectoryHost("10.1.2.3", false)).toBe("10.1.2.3");
    expect(await resolveDirectoryHost("127.0.0.1", true)).toBe("127.0.0.1");
    for (const [host, allowLoopback] of [["127.0.0.1", false], ["169.254.169.254", true], ["0.0.0.0", true]] as const) {
      await expect(resolveDirectoryHost(host, allowLoopback)).rejects.toMatchObject({ kind: "blocked" });
    }
    await expect(resolveDirectoryHost("no-such-host.invalid", false)).rejects.toMatchObject({ kind: "unreachable" });
  });
});

describe("several directory servers", () => {
  it("lists them in the given order, separated by spaces, commas or semicolons", () => {
    expect(parseLdapUrls("ldaps://a.example.com ldaps://b.example.com:7636").map((server) => `${server.host}:${server.port}`)).toEqual(["a.example.com:636", "b.example.com:7636"]);
    expect(parseLdapUrls("ldap://a:1,ldap://b:2;ldap://c:3").map((server) => server.host)).toEqual(["a", "b", "c"]);
    expect(parseLdapUrls("  ldaps://one.example.com  ")).toHaveLength(1);
  });
  it("refuses an empty list, too many servers, and any bad address in the list", () => {
    expect(() => parseLdapUrls("   ")).toThrow(/address/);
    expect(() => parseLdapUrls(Array.from({ length: 6 }, (_, i) => `ldaps://d${i}.example.com`).join(" "))).toThrow(/at most 5/);
    expect(() => parseLdapUrls("ldaps://ok.example.com http://bad.example.com")).toThrow(/address must look like/);
  });
  it("requires encryption for every server: one plain ldap:// among ldaps:// is refused without STARTTLS", () => {
    expect(() => assertEncrypted({ url: "ldaps://a.example.com ldaps://b.example.com", startTls: false }, false)).not.toThrow();
    expect(() => assertEncrypted({ url: "ldaps://a.example.com ldap://b.example.com", startTls: false }, false)).toThrow(/not encrypted/);
    expect(() => assertEncrypted({ url: "ldaps://a.example.com ldap://b.example.com", startTls: true }, false)).not.toThrow();
  });
});
