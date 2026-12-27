import { afterAll, describe, expect, it } from "vitest";
import { createUser, db, owner } from "./helpers";

/** Automatic sign-out after inactivity: the workspace's limit (default 24 hours), set only by owners and admins, applied to everyone. */

async function setIdleHours(hours: number | null) {
  const boss = await owner();
  if (hours === null) await db().query(`UPDATE workspaces SET settings = settings - 'sessionIdleHours'`);
  else expect((await boss.patch("/admin/settings", { sessionIdleHours: hours })).status).toBeLessThan(300);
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
  afterAll(async () => { await setIdleHours(null); });

  it("is 24 hours unless someone chose otherwise", async () => {
    await setIdleHours(null);
    const boss = await owner();
    expect((await boss.get("/admin/settings")).data.sessionIdleHours).toBe(24);
  });

  it("keeps someone who was active 23 hours ago, and signs out someone away for 25", async () => {
    await setIdleHours(null);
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
    await setIdleHours(1);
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
    await setIdleHours(24);
    const people = await Promise.all((["member", "admin", "member"] as const).map((role) => createUser(role)));
    const clients = await Promise.all(people.map((person) => person.signIn()));
    for (const client of clients) expect((await client.get("/bootstrap")).status).toBe(200);
    for (const person of people) await lastActiveAgo(person.id, 3);
    for (const client of clients) expect((await client.get("/bootstrap")).status).toBe(200);

    await setIdleHours(2);
    for (const person of people) await lastActiveAgo(person.id, 3);
    for (const client of clients) expect((await client.get("/bootstrap")).status).toBe(401);
  });

  it("can be changed by an owner or an admin, and by nobody else", async () => {
    const admin = await (await createUser("admin")).signIn();
    expect((await admin.patch("/admin/settings", { sessionIdleHours: 12 })).status).toBeLessThan(300);
    expect((await (await owner()).get("/admin/settings")).data.sessionIdleHours).toBe(12);

    const member = await (await createUser("member")).signIn();
    expect((await member.patch("/admin/settings", { sessionIdleHours: 1 })).status).toBe(403);
    expect((await member.get("/admin/settings")).status).toBe(403);
    const another = await (await createUser("member")).signIn();
    expect((await another.patch("/admin/settings", { sessionIdleHours: 9999 })).status).toBe(403);
    expect((await (await owner()).get("/admin/settings")).data.sessionIdleHours).toBe(12);
  });

  it("refuses nonsense values", async () => {
    const boss = await owner();
    for (const bad of [0, -1, 1.5, 8761, "24", null]) {
      expect((await boss.patch("/admin/settings", { sessionIdleHours: bad })).status, String(bad)).toBe(400);
    }
    expect((await boss.get("/admin/settings")).data.sessionIdleHours).toBe(12);
  });
});
