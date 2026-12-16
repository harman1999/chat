import { describe, expect, it } from "vitest";
import { api, BASE_URL, createUser, newIp, request } from "./helpers";

describe("request hardening", () => {
  describe("changes from another origin", () => {
    it("are refused when a browser says they come from another site", async () => {
      const user = await (await createUser("member")).signIn();
      for (const origin of ["https://evil.example", "http://localhost:9999", "null", "not a url"]) {
        const reply = await user.put("/users/me/status", { emoji: "x", text: "x" }, { origin });
        expect(reply.status, origin).toBe(403);
        expect(reply.data.code).toBe("cross_origin");
      }
    });

    it("are allowed from the app's own origin, and with no Origin at all (a script, not a browser)", async () => {
      const user = await (await createUser("member")).signIn();
      expect((await user.get("/auth/me")).status).toBe(200);
      expect((await user.put("/users/me/presence", { status: "away" })).status).not.toBe(403);
      expect((await user.put("/users/me/presence", { status: "away" }, { origin: null })).status).not.toBe(403);
    });

    it("do not apply to reading", async () => {
      const user = await (await createUser("member")).signIn();
      expect((await user.get("/auth/me", { headers: { origin: "https://evil.example" } })).status).toBe(200);
    });
  });

  describe("request bodies", () => {
    it("are limited as they arrive, so a chunked body with no declared length cannot skip the limit", async () => {
      const chunk = new Uint8Array(64 * 1024);
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= 3 * 1024 * 1024) return controller.close();
          sent += chunk.length;
          controller.enqueue(chunk);
        },
      });
      const reply = await request("POST", "/api/v1/auth/login", { raw: stream as unknown as BodyInit, headers: { "content-type": "application/json" }, ip: newIp() });
      expect([400, 413]).toContain(reply.status); // refused, not buffered whole and parsed
      expect((await api("GET", "/health")).status).toBe(200); // and the server is fine
    });

    it("refuse a NUL character in JSON (Postgres cannot store it)", async () => {
      const user = await (await createUser("member")).signIn();
      const reply = await user.patch("/users/me", { displayName: "bad\u0000name", fullName: "x", title: "", department: "", timezone: "UTC" });
      expect(reply.status).toBe(400);
    });

    it("refuse a NUL in the address, query string and a path segment", async () => {
      const user = await (await createUser("member")).signIn();
      for (const path of ["/search?q=a%00b", "/channels/a%00b", "/users/a%00b"]) {
        const reply = await user.get(path);
        expect(reply.status, path).toBe(400);
      }
    });

    it("refuse bodies that are not JSON, and JSON that is the wrong shape — without a 500", async () => {
      for (const raw of ["not json", "[]", "null", '"string"', "{", "<xml/>"]) {
        const reply = await request("POST", "/api/v1/auth/login", { raw, headers: { "content-type": "application/json" }, ip: newIp() });
        expect(reply.status, raw).toBeLessThan(500);
        expect(reply.status).toBeGreaterThanOrEqual(400);
      }
    });
  });

  describe("errors", () => {
    it("do not leak internals: unknown routes and bad ids give plain 4xx answers", async () => {
      const user = await (await createUser("member")).signIn();
      for (const path of ["/does-not-exist", "/channels/not-a-real-id", "/users/not-a-real-id", "/files/not-a-real-id/content", "/threads/nope"]) {
        const reply = await user.get(path);
        expect(reply.status, path).toBeGreaterThanOrEqual(400);
        expect(reply.status, path).toBeLessThan(500);
        expect(JSON.stringify(reply.data)).not.toMatch(/at \/|node_modules|\.ts:|stack|ECONNREFUSED|postgres/i);
      }
    });

    it("answer a wrong method with 405, not an error page", async () => {
      expect((await api("DELETE", "/health")).status).toBe(405);
    });
  });

  describe("sign-in flooding", () => {
    it("does not take the server down: a burst of sign-ins gets answers, never a 500", async () => {
      const replies = await Promise.all(
        Array.from({ length: 24 }, () => api("POST", "/auth/login", { body: { email: "flood@test.helix.invalid", password: "flood-flood-flood" }, ip: newIp() })),
      );
      // 428 is the puzzle: guesses are counted as they arrive, so later ones in a burst must solve it before any password is checked.
      for (const reply of replies) expect([401, 428, 429, 503]).toContain(reply.status);
      expect((await api("GET", "/health")).status).toBe(200);
    });
  });

  it("serves the API from the address the tests expect", async () => {
    expect(BASE_URL).toMatch(/^http/);
  });
});
