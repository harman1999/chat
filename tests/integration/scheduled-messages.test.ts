import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createUser, db, request, unique, type Client, type TestUser } from "./helpers";

/** Messages written now and sent later: by the gateway's job, as their author, with the usual checks. */

async function channelWith(maker: Client, members: TestUser[]) {
  const made = await maker.post("/channels", { name: unique("later"), kind: "private", memberIds: members.map((m) => m.id) });
  expect(made.status).toBe(201);
  return made.data.id as string;
}
const inAMinute = (seconds = 60) => new Date(Date.now() + seconds * 1000).toISOString();
const schedule = (client: Client, channelId: string, body: string, sendAt = inAMinute(), extra: Record<string, unknown> = {}) =>
  client.post(`/channels/${channelId}/scheduled`, { body, sendAt, ...extra });
const makeDue = (id: string) => db().query(`UPDATE scheduled_messages SET send_at = now() - interval '1 second' WHERE id = $1`, [id]);
const posted = async (channelId: string, body: string) => (await db().query(`SELECT author_id FROM messages WHERE channel_id = $1 AND body = $2`, [channelId, body])).rows;
async function waitFor<T>(fn: () => Promise<T | null | false>, seconds = 25): Promise<T> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
const row = async (id: string) => (await db().query(`SELECT status, failure FROM scheduled_messages WHERE id = $1`, [id])).rows[0];

describe("scheduling a message", () => {
  it("is for a channel you are in, at a time that is ahead (and not unreasonably far)", async () => {
    const author = await (await createUser("member", "Sched Author")).signIn();
    const outsider = await (await createUser("member", "Sched Outsider")).signIn();
    const channelId = await channelWith(author, []);

    expect((await schedule(author, channelId, "fine")).status).toBe(201);
    expect((await schedule(outsider, channelId, "not mine")).status).toBe(403);
    expect((await schedule(author, channelId, "too soon", inAMinute(-5))).status).toBe(422);
    expect((await schedule(author, channelId, "too soon", inAMinute(5))).status).toBe(422);
    expect((await schedule(author, channelId, "too far", new Date(Date.now() + 400 * 86400_000).toISOString())).status).toBe(422);
    expect((await schedule(author, channelId, "   ")).status).toBe(400);
    expect((await schedule(author, channelId, "bad time", "tomorrow")).status).toBe(400);
    expect((await schedule(author, channelId, "elsewhere", inAMinute(), { threadRootId: "m_does-not-exist" })).status).toBe(422);
    expect((await author.post(`/channels/${channelId}/scheduled`, {})).status).toBe(400);
  });

  it("is limited per person", async () => {
    const author = await (await createUser("member", "Sched Many")).signIn();
    const channelId = await channelWith(author, []);
    const first = await schedule(author, channelId, "one");
    const me = (await db().query(`SELECT author_id, workspace_id FROM scheduled_messages WHERE id = $1`, [first.data.id])).rows[0];
    await db().query(
      `INSERT INTO scheduled_messages (id, workspace_id, channel_id, author_id, body, send_at)
       SELECT 'sm_fill_' || g || '_' || $4, $1, $2, $3, 'fill', now() + interval '1 day' FROM generate_series(1, 49) g`,
      [me.workspace_id, channelId, me.author_id, unique("x")],
    );
    const over = await schedule(author, channelId, "one too many");
    expect(over.status).toBe(409);
    expect(over.data.code).toBe("too_many_scheduled");
  });
});

describe("the list", () => {
  it("shows your own, soonest first — never someone else's — and lets you cancel", async () => {
    const author = await (await createUser("member", "Sched List")).signIn();
    const other = await (await createUser("member", "Sched Other")).signIn();
    const channelId = await channelWith(author, []);
    const late = await schedule(author, channelId, "later one", inAMinute(7200));
    const soon = await schedule(author, channelId, "sooner one", inAMinute(3600));
    const otherChannel = await channelWith(other, []);
    await schedule(other, otherChannel, "private to them");

    const mine = (await author.get("/scheduled")).data.items;
    expect(mine.map((m: { body: string }) => m.body)).toEqual(["sooner one", "later one"]);
    expect(mine[0]).toMatchObject({ channelId, status: "pending", failure: null });
    expect(JSON.stringify(mine)).not.toContain("private to them");

    expect((await other.delete(`/scheduled/${soon.data.id}`)).status).toBe(404); // not theirs: same as not there
    expect((await author.delete(`/scheduled/${soon.data.id}`)).status).toBe(204);
    expect((await author.delete(`/scheduled/${soon.data.id}`)).status).toBe(404);
    expect((await author.get("/scheduled")).data.items.map((m: { id: string }) => m.id)).toEqual([late.data.id]);
  });
});

describe("sending", () => {
  it("posts it as its author when the time comes — once — and takes it off the list", async () => {
    const author = await createUser("member", "Sched Sender");
    const friend = await createUser("member", "Sched Friend");
    const client = await author.signIn();
    const channelId = await channelWith(client, [friend]);
    const username = (await db().query(`SELECT username FROM users WHERE id = $1`, [friend.id])).rows[0].username as string;
    const text = `${unique("hello")} @${username}`;

    const made = await schedule(client, channelId, text);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(await posted(channelId, text)).toHaveLength(0); // not before its time
    expect((await row(made.data.id)).status).toBe("pending");

    await makeDue(made.data.id);
    const sent = await waitFor(async () => {
      const rows = await posted(channelId, text);
      return rows.length > 0 ? rows : null;
    });
    expect(sent).toEqual([{ author_id: author.id }]);
    await waitFor(async () => (await row(made.data.id)) === undefined);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await posted(channelId, text)).toHaveLength(1); // and not again
    expect((await client.get("/scheduled")).data.items).toEqual([]);
    // sent like any other: the person mentioned was told
    expect((await db().query(`SELECT 1 FROM notifications WHERE user_id = $1 AND kind = 'mention'`, [friend.id])).rowCount).toBeGreaterThan(0);
  });

  it("is not sent — and says why — when its author has left the channel, or been deactivated", async () => {
    const left = await createUser("member", "Sched Left");
    const gone = await createUser("member", "Sched Gone");
    const leftClient = await left.signIn();
    const goneClient = await gone.signIn();
    const leftChannel = await channelWith(leftClient, []);
    const goneChannel = await channelWith(goneClient, []);
    const a = await schedule(leftClient, leftChannel, "from someone who left");
    const b = await schedule(goneClient, goneChannel, "from someone deactivated");

    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [leftChannel, left.id]);
    await db().query(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, [gone.id]);
    await makeDue(a.data.id);
    await makeDue(b.data.id);

    for (const id of [a.data.id, b.data.id]) await waitFor(async () => (await row(id)).status === "failed");
    expect((await row(a.data.id)).failure).toMatch(/not a member/i);
    expect((await row(b.data.id)).failure).toMatch(/not active/i);
    expect(await posted(leftChannel, "from someone who left")).toHaveLength(0);
    expect(await posted(goneChannel, "from someone deactivated")).toHaveLength(0);
    // the author can see the failure, and clear it
    const shown = (await leftClient.get("/scheduled")).data.items;
    expect(shown[0]).toMatchObject({ status: "failed" });
    expect((await leftClient.delete(`/scheduled/${a.data.id}`)).status).toBe(204);
  });

  it("is not sent into a channel that was archived in the meantime", async () => {
    const author = await createUser("member", "Sched Archive");
    const client = await author.signIn();
    const channelId = await channelWith(client, []);
    const made = await schedule(client, channelId, "into the archive");
    await db().query(`UPDATE channels SET is_archived = true WHERE id = $1`, [channelId]);
    await makeDue(made.data.id);
    await waitFor(async () => (await row(made.data.id)).status === "failed");
    expect((await row(made.data.id)).failure).toMatch(/archived/i);
    expect(await posted(channelId, "into the archive")).toHaveLength(0);
  });

  it("does not repeat one that was interrupted mid-send: it is marked failed for its author to decide", async () => {
    const author = await createUser("member", "Sched Interrupt");
    const client = await author.signIn();
    const channelId = await channelWith(client, []);
    const made = await schedule(client, channelId, "half sent");
    await db().query(`UPDATE scheduled_messages SET status = 'sending', claimed_at = now() - interval '11 minutes' WHERE id = $1`, [made.data.id]);
    await waitFor(async () => (await row(made.data.id)).status === "failed");
    expect((await row(made.data.id)).failure).toMatch(/interrupted/i);
    expect(await posted(channelId, "half sent")).toHaveLength(0);
  });
});

describe("changing a scheduled message", () => {
  const change = (client: Client, id: string, body: Record<string, unknown>) => client.patch(`/scheduled/${id}`, body);
  const stored = async (id: string) => (await db().query(`SELECT body, send_at, status, failure FROM scheduled_messages WHERE id = $1`, [id])).rows[0];

  it("changes the text, the time, or both — and what is sent is what it says now, at the new time", async () => {
    const author = await createUser("member", "Sched Edit");
    const client = await author.signIn();
    const channelId = await channelWith(client, []);
    const made = await schedule(client, channelId, "first draft", inAMinute(3600));
    const later = inAMinute(7200);

    expect((await change(client, made.data.id, { body: "  second draft  " })).status).toBe(200);
    expect((await stored(made.data.id)).body).toBe("second draft"); // trimmed, like a new one
    expect(new Date((await stored(made.data.id)).send_at).getTime()).toBeGreaterThan(Date.now() + 3000_000); // the time untouched

    expect((await change(client, made.data.id, { sendAt: later })).status).toBe(200);
    expect(new Date((await stored(made.data.id)).send_at).toISOString()).toBe(later);
    expect((await stored(made.data.id)).body).toBe("second draft");

    const listed = (await client.get("/scheduled")).data.items as { id: string; body: string; sendAt: string }[];
    expect(listed.find((item) => item.id === made.data.id)).toMatchObject({ body: "second draft", sendAt: later });

    await change(client, made.data.id, { body: "final words" });
    await makeDue(made.data.id);
    await waitFor(async () => (await posted(channelId, "final words")).length > 0);
    expect(await posted(channelId, "first draft")).toHaveLength(0);
    expect(await posted(channelId, "second draft")).toHaveLength(0);
  });

  it("is refused for a time that is not ahead or too far, an empty or over-long text, or nothing at all", async () => {
    const client = await (await createUser("member", "Sched Edit Bad")).signIn();
    const channelId = await channelWith(client, []);
    const made = await schedule(client, channelId, "keep me", inAMinute(3600));
    const expectStatus = async (body: Record<string, unknown>, status: number) => expect((await change(client, made.data.id, body)).status, JSON.stringify(body)).toBe(status);
    await expectStatus({ sendAt: inAMinute(-60) }, 422);
    await expectStatus({ sendAt: inAMinute(5) }, 422);
    await expectStatus({ sendAt: new Date(Date.now() + 400 * 86_400_000).toISOString() }, 422);
    await expectStatus({ body: "   " }, 422); // no text, and no file to carry instead
    await expectStatus({ body: "x".repeat(12_001) }, 400);
    await expectStatus({}, 400);
    expect((await stored(made.data.id)).body).toBe("keep me");
  });

  it("is only for the person who wrote it — someone else's is the same as one that does not exist", async () => {
    const a = await (await createUser("member", "Sched Edit Owner")).signIn();
    const b = await (await createUser("member", "Sched Edit Other")).signIn();
    const channelId = await channelWith(a, []);
    const made = await schedule(a, channelId, "mine", inAMinute(3600));
    expect((await change(b, made.data.id, { body: "hijacked" })).status).toBe(404);
    expect((await change(a, "sm_does-not-exist", { body: "x" })).status).toBe(404);
    expect((await stored(made.data.id)).body).toBe("mine");
  });

  it("cannot change one that is being sent this moment", async () => {
    const client = await (await createUser("member", "Sched Edit Busy")).signIn();
    const channelId = await channelWith(client, []);
    const made = await schedule(client, channelId, "on its way", inAMinute(3600));
    await db().query(`UPDATE scheduled_messages SET status = 'sending', claimed_at = now() WHERE id = $1`, [made.data.id]);
    const refused = await change(client, made.data.id, { body: "too late" });
    expect(refused.status).toBe(409);
    expect((await stored(made.data.id)).body).toBe("on its way");
  });

  it("puts one that was not sent back in the queue, with a new time — and sends it", async () => {
    const author = await createUser("member", "Sched Edit Failed");
    const client = await author.signIn();
    const channelId = await channelWith(client, []);
    const made = await schedule(client, channelId, "blocked words", inAMinute(3600));
    await db().query(`UPDATE scheduled_messages SET status = 'failed', failure = 'A rule blocked it.' WHERE id = $1`, [made.data.id]);

    // a time is needed: the old one has passed, and keeping it would send it at once
    expect((await change(client, made.data.id, { body: "fixed words" })).status).toBe(422);
    expect((await stored(made.data.id)).status).toBe("failed");

    expect((await change(client, made.data.id, { body: "fixed words", sendAt: inAMinute(3600) })).status).toBe(200);
    expect(await stored(made.data.id)).toMatchObject({ status: "pending", failure: null, body: "fixed words" });
    await makeDue(made.data.id);
    await waitFor(async () => (await posted(channelId, "fixed words")).length > 0);
  });

  it("is checked again when the time comes: a changed message for a channel its author has left is still not sent", async () => {
    const author = await createUser("member", "Sched Edit Left");
    const client = await author.signIn();
    const channelId = await channelWith(client, []);
    const made = await schedule(client, channelId, "before", inAMinute(3600));
    await change(client, made.data.id, { body: "after" });
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channelId, author.id]);
    await makeDue(made.data.id);
    await waitFor(async () => (await row(made.data.id))?.status === "failed");
    expect(await posted(channelId, "after")).toHaveLength(0);
  });
});

describe("files on a scheduled message", () => {
  /** Uploads a small file the way the app does and returns its id. */
  async function upload(client: Client, name: string, text = "hello") {
    const ticket = await client.post("/files/upload-ticket", { fileName: name, mimeType: "text/plain", sizeBytes: text.length });
    expect(ticket.status).toBe(200);
    const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from(text)), cookie: client.cookie, ip: client.ip, headers: { "content-type": "text/plain" } });
    expect(put.status).toBe(204);
    return ticket.data.attachmentId as string;
  }
  const file = async (id: string) => (await db().query(`SELECT message_id, scheduled_message_id FROM attachments WHERE id = $1`, [id])).rows[0] as { message_id: string | null; scheduled_message_id: string | null } | undefined;
  const sweep = () =>
    spawnSync("npx", ["tsx", "-e", "import('./server/jobs/retention.ts').then((m) => m.sweepOrphanUploads(24)).then(() => process.exit(0))"], { env: process.env, encoding: "utf8", timeout: 120_000 });

  it("go with it: listed while it waits, and on the message that is sent — with or without any text", async () => {
    const author = await createUser("member", "Sched Files");
    const client = await author.signIn();
    const channelId = await channelWith(client, []);
    const a = await upload(client, "report.txt");
    const b = await upload(client, "notes.txt");
    const made = await schedule(client, channelId, "with two files", inAMinute(3600), { attachmentIds: [a, b] });
    expect(made.status).toBe(201);
    expect(await file(a)).toMatchObject({ message_id: null, scheduled_message_id: made.data.id });

    const listed = ((await client.get("/scheduled")).data.items as { id: string; attachments: { id: string; name: string }[] }[]).find((item) => item.id === made.data.id)!;
    expect(listed.attachments.map((f) => f.name).sort()).toEqual(["notes.txt", "report.txt"]);

    const fileOnly = await upload(client, "only-a-file.txt");
    const second = await schedule(client, channelId, "", inAMinute(3600), { attachmentIds: [fileOnly] });
    expect(second.status).toBe(201);

    // One after the other: made due together they go out in one pass, in no promised order.
    await makeDue(made.data.id);
    await waitFor(async () => (await file(a))?.message_id);
    await makeDue(second.data.id);
    await waitFor(async () => (await file(fileOnly))?.message_id);
    const sent = await db().query(`SELECT id, body FROM messages WHERE channel_id = $1 ORDER BY created_at`, [channelId]);
    expect(sent.rows.map((r) => r.body)).toEqual(["with two files", ""]);
    expect(await file(a)).toMatchObject({ message_id: sent.rows[0].id, scheduled_message_id: null });
    expect(await file(b)).toMatchObject({ message_id: sent.rows[0].id });
    expect(await file(fileOnly)).toMatchObject({ message_id: sent.rows[1].id });
    expect((await db().query(`SELECT 1 FROM scheduled_messages WHERE id = ANY($1)`, [[made.data.id, second.data.id]])).rowCount).toBe(0);
  });

  it("must be your own, free files — anything else refuses the whole thing and leaves nothing half-made", async () => {
    const a = await (await createUser("member", "Sched Files Owner")).signIn();
    const b = await (await createUser("member", "Sched Files Other")).signIn();
    const channelId = await channelWith(a, []);
    const theirs = await upload(b, "theirs.txt");
    const mine = await upload(a, "mine.txt");
    const taken = await upload(a, "taken.txt");
    const firstUse = await schedule(a, channelId, "uses taken", inAMinute(3600), { attachmentIds: [taken] });
    expect(firstUse.status).toBe(201);
    const onMessage = await upload(a, "sent.txt");
    await a.post(`/channels/${channelId}/messages`, { body: "already sent", attachmentIds: [onMessage] });
    const before = ((await a.get("/scheduled")).data.items as unknown[]).length;

    for (const bad of [[mine, theirs], [mine, taken], [mine, onMessage], [mine, "att_does-not-exist"]]) {
      const refused = await schedule(a, channelId, "no", inAMinute(3600), { attachmentIds: bad });
      expect(refused.status, JSON.stringify(bad)).toBe(422);
    }
    expect(((await a.get("/scheduled")).data.items as unknown[]).length).toBe(before); // none made
    expect(await file(mine)).toMatchObject({ scheduled_message_id: null }); // the good one in each list was not kept either
    expect(await file(theirs)).toMatchObject({ scheduled_message_id: null });
    expect((await schedule(a, channelId, "", inAMinute(3600))).status).toBe(400); // nothing to send
    // One after another, as the app sends them: a person may have only a few uploads running at once.
    const eleven: string[] = [];
    for (let n = 0; n < 11; n++) eleven.push(await upload(a, `f${n}.txt`));
    expect((await schedule(a, channelId, "too many", inAMinute(3600), { attachmentIds: eleven })).status).toBe(400);
  });

  it("are kept for as long as it waits, and let go when it is cancelled — the sweep of unsent uploads takes it from there", async () => {
    const client = await (await createUser("member", "Sched Files Sweep")).signIn();
    const channelId = await channelWith(client, []);
    const waiting = await upload(client, "waiting.txt");
    const abandoned = await upload(client, "abandoned.txt");
    const made = await schedule(client, channelId, "later", inAMinute(3600), { attachmentIds: [waiting] });
    const cancelled = await schedule(client, channelId, "changed my mind", inAMinute(3600), { attachmentIds: [abandoned] });
    await db().query(`UPDATE attachments SET uploaded_at = now() - interval '3 days' WHERE id = ANY($1)`, [[waiting, abandoned]]);

    expect((await client.delete(`/scheduled/${cancelled.data.id}`)).status).toBe(204);
    expect(await file(abandoned)).toMatchObject({ message_id: null, scheduled_message_id: null });
    sweep();
    expect(await file(waiting)).toMatchObject({ scheduled_message_id: made.data.id }); // still there, a day or three on
    expect(await file(abandoned)).toBeUndefined(); // gone with the cancelled message
  });

  it("can be taken off when editing (and are then let go), but not swapped for someone else's — and something must be left", async () => {
    const a = await (await createUser("member", "Sched Files Edit")).signIn();
    const b = await (await createUser("member", "Sched Files Edit Other")).signIn();
    const channelId = await channelWith(a, []);
    const one = await upload(a, "one.txt");
    const two = await upload(a, "two.txt");
    const made = await schedule(a, channelId, "", inAMinute(3600), { attachmentIds: [one, two] });

    expect((await a.patch(`/scheduled/${made.data.id}`, { attachmentIds: [two] })).status).toBe(200);
    expect(await file(one)).toMatchObject({ scheduled_message_id: null });
    expect(await file(two)).toMatchObject({ scheduled_message_id: made.data.id });

    const theirs = await upload(b, "theirs.txt");
    expect((await a.patch(`/scheduled/${made.data.id}`, { attachmentIds: [two, theirs] })).status).toBe(422);
    expect(await file(theirs)).toMatchObject({ scheduled_message_id: null });
    expect(await file(two)).toMatchObject({ scheduled_message_id: made.data.id }); // the refused change undid itself

    // no text and no files would be a message of nothing
    expect((await a.patch(`/scheduled/${made.data.id}`, { attachmentIds: [] })).status).toBe(422);
    expect(await file(two)).toMatchObject({ scheduled_message_id: made.data.id });
    // ...but text in place of the file is fine
    expect((await a.patch(`/scheduled/${made.data.id}`, { body: "words instead", attachmentIds: [] })).status).toBe(200);
    expect((await db().query(`SELECT body FROM scheduled_messages WHERE id = $1`, [made.data.id])).rows[0].body).toBe("words instead");
  });
});
