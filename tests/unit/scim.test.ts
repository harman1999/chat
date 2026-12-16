import { describe, expect, it } from "vitest";
import { applyPatch, extractAttributes, normaliseUserName, parseFilter, parsePaging, ScimError, splitName, toBoolean } from "@server/lib/scim";

const failsWith = (fn: () => unknown, scimType: string) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ScimError);
    expect((error as ScimError).scimType).toBe(scimType);
    return;
  }
  throw new Error("expected a ScimError");
};

describe("SCIM values", () => {
  it("reads booleans the way real providers send them", () => {
    expect([true, "True", "true", "TRUE"].map(toBoolean)).toEqual([true, true, true, true]);
    expect([false, "False", "false"].map(toBoolean)).toEqual([false, false, false]);
    for (const bad of ["yes", 1, 0, null, undefined, {}, ""]) failsWith(() => toBoolean(bad), "invalidValue");
  });

  it("normalises a user name to a lower-case email and refuses anything else", () => {
    expect(normaliseUserName("  Ada.Lovelace@Example.COM ")).toBe("ada.lovelace@example.com");
    for (const bad of ["ada", "ada@", "@example.com", "a b@example.com", "", 5, null, "x".repeat(260) + "@e.co"]) {
      failsWith(() => normaliseUserName(bad), "invalidValue");
    }
  });

  it("splits a full name into given and family", () => {
    expect(splitName("Ada Lovelace")).toEqual({ givenName: "Ada", familyName: "Lovelace" });
    expect(splitName("Ada King Lovelace")).toEqual({ givenName: "Ada King", familyName: "Lovelace" });
    expect(splitName("Madonna")).toEqual({ givenName: "Madonna", familyName: "" });
    expect(splitName("")).toEqual({ givenName: "", familyName: "" });
  });
});

describe("a SCIM user body", () => {
  it("is read into the attributes the server models", () => {
    const attributes = extractAttributes({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      externalId: "00u1abc",
      userName: "Ada@Example.com",
      name: { givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace" },
      displayName: "Ada L.",
      title: "Engineer",
      emails: [{ value: "other@example.com", type: "home" }, { value: "ADA@example.com", type: "work", primary: true }],
      active: "True",
      "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": { department: "R&D", employeeNumber: "7" },
    });
    expect(attributes).toEqual({
      externalId: "00u1abc", userName: "ada@example.com", givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace",
      displayName: "Ada L.", title: "Engineer", email: "ada@example.com", active: true, department: "R&D",
    });
  });

  it("ignores what it does not model — roles, groups, phone numbers — instead of refusing the whole request", () => {
    const attributes = extractAttributes({ userName: "a@b.co", roles: [{ value: "owner" }], groups: [{ value: "admins" }], phoneNumbers: [{ value: "1" }], locale: "en" });
    expect(attributes).toEqual({ userName: "a@b.co" });
  });

  it("rejects values that do not belong in a name", () => {
    failsWith(() => extractAttributes({ userName: "a@b.co", displayName: "bad\u0000name" }), "invalidValue");
    failsWith(() => extractAttributes({ userName: "a@b.co", displayName: "x".repeat(121) }), "invalidValue");
    failsWith(() => extractAttributes({ userName: "a@b.co", title: 7 }), "invalidValue");
    failsWith(() => extractAttributes({ userName: "a@b.co", active: "maybe" }), "invalidValue");
  });

  it("must be an object", () => {
    for (const bad of [null, [], "text", 5]) failsWith(() => extractAttributes(bad), "invalidSyntax");
  });
});

describe("PATCH", () => {
  it("handles Okta's path-less object", () => {
    expect(applyPatch({ Operations: [{ op: "replace", value: { active: false } }] })).toEqual({ active: false });
    expect(applyPatch({ Operations: [{ op: "replace", value: { displayName: "New Name", title: "Lead" } }] })).toEqual({ displayName: "New Name", title: "Lead" });
  });

  it("handles Entra's capitalised operations and string booleans", () => {
    expect(applyPatch({ Operations: [{ op: "Replace", path: "active", value: "False" }] })).toEqual({ active: false });
    expect(applyPatch({ Operations: [{ op: "Add", path: "name.givenName", value: "Ada" }, { op: "Replace", path: "name.familyName", value: "King" }] })).toEqual({ givenName: "Ada", familyName: "King" });
  });

  it("follows a path into an email filter", () => {
    for (const path of ['emails[type eq "work"].value', 'emails[primary eq true].value', "emails.value"]) {
      expect(applyPatch({ Operations: [{ op: "replace", path, value: "New@Example.com" }] })).toEqual({ email: "new@example.com" });
    }
  });

  it("handles the enterprise department by path or by object", () => {
    const urn = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
    expect(applyPatch({ Operations: [{ op: "replace", path: `${urn}:department`, value: "Sales" }] })).toEqual({ department: "Sales" });
    expect(applyPatch({ Operations: [{ op: "add", value: { [urn]: { department: "Ops" } } }] })).toEqual({ department: "Ops" });
  });

  it("removes what is optional, and refuses to remove what a person cannot do without", () => {
    expect(applyPatch({ Operations: [{ op: "remove", path: "title" }] })).toEqual({ title: "" });
    expect(applyPatch({ Operations: [{ op: "remove", path: "externalId" }] })).toEqual({ externalId: null });
    for (const path of ["userName", "active", "displayName", "emails"]) failsWith(() => applyPatch({ Operations: [{ op: "remove", path }] }), "mutability");
  });

  it("ignores paths it does not model", () => {
    expect(applyPatch({ Operations: [{ op: "replace", path: "phoneNumbers[type eq \"work\"].value", value: "1" }] })).toEqual({});
  });

  it("refuses malformed requests", () => {
    failsWith(() => applyPatch({}), "invalidSyntax");
    failsWith(() => applyPatch({ Operations: [] }), "invalidSyntax");
    failsWith(() => applyPatch({ Operations: [{ op: "explode", path: "active", value: true }] }), "invalidValue");
    failsWith(() => applyPatch({ Operations: [{ op: "replace", value: "not an object" }] }), "invalidSyntax");
    failsWith(() => applyPatch({ Operations: Array.from({ length: 51 }, () => ({ op: "replace", path: "title", value: "x" })) }), "tooMany");
    failsWith(() => applyPatch({ Operations: [{ op: "replace", path: "active", value: "perhaps" }] }), "invalidValue");
  });

  it("validates every value like a create would", () => {
    failsWith(() => applyPatch({ Operations: [{ op: "replace", path: "userName", value: "not-an-email" }] }), "invalidValue");
    failsWith(() => applyPatch({ Operations: [{ op: "replace", path: "displayName", value: "bad\u0007name" }] }), "invalidValue");
  });
});

describe("filters", () => {
  it("accept equality on the attributes providers search by", () => {
    expect(parseFilter('userName eq "ada@example.com"')).toEqual({ attribute: "userName", value: "ada@example.com" });
    expect(parseFilter('USERNAME EQ "x"')).toEqual({ attribute: "userName", value: "x" });
    expect(parseFilter('externalId eq "00u1"')).toEqual({ attribute: "externalId", value: "00u1" });
    expect(parseFilter('emails.value eq "a@b.co"')).toEqual({ attribute: "email", value: "a@b.co" });
    expect(parseFilter('id eq "u_1"')).toEqual({ attribute: "id", value: "u_1" });
    expect(parseFilter(null)).toBeNull();
    expect(parseFilter("  ")).toBeNull();
  });

  it("unescape quotes and backslashes, and never treat the value as anything but a value", () => {
    expect(parseFilter('displayName eq "O\\"Brien"')).toEqual({ attribute: "displayName", value: 'O"Brien' });
    // an attempt to break out of the quotes is just an odd value (or refused), never syntax
    const hostile = parseFilter('userName eq "x\\" or userName pr or \\""');
    expect(hostile?.value).toBe('x" or userName pr or "');
  });

  it("refuse everything else, plainly", () => {
    for (const bad of ['userName co "a"', 'userName sw "a"', 'userName eq "a" and active eq true', "userName eq a", 'active eq "true"', 'x eq "y"', "userName pr", 'userName eq "a" or userName eq "b"', "x".repeat(400)]) {
      failsWith(() => parseFilter(bad), "invalidFilter");
    }
  });
});

describe("paging", () => {
  it("counts from 1, caps the page at 100, and survives nonsense", () => {
    expect(parsePaging(null, null)).toEqual({ startIndex: 1, count: 100 });
    expect(parsePaging("11", "25")).toEqual({ startIndex: 11, count: 25 });
    expect(parsePaging("0", "-5")).toEqual({ startIndex: 1, count: 100 });
    expect(parsePaging("abc", "1e9")).toEqual({ startIndex: 1, count: 100 });
    expect(parsePaging("1", "100000")).toEqual({ startIndex: 1, count: 100 });
    expect(parsePaging("1", "0")).toEqual({ startIndex: 1, count: 0 });
  });
});
