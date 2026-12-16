import { describe, expect, it } from "vitest";
import { mayAskEveryDirectory } from "../../server/lib/directory-scope";

const base = { bareUsername: false, hasLocalAccount: false, workspaceNamed: false, enabledDirectories: 0 };

describe("which directories a sign-in may ask", () => {
  it("asks for a bare username (the directory is the only way to learn who it is)", () => {
    expect(mayAskEveryDirectory({ ...base, bareUsername: true, enabledDirectories: 3 })).toBe(true);
  });
  it("does not ask for an address that already has an account here", () => {
    expect(mayAskEveryDirectory({ ...base, hasLocalAccount: true, workspaceNamed: true, enabledDirectories: 1 })).toBe(false);
  });
  it("asks about an unknown name with an @ only when the workspace is named or there is exactly one directory", () => {
    expect(mayAskEveryDirectory({ ...base, workspaceNamed: true, enabledDirectories: 4 })).toBe(true);
    expect(mayAskEveryDirectory({ ...base, enabledDirectories: 1 })).toBe(true);
  });
  it("never sends a mistyped or principal-name sign-in to several tenants' directories", () => {
    expect(mayAskEveryDirectory({ ...base, enabledDirectories: 2 })).toBe(false);
    expect(mayAskEveryDirectory({ ...base, enabledDirectories: 5 })).toBe(false);
    expect(mayAskEveryDirectory({ ...base, enabledDirectories: 0 })).toBe(false);
  });
});
