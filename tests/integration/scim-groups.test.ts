import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cache, createUser, db, newIp, owner, request, unique, type Client } from "./helpers";

/** SCIM groups: a group the provider pushes is a team, and only a team the provider owns. */

const SCIM = "/api/v1/scim/v2";
const GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
const PATCH_OP = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

let token = "";
let tokenId = "";
const ip = newIp();
const scim = (method: string, path: string, body?: unknown, bearer: string | null = token) =>
  request(method, `${SCIM}${path}`, { body, ip, origin: null, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });
const name = () => unique("Group").replace(/[^A-Za-z0-9]/g, "");
const members = (...ids: string[]) => ids.map((value) => ({ value }));
const teamMembers = async (teamId: string) => (await db().query(`SELECT user_id FROM team_members WHERE team_id = $1 ORDER BY user_id`, [teamId])).rows.map((r) => r.user_id as string);
const made: string[] = [];
async function group(displayName = name(), extra: Record<string, unknown> = {}) {
  const reply = await scim("POST", "/Groups", { schemas: [GROUP], displayName, ...extra });
  expect(reply.status, JSON.stringify(reply.data)).toBe(201);
  made.push(reply.data.id);
  return reply.data as { id: string; displayName: string; members: { value: string }[]; externalId?: string };
}

describe("SCIM groups", () => {
  let boss: Client;
  beforeAll(async () => {
    boss = await owner();
    const reply = await boss.post("/admin/scim", { label: unique("groups") });
    expect(reply.status).toBe(201);
    token = reply.data.token;
    tokenId = (await boss.get("/admin/scim")).data.tokens.find((t: { prefix: string }) => token.startsWith(t.prefix))?.id;
  });
  afterAll(async () => {
    if (made.length) await db().query(`DELETE FROM teams WHERE id = ANY($1)`, [made]);
    if (tokenId) await boss.delete(`/admin/scim?id=${tokenId}`);
  });

  it("creates a team with the people named, and lists it back", async () => {
    const a = await createUser("member");
    const b = await createUser("member");
    const created = await group(name(), { externalId: "00g-abc", members: members(a.id, b.id) });
    expect(created.members.map((m) => m.value).sort()).toEqual([a.id, b.id].sort());
    expect(await teamMembers(created.id)).toEqual([a.id, b.id].sort());
    const team = (await db().query(`SELECT name FROM teams WHERE id = $1`, [created.id])).rows[0];
    expect(team.name).toBe(created.displayName);

    const byName = await scim("GET", `/Groups?filter=${encodeURIComponent(`displayName eq "${created.displayName}"`)}`);
    expect(byName.data.totalResults).toBe(1);
    expect(byName.data.Resources[0].id).toBe(created.id);
    expect((await scim("GET", `/Groups?filter=${encodeURIComponent('externalId eq "00g-abc"')}`)).data.totalResults).toBe(1);
    expect((await scim("GET", `/Groups/${created.id}`)).data.displayName).toBe(created.displayName);
    expect((await scim("GET", `/Groups?filter=${encodeURIComponent('userName eq "x@y.z"')}`)).status).toBe(400);
  });

  it("joining the group puts people in the team's channels, and leaving takes them out", async () => {
    const a = await createUser("member");
    const g = await group();
    const channel = await boss.post("/channels", { name: unique("sg"), kind: "public" });
    expect((await boss.put(`/teams/${g.id}/channels/${channel.data.id}`)).status).toBeLessThan(300);

    const inChannel = async () => ((await db().query(`SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channel.data.id, a.id])).rowCount ?? 0) > 0;
    expect((await scim("PATCH", `/Groups/${g.id}`, { schemas: [PATCH_OP], Operations: [{ op: "Add", path: "members", value: members(a.id) }] })).status).toBe(200);
    expect(await inChannel()).toBe(true);
    // Entra removes by filter.
    const removed = await scim("PATCH", `/Groups/${g.id}`, { schemas: [PATCH_OP], Operations: [{ op: "Remove", path: `members[value eq "${a.id}"]` }] });
    expect(removed.status).toBe(200);
    expect(removed.data.members).toEqual([]);
    expect(await inChannel()).toBe(false);
  });

  it("renames, replaces the member list, and replaces everything with a PUT", async () => {
    const [a, b, c] = [await createUser("member"), await createUser("member"), await createUser("member")];
    const g = await group(name(), { members: members(a.id, b.id) });
    const newName = name();
    const renamed = await scim("PATCH", `/Groups/${g.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "displayName", value: newName }] });
    expect(renamed.data.displayName).toBe(newName);
    await scim("PATCH", `/Groups/${g.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "members", value: members(b.id, c.id) }] });
    expect(await teamMembers(g.id)).toEqual([b.id, c.id].sort());
    const put = await scim("PUT", `/Groups/${g.id}`, { schemas: [GROUP], displayName: newName, members: members(a.id) });
    expect(put.status).toBe(200);
    expect(await teamMembers(g.id)).toEqual([a.id]);
    // Okta's path-less form.
    const pathless = await scim("PATCH", `/Groups/${g.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", value: { displayName: name() } }] });
    expect(pathless.status).toBe(200);
  });

  it("never grants a role, whatever the group is called or whoever is in it", async () => {
    const user = await createUser("member");
    const before = (await db().query(`SELECT role, role_id FROM users WHERE id = $1`, [user.id])).rows[0];
    await group("Administrators", { members: members(user.id), roles: [{ value: "admin" }] }).catch(() => undefined);
    const again = await scim("POST", "/Groups", { schemas: [GROUP], displayName: "Owners", members: members(user.id) });
    if (again.status === 201) made.push(again.data.id);
    expect((await db().query(`SELECT role, role_id FROM users WHERE id = $1`, [user.id])).rows[0]).toEqual(before);
  });

  it("will not show or touch a team that people made by hand", async () => {
    const team = await boss.post("/teams", { name: unique("Manual"), description: "" });
    expect(team.status).toBe(201);
    const id = team.data.id as string;
    expect((await scim("GET", `/Groups/${id}`)).status).toBe(404);
    expect((await scim("DELETE", `/Groups/${id}`)).status).toBe(404);
    expect((await scim("PATCH", `/Groups/${id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "displayName", value: "Taken over" }] })).status).toBe(404);
    expect((await db().query(`SELECT name FROM teams WHERE id = $1`, [id])).rows[0].name).not.toBe("Taken over");
    const clash = await scim("POST", "/Groups", { schemas: [GROUP], displayName: team.data.name });
    expect(clash.status).toBe(409);
    await db().query(`DELETE FROM teams WHERE id = $1`, [id]);
  });

  it("refuses unknown people, bad names and a duplicate external id, with SCIM errors", async () => {
    const a = await createUser("member");
    expect((await scim("POST", "/Groups", { schemas: [GROUP], displayName: name(), members: members("u_not_a_person") })).status).toBe(400);
    expect((await scim("POST", "/Groups", { schemas: [GROUP] })).status).toBe(400);
    expect((await scim("POST", "/Groups", { schemas: [GROUP], displayName: "bad\u0000name" })).status).toBe(400);
    expect((await scim("POST", "/Groups", { schemas: [GROUP], displayName: "x".repeat(81) })).status).toBe(400);
    expect((await scim("POST", "/Groups", { schemas: [GROUP], displayName: name(), members: [{ nothing: 1 }] })).status).toBe(400);
    const g = await group(name(), { externalId: "dup-ext", members: members(a.id) });
    const dup = await scim("POST", "/Groups", { schemas: [GROUP], displayName: name(), externalId: "dup-ext" });
    expect(dup.status).toBe(409);
    expect(dup.data.scimType).toBe("uniqueness");
    expect(dup.data.schemas).toContain("urn:ietf:params:scim:api:messages:2.0:Error");
    expect((await scim("GET", "/Groups/team_nope")).status).toBe(404);
    expect(g.id).toBeTruthy();
  });

  it("tells the live connections when someone leaves a group (they lose its channels), so they stop receiving them", async () => {
    const a = await createUser("member");
    const b = await createUser("member");
    const g = await group(name(), { members: members(a.id, b.id) });
    const heard: { event: string; audience?: { userIds?: string[] } }[] = [];
    const listener = cache().duplicate();
    await listener.subscribe("helix:events");
    listener.on("message", (_channel, raw) => { try { heard.push(JSON.parse(raw)); } catch { /* not ours */ } });
    try {
      const removed = await scim("PATCH", `/Groups/${g.id}`, { schemas: [PATCH_OP], Operations: [{ op: "Remove", path: `members[value eq "${a.id}"]` }] });
      expect(removed.status).toBe(200);
      const end = Date.now() + 5_000;
      while (Date.now() < end && !heard.some((e) => e.event === "channel.membership" && e.audience?.userIds?.includes(a.id))) await new Promise((r) => setTimeout(r, 50));
      const told = heard.filter((e) => e.event === "channel.membership");
      expect(told.some((e) => e.audience?.userIds?.includes(a.id))).toBe(true);
      expect(told.some((e) => e.audience?.userIds?.includes(b.id)), "someone who stayed is not named").toBe(false);
    } finally {
      await listener.quit();
    }
  });

  it("deleting a group removes the team but leaves its channels, and people keep their access", async () => {
    const a = await createUser("member");
    const g = await group(name(), { members: members(a.id) });
    const channel = await boss.post("/channels", { name: unique("keep"), kind: "public" });
    await boss.put(`/teams/${g.id}/channels/${channel.data.id}`);
    expect((await scim("DELETE", `/Groups/${g.id}`)).status).toBe(204);
    expect((await scim("GET", `/Groups/${g.id}`)).status).toBe(404);
    expect((await db().query(`SELECT 1 FROM channels WHERE id = $1`, [channel.data.id])).rowCount).toBe(1);
    expect((await db().query(`SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channel.data.id, a.id])).rowCount).toBe(1);
  });

  it("needs the token, and is recorded in the audit log", async () => {
    expect((await scim("GET", "/Groups", undefined, null)).status).toBe(401);
    expect((await scim("GET", "/Groups", undefined, "hlx_scim_" + "b".repeat(43))).status).toBe(401);
    const g = await group();
    const rows = (await db().query(`SELECT action FROM audit_log WHERE action LIKE 'scim.group_%' AND target LIKE $1`, [`%${g.displayName}%`])).rows;
    expect(rows.map((r) => r.action)).toContain("scim.group_created");
  });
});
