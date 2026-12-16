import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backgroundPool, pool } from "@server/db/client";
import { identityFor } from "@server/lib/rate-limit";
import { redis } from "@server/lib/redis";
import { sessionIdFor } from "@server/lib/session-token";
import { owner, unique, type Client } from "./helpers";

/**
 * Which bucket a caller is counted in. A cookie or bearer token that belongs to nothing must never give a fresh, empty bucket:
 * otherwise a random cookie per request lifts every limit, and a bot's token plus a junk cookie is counted under the junk.
 */
describe("rate-limit identity", () => {
  let boss: Client;
  let sessionToken = "";
  let botToken = "";
  const ip = "203.0.113.7";

  beforeAll(async () => {
    boss = await owner();
    sessionToken = boss.cookie.split(";")[0].split("=").slice(1).join("=");
    const bot = await boss.post("/admin/integrations/bots", { displayName: "Limit bot", username: unique("limitbot") });
    botToken = (await boss.post(`/admin/integrations/bots/${bot.data.bot.id}/tokens`, { name: "t" })).data.token;
    expect(botToken).toMatch(/^hlx_/);
  });

  it("counts a live session as that session", async () => {
    expect(await identityFor({ ip, cookieToken: sessionToken })).toBe(`session:${sessionIdFor(sessionToken)}`);
  });

  it("counts a cookie that belongs to no session by the caller's address, however often it changes", async () => {
    const buckets = new Set<string>();
    for (let i = 0; i < 5; i++) buckets.add(await identityFor({ ip, cookieToken: randomBytes(24).toString("hex") }));
    expect([...buckets]).toEqual([`ip:${ip}`]);
  });

  it("counts a live bot token as that token, and a made-up one by address", async () => {
    expect(await identityFor({ ip, bearer: botToken })).toMatch(/^token:/);
    expect(await identityFor({ ip, bearer: `hlx_bot_${randomBytes(24).toString("hex")}` })).toBe(`ip:${ip}`);
  });

  it("counts a bot token by the token even when a junk cookie comes with it", async () => {
    const withJunk = new Set<string>();
    for (let i = 0; i < 4; i++) withJunk.add(await identityFor({ ip, bearer: botToken, cookieToken: randomBytes(24).toString("hex") }));
    expect(withJunk.size).toBe(1);
    expect([...withJunk][0]).toMatch(/^token:/);
  });

  it("falls back to the address when a header is not a token at all", async () => {
    expect(await identityFor({ ip, bearer: "not-a-token" })).toBe(`ip:${ip}`);
    expect(await identityFor({ ip })).toBe(`ip:${ip}`);
    expect(await identityFor({ ip, cookieToken: "x".repeat(300) })).toBe(`ip:${ip}`);
  });

  afterAll(async () => { await Promise.all([pool.end(), backgroundPool.end(), redis.quit().catch(() => undefined)]); });
});
