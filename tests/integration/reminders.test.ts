import { describe, expect, it } from "vitest";
import { createUser, db, unique, type Client, type TestUser } from "./helpers";

/** "Remind me about this message": a notification at the time chosen, pointing back at it. */

async function channelWith(maker: Client, members: TestUser[]) {
  const made = await maker.post("/channels", { name: unique("remind"), kind: "private", memberIds: members.map((m) => m.id) });
  expect(made.status).toBe(201);
  return made.data.id as string;
}
const inAMinute = (seconds = 60) => new Date(Date.now() + seconds * 1000).toISOString();
const remind = (client: Client, messageId: string, remindAt = inAMinute()) => client.post(`/messages/${messageId}/remind`, { remindAt });
const makeDue = (id: string) => db().query(`UPDATE reminders SET remind_at = now() - interval '1 second' WHERE id = $1`, [id]);
const exists = async (id: string) => ((await db().query(`SELECT 1 FROM reminders WHERE id = $1`, [id])).rowCount ?? 0) > 0;
const notices = async (userId: string, messageId: string) =>
  (await db().query(`SELECT kind, title, preview FROM notifications WHERE user_id = $1 AND message_id = $2`, [userId, messageId])).rows;
async function waitFor<T>(fn: () => Promise<T | null | false>, seconds = 25): Promise<T> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const got = await fn();
    if (got) return got;
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

describe("setting a reminder", () => {
  it("is for a message you can see, at a time that is ahead", async () => {
    const a = await createUser("member", "Rem Ann");
    const outsider = await (await createUser("member", "Rem Outsider")).signIn();
    const client = await a.signIn();
    const channelId = await channelWith(client, []);
    const message = (await client.post(`/channels/${channelId}/messages`, { body: "remember this" })).data.id as string;

    expect((await remind(client, message)).status).toBe(201);
    expect((await remind(outsider, message)).status).toBe(404); // not in that channel: same as not there
    expect((await remind(client, "m_does-not-exist")).status).toBe(404);
    expect((await remind(client, message, inAMinute(-5))).status).toBe(422);
    expect((await remind(client, message, inAMinute(5))).status).toBe(422);
    expect((await remind(client, message, new Date(Date.now() + 400 * 86400_000).toISOString())).status).toBe(422);
    expect((await client.post(`/messages/${message}/remind`, { remindAt: "soon" })).status).toBe(400);
  });

  it("is limited per person", async () => {
    const client = await (await createUser("member", "Rem Many")).signIn();
    const channelId = await channelWith(client, []);
    const message = (await client.post(`/channels/${channelId}/messages`, { body: "one" })).data.id as string;
    const first = await remind(client, message);
    const row = (await db().query(`SELECT user_id, workspace_id FROM reminders WHERE id = $1`, [first.data.id])).rows[0];
    await db().query(
      `INSERT INTO reminders (id, workspace_id, user_id, channel_id, message_id, remind_at)
       SELECT 'rm_fill_' || g || '_' || $5, $1, $2, $3, $4, now() + interval '1 day' FROM generate_series(1, 99) g`,
      [row.workspace_id, row.user_id, channelId, message, unique("x")],
    );
    const over = await remind(client, message);
    expect(over.status).toBe(409);
    expect(over.data.code).toBe("too_many_reminders");
  });
});

describe("the list", () => {
  it("is your own, soonest first, with the message — and you can remove one", async () => {
    const a = await (await createUser("member", "Rem List")).signIn();
    const b = await (await createUser("member", "Rem Other")).signIn();
    const channelId = await channelWith(a, []);
    const other = await channelWith(b, []);
    const m1 = (await a.post(`/channels/${channelId}/messages`, { body: "first thing" })).data.id as string;
    const m2 = (await a.post(`/channels/${channelId}/messages`, { body: "second thing" })).data.id as string;
    const mb = (await b.post(`/channels/${other}/messages`, { body: "private to them" })).data.id as string;
    const late = await remind(a, m1, inAMinute(7200));
    const soon = await remind(a, m2, inAMinute(3600));
    await remind(b, mb);

    const mine = (await a.get("/reminders")).data.items;
    expect(mine.map((r: { preview: string }) => r.preview)).toEqual(["second thing", "first thing"]);
    expect(mine[0]).toMatchObject({ messageId: m2, channelId });
    expect(JSON.stringify(mine)).not.toContain("private to them");

    expect((await b.delete(`/reminders/${soon.data.id}`)).status).toBe(404);
    expect((await a.delete(`/reminders/${soon.data.id}`)).status).toBe(204);
    expect((await a.delete(`/reminders/${soon.data.id}`)).status).toBe(404);
    expect((await a.get("/reminders")).data.items.map((r: { id: string }) => r.id)).toEqual([late.data.id]);
  });
});

describe("when it is time", () => {
  it("tells you in your notifications — once — and the reminder is used up", async () => {
    const a = await createUser("member", "Rem Notified");
    const friend = await createUser("member", "Rem Friend");
    const client = await a.signIn();
    const friendClient = await friend.signIn();
    const channelId = await channelWith(client, [friend]);
    const message = (await friendClient.post(`/channels/${channelId}/messages`, { body: "please look at the contract" })).data.id as string;
    const made = await remind(client, message);

    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(await notices(a.id, message)).toHaveLength(0); // not before its time

    await makeDue(made.data.id);
    const got = await waitFor(async () => {
      const rows = await notices(a.id, message);
      return rows.length > 0 ? rows : null;
    });
    expect(got[0]).toMatchObject({ kind: "system" });
    expect(got[0].title).toMatch(/^Reminder · #/);
    expect(got[0].preview).toContain("please look at the contract");
    expect(got[0].preview).toContain("Rem Friend");
    // The row is deleted last, after the live update and the push, so on a slow machine it can outlive the notice for a moment.
    await waitFor(async () => !(await exists(made.data.id)));
    expect((await client.get("/notifications")).data.some((n: { messageId: string; kind: string }) => n.messageId === message && n.kind === "system")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await notices(a.id, message)).toHaveLength(1); // and not again
    expect((await friendClient.get("/notifications")).data.some((n: { messageId: string }) => n.messageId === message)).toBe(false);
  });

  it("says nothing — and is dropped — if the message was deleted, or you have left the conversation", async () => {
    const a = await createUser("member", "Rem Dropped");
    const b = await createUser("member", "Rem Left");
    const aClient = await a.signIn();
    const bClient = await b.signIn();
    const channelA = await channelWith(aClient, []);
    const channelB = await channelWith(bClient, []);
    const gone = (await aClient.post(`/channels/${channelA}/messages`, { body: "will be deleted" })).data.id as string;
    const secret = (await bClient.post(`/channels/${channelB}/messages`, { body: "no longer yours to read" })).data.id as string;
    const r1 = await remind(aClient, gone);
    const r2 = await remind(bClient, secret);

    await db().query(`UPDATE messages SET deleted_at = now() WHERE id = $1`, [gone]);
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channelB, b.id]);
    await makeDue(r1.data.id);
    await makeDue(r2.data.id);
    await waitFor(async () => !(await exists(r1.data.id)) && !(await exists(r2.data.id)));
    expect(await notices(a.id, gone)).toHaveLength(0);
    expect(await notices(b.id, secret)).toHaveLength(0);
  });

  it("is delivered again if it was interrupted mid-delivery (a reminder twice beats none)", async () => {
    const a = await createUser("member", "Rem Retry");
    const client = await a.signIn();
    const channelId = await channelWith(client, []);
    const message = (await client.post(`/channels/${channelId}/messages`, { body: "retry me" })).data.id as string;
    const made = await remind(client, message);
    await db().query(`UPDATE reminders SET status = 'sending', claimed_at = now() - interval '11 minutes', remind_at = now() - interval '12 minutes' WHERE id = $1`, [made.data.id]);
    await waitFor(async () => (await notices(a.id, message)).length > 0);
    // The row is deleted last, after the live update and the push, so on a slow machine it can outlive the notice for a moment.
    await waitFor(async () => !(await exists(made.data.id)));
  });
});

/** `/remind …`: a note to yourself, with no message behind it. */
describe("a note to yourself (/remind)", () => {
  const note = (client: Client, body: Record<string, unknown>) => client.post("/reminders", body);
  const noticesFor = async (userId: string, text: string) =>
    (await db().query(`SELECT kind, title, preview, message_id, channel_id FROM notifications WHERE user_id = $1 AND preview = $2`, [userId, text])).rows;

  it("is kept for the person who made it, listed as a note, and nobody else sees it", async () => {
    const a = await createUser("member", "Note Owner");
    const b = await createUser("member", "Note Other");
    const client = await a.signIn();
    const other = await b.signIn();
    const text = unique("send the report");
    const made = await note(client, { remindAt: inAMinute(3600), note: text });
    expect(made.status).toBe(201);
    const mine = (await client.get("/reminders")).data.items as { id: string; isNote: boolean; preview: string; messageId: string | null }[];
    expect(mine.find((r) => r.id === made.data.id)).toMatchObject({ isNote: true, preview: text, messageId: null });
    expect((await other.get("/reminders")).data.items.some((r: { id: string }) => r.id === made.data.id)).toBe(false);
    expect((await other.delete(`/reminders/${made.data.id}`)).status).toBe(404);
    expect((await client.delete(`/reminders/${made.data.id}`)).status).toBe(204);
  });

  it("is refused for a time that has passed or is over a year ahead, an empty or over-long note, or control characters", async () => {
    const client = await (await createUser("member", "Note Refused")).signIn();
    const bad = async (body: Record<string, unknown>, status = 422) => expect((await note(client, body)).status).toBe(status);
    await bad({ remindAt: inAMinute(-60), note: "late" });
    await bad({ remindAt: inAMinute(5), note: "too soon" });
    await bad({ remindAt: new Date(Date.now() + 400 * 86_400_000).toISOString(), note: "too far" });
    await bad({ remindAt: inAMinute(3600), note: "   " }, 400);
    await bad({ remindAt: inAMinute(3600), note: "x".repeat(501) }, 400);
    await bad({ remindAt: inAMinute(3600), note: "bell\u0007 and escape\u001b[31m" }, 400);
    await bad({ note: "no time" }, 400);
    expect((await client.get("/reminders")).data.items).toHaveLength(0);
  });

  it("counts toward the same limit of waiting reminders", async () => {
    const user = await createUser("member", "Note Limit");
    const client = await user.signIn();
    await db().query(
      `INSERT INTO reminders (id, workspace_id, user_id, note, remind_at)
       SELECT 'rm_fill_' || g || '_' || $2, u.workspace_id, u.id, 'filler', now() + interval '1 day' FROM users u, generate_series(1, 100) g WHERE u.id = $1`,
      [user.id, unique("f")],
    );
    const over = await note(client, { remindAt: inAMinute(3600), note: "one too many" });
    expect(over.status).toBe(409);
    expect(over.data.code).toBe("too_many_reminders");
  });

  it("arrives as a notification at its time — once — carrying the note, and takes you back to where it was typed", async () => {
    const a = await createUser("member", "Note Delivered");
    const client = await a.signIn();
    const channelId = await channelWith(client, []);
    const text = unique("call Anna");
    const made = await note(client, { remindAt: inAMinute(3600), note: text, channelId });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(await noticesFor(a.id, text)).toHaveLength(0); // not before its time

    await makeDue(made.data.id);
    const got = await waitFor(async () => {
      const rows = await noticesFor(a.id, text);
      return rows.length > 0 ? rows : null;
    });
    expect(got[0]).toMatchObject({ kind: "system", title: "Reminder", message_id: null, channel_id: channelId });
    // The row is deleted last, after the live update and the push, so on a slow machine it can outlive the notice for a moment.
    await waitFor(async () => !(await exists(made.data.id)));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await noticesFor(a.id, text)).toHaveLength(1);
  });

  it("only remembers a conversation you are in, and still arrives if you have since left it (without pointing there)", async () => {
    const a = await createUser("member", "Note Channel");
    const stranger = await (await createUser("member", "Note Stranger")).signIn();
    const client = await a.signIn();
    const theirs = await channelWith(stranger, []);
    // naming a conversation you are not in is not an error that reveals it exists: it is simply not kept
    const made = await note(client, { remindAt: inAMinute(3600), note: unique("n"), channelId: theirs });
    expect(made.status).toBe(201);
    expect((await db().query(`SELECT channel_id FROM reminders WHERE id = $1`, [made.data.id])).rows[0].channel_id).toBeNull();

    const mine = await channelWith(client, []);
    const text = unique("left");
    const second = await note(client, { remindAt: inAMinute(3600), note: text, channelId: mine });
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [mine, a.id]);
    await makeDue(second.data.id);
    const got = await waitFor(async () => {
      const rows = await noticesFor(a.id, text);
      return rows.length > 0 ? rows : null;
    });
    expect(got[0].channel_id).toBeNull();
  });

  it("is dropped, not delivered, if the account is no longer active", async () => {
    const a = await createUser("member", "Note Inactive");
    const client = await a.signIn();
    const text = unique("never seen");
    const made = await note(client, { remindAt: inAMinute(3600), note: text });
    await db().query(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, [a.id]);
    await makeDue(made.data.id);
    await waitFor(async () => !(await exists(made.data.id)));
    expect(await noticesFor(a.id, text)).toHaveLength(0);
  });
});
