import { describe, expect, it } from "vitest";
import { bulkTarget, fillBulkIds, parseBulk, SCHEMA, ScimError } from "../../server/lib/scim";

const wrap = (Operations: unknown, extra: Record<string, unknown> = {}) => ({ schemas: [SCHEMA.bulkRequest], Operations, ...extra });
const post = (bulkId: string, path = "/Users") => ({ method: "POST", path, bulkId, data: {} });

describe("parseBulk", () => {
  it("accepts a valid request and upper-cases methods", () => {
    const parsed = parseBulk(wrap([{ ...post("a"), method: "post" }, { method: "DELETE", path: "/Users/1" }], { failOnErrors: 2 }));
    expect(parsed.failOnErrors).toBe(2);
    expect(parsed.operations[0].method).toBe("POST");
  });
  it("refuses a wrong schema, empty list, too many operations, and bad failOnErrors", () => {
    expect(() => parseBulk({ schemas: [], Operations: [post("a")] })).toThrow(ScimError);
    expect(() => parseBulk(wrap([]))).toThrow(ScimError);
    expect(() => parseBulk(wrap(Array.from({ length: 101 }, (_, i) => post(`b${i}`))))).toThrow(/at most 100/);
    expect(() => parseBulk(wrap([post("a")], { failOnErrors: 0 }))).toThrow(ScimError);
  });
  it("needs a unique bulkId on POST and data except on DELETE", () => {
    expect(() => parseBulk(wrap([{ method: "POST", path: "/Users", data: {} }]))).toThrow(/bulkId/);
    expect(() => parseBulk(wrap([post("a"), post("a")]))).toThrow(/twice/);
    expect(() => parseBulk(wrap([{ method: "PUT", path: "/Users/1" }]))).toThrow(/data/);
    expect(() => parseBulk(wrap([{ method: "GET", path: "/Users/1" }]))).toThrow(/method/);
  });
});

describe("bulkTarget", () => {
  it("only allows collection POSTs and id-addressed changes on Users and Groups", () => {
    expect(bulkTarget("POST", "/Users")).toEqual({ collection: "Users", id: null });
    expect(bulkTarget("PATCH", "/Groups/abc")).toEqual({ collection: "Groups", id: "abc" });
    expect(bulkTarget("POST", "/Users/abc")).toBeNull();
    expect(bulkTarget("DELETE", "/Users")).toBeNull();
    expect(bulkTarget("DELETE", "/Admin/1")).toBeNull();
    expect(bulkTarget("PUT", "/Users/a/b")).toBeNull();
  });
});

describe("fillBulkIds", () => {
  const made = new Map([["u1", "id-1"]]);
  it("replaces references in strings, nested data and paths", () => {
    expect(fillBulkIds({ members: [{ value: "bulkId:u1" }] }, made)).toEqual({ members: [{ value: "id-1" }] });
    expect(fillBulkIds("/Groups/bulkId:u1", made)).toBe("/Groups/id-1");
  });
  it("returns null for a name not created yet", () => {
    expect(fillBulkIds({ value: "bulkId:nope" }, made)).toBeNull();
  });
});
