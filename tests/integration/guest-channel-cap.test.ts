import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createUser, db, newIp, owner, unique, type Client } from "./helpers";

/**
 * A number of channels as well as a list: a guest kept to at most N channels. The database refuses the one-too-many whoever adds
 * them and by whatever route (migration 0053); direct messages are not counted; the number goes when they stop being a guest;
 * a guest link can set it. It works beside the exact list (0052): a channel must be on the list and within the number.
 */

const PASSWORD = "tangerine-harbour-quietly-7";
const joinedEmails: string[] = [];
async function setGuestsAllowed(on: boolean) {
  await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', $1::jsonb)`, [JSON.stringify(on)]);
}
const channelsOf = async (userId: string) => (await db().query(`SELECT cm.channel_id FROM channel_members cm JOIN channels c ON c.id = cm.channel_id WHERE cm.user_id = $1 AND c.kind NOT IN ('dm','group_dm')`, [userId])).rows.map((r) => r.channel_id as string);
const capOf = async (userId: string) => (await db().query(`SELECT channel_cap FROM users WHERE id = $1`, [userId])).rows[0].channel_cap as number | null;

describe("per-guest channel cap", () => {
  let boss: Client;
  let a: string, b: string, c: string, d: string;

  beforeAll(async () => {
    boss = await owner();
    const make = async (label: string) => (await boss.post("/channels", { name: unique(label), kind: "public" })).data.id as string;
    [a, b, c, d] = [await make("gc-a"), await make("gc-b"), await make("gc-c"), await make("gc-d")];
    await setGuestsAllowed(true);
  });
  afterAll(async () => {
    await setGuestsAllowed(false);
    await db().query(`DELETE FROM users WHERE email = ANY($1::text[])`, [joinedEmails]);
  });

  const cap = (userId: string, maxChannels: number | null, client: Client = boss) => client.put(`/admin/users/${userId}/channel-cap`, { maxChannels });
  const add = (channelId: string, userId: string, client: Client = boss) => client.post(`/channels/${channelId}/members`, { userIds: [userId] });

  it("lets a guest into channels up to the number and refuses the next, whoever adds them", async () => {
    const guest = await createUser("guest");
    expect((await cap(guest.id, 2)).status).toBe(204);
    expect(await capOf(guest.id)).toBe(2);
    expect((await add(a, guest.id)).status).toBeLessThan(300);
    expect((await add(b, guest.id)).status).toBeLessThan(300);
    const refused = await add(c, guest.id);
    expect(refused.status).toBe(403);
    expect(refused.data.code).toBe("guest_channel_cap");
    const colleague = await createUser("member");
    await add(c, colleague.id);
    expect((await add(c, guest.id, await colleague.signIn())).status).toBe(403); // a member of that channel cannot either
    expect((await channelsOf(guest.id)).sort()).toEqual([a, b].sort());
    // the database itself refuses it, whatever route
    await expect(db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`, [c, guest.id])).rejects.toMatchObject({ code: "HX404" });
    // leaving a channel makes room
    expect((await boss.delete(`/channels/${a}/members/${guest.id}`)).status).toBeLessThan(300);
    expect((await add(c, guest.id)).status).toBeLessThan(300);
  });

  it("does not count or refuse direct messages", async () => {
    const guest = await createUser("guest");
    const friend = await createUser("member");
    await add(a, guest.id);
    await add(a, friend.id);
    expect((await cap(guest.id, 2)).status).toBe(204);
    const dm = await (await guest.signIn()).post("/dms", { userId: friend.id });
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300); // a direct message is allowed
    expect((await add(b, guest.id)).status).toBeLessThan(300);    // and did not use up one of the two
    expect((await add(c, guest.id)).status).toBe(403);            // the third channel is the one refused
    expect((await channelsOf(guest.id)).length).toBe(2);
    // and a guest who is full still can start a direct message
    const another = await createUser("member");
    await add(b, another.id);
    const full = await (await guest.signIn()).post("/dms", { userId: another.id });
    expect(full.status, JSON.stringify(full.data)).toBeLessThan(300);
    expect((await channelsOf(guest.id)).length).toBe(2);
  });

  it("0 keeps them to direct messages, and null lifts the number", async () => {
    const guest = await createUser("guest");
    expect((await cap(guest.id, 0)).status).toBe(204);
    expect((await add(a, guest.id)).status).toBe(403);
    expect((await cap(guest.id, null)).status).toBe(204);
    expect(await capOf(guest.id)).toBeNull();
    expect((await add(a, guest.id)).status).toBeLessThan(300);
  });

  it("will not set a number below what they are already in, and says how many to take them out of", async () => {
    const guest = await createUser("guest");
    for (const channel of [a, b, c]) await add(channel, guest.id);
    const refused = await cap(guest.id, 1);
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("over_cap");
    expect(refused.data.message).toMatch(/3 channels/);
    expect(refused.data.message).toMatch(/out of 2 first/);
    expect(await capOf(guest.id)).toBeNull(); // nothing changed
    expect((await channelsOf(guest.id)).length).toBe(3); // and nobody was taken out of anything
    expect((await cap(guest.id, 3)).status).toBe(204); // exactly as many is fine
  });

  it("works beside the exact list: a channel must be on the list and within the number", async () => {
    const guest = await createUser("guest");
    expect((await boss.put(`/admin/users/${guest.id}/channel-limit`, { channelIds: [a, b, c] })).status).toBe(204);
    expect((await cap(guest.id, 2)).status).toBe(204);
    expect((await add(a, guest.id)).status).toBeLessThan(300);
    expect((await add(b, guest.id)).status).toBeLessThan(300);
    const tooMany = await add(c, guest.id); // on the list, but one too many
    expect(tooMany.status).toBe(403);
    expect(tooMany.data.code).toBe("guest_channel_cap");
    await boss.delete(`/channels/${b}/members/${guest.id}`);
    const notListed = await add(d, guest.id); // room for it, but not on the list
    expect(notListed.status).toBe(403);
    expect(notListed.data.code).toBe("guest_channel_limit");
  });

  it("is exact when several people add the same guest at the same moment", async () => {
    const guest = await createUser("guest");
    expect((await cap(guest.id, 2)).status).toBe(204);
    const results = await Promise.all([a, b, c, d].map((channel) => add(channel, guest.id)));
    expect(results.filter((r) => r.status < 300)).toHaveLength(2);
    expect(results.filter((r) => r.status === 403)).toHaveLength(2);
    expect((await channelsOf(guest.id)).length).toBe(2);
  });

  it("holds a second addition until the first has finished, so the count it checks is true", async () => {
    const guest = await createUser("guest");
    expect((await cap(guest.id, 1)).status).toBe(204);
    const first = await db().connect();
    const second = await db().connect();
    try {
      await first.query("BEGIN");
      await first.query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`, [a, guest.id]); // not finished yet
      await second.query("BEGIN");
      let settled = false;
      const later = second.query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`, [b, guest.id]).then(
        () => { settled = true; return "added"; },
        (error: { code?: string }) => { settled = true; return error.code; },
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled, "the second addition waits for the first to finish").toBe(false);
      await first.query("COMMIT");
      expect(await later).toBe("HX404"); // and then sees the one channel that is there, and is refused
    } finally {
      await first.query("ROLLBACK").catch(() => undefined);
      await second.query("ROLLBACK").catch(() => undefined);
      first.release();
      second.release();
    }
    expect(await channelsOf(guest.id)).toEqual([a]);
  });

  it("is checked: only a guest, a sensible number, not your own, not above you, and by someone allowed", async () => {
    const guest = await createUser("guest");
    const member = await createUser("member");
    expect((await cap(member.id, 2)).status).toBe(422); // not a guest
    expect((await cap(guest.id, -1)).status).toBe(400);
    expect((await cap(guest.id, 101)).status).toBe(400);
    expect((await boss.put(`/admin/users/${guest.id}/channel-cap`, { maxChannels: 1.5 })).status).toBe(400);
    expect((await boss.put(`/admin/users/${guest.id}/channel-cap`, {})).status).toBe(400);
    expect((await cap("u_nobody", 2)).status).toBe(404);
    expect((await cap(guest.id, 2, await member.signIn())).status).toBe(403); // no permission
    const admin = await createUser("admin");
    expect((await cap(admin.id, 2, await admin.signIn())).status).toBe(403); // not your own
    expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'user.channel_cap_set' LIMIT 1`)).rowCount).toBe(1);
  });

  it("goes when they stop being a guest, and is not enforced on someone who is not one", async () => {
    const guest = await createUser("guest");
    await cap(guest.id, 1);
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const memberRole = roles.find((role) => role.kind === "member")!.id;
    expect((await boss.put(`/admin/users/${guest.id}/role`, { roleId: memberRole })).status).toBe(204);
    expect(await capOf(guest.id)).toBeNull();
    for (const channel of [a, b]) expect((await add(channel, guest.id)).status).toBeLessThan(300);
    // a stale number on someone who is no longer a guest is not enforced
    await db().query(`UPDATE users SET channel_cap = 1 WHERE id = $1`, [guest.id]);
    expect((await add(c, guest.id)).status).toBeLessThan(300);
  });

  it("is listed for the administration screen", async () => {
    const guest = await createUser("guest");
    await cap(guest.id, 4);
    const body = (await boss.get("/admin/users")).data as { items?: { id: string; channelCap: number | null }[] } | { id: string; channelCap: number | null }[];
    const users = Array.isArray(body) ? body : (body.items ?? []);
    expect(users.find((u) => u.id === guest.id)?.channelCap).toBe(4);
    expect(users.find((u) => u.id !== guest.id)?.channelCap).toBeNull();
  });

  it("a guest link can set the number: the channels it names, and then no more than that in all", async () => {
    const maker = await (await createUser("admin", unique("Gc Maker"))).signIn();
    const join = async (token: string) => {
      const email = `${unique("gc")}@test.helix.invalid`;
      joinedEmails.push(email);
      const reply = await api("POST", `/join/${token}`, { body: { fullName: "Capped Guest", email, password: PASSWORD }, ip: newIp() });
      expect(reply.status, JSON.stringify(reply.data)).toBeLessThan(300);
      return (await db().query(`SELECT id FROM users WHERE email = $1`, [email])).rows[0].id as string;
    };
    const made = await maker.post("/invites", { guest: { channelIds: [a], accessDays: 30, maxChannels: 2 } });
    expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
    const guest = await join((made.data.url as string).split("/join/")[1]);
    expect(await capOf(guest)).toBe(2);
    expect(await channelsOf(guest)).toEqual([a]);
    expect((await add(b, guest)).status).toBeLessThan(300);
    expect((await add(c, guest)).status).toBe(403);
    // a number below what the link itself brings them into is refused when making it
    const tooLow = await maker.post("/invites", { guest: { channelIds: [a, b, c], accessDays: 30, maxChannels: 2 } });
    expect(tooLow.status).toBe(422);
    expect(tooLow.data.code).toBe("cap_below_channels");
    // no number: as before
    const plain = await join(((await maker.post("/invites", { guest: { channelIds: [a], accessDays: 30 } })).data.url as string).split("/join/")[1]);
    expect(await capOf(plain)).toBeNull();
  });
  it("*Add person* can set the list and the number: the account is created, put in the channels named, and then limited", async () => {
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const guestRole = roles.find((r) => r.kind === "guest")!.id;
    const memberRole = roles.find((r) => r.kind === "member")!.id;
    const nameOf = async (id: string) => (await db().query(`SELECT name FROM channels WHERE id = $1`, [id])).rows[0].name as string;
    const [an, bn] = [await nameOf(a), await nameOf(b)];
    const make = async (extra: Record<string, unknown>, roleId = guestRole) => {
      const email = `${unique("gc-add")}@test.helix.invalid`;
      joinedEmails.push(email);
      const reply = await boss.post("/admin/users", { email, fullName: unique("Added Guest"), password: PASSWORD, roleId, ...extra });
      const id = reply.status < 300 ? (reply.data.id as string) : "";
      return { reply, id, email };
    };

    // a list: exactly the channels named, and nobody can add them to another
    const locked = await make({ channels: [an, bn], lockChannels: true });
    expect(locked.reply.status, JSON.stringify(locked.reply.data)).toBe(201);
    expect((await channelsOf(locked.id)).sort()).toEqual([a, b].sort());
    expect((await add(c, locked.id)).data.code).toBe("guest_channel_limit");
    // a number: the channels named count, and the next one is refused
    const capped = await make({ channels: [an], maxChannels: 2 });
    expect(capped.reply.status).toBe(201);
    expect(await capOf(capped.id)).toBe(2);
    expect((await add(b, capped.id)).status).toBeLessThan(300);
    expect((await add(c, capped.id)).data.code).toBe("guest_channel_cap");
    // both together; and 0 keeps them to direct messages
    const both = await make({ channels: [an], lockChannels: true, maxChannels: 1 });
    expect(both.reply.status).toBe(201);
    expect((await add(b, both.id)).status).toBe(403);
    const none = await make({ maxChannels: 0 });
    expect(none.reply.status).toBe(201);
    expect((await add(a, none.id)).data.code).toBe("guest_channel_cap");
    // a number below the channels named is refused before anything is made
    const tooLow = await make({ channels: [an, bn], maxChannels: 1 });
    expect(tooLow.reply.status).toBe(422);
    expect(tooLow.reply.data.code).toBe("cap_below_channels");
    expect((await db().query(`SELECT 1 FROM users WHERE email = $1`, [tooLow.email])).rowCount).toBe(0);
    // not for anyone but a guest
    const notGuest = await make({ maxChannels: 2 }, memberRole);
    expect(notGuest.reply.status).toBe(422);
    expect(notGuest.reply.data.code).toBe("not_a_guest");
    expect((await make({ lockChannels: true }, memberRole)).reply.status).toBe(422);
    // neither asked for: as before, nothing set
    const plain = await make({ channels: [an] });
    expect(plain.reply.status).toBe(201);
    expect(await capOf(plain.id)).toBeNull();
    expect((await add(c, plain.id)).status).toBeLessThan(300);
  });
});
