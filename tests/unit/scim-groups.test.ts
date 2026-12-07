import { describe, expect, it } from "vitest";
import { applyGroupPatch, extractGroup, ScimError } from "@server/lib/scim";

const patch = (...Operations: unknown[]) => ({ schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations });

describe("reading a group", () => {
  it("takes the name, the external id and the people, in any attribute case", () => {
    expect(extractGroup({ displayName: " Sales ", externalId: "00g1", members: [{ value: "u1" }, { value: "u1" }, { value: "u2" }] }))
      .toEqual({ displayName: "Sales", externalId: "00g1", members: ["u1", "u2"] });
    expect(extractGroup({ DisplayName: "X", MEMBERS: [] })).toEqual({ displayName: "X", members: [] });
  });
  it("refuses what is malformed", () => {
    expect(() => extractGroup({ displayName: "" })).toThrow(ScimError);
    expect(() => extractGroup({ displayName: "a\u0000b" })).toThrow(ScimError);
    expect(() => extractGroup({ members: "u1" })).toThrow(ScimError);
    expect(() => extractGroup({ members: [{}] })).toThrow(ScimError);
    expect(() => extractGroup({ members: Array.from({ length: 1001 }, (_, i) => ({ value: `u${i}` })) })).toThrow(/at most/);
    expect(() => extractGroup([])).toThrow(ScimError);
  });
});

describe("group patches as providers send them", () => {
  it("Entra: add, remove by filter, rename", () => {
    expect(applyGroupPatch(patch(
      { op: "Add", path: "members", value: [{ value: "u1" }] },
      { op: "Remove", path: 'members[value eq "u2"]' },
      { op: "Replace", path: "displayName", value: "New" },
    ))).toEqual([{ kind: "add", ids: ["u1"] }, { kind: "remove", ids: ["u2"] }, { kind: "rename", name: "New" }]);
  });
  it("Okta: path-less objects, remove with a value list, replace", () => {
    expect(applyGroupPatch(patch({ op: "replace", value: { displayName: "Renamed" } }))).toEqual([{ kind: "rename", name: "Renamed" }]);
    expect(applyGroupPatch(patch({ op: "remove", path: "members", value: [{ value: "u1" }] }))).toEqual([{ kind: "remove", ids: ["u1"] }]);
    expect(applyGroupPatch(patch({ op: "remove", path: "members" }))).toEqual([{ kind: "remove", ids: "all" }]);
    expect(applyGroupPatch(patch({ op: "replace", path: "members", value: [{ value: "u3" }] }))).toEqual([{ kind: "replace", ids: ["u3"] }]);
  });
  it("refuses the nonsensical, and ignores paths a group does not have", () => {
    expect(() => applyGroupPatch({})).toThrow(ScimError);
    expect(() => applyGroupPatch(patch({ op: "frobnicate", path: "members" }))).toThrow(ScimError);
    expect(() => applyGroupPatch(patch({ op: "add", path: 'members[value eq "u1"]', value: [] }))).toThrow(ScimError);
    expect(() => applyGroupPatch(patch({ op: "remove", path: "displayName" }))).toThrow(ScimError);
    expect(applyGroupPatch(patch({ op: "replace", path: "roles", value: [{ value: "admin" }] }))).toEqual([]);
  });
});
