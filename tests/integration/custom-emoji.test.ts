import { describe, expect, it } from "vitest";
import { createUser, db, owner, request, unique, type Client } from "./helpers";
import { EICAR, SCANNER_ERROR_MARKER } from "./fake-clamd";

/** Custom emoji: small images a workspace's members use as :name: and as reactions. */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const name = (label = "party") => `${label}_${Math.random().toString(36).slice(2, 8)}`;
const upload = (client: Client, emojiName: string, bytes: Buffer | string = PNG) =>
  request("POST", `/api/v1/emoji?name=${encodeURIComponent(emojiName)}`, { raw: new Uint8Array(typeof bytes === "string" ? Buffer.from(bytes) : bytes), cookie: client.cookie, ip: client.ip, headers: { "content-type": "image/png" } });
const channelWith = async (client: Client) => (await client.post("/channels", { name: unique("emo"), kind: "private", memberIds: [] })).data.id as string;

describe("adding a custom emoji", () => {
  it("takes a real image and a plain name, and lists it for the workspace", async () => {
    const member = await (await createUser("member", "Emo Adder")).signIn();
    const other = await (await createUser("member", "Emo Viewer")).signIn();
    const n = name();
    const made = await upload(member, n);
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    expect(made.data).toMatchObject({ name: n });
    expect(made.data.url).toMatch(/^\/api\/v1\/emoji\/em_[0-9a-f-]+\/image\?v=\d+$/);

    expect((await other.get("/emoji")).data.items.map((e: { name: string }) => e.name)).toContain(n);
    const shown = await request("GET", made.data.url, { cookie: other.cookie, ip: other.ip });
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/png");
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
    expect(shown.headers.get("content-security-policy")).toMatch(/^default-src 'none'/);
    expect((await request("GET", made.data.url, { ip: other.ip })).status).toBe(401); // not without signing in
  });

  it("refuses bad names, names in use, things that are not images, big files, and malware", async () => {
    const member = await (await createUser("member", "Emo Strict")).signIn();
    for (const bad of ["a", "Has Space", "has-dash", "x".repeat(33), "../etc", ""]) {
      expect((await upload(member, bad)).status, bad).toBe(422);
    }
    const n = name();
    expect((await upload(member, n)).status).toBe(201);
    const again = await upload(member, n);
    expect(again.status).toBe(409);
    expect(again.data.code).toBe("name_taken");

    for (const body of ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', "<html></html>", "just words", ""]) {
      expect([400, 415]).toContain((await upload(member, name(), body)).status);
    }
    expect((await upload(member, name(), Buffer.concat([PNG, Buffer.alloc(256 * 1024)]))).status).toBe(413);
    const infected = await upload(member, name(), Buffer.concat([PNG, Buffer.from(EICAR)]));
    expect(infected.status).toBe(422);
    expect(infected.data.code).toBe("malware_detected");
    expect((await upload(member, name(), Buffer.concat([PNG, Buffer.from(SCANNER_ERROR_MARKER)]))).status).toBe(503);
  });

  it("is limited per workspace", async () => {
    const member = await (await createUser("member", "Emo Many")).signIn();
    const first = await upload(member, name("limit"));
    const ws = (await db().query(`SELECT workspace_id FROM users WHERE id = $1`, [member.userId])).rows[0].workspace_id;
    const count = Number((await db().query(`SELECT count(*) AS n FROM custom_emoji WHERE workspace_id = $1`, [ws])).rows[0].n);
    await db().query(
      `INSERT INTO custom_emoji (id, workspace_id, name, storage_key, mime)
       SELECT 'em_fill_' || g || $3, $1, 'fill_' || g || $3, 'none', 'image/png' FROM generate_series(1, $2::int) g`,
      [ws, 500 - count, Math.random().toString(36).slice(2, 6)],
    );
    const over = await upload(member, name("over"));
    expect(over.status).toBe(409);
    expect(over.data.code).toBe("too_many_emoji");
    await db().query(`DELETE FROM custom_emoji WHERE id LIKE 'em_fill_%'`);
    expect(first.status).toBe(201);
  });
});

describe("removing one", () => {
  it("is for the person who added it or an administrator — and takes its reactions with it", async () => {
    const adder = await (await createUser("member", "Emo Owner")).signIn();
    const stranger = await (await createUser("member", "Emo Stranger")).signIn();
    const boss = await owner();
    const n = name("gone");
    const made = (await upload(adder, n)).data;
    const channelId = await channelWith(adder);
    const message = (await adder.post(`/channels/${channelId}/messages`, { body: "look" })).data.id as string;
    expect((await adder.post(`/messages/${message}/reactions`, { emoji: `:${n}:` })).status).toBe(204);
    expect((await db().query(`SELECT name FROM reactions WHERE message_id = $1`, [message])).rows).toEqual([{ name: n }]);

    expect((await stranger.delete(`/emoji/${made.id}`)).status).toBe(403);
    expect((await adder.delete(`/emoji/${made.id}`)).status).toBe(204);
    expect((await adder.delete(`/emoji/${made.id}`)).status).toBe(404);
    expect((await db().query(`SELECT 1 FROM reactions WHERE message_id = $1`, [message])).rowCount).toBe(0);
    expect((await request("GET", made.url, { cookie: adder.cookie, ip: adder.ip })).status).toBe(404);

    const second = (await upload(adder, name("boss"))).data;
    expect((await boss.delete(`/emoji/${second.id}`)).status).toBe(204); // an administrator may remove anyone's
    expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'emoji.removed' AND target = $1`, [`:${n}:`])).rowCount).toBeGreaterThan(0);
  });
});

// A real 2-frame animated GIF (1×1 pixel), and the same header claiming an enormous canvas.
const GIF = Buffer.from("R0lGODlhAQABAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQJCgAAACwAAAAAAQABAAACAkQBACH5BAkKAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
const hugeGif = () => {
  const copy = Buffer.from(GIF);
  copy.writeUInt16LE(5000, 6);
  copy.writeUInt16LE(5000, 8);
  return copy;
};
const sizedPng = (width: number, height: number) => {
  const copy = Buffer.from(PNG);
  copy.writeUInt32BE(width, 16);
  copy.writeUInt32BE(height, 20);
  return copy;
};

describe("animated GIFs", () => {
  it("are accepted, served as GIFs (never anything else), and listed like any other", async () => {
    const member = await (await createUser("member", "Emo Gif")).signIn();
    const n = name("spin");
    const made = await upload(member, n, GIF);
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const shown = await request("GET", made.data.url, { cookie: member.cookie, ip: member.ip });
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/gif");
    expect(shown.headers.get("x-content-type-options")).toBe("nosniff");
    expect(shown.headers.get("content-security-policy")).toMatch(/^default-src 'none'/);
    expect((await member.get("/emoji")).data.items.map((e: { name: string }) => e.name)).toContain(n);
  });

  it("are checked like the rest: by their bytes, for malware, and for a picture size a browser could choke on", async () => {
    const member = await (await createUser("member", "Emo Gif Strict")).signIn();
    for (const stub of ["GIF89", "GIF89a", "GIF89a\0\0\0"]) expect([400, 415], stub).toContain((await upload(member, name(), stub)).status); // too short to be one: refused, not a crash
    expect((await upload(member, name(), "GIF89a but then only words")).status).toBe(422); // a name tag, not a picture: its "size" is nonsense
    expect((await upload(member, name(), Buffer.concat([GIF, Buffer.from(EICAR)]))).status).toBe(422);
    const huge = await upload(member, name(), hugeGif());
    expect(huge.status).toBe(422);
    expect(huge.data.code).toBe("image_dimensions");
    expect((await upload(member, name(), sizedPng(5000, 10))).data.code).toBe("image_dimensions"); // PNGs too
    expect((await upload(member, name(), sizedPng(0, 0))).status).toBe(422);
    expect((await upload(member, name(), sizedPng(512, 512))).status).toBe(201); // exactly the limit is fine
    expect((await upload(member, name(), sizedPng(513, 512))).status).toBe(422);
  });

  it("are still refused as a profile photo or a workspace logo", async () => {
    const member = await (await createUser("member", "Emo Gif Avatar")).signIn();
    const sent = await request("PUT", "/api/v1/users/me/avatar", { raw: new Uint8Array(GIF), cookie: member.cookie, ip: member.ip, headers: { "content-type": "image/gif" } });
    expect(sent.status).toBe(415);
  });
});

describe("renaming one", () => {
  const rename = (client: Client, id: string, newName: string) => client.patch(`/emoji/${id}`, { name: newName });

  it("gives it the new name, keeps its picture, and moves every reaction made with it", async () => {
    const adder = await (await createUser("member", "Emo Renamer")).signIn();
    const friend = await (await createUser("member", "Emo Friend")).signIn();
    const channelId = await channelWith(adder);
    await adder.post(`/channels/${channelId}/members`, { userIds: [friend.userId] });
    const from = name("before");
    const to = name("after");
    const made = (await upload(adder, from)).data;
    const message = (await adder.post(`/channels/${channelId}/messages`, { body: "react to this" })).data.id as string;
    expect((await adder.post(`/messages/${message}/reactions`, { emoji: `:${from}:` })).status).toBe(204);
    expect((await friend.post(`/messages/${message}/reactions`, { emoji: `:${from}:` })).status).toBe(204);

    expect((await rename(adder, made.id, to)).status).toBe(204);
    const names = ((await friend.get("/emoji")).data.items as { id: string; name: string }[]);
    expect(names.find((e) => e.id === made.id)?.name).toBe(to);
    expect(names.some((e) => e.name === from)).toBe(false);
    expect((await request("GET", made.url, { cookie: friend.cookie, ip: friend.ip })).status).toBe(200); // same picture, same address
    const reactions = (await db().query(`SELECT emoji, name FROM reactions WHERE message_id = $1 ORDER BY user_id`, [message])).rows;
    expect(reactions).toHaveLength(2);
    expect(reactions.every((r) => r.emoji === `:${to}:` && r.name === to)).toBe(true);
    expect((await friend.post(`/messages/${message}/reactions`, { emoji: `:${from}:` })).status).toBeGreaterThanOrEqual(400); // the old name is not an emoji any more
    expect((await db().query(`SELECT 1 FROM audit_log WHERE action = 'emoji.renamed' AND target = $1`, [`:${from}: → :${to}:`])).rowCount).toBe(1);
  });

  it("is for the person who added it or an administrator, and refuses bad names and names in use", async () => {
    const adder = await (await createUser("member", "Emo Rename Owner")).signIn();
    const stranger = await (await createUser("member", "Emo Rename Stranger")).signIn();
    const boss = await owner();
    const a = (await upload(adder, name("one"))).data;
    const taken = name("taken");
    await upload(adder, taken);
    const original = a.name as string;

    expect((await rename(stranger, a.id, name("hijack"))).status).toBe(403);
    expect((await rename(adder, a.id, taken)).data.code).toBe("name_taken");
    for (const bad of ["a", "Has Space", "has-dash", "x".repeat(33), ""]) expect((await rename(adder, a.id, bad)).status, bad).toBe(400);
    expect((await rename(adder, "em_does-not-exist", name("x"))).status).toBe(404);
    expect((await adder.get("/emoji")).data.items.find((e: { id: string }) => e.id === a.id).name).toBe(original); // nothing above changed it

    expect((await rename(adder, a.id, original)).status).toBe(204); // its own name again: nothing to do, not an error
    const byBoss = name("byboss");
    expect((await rename(boss, a.id, byBoss.toUpperCase())).status).toBe(204); // an administrator may; the name is lowered
    expect((await adder.get("/emoji")).data.items.find((e: { id: string }) => e.id === a.id).name).toBe(byBoss);
  });
});

describe("reacting with one", () => {
  it("works for one the workspace has, and refuses one it does not — or text pretending to be one", async () => {
    const member = await (await createUser("member", "Emo Reactor")).signIn();
    const n = name("react");
    await upload(member, n);
    const channelId = await channelWith(member);
    const message = (await member.post(`/channels/${channelId}/messages`, { body: "hi" })).data.id as string;

    expect((await member.post(`/messages/${message}/reactions`, { emoji: `:${n}:`, name: "something else" })).status).toBe(204);
    expect((await db().query(`SELECT emoji, name FROM reactions WHERE message_id = $1`, [message])).rows).toEqual([{ emoji: `:${n}:`, name: n }]); // the name is the emoji's own
    for (const emoji of [":nosuchemoji:", ":a:", "::", ":has space:", `x:${n}:`, "plain text far too long to be one"]) {
      expect((await member.post(`/messages/${message}/reactions`, { emoji })).status, emoji).toBe(422);
    }
    expect((await member.post(`/messages/${message}/reactions`, { emoji: "👍", name: "thumbsup" })).status).toBe(204); // ordinary ones still work
  });

  it("does not reach another workspace: its emoji are not visible, and a reaction naming one is refused", async () => {
    const member = await (await createUser("member", "Emo Home")).signIn();
    const n = name("elsewhere");
    await upload(member, n);
    const { workspacesRepo } = await import("../../server/repo/workspaces");
    const boss = await owner();
    const other = { id: (await workspacesRepo.create({ name: `Emoji other ${Date.now()}`, creatorId: boss.userId })).workspaceId };
    const emoji = (await db().query(`SELECT id FROM custom_emoji WHERE name = $1`, [n])).rows[0].id;
    await db().query(`UPDATE custom_emoji SET workspace_id = $2 WHERE id = $1`, [emoji, other.id]);
    expect((await member.get("/emoji")).data.items.map((e: { name: string }) => e.name)).not.toContain(n);
    expect((await request("GET", `/api/v1/emoji/${emoji}/image`, { cookie: member.cookie, ip: member.ip })).status).toBe(404);
    const channelId = await channelWith(member);
    const message = (await member.post(`/channels/${channelId}/messages`, { body: "hi" })).data.id as string;
    expect((await member.post(`/messages/${message}/reactions`, { emoji: `:${n}:` })).status).toBe(422); // it belongs to another workspace now
    await db().query(`DELETE FROM workspaces WHERE id = $1`, [other.id]); // its emoji go with it
    expect((await db().query(`SELECT 1 FROM custom_emoji WHERE id = $1`, [emoji])).rowCount).toBe(0);
  });
});
