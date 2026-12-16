import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clearPasswordLimits, createUser } from "./helpers";

/** The running app writes to this file (scripts/test-integration.sh). */
const LOG = ".next-test-server.log";
const lines = () => readFileSync(LOG, "utf8").split("\n").filter((line) => line.startsWith("{"));
const parsed = () => lines().map((line) => JSON.parse(line) as Record<string, unknown>);

describe("the server's log in production", () => {
  it("is JSON, one object per line, from the first line the app writes after start-up", () => {
    const config = parsed().filter((line) => line.component === "config");
    expect(config.length, "the start-up warnings should be JSON").toBeGreaterThan(0);
    expect(config[0]).toMatchObject({ level: "warn", service: "web" });
    expect(typeof config[0].time).toBe("string");
    expect(Number.isNaN(Date.parse(config[0].time as string))).toBe(false);
  });

  it("names a request that was rate limited, with the id the caller got back, and no secrets or query string", async () => {
    await clearPasswordLimits();
    const person = await createUser("member");
    const client = await person.signIn();
    // 5 password checks per 5 minutes on this route; the sixth is refused with a 429.
    let limited;
    for (let i = 0; i < 8 && !limited; i++) {
      const reply = await client.post("/users/me/passkeys/options?token=do-not-log-this", { password: "wrong-password-xx" });
      if (reply.status === 429) limited = reply;
    }
    expect(limited, "the route should rate-limit").toBeTruthy();
    const requestId = limited!.headers.get("x-request-id");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);

    await new Promise((resolve) => setTimeout(resolve, 500)); // the log is written as the response goes out
    const entry = parsed().find((line) => line.requestId === requestId);
    expect(entry, "the 429 should be logged under its request id").toBeTruthy();
    expect(entry).toMatchObject({ level: "warn", service: "web", component: "request", method: "POST", status: 429, path: "/api/v1/users/me/passkeys/options" });
    expect(JSON.stringify(entry)).not.toContain("do-not-log-this");
    await clearPasswordLimits();
  });

  it("gives every response a request id, and keeps one a caller supplies if it is well formed", async () => {
    const { request } = await import("./helpers");
    const fresh = await request("GET", "/api/v1/health");
    expect(fresh.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const mine = await request("GET", "/api/v1/health", { headers: { "x-request-id": "trace-abc123456" } });
    expect(mine.headers.get("x-request-id")).toBe("trace-abc123456");
    const hostile = await request("GET", "/api/v1/health", { headers: { "x-request-id": "bad id\twith spaces & <script>" } });
    expect(hostile.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});
