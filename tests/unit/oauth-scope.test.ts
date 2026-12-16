import { describe, expect, it } from "vitest";
import { scopeAllowsWriting, scopesAllowReading } from "@server/lib/oauth-scope";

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

describe("what a narrow scope may read", () => {
  it("opens its own area and nothing else", () => {
    expect(scopesAllowReading(["messages:read"], "/api/v1/channels/c1/messages")).toBe(true);
    expect(scopesAllowReading(["messages:read"], "/api/v1/search")).toBe(true);
    expect(scopesAllowReading(["files"], "/api/v1/files/f1/content")).toBe(true);
    expect(scopesAllowReading(["profile"], "/api/v1/auth/me")).toBe(true);
    expect(scopesAllowReading(["profile"], "/api/v1/channels")).toBe(false);
    expect(scopesAllowReading(["profile"], "/api/v1/channels/c1/messages")).toBe(false);
    expect(scopesAllowReading(["messages:read"], "/api/v1/admin/audit-log")).toBe(false);
    expect(scopesAllowReading(["messages:read"], "/api/v1/notifications")).toBe(false);
    expect(scopesAllowReading(["made-up"], "/api/v1/channels")).toBe(false);
    expect(scopesAllowReading([], "/api/v1/auth/me")).toBe(false);
  });
  it("lets a broad scope read what the person can, but an area's write scope only its own area", () => {
    for (const scope of ["*", "read", "write", "admin"]) expect(scopesAllowReading([scope], "/api/v1/notifications"), scope).toBe(true);
    expect(scopesAllowReading(["messages:write"], "/api/v1/channels/c1/messages")).toBe(true);
    expect(scopesAllowReading(["messages:write"], "/api/v1/notifications")).toBe(false);
  });
});
