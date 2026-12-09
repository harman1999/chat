import { describe, expect, it } from "vitest";
import { safeSitePath } from "../../src/lib/safe-path";

describe("where a sign-in may send the browser afterwards", () => {
  it.each(["/workspace", "/workspace/channels/c1?x=1#top", "/a/b", "/"])("keeps %s", (path) => {
    expect(safeSitePath(path)).toBe(path);
  });
  it.each([
    "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/%09/evil.example".replace("%09", "\t"),
    "https://evil.example/", "http://evil.example", "javascript:alert(1)", "evil.example", "", "/\u0000/x", "/\\/evil.example",
  ])("refuses %j", (value) => {
    expect(safeSitePath(value)).toBe("/workspace");
  });
  it("refuses a missing value and uses the fallback given", () => {
    expect(safeSitePath(undefined)).toBe("/workspace");
    expect(safeSitePath(null, "/home")).toBe("/home");
  });
  it("returns the path as a browser would read it, never one that starts with two slashes", () => {
    expect(safeSitePath("/./a/../b")).toBe("/b");
    expect(safeSitePath("/.//evil.example")).toBe("/workspace");
  });
});
