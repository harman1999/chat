import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, owner, unique, type Client } from "./helpers";

/**
 * "Seen by" ( GET /channels/:id/receipts ) and its live update ( `channel.read` ) reuse the
 * unread-count cursor (`channel_members.last_read_at`) — no new table. Both are kept only
 * where "seen by everyone" stays meaningful: a DM/group DM, or a channel with few enough
 * members (server/repo/channels.ts: MAX_RECEIPTS_MEMBERS) — everywhere else they come back
 * empty rather than erroring, so the frontend needs no special case for a large channel.
 */
describe("read receipts", () => {
  let boss: Client;
  let small: string;

  beforeAll(async () => {
    boss = await owner();
    small = (await boss.post("/channels", { name: unique("receipts-small"), kind: "public" })).data.id as string;
  });
  afterAll(async () => {
    await db().query(`DELETE FROM channels WHERE id = $1`, [small]);
  });

  it("shows who has read up to a message, never the viewer's own cursor", async () => {
    const a = await (await createUser("member")).signIn();
    const b = await (await createUser("member")).signIn();
    await boss.post(`/channels/${small}/members`, { userIds: [a.userId, b.userId] });

    await a.post(`/channels/${small}/read`, {});
    const seenByBoss = (await boss.get(`/channels/${small}/receipts`)).data.items as { userId: string; lastReadAt: string }[];
    expect(seenByBoss.some((item) => item.userId === a.userId)).toBe(true);
    expect(seenByBoss.some((item) => item.userId === boss.userId)).toBe(false); // never your own
    expect(seenByBoss.some((item) => item.userId === b.userId)).toBe(true); // present even unread — just an old cursor
  });

  it("refuses someone outside the channel", async () => {
    const outsider = await (await createUser("member")).signIn();
    const reply = await outsider.get(`/channels/${small}/receipts`);
    expect(reply.status).toBe(403);
  });

  it("comes back empty in a channel too large for receipts to stay meaningful, even for a member", async () => {
    const big = (await boss.post("/channels", { name: unique("receipts-big"), kind: "public" })).data.id as string;
    const extra = await db().query<{ n: number }>(`SELECT 13 - count(*)::int AS n FROM channel_members WHERE channel_id = $1`, [big]);
    const toAdd = Math.max(extra.rows[0].n, 0);
    const members: Client[] = [];
    for (let i = 0; i < toAdd; i++) members.push(await (await createUser("member")).signIn());
    await boss.post(`/channels/${big}/members`, { userIds: members.map((client) => client.userId) });
    for (const member of members) await member.post(`/channels/${big}/read`, {});

    const reply = await boss.get(`/channels/${big}/receipts`);
    expect(reply.status).toBe(200);
    expect(reply.data.items).toEqual([]);
    await db().query(`DELETE FROM channels WHERE id = $1`, [big]);
  });

  it("announces a read live to the channel, with nobody's own choice to hide — unlike votes, a read cursor is already public", async () => {
    const WS = `ws://localhost:${process.env.WS_PORT ?? 3399}`;
    const origin = process.env.PUBLIC_URL ?? "https://localhost:3300";
    const member = await (await createUser("member")).signIn();
    const outsider = await (await createUser("member")).signIn();
    await boss.post(`/channels/${small}/members`, { userIds: [member.userId] });

    const listen = (client: Client) => {
      const heard: { channelId: string; userId: string; lastReadAt: string }[] = [];
      const socket = new WebSocket(WS, { headers: { cookie: client.cookie }, origin });
      socket.on("message", (raw) => {
        try {
          const frame = JSON.parse(raw.toString());
          if (frame.event === "channel.read") heard.push(frame.payload);
        } catch { /* not ours */ }
      });
      socket.on("error", () => undefined);
      return { heard, socket };
    };
    const inside = listen(boss);
    const outside = listen(outsider);
    await new Promise((resolve) => setTimeout(resolve, 800));

    await member.post(`/channels/${small}/read`, {});
    const end = Date.now() + 5_000;
    while (inside.heard.length < 1 && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 40));

    expect(inside.heard).toHaveLength(1);
    expect(inside.heard[0]).toMatchObject({ channelId: small, userId: member.userId });
    expect(outside.heard).toHaveLength(0);
    inside.socket.close();
    outside.socket.close();
  });
});
