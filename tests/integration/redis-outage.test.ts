import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, clearSecurityCounters, createUser, newIp, owner, request, type Client, type TestUser } from "./helpers";

const compose = (...args: string[]) => execFileSync("docker", ["compose", "-f", "docker-compose.test.yml", ...args], { stdio: "ignore", timeout: 60_000 });

/**
 * What the app does while Redis is down. The rule: anything that stands between a guesser and
 * an account (sign-in, second step, password reset, the limits behind them) REFUSES with a 503
 * rather than carrying on without its protection; everything else keeps working, so people
 * who are signed in can keep chatting. Then Redis comes back and everything recovers by itself.
 *
 * This file stops the test Redis, so it restores it in `finally`/`afterAll`; the integration
 * suite runs its files one at a time, so nothing else is running meanwhile.
 */
describe("when Redis is down", () => {
  let person: TestUser;
  let session: Client;
  let channelId: string;
  let redisStopped = false;

  beforeAll(async () => {
    person = await createUser("member");
    session = await person.signIn();
    // A member made through the admin API is in no channel yet: the owner adds them to #general.
    const boss = await owner();
    const spaces = (await boss.get("/workspaces")).data as { id: string }[];
    const channels = (await boss.get(`/workspaces/${spaces[0].id}/channels`)).data as { id: string; name: string }[];
    const general = channels.find((c) => c.name === "general");
    expect(general, "the workspace has a #general").toBeTruthy();
    expect((await boss.post(`/channels/${general!.id}/members`, { userIds: [person.id] })).status).toBe(200);
    channelId = general!.id;
  });
  afterAll(async () => {
    if (redisStopped) compose("start", "redis");
    await clearSecurityCounters().catch(() => undefined);
  });

  it("refuses sign-in, the second step and password reset with a clear, retryable 503 — never a 500, never an open door", async () => {
    compose("stop", "redis");
    redisStopped = true;

    const right = await api("POST", "/auth/login", { body: { email: person.email, password: person.password }, ip: newIp() });
    expect(right.status, JSON.stringify(right.data)).toBe(503);
    expect(right.data.code).toBe("unavailable");
    expect(right.headers.get("retry-after")).toBeTruthy();
    expect(right.cookie, "no session may start").toBe("");

    // A wrong password is refused the same way: nothing is counted, nothing is let through.
    const wrong = await api("POST", "/auth/login", { body: { email: person.email, password: "wrong-password-xx" }, ip: newIp() });
    expect(wrong.status).toBe(503);

    for (const [path, body] of [
      ["/auth/two-factor/verify", { challenge: "x".repeat(40), code: "123456" }],
      ["/auth/forgot-password", { email: person.email }],
    ] as const) {
      const reply = await api("POST", path, { body, ip: newIp() });
      expect(reply.status, `${path}: ${JSON.stringify(reply.data)}`).toBe(503);
      expect(reply.data.code).toBe("unavailable");
    }
  }, 120_000);

  it("keeps people who are already signed in working: they are checked against the database, and messages are saved", async () => {
    expect((await session.get("/auth/me")).status).toBe(200);
    expect((await session.get("/users")).status).toBe(200);
    const posted = await session.post(`/channels/${channelId}/messages`, { body: "sent while Redis was down" });
    expect(posted.status, JSON.stringify(posted.data)).toBe(201);
    const list = await session.get(`/channels/${channelId}/messages`);
    expect(JSON.stringify(list.data)).toContain("sent while Redis was down");
  }, 60_000);

  it("says so on the readiness probe (503, cache false) while staying alive", async () => {
    const ready = await request("GET", "/api/v1/health?ready=1");
    expect(ready.status).toBe(503);
    expect(ready.data).toMatchObject({ status: "degraded", cache: false });
    expect((await request("GET", "/api/v1/health")).status).toBe(200);
  }, 60_000);

  it("recovers by itself when Redis returns: sign-in works and the limits count again", async () => {
    compose("start", "redis");
    redisStopped = false;
    let status = 0;
    for (let attempt = 0; attempt < 30; attempt++) {
      status = (await api("POST", "/auth/login", { body: { email: person.email, password: person.password }, ip: newIp() })).status;
      if (status === 200) break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    expect(status).toBe(200);
    // The lockout works again: wrong passwords are answered 401 (counted), not 503.
    const wrong = await api("POST", "/auth/login", { body: { email: person.email, password: "wrong-password-xx" }, ip: newIp() });
    expect(wrong.status).toBe(401);
    expect((await request("GET", "/api/v1/health?ready=1")).status).toBe(200);
  }, 120_000);
});
