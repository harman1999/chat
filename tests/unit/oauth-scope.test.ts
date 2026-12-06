import { describe, expect, it } from "vitest";
import { scopeAllowsWriting } from "@server/lib/oauth-scope";

describe("OAuth scopes that allow changing things", () => {
  it("allows writing for write-like scopes", () => {
    for (const scope of ["write", "*", "admin", "messages:write", "files:manage", "channels:admin", "messages:*", "MESSAGES:WRITE"]) {
      expect(scopeAllowsWriting(scope), scope).toBe(true);
    }
  });
  it("keeps everything else read-only", () => {
    for (const scope of ["messages:read", "read", "profile", "email", "writer", "write:read", "", "messages:writes"]) {
      expect(scopeAllowsWriting(scope), scope).toBe(false);
    }
  });
});
