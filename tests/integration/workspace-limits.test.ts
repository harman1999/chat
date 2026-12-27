import { afterAll, describe, expect, it } from "vitest";
import { BASE_URL, createUser, db, owner } from "./helpers";

/** The limits an owner or admin sets in Admin → System: message length, people per team, and the sign-in page's description. */

async function reset() {
  await db().query(`UPDATE workspaces SET settings = settings - 'maxMessageLength' - 'maxUsersPerTeam' - 'customDescriptionText'`);
}
async function setting(patch: Record<string, unknown>) {
  const boss = await owner();
  const response = await boss.patch("/admin/settings", patch);
  expect(response.status, JSON.stringify(response.data)).toBeLessThan(300);
}

describe("workspace limits", () => {
  afterAll(reset);

  it("start at the old behaviour, and only owners and admins may change them", async () => {
    await reset();
    const boss = await owner();
    const shown = (await boss.get("/admin/settings")).data;
    expect(shown).toMatchObject({ maxMessageLength: 12000, maxUsersPerTeam: 1000, customDescriptionText: "" });

    const admin = await (await createUser("admin")).signIn();
    expect((await admin.patch("/admin/settings", { maxUsersPerTeam: 50 })).status).toBeLessThan(300);
    const member = await (await createUser("member")).signIn();
    for (const patch of [{ maxMessageLength: 100 }, { maxUsersPerTeam: 2 }, { customDescriptionText: "hi" }]) {
      expect((await member.patch("/admin/settings", patch)).status, JSON.stringify(patch)).toBe(403);
    }
    expect((await boss.get("/admin/settings")).data.maxUsersPerTeam).toBe(50);
  });

  it("refuse values that make no sense", async () => {
    const boss = await owner();
    for (const patch of [
      { maxMessageLength: 49 }, { maxMessageLength: 12001 }, { maxMessageLength: 1.5 }, { maxMessageLength: "100" },
      { maxUsersPerTeam: 0 }, { maxUsersPerTeam: 100001 }, { maxUsersPerTeam: -3 },
      { customDescriptionText: "x".repeat(501) }, { customDescriptionText: 5 },
    ]) {
      expect((await boss.patch("/admin/settings", patch)).status, JSON.stringify(patch).slice(0, 60)).toBe(400);
    }
  });

  describe("the longest message", () => {
    it("is enforced when posting, replying, editing and scheduling, and is visible to members for the composer", async () => {
      await reset();
      await setting({ maxMessageLength: 100 });
      const alice = await (await createUser("member")).signIn();
      const channel = (await alice.post("/channels", { name: `limit-${Date.now().toString(36)}`, kind: "public" })).data.id as string;

      const fits = await alice.post(`/channels/${channel}/messages`, { body: "a".repeat(100) });
      expect(fits.status).toBe(201);
      const tooLong = await alice.post(`/channels/${channel}/messages`, { body: "a".repeat(101) });
      expect(tooLong.status).toBe(400);
      expect(tooLong.data.code).toBe("message_too_long");
      expect(tooLong.data.message).toContain("100");
      // a reply is a message too
      expect((await alice.post(`/channels/${channel}/messages`, { body: "b".repeat(101), threadRootId: fits.data.id })).status).toBe(400);
      expect((await alice.post(`/channels/${channel}/messages`, { body: "b".repeat(100), threadRootId: fits.data.id })).status).toBe(201);

      // editing
      expect((await alice.patch(`/messages/${fits.data.id}`, { body: "c".repeat(101) })).status).toBe(400);
      expect((await alice.patch(`/messages/${fits.data.id}`, { body: "c".repeat(100) })).status).toBeLessThan(300);

      // scheduling
      const sendAt = new Date(Date.now() + 3_600_000).toISOString();
      expect((await alice.post(`/channels/${channel}/scheduled`, { body: "d".repeat(101), sendAt })).status).toBe(400);
      const scheduled = await alice.post(`/channels/${channel}/scheduled`, { body: "d".repeat(100), sendAt });
      expect(scheduled.status).toBe(201);
      expect((await alice.patch(`/scheduled/${scheduled.data.id}`, { body: "e".repeat(101) })).status).toBe(400);

      // direct messages are held to it too
      const bob = await createUser("member");
      const dm = await alice.post("/dms", { userId: bob.id });
      expect(dm.status).toBeLessThan(300);
      expect((await alice.post(`/channels/${dm.data.id}/messages`, { body: "f".repeat(101) })).status).toBe(400);

      // members are told the limit (the composer shows a count and turns Send off), and it was nothing that is not theirs to know
      const boot = (await alice.get("/bootstrap")).data;
      const workspaces = (boot.workspaces ?? []) as { maxMessageLength: number }[];
      expect(workspaces[0].maxMessageLength).toBe(100);

      // raising it again lets the long one through
      await setting({ maxMessageLength: 12000 });
      expect((await alice.post(`/channels/${channel}/messages`, { body: "a".repeat(101) })).status).toBe(201);
    });
  });

  describe("people in a team", () => {
    async function team(name: string, creator: Awaited<ReturnType<typeof owner>>) {
      const made = await creator.post("/teams", { name: `${name}-${Date.now().toString(36)}` });
      expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
      return (made.data.id ?? made.data.teamId) as string;
    }
    const count = async (teamId: string) => Number((await db().query(`SELECT count(*) AS n FROM team_members WHERE team_id = $1`, [teamId])).rows[0].n);

    it("refuses adding past the limit, changes nothing when it does, and lets people already in stay", async () => {
      await reset();
      const boss = await owner();
      const teamId = await team("cap", boss);
      const people = await Promise.all([1, 2, 3, 4].map(() => createUser("member")));
      await setting({ maxUsersPerTeam: 2 });

      expect((await boss.post(`/teams/${teamId}/members`, { userIds: [people[0].id, people[1].id] })).status).toBe(200);
      const full = await boss.post(`/teams/${teamId}/members`, { userIds: [people[2].id] });
      expect(full.status).toBe(409);
      expect(full.data.code).toBe("team_full");
      expect(await count(teamId)).toBe(2);

      // a batch that would pass the limit is refused whole: nobody from it is added
      await setting({ maxUsersPerTeam: 3 });
      const tooMany = await boss.post(`/teams/${teamId}/members`, { userIds: [people[2].id, people[3].id] });
      expect(tooMany.status).toBe(409);
      expect(await count(teamId)).toBe(2);
      expect((await db().query(`SELECT 1 FROM channel_members cm JOIN channels c ON c.id = cm.channel_id WHERE c.team_id = $1 AND cm.user_id = $2`, [teamId, people[2].id])).rowCount).toBe(0);

      // adding someone who is already in is not "one more"
      expect((await boss.post(`/teams/${teamId}/members`, { userIds: [people[0].id] })).status).toBe(200);
      // lowering the limit below the size removes no one
      await setting({ maxUsersPerTeam: 1 });
      expect(await count(teamId)).toBe(2);
      expect((await boss.post(`/teams/${teamId}/members`, { userIds: [people[2].id] })).status).toBe(409);
    });

    it("holds when several people are added at the same moment", async () => {
      await reset();
      const boss = await owner();
      const teamId = await team("race", boss);
      const people = await Promise.all(Array.from({ length: 6 }, () => createUser("member")));
      await setting({ maxUsersPerTeam: 3 });
      const answers = await Promise.all(people.map((person) => boss.post(`/teams/${teamId}/members`, { userIds: [person.id] })));
      expect(answers.filter((answer) => answer.status === 200).length).toBe(3);
      expect(answers.filter((answer) => answer.status === 409).length).toBe(3);
      expect(await count(teamId)).toBe(3);
    });
  });

  describe("the sign-in page's description", () => {
    it("shows what the owner wrote, as plain text, to anyone who opens the page", async () => {
      await reset();
      await setting({ customDescriptionText: "Welcome to the Acme team chat" });
      const page = await (await fetch(`${BASE_URL}/login`)).text();
      expect(page).toContain("Welcome to the Acme team chat");

      // markup in it is text, not markup
      await setting({ customDescriptionText: `<img src=x onerror="alert(1)"><script>alert(2)</script>` });
      const hostile = await (await fetch(`${BASE_URL}/login`)).text();
      expect(hostile).not.toContain("<img src=x onerror");
      expect(hostile).not.toContain("<script>alert(2)");
      expect(hostile).toContain("&lt;script&gt;alert(2)");

      // empty: nothing is shown
      await setting({ customDescriptionText: "" });
      expect(await (await fetch(`${BASE_URL}/login`)).text()).not.toContain("Welcome to the Acme team chat");
    });
  });
});
