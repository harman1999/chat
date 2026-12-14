import { afterAll, describe, expect, it } from "vitest";
import { backgroundPool, inBackground, pool, query, transaction } from "@server/db/client";

/**
 * Work started after a request is answered (emails, push, webhooks, workflows, notifications) runs on a pool of its own, so a
 * burst of it can never take the connections that requests are waiting for.
 */
const appName = async () => (await query<{ a: string }>(`SELECT current_setting('application_name') AS a`))[0].a;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterAll(async () => { await Promise.all([pool.end(), backgroundPool.end()]); });

describe("background database pool", () => {
  it("is used by work started in the background, and by nothing else", async () => {
    expect(await appName()).not.toBe("helix-background");
    expect(await inBackground(appName)).toBe("helix-background");
    // a transaction too, and what it awaits
    expect(await inBackground(() => transaction(async (client) => (await client.query(`SELECT current_setting('application_name') AS a`)).rows[0].a))).toBe("helix-background");
  });

  it("does not leak into the request that started it", async () => {
    const started = inBackground(async () => { await sleep(80); return appName(); });
    expect(await appName()).not.toBe("helix-background"); // the request's own chain, in the same moment
    expect(await started).toBe("helix-background");
  });

  it("keeps working when every connection requests use is taken (and the other way round)", async () => {
    const held = await Promise.all(Array.from({ length: pool.options.max ?? 10 }, () => pool.connect()));
    try {
      const requestSide = await Promise.race([query(`SELECT 1`).then(() => "answered"), sleep(400).then(() => "waiting")]);
      expect(requestSide, "all request connections are taken, so a request waits").toBe("waiting");
      expect(await inBackground(() => query<{ n: number }>(`SELECT 1 AS n`))).toEqual([{ n: 1 }]);
    } finally {
      held.forEach((client) => client.release());
    }
    // and background work taking all of its own connections leaves requests alone
    const background = await Promise.all(Array.from({ length: backgroundPool.options.max ?? 4 }, () => backgroundPool.connect()));
    try {
      expect(await Promise.race([query(`SELECT 1`).then(() => "answered"), sleep(2000).then(() => "waiting")])).toBe("answered");
    } finally {
      background.forEach((client) => client.release());
    }
  });

  it("waits for a connection longer than the request pool does, so late work is not lost work", () => {
    expect(backgroundPool.options.connectionTimeoutMillis).toBeGreaterThan(pool.options.connectionTimeoutMillis ?? 0);
    expect(backgroundPool.options.max).toBeLessThan(pool.options.max ?? 10);
  });
});
