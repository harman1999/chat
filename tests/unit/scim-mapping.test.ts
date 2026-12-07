import { describe, expect, it } from "vitest";
import { applyMapping, DEFAULT_MAPPING, extractAttributes, previewFields, readMapping, type ScimMapping } from "@server/lib/scim";

const user = {
  userName: "ada@example.com", displayName: "Ada L.", title: "Engineer",
  name: { givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace" },
  emails: [{ value: "ada.lovelace@example.com", primary: true }],
  "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": { department: "R&D" },
};
const map = (over: Partial<ScimMapping> = {}) => applyMapping(extractAttributes(user), { ...DEFAULT_MAPPING, ...over });

describe("the default mapping", () => {
  it("is what the standard says, and changes nothing", () => {
    expect(map()).toEqual(extractAttributes(user));
    expect(previewFields(map())).toEqual({ email: "ada@example.com", fullName: "Ada Lovelace", displayName: "Ada L.", title: "Engineer", department: "R&D" });
  });
});

describe("choosing where a field comes from", () => {
  it("takes the display name from name.formatted or the first name", () => {
    expect(map({ displayName: "formatted" }).displayName).toBe("Ada Lovelace");
    expect(map({ displayName: "givenName" }).displayName).toBe("Ada");
  });
  it("builds the full name from the display name", () => {
    const fields = previewFields(map({ fullName: "displayName" }));
    expect(fields.fullName).toBe("Ada L.");
  });
  it("takes the address from emails instead of userName", () => {
    expect(previewFields(map({ email: "emails" })).email).toBe("ada.lovelace@example.com");
    // …and with no emails sent, there is then no address at all (not the userName).
    expect(applyMapping(extractAttributes({ userName: "a@b.co" }), { ...DEFAULT_MAPPING, email: "emails" }).userName).toBeUndefined();
  });
  it("leaves a field alone when told to ignore it", () => {
    const out = map({ displayName: "ignore", fullName: "ignore", title: "ignore", department: "ignore" });
    expect(out).toEqual({ userName: "ada@example.com", email: "ada.lovelace@example.com" });
    expect(previewFields(out)).toMatchObject({ title: "", department: "", fullName: "ada" });
  });
  it("does not invent values: a patch that names one thing still names one thing", () => {
    expect(applyMapping({ title: "CTO" }, DEFAULT_MAPPING)).toEqual({ title: "CTO" });
    expect(applyMapping({ active: false }, { ...DEFAULT_MAPPING, title: "ignore" })).toEqual({ active: false });
    expect(applyMapping({ formatted: "" }, { ...DEFAULT_MAPPING, displayName: "formatted" })).toEqual({ formatted: "" });
  });
});

describe("a stored mapping", () => {
  it("is read back with anything missing or no longer valid set to the default", () => {
    expect(readMapping(null)).toEqual(DEFAULT_MAPPING);
    expect(readMapping({ title: "ignore", email: "nonsense", department: 5, extra: true })).toEqual({ ...DEFAULT_MAPPING, title: "ignore" });
    expect(readMapping("text")).toEqual(DEFAULT_MAPPING);
  });
});
