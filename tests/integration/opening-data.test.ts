import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createUser, db, newIp, owner, unique, type Client } from "./helpers";

/**
 * The single request the app makes when it opens (GET /bootstrap). It must answer exactly what the separate requests
 * answer (it calls the same functions), for everyone: a member gets their channels, a guest sees no teams and only the
 * people they share a channel with, and nobody gets anything without a session.
 */
const stable = (people: any[]) => people.map((p) => ({ id: p.id, displayName: p.displayName, role: p.role, email: p.email })).sort((a, b) => a.id.localeCompare(b.id));

async function separately(client: Client, workspaceId: string) {
  const [me, workspaces, channels, users, teams, notifications, inbox, preferences] = await Promise.all([
    client.get("/auth/me"),
    client.get("/workspaces"),
    client.get(`/workspaces/${workspaceId}/channels`),
    client.get("/users"),
    client.get("/teams"),
    client.get("/notifications"),
    client.get("/threads/inbox"),
    client.get("/users/me/preferences"),
  ]);
  return { me: me.data, workspaces: workspaces.data, channels: channels.data, users: users.data, teams: teams.data, notifications: notifications.data, inbox: inbox.data, preferences: preferences.data };
}

describe("GET /bootstrap", () => {
  let boss: Client;
  let channelId: string;
  const joinedEmails: string[] = [];

  beforeAll(async () => {
    boss = await owner();
    await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', 'true'::jsonb)`);
    channelId = (await boss.post("/channels", { name: unique("bs"), kind: "public" })).data.id;
    // a team that exists, so "a guest sees none" is a real claim and not an empty list by chance
    expect((await boss.post("/teams", { name: unique("bs-team") })).status).toBe(201);
  });
  afterAll(async () => {
    await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', 'false'::jsonb)`);
    await db().query(`DELETE FROM users WHERE email = ANY($1::text[])`, [joinedEmails]);
  });

  it("is refused without a session", async () => {
    expect((await api("GET", "/bootstrap", { ip: newIp() })).status).toBe(401);
  });

  it("gives a member exactly what the separate requests give", async () => {
    const made = await createUser("member");
    joinedEmails.push(made.email);
    await boss.post(`/channels/${channelId}/members`, { userIds: [made.id] });
    const member = await made.signIn();
    const whole = await member.get("/bootstrap");
    expect(whole.status).toBe(200);
    const alone = await separately(member, whole.data.workspaceId);

    expect(whole.data.me.id).toBe(made.id);
    expect(whole.data.workspaces).toEqual(alone.workspaces);
    expect(whole.data.channels).toEqual(alone.channels);
    expect(whole.data.channels.map((c: any) => c.id)).toContain(channelId);
    expect(whole.data.teams).toEqual(alone.teams);
    expect(whole.data.teams.length).toBeGreaterThan(0);
    expect(whole.data.notifications).toEqual(alone.notifications);
    expect(whole.data.inbox).toEqual(alone.inbox);
    expect(whole.data.preferences).toEqual(alone.preferences);
    expect(stable(whole.data.users)).toEqual(stable(alone.users));
    expect(whole.data.users.length).toBeGreaterThan(1);
  });

  it("shows a guest only their own view: no teams, and only the people they share a channel with", async () => {
    const made = await createUser("guest");
    joinedEmails.push(made.email);
    await boss.post(`/channels/${channelId}/members`, { userIds: [made.id] });
    const guest = await made.signIn();
    const whole = await guest.get("/bootstrap");
    expect(whole.status).toBe(200);
    const alone = await separately(guest, whole.data.workspaceId);
    expect(whole.data.teams).toEqual([]);
    expect(whole.data.teams).toEqual(alone.teams);
    expect(stable(whole.data.users)).toEqual(stable(alone.users));
    // not the whole company: someone who shares no channel with the guest is not in their list
    const loner = await createUser("member");
    joinedEmails.push(loner.email);
    const again = await guest.get("/bootstrap");
    expect(again.data.users.map((u: any) => u.id)).not.toContain(loner.id);
    expect((await boss.get("/users")).data.map((u: any) => u.id)).toContain(loner.id);
    expect(whole.data.channels).toEqual(alone.channels);
  });
});
