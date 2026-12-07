import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, owner, request, unique, type Client, type TestUser } from "./helpers";

/**
 * Guests: people from outside the company, given only the channels they are invited to. The point is what
 * they cannot reach — so most of this is "a member can, and a guest cannot".
 */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function setGuestsAllowed(on: boolean) {
  await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', $1::jsonb)`, [JSON.stringify(on)]);
}
/** A member turned into a guest (the same rows an administrator's role change would write). */
async function makeGuest(user: TestUser) {
  const role = (await db().query(`SELECT id FROM roles WHERE kind = 'guest' AND workspace_id = (SELECT workspace_id FROM users WHERE id = $1)`, [user.id])).rows[0].id;
  await db().query(`UPDATE users SET role_id = $2, role = 'guest' WHERE id = $1`, [user.id, role]);
  // A new account joins the default channels; a guest is only where they were invited.
  await db().query(`DELETE FROM channel_members WHERE user_id = $1`, [user.id]);
}
const channel = async (client: Client, members: string[]) => (await client.post("/channels", { name: unique("gst"), kind: "private", memberIds: members })).data.id as string;
const ids = (people: { id: string }[]) => people.map((person) => person.id);

describe("what a guest can see", () => {
  let guest: TestUser, shared: TestUser, other: TestUser, guestIn: Client, sharedIn: Client, otherIn: Client, boss: Client;
  let sharedChannel: string, otherChannel: string;

  beforeAll(async () => {
    boss = await owner();
    guest = await createUser("member", "Gst Guest");
    shared = await createUser("member", "Gst Shared");
    other = await createUser("member", "Gst Other");
    sharedIn = await shared.signIn();
    otherIn = await other.signIn();
    await makeGuest(guest);
    sharedChannel = await channel(sharedIn, [guest.id]);
    otherChannel = await channel(otherIn, []);
    guestIn = await guest.signIn();
  });
  afterAll(async () => setGuestsAllowed(false));

  it("is the people they share a channel with — not the company directory", async () => {
    const seen = ids((await guestIn.get("/users")).data);
    expect(seen).toContain(guest.id);
    expect(seen).toContain(shared.id);
    expect(seen).not.toContain(other.id);
    expect(seen).not.toContain(boss.userId);
    // a member sees everyone
    const members = ids((await sharedIn.get("/users")).data);
    expect(members).toEqual(expect.arrayContaining([guest.id, shared.id, other.id]));

    expect((await guestIn.get(`/users/${shared.id}`)).status).toBe(200);
    expect((await guestIn.get(`/users/${other.id}`)).status).toBe(404);
    expect((await sharedIn.get(`/users/${other.id}`)).status).toBe(200);
  });

  it("is only the channels they are in", async () => {
    const mine = (await guestIn.get(`/workspaces/${(await db().query(`SELECT workspace_id FROM users WHERE id = $1`, [guest.id])).rows[0].workspace_id}/channels`)).data as { id: string }[];
    expect(ids(mine)).toEqual([sharedChannel]);
    expect((await guestIn.get(`/channels/${otherChannel}`)).status).toBe(404);
    expect((await guestIn.get(`/channels/${otherChannel}/messages`)).status).toBe(403);
  });

  it("is closed to profile photos of people outside their channels", async () => {
    const put = (client: Client) => request("PUT", "/api/v1/users/me/avatar", { raw: new Uint8Array(PNG), cookie: client.cookie, ip: client.ip, headers: { "content-type": "image/png" } });
    expect((await put(otherIn)).status).toBe(200);
    expect((await put(sharedIn)).status).toBe(200);
    const get = (client: Client, id: string) => request("GET", `/api/v1/users/${id}/avatar`, { cookie: client.cookie, ip: client.ip });
    expect((await get(guestIn, shared.id)).status).toBe(200);
    expect((await get(guestIn, other.id)).status).toBe(404);
    expect((await get(sharedIn, other.id)).status).toBe(200);
  });

  it("finds only those people when searching — by name or by email", async () => {
    const people = async (client: Client, q: string) => {
      const groups = (await client.get(`/search?q=${encodeURIComponent(q)}&kinds=person`)).data as { kind: string; results: { refId: string }[] }[];
      return groups.filter((group) => group.kind === "person").flatMap((group) => group.results.map((result) => result.refId));
    };
    expect(await people(guestIn, "Gst Shared")).toContain(shared.id);
    expect(await people(guestIn, "Gst Other")).not.toContain(other.id);
    expect(await people(guestIn, other.email)).toEqual([]);
    expect(await people(sharedIn, "Gst Other")).toContain(other.id);
  });

  it("does not include teams", async () => {
    const made = await boss.post("/teams", { name: unique("Gst Team") });
    expect(made.status).toBe(201);
    expect((await sharedIn.get("/teams")).data.length).toBeGreaterThan(0);
    expect((await guestIn.get("/teams")).data).toEqual([]);
    for (const path of [`/teams/${made.data.teamId ?? made.data.id}`, `/teams/${made.data.teamId ?? made.data.id}/members`, `/teams/${made.data.teamId ?? made.data.id}/channels`]) {
      expect((await guestIn.get(path)).status, path).toBe(404);
    }
  });
});

describe("what a guest can do", () => {
  let guest: TestUser, shared: TestUser, other: TestUser, guestIn: Client, sharedIn: Client, sharedChannel: string;

  beforeAll(async () => {
    guest = await createUser("member", "Gst Doer");
    shared = await createUser("member", "Gst Mate");
    other = await createUser("member", "Gst Stranger");
    sharedIn = await shared.signIn();
    await makeGuest(guest);
    sharedChannel = await channel(sharedIn, [guest.id]);
    guestIn = await guest.signIn();
  });

  it("talk in their channels, and to the people they can see", async () => {
    expect((await guestIn.post(`/channels/${sharedChannel}/messages`, { body: "hello from a guest" })).status).toBe(201);
    expect((await guestIn.post("/dms", { userId: shared.id })).status).toBe(200);
    expect((await guestIn.post("/dms", { userId: guest.id })).status).toBe(200); // a note to themselves
  });

  it("not start a conversation with someone outside their channels — and that looks like no such person", async () => {
    const refused = await guestIn.post("/dms", { userId: other.id });
    expect(refused.status).toBe(404);
    const nobody = await guestIn.post("/dms", { userId: "u_does-not-exist" });
    expect(nobody.status).toBe(404);
    expect(refused.data.message).toBe(nobody.data.message);
  });

  it("be reached by a member, and then see them", async () => {
    const stranger = await other.signIn();
    expect((await stranger.post("/dms", { userId: guest.id })).status).toBe(200);
    expect(ids((await guestIn.get("/users")).data)).toContain(other.id); // they now share a conversation
  });

  it("not create channels or teams, or add people to a channel — whatever their role was granted", async () => {
    const role = (await db().query(`SELECT role_id FROM users WHERE id = $1`, [guest.id])).rows[0].role_id;
    await db().query(`INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions ON CONFLICT DO NOTHING`, [role]);
    try {
      expect((await guestIn.post("/channels", { name: unique("gst-new"), kind: "public" })).status).toBe(403);
      expect((await guestIn.post("/channels", { name: unique("gst-new"), kind: "private" })).status).toBe(403);
      const add = await guestIn.post(`/channels/${sharedChannel}/members`, { userIds: [other.id] });
      expect(add.status).toBe(403);
      expect((await db().query(`SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [sharedChannel, other.id])).rowCount).toBe(0);
      // a member of the channel still can
      expect((await sharedIn.post(`/channels/${sharedChannel}/members`, { userIds: [other.id] })).status).toBe(200);
    } finally {
      await db().query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_id NOT IN ('p_msg_send','p_msg_edit_own','p_msg_delete_own','p_file_upload')`, [role]);
    }
  });
});

describe("making a guest", () => {
  let boss: Client;
  beforeAll(async () => {
    boss = await owner();
  });
  afterAll(async () => setGuestsAllowed(false));

  const guestRole = async () => (await db().query(`SELECT id FROM roles WHERE kind = 'guest' AND workspace_id = (SELECT workspace_id FROM users WHERE id = $1)`, [boss.userId])).rows[0].id as string;
  const body = (extra: Record<string, unknown> = {}) => ({
    email: `${unique("guestmade")}@test.helix.invalid`,
    fullName: `Made Guest ${Math.random().toString(36).slice(2, 8)}`,
    password: `quiet-harbour-${Math.random().toString(36).slice(2, 10)}`,
    roleId: "",
    ...extra,
  });

  it("is refused until the workspace allows guest accounts", async () => {
    await setGuestsAllowed(false);
    const role = await guestRole();
    const refused = await boss.post("/admin/users", body({ roleId: role }));
    expect(refused.status).toBe(422);
    expect(refused.data.code).toBe("guests_not_allowed");
    const member = await createUser("member", "Gst Would Be");
    const change = await boss.put(`/admin/users/${member.id}/role`, { roleId: role });
    expect(change.status).toBe(422);
    expect(change.data.code).toBe("guests_not_allowed");
    // ordinary accounts are unaffected
    expect((await boss.post("/admin/users", body({ roleId: (await db().query(`SELECT id FROM roles WHERE kind = 'member' AND workspace_id = (SELECT workspace_id FROM users WHERE id = $1)`, [boss.userId])).rows[0].id }))).status).toBe(201);
  });

  it("joins no channel unless one is named — not even the default channels", async () => {
    await setGuestsAllowed(true);
    const role = await guestRole();
    const bare = await boss.post("/admin/users", body({ roleId: role }));
    expect(bare.status, JSON.stringify(bare.data)).toBe(201);
    expect((await db().query(`SELECT 1 FROM channel_members WHERE user_id = $1`, [bare.data.id])).rowCount).toBe(0);

    const named = await boss.post("/admin/users", body({ roleId: role, channels: ["general"] }));
    expect(named.status).toBe(201);
    expect((await db().query(`SELECT 1 FROM channel_members WHERE user_id = $1`, [named.data.id])).rowCount).toBe(1);

    // the same account made as a member would have joined the defaults
    const memberRole = (await db().query(`SELECT id FROM roles WHERE kind = 'member' AND workspace_id = (SELECT workspace_id FROM users WHERE id = $1)`, [boss.userId])).rows[0].id;
    const asMember = await boss.post("/admin/users", body({ roleId: memberRole }));
    expect((await db().query(`SELECT 1 FROM channel_members WHERE user_id = $1`, [asMember.data.id])).rowCount).toBeGreaterThan(0);
    expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'user.created' AND target LIKE $1`, [`${bare.data.email}%`])).rowCount).toBe(1);
  });

  it("can be done to an existing member, who then loses sight of the company", async () => {
    await setGuestsAllowed(true);
    const role = await guestRole();
    const person = await createUser("member", "Gst Converted");
    const mate = await createUser("member", "Gst Not Mate");
    const personIn = await person.signIn();
    expect(ids((await personIn.get("/users")).data)).toContain(mate.id);
    expect((await boss.put(`/admin/users/${person.id}/role`, { roleId: role })).status).toBe(204);
    // still in the channels they had (including #general, where the mate is): an administrator removes what they should not keep
    await db().query(`DELETE FROM channel_members WHERE user_id = $1`, [person.id]);
    expect(ids((await personIn.get("/users")).data)).not.toContain(mate.id);
  });
});
