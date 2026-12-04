import { describe, expect, it } from "vitest";
import { assertMayAssign, assertOutranks, OWNER_RANK, rankOfKind } from "@server/lib/rank";

describe("who may act on whom", () => {
  it("ranks the owner above administrators above everyone else", () => {
    expect(rankOfKind("owner")).toBe(3);
    expect(rankOfKind("admin")).toBe(2);
    for (const kind of ["member", "guest", null, "something-custom"]) expect(rankOfKind(kind)).toBe(1);
  });

  it("lets a person act only on someone below them", () => {
    expect(() => assertOutranks(2, 1, "x")).not.toThrow();
    expect(() => assertOutranks(2, 2, "x")).toThrow(); // an administrator on another administrator
    expect(() => assertOutranks(2, 3, "x")).toThrow(); // an administrator on the owner
    expect(() => assertOutranks(1, 1, "x")).toThrow();
  });

  it("lets the owner act on everyone", () => {
    for (const target of [1, 2, 3] as const) expect(() => assertOutranks(OWNER_RANK, target, "x")).not.toThrow();
  });

  it("lets an administrator hand out only roles below their own — never Owner", () => {
    expect(() => assertMayAssign(2, 1)).not.toThrow();
    expect(() => assertMayAssign(2, 2)).toThrow();
    expect(() => assertMayAssign(2, 3)).toThrow();
    expect(() => assertMayAssign(3, 3)).not.toThrow(); // only an Owner can make another Owner
  });

  it("explains the refusal in terms of the action", () => {
    expect(() => assertOutranks(2, 3, "unlock")).toThrow(/unlock people below your own level/);
  });
});
