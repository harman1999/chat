import { afterAll, describe, expect, it } from "vitest";
import { createUser, db, owner } from "./helpers";

/** Automatic sign-out after inactivity: the workspace's limit (default 24 hours), set only by owners and admins, applied to everyone. */

async function setIdleMinutes(minutes: number | null) {
  const boss = await owner();
  if (minutes === null) await db().query(`UPDATE workspaces SET settings = settings - 'sessionIdleHours' - 'sessionIdleMinutes'`);
  else expect((await boss.patch("/admin/settings", { sessionIdleMinutes: minutes })).status).toBeLessThan(300);
}

/** Pretends the person last did something this long ago (every request records the time in `sessions.last_active_at`). */
async function lastActiveAgo(userId: string, hours: number) {
  await db().query(`UPDATE sessions SET last_active_at = now() - make_interval(secs => $2::float8 * 3600) WHERE user_id = $1`, [userId, hours]);
}

/** The time is written just after the response, so wait for it. */
async function secondsSinceLastActive(userId: string, atMost: number): Promise<number> {
  const until = Date.now() + 5_000;
  for (;;) {
    const row = await db().query(`SELECT extract(epoch FROM now() - max(last_active_at)) AS seconds FROM sessions WHERE user_id = $1`, [userId]);
    const seconds = Number(row.rows[0].seconds);
    if (seconds <= atMost || Date.now() > until) return seconds;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("signing out people who have been away", () => {
  afterAll(async () => { await setIdleMinutes(null); });

  it("is 24 hours unless someone chose otherwise", async () => {
    await setIdleMinutes(null);
    const boss = await owner();
    expect((await boss.get("/admin/settings")).data.sessionIdleMinutes).toBe(1440);
  });

  it("keeps someone who was active 23 hours ago, and signs out someone away for 25", async () => {
    await setIdleMinutes(null);
    const person = await createUser("member");
    const client = await person.signIn();
    expect((await client.get("/bootstrap")).status).toBe(200);

    await lastActiveAgo(person.id, 23);
    expect((await client.get("/bootstrap")).status).toBe(200);

    await lastActiveAgo(person.id, 25);
    expect((await client.get("/bootstrap")).status).toBe(401);
    // gone for good, not only refused once: the session is deleted
    expect((await db().query(`SELECT 1 FROM sessions WHERE user_id = $1`, [person.id])).rowCount).toBe(0);
    expect((await client.get("/bootstrap")).status).toBe(401);
  });

  it("counts any request as activity, so someone using the app is never signed out", async () => {
    await setIdleMinutes(60);
    const person = await createUser("member");
    const client = await person.signIn();
    await lastActiveAgo(person.id, 0.9); // 54 minutes ago: inside the hour
    expect((await client.get("/bootstrap")).status).toBe(200);
    // that request was activity: the clock started again, so the next 54 minutes of quiet are not added to the first
    expect(await secondsSinceLastActive(person.id, 10)).toBeLessThan(10);
    await lastActiveAgo(person.id, 0.9);
    expect((await client.get("/bootstrap")).status).toBe(200);
    // 61 minutes away is too long
    await lastActiveAgo(person.id, 61 / 60);
    expect((await client.get("/bootstrap")).status).toBe(401);
  });

  it("applies to everyone at once, and a shorter limit reaches people who are already signed in", async () => {
    await setIdleMinutes(24 * 60);
    const people = await Promise.all((["member", "admin", "member"] as const).map((role) => createUser(role)));
    const clients = await Promise.all(people.map((person) => person.signIn()));
    for (const client of clients) expect((await client.get("/bootstrap")).status).toBe(200);
    for (const person of people) await lastActiveAgo(person.id, 3);
    for (const client of clients) expect((await client.get("/bootstrap")).status).toBe(200);

    await setIdleMinutes(2 * 60);
    for (const person of people) await lastActiveAgo(person.id, 3);
    for (const client of clients) expect((await client.get("/bootstrap")).status).toBe(401);
  });

  it("can be changed by an owner or an admin, and by nobody else", async () => {
    const admin = await (await createUser("admin")).signIn();
    expect((await admin.patch("/admin/settings", { sessionIdleMinutes: 720 })).status).toBeLessThan(300);
    expect((await (await owner()).get("/admin/settings")).data.sessionIdleMinutes).toBe(720);

    const member = await (await createUser("member")).signIn();
    expect((await member.patch("/admin/settings", { sessionIdleMinutes: 60 })).status).toBe(403);
    expect((await member.get("/admin/settings")).status).toBe(403);
    const another = await (await createUser("member")).signIn();
    expect((await another.patch("/admin/settings", { sessionIdleMinutes: 99999 })).status).toBe(403);
    expect((await (await owner()).get("/admin/settings")).data.sessionIdleMinutes).toBe(720);
  });

  it("can be set to a few minutes, and the limit is exact to the minute", async () => {
    await setIdleMinutes(10);
    const person = await createUser("member");
    const client = await person.signIn();
    expect((await client.get("/bootstrap")).status).toBe(200);
    await lastActiveAgo(person.id, 9 / 60);
    expect((await client.get("/bootstrap")).status).toBe(200);
    await lastActiveAgo(person.id, 11 / 60);
    expect((await client.get("/bootstrap")).status).toBe(401);
    expect((await (await owner()).get("/admin/settings")).data.sessionIdleMinutes).toBe(10);
  });

  it("still honours a limit an older client saved in whole hours, and converts it to minutes", async () => {
    await setIdleMinutes(null);
    await db().query(`UPDATE workspaces SET settings = settings || '{"sessionIdleHours": 2}'::jsonb`);
    const boss = await owner();
    expect((await boss.get("/admin/settings")).data.sessionIdleMinutes).toBe(120);
    const person = await createUser("member");
    const client = await person.signIn();
    await lastActiveAgo(person.id, 1.9);
    expect((await client.get("/bootstrap")).status).toBe(200);
    await lastActiveAgo(person.id, 2.1);
    expect((await client.get("/bootstrap")).status).toBe(401);
    // an older client may still send hours: they are stored as minutes, and the old key is gone
    expect((await boss.patch("/admin/settings", { sessionIdleHours: 3 })).status).toBeLessThan(300);
    expect((await boss.get("/admin/settings")).data.sessionIdleMinutes).toBe(180);
    expect((await db().query(`SELECT 1 FROM workspaces WHERE settings ? 'sessionIdleHours'`)).rowCount).toBe(0);
    await setIdleMinutes(720);
  });

  it("session length is in minutes too: at least 5, and the minutes decide how long a new sign-in lasts", async () => {
    const boss = await owner();
    expect((await boss.patch("/admin/settings", { sessionTimeoutMinutes: 4 })).status).toBe(400);
    expect((await boss.patch("/admin/settings", { sessionTimeoutMinutes: 90 })).status).toBeLessThan(300);
    try {
      expect((await boss.get("/admin/settings")).data.sessionTimeoutMinutes).toBe(90);
      const person = await createUser("member");
      await person.signIn();
      const row = await db().query(`SELECT extract(epoch FROM expires_at - now()) AS left FROM sessions WHERE user_id = $1`, [person.id]);
      expect(Number(row.rows[0].left)).toBeGreaterThan(80 * 60);
      expect(Number(row.rows[0].left)).toBeLessThanOrEqual(90 * 60);
    } finally {
      expect((await boss.patch("/admin/settings", { sessionTimeoutMinutes: 720 * 60 })).status).toBeLessThan(300);
    }
  });

  it("refuses nonsense values", async () => {
    const boss = await owner();
    for (const bad of [0, -1, 1.5, 525_601, "24", null]) {
      expect((await boss.patch("/admin/settings", { sessionIdleMinutes: bad })).status, String(bad)).toBe(400);
    }
    expect((await boss.get("/admin/settings")).data.sessionIdleMinutes).toBe(720);
  });
});
