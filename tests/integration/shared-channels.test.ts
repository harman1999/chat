import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, OWNER, owner, signIn, unique, type Client, type TestUser } from "./helpers";

/** A channel of one workspace opened to another, with both sides' consent. */

interface Share { id: string; status: string; direction: string; channelId: string }

describe("external shared channels", () => {
  let host: Client;
  let hostMember: TestUser;
  let hostMemberClient: Client;
  let there: Client; // the partner workspace's owner
  let thereMemberId = "";
  let thereMember: Client;
  let otherWorkspaceId = "";
  let otherSlug = "";
  let hostName = "";
  let thirdWorkspaceId = "";
  let third: Client;
  let channel = "";

  const offer = (workspace = otherSlug, channelId = channel) => host.post("/shared-channels", { channelId, workspace });
  const live = async (): Promise<Share[]> => (await host.get("/shared-channels")).data;

  beforeAll(async () => {
    host = await owner();
    hostMember = await createUser("member");
    hostMemberClient = await hostMember.signIn();
    const { workspacesRepo } = await import("../../server/repo/workspaces");
    const ownerId = host.userId;
    const made = await workspacesRepo.create({ name: `Partner ${Date.now()}`, creatorId: ownerId });
    otherWorkspaceId = made.workspaceId;
    otherSlug = made.slug;
    const third_ = await workspacesRepo.create({ name: `Third ${Date.now()}`, creatorId: ownerId });
    thirdWorkspaceId = third_.workspaceId;
    there = await signIn(OWNER.email, OWNER.password, { workspace: otherSlug });
    third = await signIn(OWNER.email, OWNER.password, { workspace: third_.slug });
    const roles = (await there.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const memberEmail = `${unique("partner")}@test.helix.invalid`;
    const password = `quiet-harbour-${Date.now()}`;
    const user = await there.post("/admin/users", { email: memberEmail, fullName: "Partner Person", password, roleId: roles.find((r) => r.kind === "member")!.id });
    expect(user.status, JSON.stringify(user.data)).toBeLessThan(300);
    thereMemberId = user.data.id;
    thereMember = await signIn(memberEmail, password, { workspace: otherSlug });
    hostName = ((await db().query(`SELECT name FROM workspaces WHERE id = (SELECT workspace_id FROM users WHERE id = $1)`, [ownerId])).rows[0] as { name: string }).name;
    const c = await host.post("/channels", { name: unique("shared"), kind: "private" });
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
    channel = c.data.id;
    await host.post(`/channels/${channel}/members`, { userIds: [hostMember.id] });
  });
  afterAll(async () => {
    if (channel) await db().query(`DELETE FROM channels WHERE id = $1`, [channel]);
    await db().query(`DELETE FROM workspaces WHERE id = ANY($1)`, [[otherWorkspaceId, thirdWorkspaceId].filter(Boolean)]);
  });

  it("is closed to the other workspace until it is offered and accepted", async () => {
    expect((await there.get(`/channels/${channel}`)).status).toBe(404);
    const sent = await offer();
    expect(sent.status, JSON.stringify(sent.data)).toBe(201);
    expect(sent.data.status).toBe("pending");
    // an offer alone opens nothing
    expect((await there.get(`/channels/${channel}`)).status).toBe(404);
    expect((await there.post(`/channels/${channel}/members`, { userIds: [thereMemberId] })).status).toBeGreaterThanOrEqual(400);
    // the same offer cannot be made twice
    expect((await offer()).status).toBe(409);
  });

  it("is offered only by an administrator of the host, for its own public or private channels", async () => {
    expect((await hostMemberClient.post("/shared-channels", { channelId: channel, workspace: otherSlug })).status).toBe(403);
    expect((await there.post("/shared-channels", { channelId: channel, workspace: otherSlug })).status).toBe(404); // not their channel
    expect((await offer("no-such-workspace-anywhere")).status).toBe(404);
    expect((await offer(undefined, "ch_missing")).status).toBe(404);
    const dm = await host.post("/dms", { userId: hostMember.id });
    expect((await offer(undefined, dm.data.id)).status).toBe(409);
  });

  it("is answered only by the other workspace's administrator", async () => {
    const [mine] = (await there.get("/shared-channels")).data as Share[];
    expect(mine.direction).toBe("incoming");
    const id = mine.id;
    expect((await host.patch(`/shared-channels/${id}`, { accept: true })).status).toBe(404); // the host cannot accept its own offer
    expect((await third.patch(`/shared-channels/${id}`, { accept: true })).status).toBe(404); // nor a third workspace
    expect((await thereMember.patch(`/shared-channels/${id}`, { accept: true })).status).toBe(403);
    expect((await third.get("/shared-channels")).data).toEqual([]);
    const ok = await there.patch(`/shared-channels/${id}`, { accept: true });
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(ok.data.status).toBe("active");
    expect((await there.patch(`/shared-channels/${id}`, { accept: false })).status).toBe(409); // already answered
  });

  it("lets each side add only its own people, and the partner's people take part", async () => {
    // the host cannot add someone of the partner's; the partner adds its own
    expect((await host.post(`/channels/${channel}/members`, { userIds: [thereMemberId] })).data.added).toEqual([]);
    // the partner's administrator, not yet in the channel, places the first of its own people
    const added = await there.post(`/channels/${channel}/members`, { userIds: [thereMemberId, hostMember.id] });
    expect(added.status, JSON.stringify(added.data)).toBe(200);
    expect(added.data.added).toEqual([thereMemberId]); // never someone of the host's

    const seen = await thereMember.get(`/channels/${channel}`);
    expect(seen.status).toBe(200);
    expect(seen.data.external).toBe(true);
    expect(seen.data.sharedWith).toContain(hostName);
    expect(((await thereMember.get(`/workspaces/${otherWorkspaceId}/channels`)).data as { id: string }[]).some((c) => c.id === channel)).toBe(true);
    const hostView = await host.get(`/channels/${channel}`);
    expect(hostView.data.external).toBe(false);
    expect(hostView.data.sharedWith.length).toBe(1);
  });

  it("lets nobody on either side remove the other workspace's people", async () => {
    // an ordinary member of the host (not an administrator) cannot remove the partner's person, nor the partner's administrator
    for (const target of [thereMemberId, there.userId]) {
      const refused = await hostMemberClient.call("DELETE", `/channels/${channel}/members/${target}`);
      expect(refused.status, `removing ${target}`).toBe(404);
    }
    expect((await host.call("DELETE", `/channels/${channel}/members/${thereMemberId}`)).status, "even the host's owner").toBe(404);
    expect((await db().query(`SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channel, thereMemberId])).rowCount).toBe(1);
    // a person may still leave on their own
    expect((await thereMember.call("DELETE", `/channels/${channel}/members/${thereMemberId}`)).status).toBeLessThan(300);
    expect((await there.post(`/channels/${channel}/members`, { userIds: [thereMemberId] })).data.added).toEqual([thereMemberId]);
  });

  it("carries messages both ways, with each author", async () => {
    const mine = unique("from-partner");
    expect((await thereMember.post(`/channels/${channel}/messages`, { body: mine })).status).toBe(201);
    const theirs = unique("from-host");
    expect((await host.post(`/channels/${channel}/messages`, { body: theirs })).status).toBe(201);
    const fromHost = (await hostMemberClient.get(`/channels/${channel}/messages`)).data;
    const list = fromHost.items as { body: string; authorId: string }[];
    expect(list.find((m) => m.body === mine)?.authorId).toBe(thereMemberId);
    const back = (await thereMember.get(`/channels/${channel}/messages`)).data;
    expect((back.items as { body: string }[]).some((m) => m.body === theirs)).toBe(true);
  });

  it("applies the host's sensitive-data rules to the partner's posts and edits in its channel", async () => {
    const name = `zzshare-${unique("dlp")}`;
    const rule = await host.post("/admin/dlp", { name, action: "block", builtin: "credit_card" });
    expect(rule.status, JSON.stringify(rule.data)).toBe(201);
    try {
      const card = "4242424242424242";
      const refused = await thereMember.post(`/channels/${channel}/messages`, { body: `card ${card}` });
      expect(refused.status).toBe(422);
      expect(refused.data.code).toBe("dlp_blocked");
      const fine = await thereMember.post(`/channels/${channel}/messages`, { body: "an ordinary message" });
      expect(fine.status).toBe(201);
      expect((await thereMember.patch(`/messages/${fine.data.id}`, { body: `now ${card}` })).status).toBe(422);
    } finally {
      await db().query(`DELETE FROM dlp_rules WHERE name = $1`, [name]);
    }
  });

  it("keeps the host in charge of the channel itself", async () => {
    expect((await there.put(`/channels/${channel}/archive`, { isArchived: true })).status).toBeGreaterThanOrEqual(400);
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [channel, there.userId]);
    expect((await there.delete(`/channels/${channel}/members/${hostMember.id}`)).status).toBe(404);
    expect((await db().query(`SELECT is_archived FROM channels WHERE id = $1`, [channel])).rows[0].is_archived).toBe(false);
    // a third workspace sees nothing of it
    expect((await third.get(`/channels/${channel}`)).status).toBe(404);
    expect((await third.get(`/channels/${channel}/messages`)).status).toBeGreaterThanOrEqual(400);
  });

  it("ends from either side and takes the partner's people out at once", async () => {
    const id = ((await live()).find((s) => s.channelId === channel) as Share).id;
    // the partner's person saves a host message and follows its thread while the share is on
    const post = await hostMemberClient.post(`/channels/${channel}/messages`, { body: "saved while shared" });
    expect(post.status).toBe(201);
    expect((await thereMember.put(`/messages/${post.data.id}/save`, { isSaved: true })).status).toBe(204);
    expect(((await thereMember.get("/me/saved")).data as { id: string }[]).some((m) => m.id === post.data.id)).toBe(true);
    expect((await third.delete(`/shared-channels/${id}`)).status).toBe(404);
    expect((await thereMember.delete(`/shared-channels/${id}`)).status).toBe(403);
    expect((await there.delete(`/shared-channels/${id}`)).status).toBe(204); // the partner leaves
    expect((await thereMember.get(`/channels/${channel}`)).status).toBe(404);
    expect((await thereMember.get(`/channels/${channel}/messages`)).status).toBeGreaterThanOrEqual(400);
    expect((await db().query(`SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = ANY($2)`, [channel, [thereMemberId, there.userId]])).rowCount).toBe(0);
    // what they saved there is no longer readable to them (nor is a later edit of it)
    expect(((await thereMember.get("/me/saved")).data as { id: string }[]).some((m) => m.id === post.data.id)).toBe(false);
    expect((await hostMemberClient.get(`/channels/${channel}`)).status).toBe(200); // the host keeps everything
    expect((await there.delete(`/shared-channels/${id}`)).status).toBe(409);
  });

  it("can be declined, and offered again afterwards", async () => {
    const again = await offer();
    expect(again.status, JSON.stringify(again.data)).toBe(201);
    expect((await there.patch(`/shared-channels/${again.data.id}`, { accept: false })).status).toBe(200);
    expect((await there.get("/shared-channels")).data).toEqual([]);
    const third_ = await offer();
    expect(third_.status).toBe(201);
    // Even a stale membership row from before opens nothing while the offer is only pending.
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [channel, there.userId]);
    expect((await there.get(`/channels/${channel}`)).status).toBe(404);
    expect((await there.post(`/channels/${channel}/members`, { userIds: [thereMemberId] })).status).toBe(404);
    expect((await db().query(`SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channel, thereMemberId])).rowCount).toBe(0);
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channel, there.userId]);
    expect((await host.delete(`/shared-channels/${third_.data.id}`)).status).toBe(204); // the host withdraws it
    expect((await there.patch(`/shared-channels/${third_.data.id}`, { accept: true })).status).toBe(409);
  });
});
