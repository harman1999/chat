import { describe, expect, it } from "vitest";
import { createUser, db, owner, unique } from "./helpers";

describe("a new person's channels", () => {
  const channelsOf = async (userId: string) =>
    (await db().query(`SELECT c.name FROM channel_members m JOIN channels c ON c.id = m.channel_id WHERE m.user_id = $1 ORDER BY c.name`, [userId])).rows.map((row) => row.name);

  it("start with the workspace's default channels when the administrator names none", async () => {
    const person = await createUser("member");
    expect(await channelsOf(person.id)).toContain("general");
  });

  it("are exactly the ones named, when some are (and none at all for an empty list)", async () => {
    const boss = await owner();
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const roleId = roles.find((role) => role.kind === "member")!.id;
    const make = async (channels?: string[]) => {
      const label = unique("named");
      const reply = await boss.post("/admin/users", { email: `${label}@test.helix.invalid`, fullName: `Named ${label}`, password: `quiet-harbour-${unique("pw")}`, roleId, ...(channels ? { channels } : {}) });
      expect(reply.status, JSON.stringify(reply.data)).toBe(201);
      return reply.data.id as string;
    };
    const none = await make([]);
    const named = await make(["general"]);
    expect(await channelsOf(none)).toEqual([]);
    expect(await channelsOf(named)).toEqual(["general"]);
    await db().query(`DELETE FROM users WHERE id = ANY($1)`, [[none, named]]);
  });

  it("never include a default channel that was archived or deleted", async () => {
    const before = (await db().query(`SELECT settings->'defaultChannelIds' AS ids FROM workspaces LIMIT 1`)).rows[0].ids;
    await db().query(`UPDATE workspaces SET settings = settings || '{"defaultChannelIds": ["ch_does_not_exist"]}'::jsonb`);
    try {
      const person = await createUser("member");
      expect(await channelsOf(person.id)).toEqual([]);
    } finally {
      await db().query(`UPDATE workspaces SET settings = settings || jsonb_build_object('defaultChannelIds', $1::jsonb)`, [JSON.stringify(before)]);
    }
  });
});
