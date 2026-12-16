import { describe, expect, it } from "vitest";
import { newSessionToken, sessionIdFor } from "@server/lib/session-token";

describe("session tokens", () => {
  it("are 256 random bits, never repeated", () => {
    const a = newSessionToken();
    expect(Buffer.from(a, "base64url")).toHaveLength(32);
    expect(newSessionToken()).not.toBe(a);
  });

  it("are stored only as a SHA-256 that cannot be turned back into the cookie", () => {
    const token = newSessionToken();
    const id = sessionIdFor(token);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).not.toContain(token);
    expect(sessionIdFor(token)).toBe(id); // stable, so a lookup finds it
    expect(sessionIdFor(token + "x")).not.toBe(id);
  });
});
