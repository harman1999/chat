import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createUser, db, newIp, owner, unique, type Client } from "./helpers";

/**
 * Per-guest channel limits: a guest kept to an exact list of channels. Whoever adds them, by whatever route, the database
 * refuses a channel outside the list (migration 0052); direct messages are not channels of that kind and still work; the
 * limit belongs to a guest and goes when they stop being one; a guest link can lock its guest to the channels it names.
 */

const PASSWORD = "tangerine-harbour-quietly-7";
const joinedEmails: string[] = [];
async function setGuestsAllowed(on: boolean) {
  await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', $1::jsonb)`, [JSON.stringify(on)]);
}
const memberOf = async (userId: string) => (await db().query(`SELECT channel_id FROM channel_members WHERE user_id = $1`, [userId])).rows.map((r) => r.channel_id as string);
const limitOf = async (userId: string) => (await db().query(`SELECT channel_limit FROM users WHERE id = $1`, [userId])).rows[0].channel_limit as string[] | null;

describe("per-guest channel limits", () => {
  let boss: Client;
  let a: string, b: string, c: string, secret: string;

  beforeAll(async () => {
    boss = await owner();
    a = (await boss.post("/channels", { name: unique("gl-a"), kind: "public" })).data.id;
    b = (await boss.post("/channels", { name: unique("gl-b"), kind: "public" })).data.id;
    c = (await boss.post("/channels", { name: unique("gl-c"), kind: "public" })).data.id;
    secret = (await boss.post("/channels", { name: unique("gl-secret"), kind: "private", memberIds: [] })).data.id;
    await setGuestsAllowed(true);
  });
  afterAll(async () => {
    await setGuestsAllowed(false);
    await db().query(`DELETE FROM users WHERE email = ANY($1::text[])`, [joinedEmails]);
  });

  const limit = (userId: string, channelIds: string[] | null, removeOthers = false, client: Client = boss) => client.put(`/admin/users/${userId}/channel-limit`, { channelIds, removeOthers });
  const add = (channelId: string, userId: string, client: Client = boss) => client.post(`/channels/${channelId}/members`, { userIds: [userId] });

  it("keeps a guest to the listed channels: adding them anywhere else is refused, whoever does it", async () => {
    const guest = await createUser("guest");
    expect((await add(a, guest.id)).status).toBeLessThan(300);
    expect((await limit(guest.id, [a, b])).status).toBe(204);
    expect(await limitOf(guest.id)).toEqual([a, b]);
    // a listed channel is fine; one that is not is refused with the same answer for an owner and for a member of that channel
    expect((await add(b, guest.id)).status).toBeLessThan(300);
    const refused = await add(c, guest.id);
    expect(refused.status).toBe(403);
    expect(refused.data.code).toBe("guest_channel_limit");
    const colleague = await createUser("member");
    await add(c, colleague.id);
    expect((await add(c, guest.id, await colleague.signIn())).status).toBe(403);
    expect((await add(secret, guest.id)).status).toBe(403);
    expect((await memberOf(guest.id)).sort()).toEqual([a, b].sort());
    // the database itself refuses it, whatever route (a direct insert stands in for any future one)
    await expect(db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`, [c, guest.id])).rejects.toMatchObject({ code: "HX403" });
  });

  it("does not touch direct messages, and a person who is not limited is as before", async () => {
    const guest = await createUser("guest");
    const friend = await createUser("member");
    await add(a, guest.id);
    await add(a, friend.id);
    expect((await limit(guest.id, [a])).status).toBe(204);
    const dm = await (await guest.signIn()).post("/dms", { userId: friend.id });
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300); // a person they share a channel with
    const other = await createUser("guest");
    expect((await add(c, other.id)).status).toBeLessThan(300); // no limit on this one
    expect(await limitOf(other.id)).toBeNull();
  });

  it("will not remove anyone's channels unless told to, and says which", async () => {
    const guest = await createUser("guest");
    await add(a, guest.id);
    await add(b, guest.id);
    await add(c, guest.id);
    const refused = await limit(guest.id, [a]);
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("outside_channels");
    expect(refused.data.message).toMatch(/2 channels/);
    expect(await limitOf(guest.id)).toBeNull(); // nothing changed
    expect((await memberOf(guest.id)).length).toBe(3);
    expect((await limit(guest.id, [a], true)).status).toBe(204);
    expect(await memberOf(guest.id)).toEqual([a]);
    // an empty list keeps them to direct messages only
    expect((await limit(guest.id, [], true)).status).toBe(204);
    expect(await memberOf(guest.id)).toEqual([]);
    expect((await add(a, guest.id)).status).toBe(403);
    // and the limit can be lifted
    expect((await limit(guest.id, null)).status).toBe(204);
    expect(await limitOf(guest.id)).toBeNull();
    expect((await add(a, guest.id)).status).toBeLessThan(300);
  });

  it("is checked: only a guest, only real channels, a private one only if you are in it, not your own, not above you", async () => {
    const guest = await createUser("guest");
    const member = await createUser("member");
    expect((await limit(member.id, [a])).status).toBe(422); // not a guest
    expect((await limit(guest.id, ["ch_nope"])).status).toBe(422);
    expect((await limit(guest.id, Array.from({ length: 51 }, (_, i) => `x${i}`))).status).toBe(400);
    expect((await limit("u_nobody", [a])).status).toBe(404);
    expect((await limit(guest.id, [a], false, await member.signIn())).status).toBe(403); // no permission
    const admin = await createUser("admin");
    const adminIn = await admin.signIn();
    expect((await limit(admin.id, [a], false, adminIn)).status).toBe(403); // not your own
    const theirs = (await adminIn.post("/channels", { name: unique("gl-theirs"), kind: "private", memberIds: [] })).data.id as string;
    expect((await limit(guest.id, [theirs])).status).toBe(422); // a private channel the owner is not in
    // a private channel the maker is in can be listed; the 409 does not name private channels the maker is not in
    const mine = (await adminIn.post("/channels", { name: unique("gl-mine"), kind: "private", memberIds: [] })).data.id as string;
    const g2 = await createUser("guest");
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`, [secret, g2.id]);
    const hidden = await limit(g2.id, [mine], false, adminIn);
    expect(hidden.status).toBe(409);
    expect(hidden.data.message).toContain("private you are not in");
    expect(hidden.data.message).not.toContain("gl-secret");
    expect((await limit(g2.id, [mine], true, adminIn)).status).toBe(204);
    expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'user.channel_limit_set' LIMIT 1`)).rowCount).toBe(1);
  });

  it("goes when they stop being a guest, and does not apply to someone who is not one", async () => {
    const guest = await createUser("guest");
    await limit(guest.id, [a]);
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const memberRole = roles.find((role) => role.kind === "member")!.id;
    expect((await boss.put(`/admin/users/${guest.id}/role`, { roleId: memberRole })).status).toBe(204);
    expect(await limitOf(guest.id)).toBeNull();
    expect((await add(c, guest.id)).status).toBeLessThan(300);
    // a stale list on someone who is no longer a guest is not enforced
    await db().query(`UPDATE users SET channel_limit = $2::text[] WHERE id = $1`, [guest.id, [a]]);
    expect((await add(b, guest.id)).status).toBeLessThan(300);
  });

  it("lists the limit for the administration screen", async () => {
    const guest = await createUser("guest");
    await limit(guest.id, [a, b]);
    const row = ((await boss.get("/admin/users")).data as { items?: { id: string; channelLimit: string[] | null }[] } | { id: string; channelLimit: string[] | null }[]);
    const users = Array.isArray(row) ? row : (row.items ?? []);
    expect(users.find((u) => u.id === guest.id)?.channelLimit).toEqual([a, b]);
    expect(users.find((u) => u.id !== guest.id)?.channelLimit).toBeNull();
  });

  it("a guest link can lock its guest to the channels it names (and only that, when asked)", async () => {
    const maker = await (await createUser("admin", unique("Gl Maker"))).signIn();
    const make = async (lockChannels: boolean) => {
      const made = await maker.post("/invites", { guest: { channelIds: [a, b], accessDays: 30, lockChannels } });
      expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
      return (made.data.url as string).split("/join/")[1];
    };
    const join = async (token: string) => {
      const email = `${unique("gl")}@test.helix.invalid`;
      joinedEmails.push(email);
      const reply = await api("POST", `/join/${token}`, { body: { fullName: "Locked Guest", email, password: PASSWORD }, ip: newIp() });
      expect(reply.status, JSON.stringify(reply.data)).toBeLessThan(300);
      return (await db().query(`SELECT id FROM users WHERE email = $1`, [email])).rows[0].id as string;
    };
    const locked = await join(await make(true));
    expect((await limitOf(locked))!.sort()).toEqual([a, b].sort());
    expect((await add(c, locked)).status).toBe(403);
    const free = await join(await make(false));
    expect(await limitOf(free)).toBeNull();
    expect((await add(c, free)).status).toBeLessThan(300);
  });
});
