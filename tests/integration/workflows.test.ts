import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, clearPasswordLimits, createUser, db, newIp, owner, unique, type Client, type TestUser } from "./helpers";

/** Workflows: a trigger in a channel, and actions done as the person who made it. */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(check: () => Promise<T | false | undefined>, what: string, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await check();
    if (found) return found;
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("workflows", () => {
  let boss: Client;
  let member: TestUser;
  let memberClient: Client;
  // Reads (messages, history, boards) go through a second administrator, so they do not use up the 300-a-minute allowance of the one that makes the workflows.
  let watcher: Client;
  let channel = "";
  let side = "";
  const made: string[] = [];

  const bodies = async (channelId: string) => {
    // The watcher reads what it can see; a channel a test made for itself (which the watcher is not in) is read by the administrator.
    const seen = await watcher.get(`/channels/${channelId}/messages`);
    const reply = seen.status === 200 ? seen : await boss.get(`/channels/${channelId}/messages`);
    return (reply.data.items as { body: string }[]).map((m) => m.body);
  };
  const cards = async (channelId: string) => ((await watcher.get(`/channels/${channelId}/board`)).data.columns as { id: string; name: string; cards: { title: string; description: string }[] }[]);
  const make = async (body: Record<string, unknown>, client: Client = boss) => {
    const reply = await client.post("/admin/workflows", { name: unique("wf"), ...body });
    if (reply.status === 201) made.push(reply.data.id);
    return reply;
  };
  const runs = async (id: string) => (await watcher.get(`/admin/workflows/${id}`)).data.runs as { status: string; detail: string }[];

  beforeAll(async () => {
    await clearPasswordLimits();
    boss = await owner();
    member = await createUser("member");
    memberClient = await member.signIn();
    channel = (await boss.post("/channels", { name: unique("wf"), kind: "public" })).data.id;
    side = (await boss.post("/channels", { name: unique("wfside"), kind: "public" })).data.id;
    const observer = await createUser("admin");
    watcher = await observer.signIn();
    await boss.post(`/channels/${channel}/members`, { userIds: [member.id, observer.id] });
    await boss.post(`/channels/${side}/members`, { userIds: [observer.id] });
  });
  afterAll(async () => {
    if (made.length) await db().query(`DELETE FROM workflows WHERE id = ANY($1)`, [made]);
    await db().query(`DELETE FROM channels WHERE id = ANY($1)`, [[channel, side]]);
  });
  beforeAll(clearPasswordLimits);

  it("is for administrators, and checks everything it names when saved", async () => {
    const trigger = { type: "message_keyword", channelId: channel, keyword: "deploy" };
    const actions = [{ type: "post_message", channelId: side, text: "x" }];
    expect((await make({ trigger, actions }, memberClient)).status).toBe(403);
    expect((await memberClient.get("/admin/workflows")).status).toBe(403);
    expect((await make({ trigger, actions: [] })).status).toBe(400);
    expect((await make({ trigger, actions: Array.from({ length: 6 }, () => actions[0]) })).status).toBe(400);
    expect((await make({ trigger: { ...trigger, keyword: "  " }, actions })).status).toBe(400);
    expect((await make({ trigger: { ...trigger, channelId: "nope" }, actions })).data.code).toBe("invalid_workflow");
    const dm = await boss.post("/dms", { userId: member.id });
    expect((await make({ trigger, actions: [{ type: "post_message", channelId: dm.data.id, text: "x" }] })).status).toBe(422);
    expect((await make({ trigger: { type: "card_moved", channelId: channel, columnId: "nope" }, actions })).status).toBe(422);
    const elsewhere = (await cards(side))[0].id; // a real column, but of another board
    expect((await make({ trigger: { type: "card_moved", channelId: channel, columnId: elsewhere }, actions })).status).toBe(422);
    const privateOne = await memberClient.post("/channels", { name: unique("wfpriv"), kind: "private" });
    expect((await make({ trigger, actions: [{ type: "post_message", channelId: privateOne.data.id, text: "x" }] })).status).toBe(422); // owner is not in it
    await db().query(`DELETE FROM channels WHERE id = $1`, [privateOne.data.id]);
  });

  it("answers a keyword with a message built from a template, and never starts itself", async () => {
    const wf = await make({
      trigger: { type: "message_keyword", channelId: channel, keyword: "ping" },
      actions: [{ type: "post_message", channelId: channel, text: "pong for {{user}}: {{text}}" }, { type: "post_message", channelId: side, text: "seen in #{{channel}}" }],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    await memberClient.post(`/channels/${channel}/messages`, { body: "Ping please" });
    await until(async () => (await bodies(channel)).some((b) => b.startsWith("pong for ")), "the reply");
    const reply = (await bodies(channel)).find((b) => b.startsWith("pong for ")) as string;
    expect(reply).toBe(`pong for ${member.name}: Ping please`);
    await until(async () => (await bodies(side)).some((b) => b.startsWith("seen in #")), "the second step");
    await sleep(800); // a loop would have made more by now (the reply itself contains "ping"... as "pong", and the template carries "Ping")
    expect((await bodies(channel)).filter((b) => b.startsWith("pong for ")).length).toBe(1);
    expect((await runs(wf.data.id))[0].status).toBe("ok");
    await memberClient.post(`/channels/${channel}/messages`, { body: "unrelated" });
    await sleep(500);
    expect((await runs(wf.data.id)).length).toBe(1);
  });

  it("does not run while turned off, and runs again when turned on", async () => {
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "toggle-me" }, actions: [{ type: "post_message", channelId: side, text: "toggled {{user}}" }], enabled: false });
    await memberClient.post(`/channels/${channel}/messages`, { body: "toggle-me" });
    await sleep(700);
    expect((await runs(wf.data.id)).length).toBe(0);
    expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { enabled: true })).status).toBe(204);
    await memberClient.post(`/channels/${channel}/messages`, { body: "toggle-me again" });
    await until(async () => (await runs(wf.data.id)).length === 1, "a run");
  });

  it("acts when a card is moved to a column: adds a card and posts, and what it adds starts nothing", async () => {
    const [todo, doing, done] = await cards(channel);
    const card = await boss.post(`/channels/${channel}/board/cards`, { columnId: todo.id, title: "Ship the thing" });
    const wf = await make({
      trigger: { type: "card_moved", channelId: channel, columnId: done.id },
      actions: [
        { type: "post_message", channelId: channel, text: "{{user}} finished “{{card}}” ({{column}})" },
        { type: "create_card", channelId: side, columnId: (await cards(side))[0].id, title: "Announce: {{card}}" },
        { type: "create_card", channelId: channel, columnId: done.id, title: "Follow up on {{card}}" }, // into its own trigger column
      ],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    expect((await boss.patch(`/channels/${channel}/board/cards/${card.data.id}`, { columnId: doing.id })).status).toBe(204); // another column: nothing
    expect((await boss.patch(`/channels/${channel}/board/cards/${card.data.id}`, { columnId: done.id })).status).toBe(204);
    await until(async () => (await runs(wf.data.id)).length === 1, "the run");
    expect((await runs(wf.data.id))[0]).toMatchObject({ status: "ok" });
    expect(await bodies(channel)).toContain("Test Owner finished “Ship the thing” (Done)");
    expect((await cards(side))[0].cards.map((c) => c.title)).toContain("Announce: Ship the thing");
    expect((await cards(channel))[2].cards.map((c) => c.title)).toContain("Follow up on Ship the thing");
    await sleep(600);
    expect((await runs(wf.data.id)).length).toBe(1); // the card it added did not start it again
  });

  it("records a failure, and does the steps before it, when the maker can no longer do a step", async () => {
    const admin = await createUser("admin");
    const adminClient = await admin.signIn();
    const room = (await adminClient.post("/channels", { name: unique("wfroom"), kind: "public" })).data.id as string;
    const wf = await make({ trigger: { type: "message_keyword", channelId: room, keyword: "fail-me" }, actions: [{ type: "post_message", channelId: room, text: "first" }, { type: "post_message", channelId: room, text: "second" }] }, adminClient);
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    const joined = await adminClient.post(`/channels/${room}/members`, { userIds: [member.id] });
    expect(joined.status, JSON.stringify(joined.data)).toBeLessThan(300);
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [room, admin.id]); // the maker leaves
    const sent = await memberClient.post(`/channels/${room}/messages`, { body: "fail-me" });
    expect(sent.status, JSON.stringify(sent.data)).toBe(201);
    const run = await until(async () => (await runs(wf.data.id))[0], "a run");
    expect(run.status).toBe("failed");
    expect(run.detail).toMatch(/not in that channel/);
    expect((await memberClient.get(`/channels/${room}/messages`)).data.items.map((m: { body: string }) => m.body)).not.toContain("first");
    await db().query(`DELETE FROM channels WHERE id = $1`, [room]);
  });

  it("stops running as its maker once they have been demoted (no longer allowed to change settings), and runs again if they are restored", async () => {
    const admin = await createUser("admin");
    const adminClient = await admin.signIn();
    const room = (await adminClient.post("/channels", { name: unique("wfdemote"), kind: "public" })).data.id as string;
    const wf = await make({ trigger: { type: "message_keyword", channelId: room, keyword: "demote-check" }, actions: [{ type: "post_message", channelId: room, text: "ran as the maker" }] }, adminClient);
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    expect((await adminClient.post(`/channels/${room}/members`, { userIds: [member.id] })).status).toBeLessThan(300);
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const roleOf = (kind: string) => roles.find((r) => r.kind === kind)!.id;

    expect((await memberClient.post(`/channels/${room}/messages`, { body: "demote-check one" })).status).toBe(201);
    await until(async () => (await runs(wf.data.id)).find((r) => r.status === "ok"), "a run while the maker is an administrator");

    expect((await boss.put(`/admin/users/${admin.id}/role`, { roleId: roleOf("member") })).status).toBeLessThan(300);
    expect((await memberClient.post(`/channels/${room}/messages`, { body: "demote-check two" })).status).toBe(201);
    const failed = await until(async () => (await runs(wf.data.id)).find((r) => r.status === "failed"), "a failed run once the maker is demoted");
    expect(failed.detail).toMatch(/no longer has the permission to change settings/);
    const ranAsMaker = async () => ((await memberClient.get(`/channels/${room}/messages`)).data.items as { body: string }[]).filter((m) => m.body === "ran as the maker").length;
    expect(await ranAsMaker()).toBe(1);

    expect((await boss.put(`/admin/users/${admin.id}/role`, { roleId: roleOf("admin") })).status).toBeLessThan(300);
    expect((await memberClient.post(`/channels/${room}/messages`, { body: "demote-check three" })).status).toBe(201);
    await until(async () => (await ranAsMaker()) === 2, "it runs again once restored");
    await db().query(`DELETE FROM channels WHERE id = $1`, [room]);
  });

  it("stops relaying a channel once its maker has left it, even when every action channel is still theirs", async () => {
    const admin = await createUser("admin");
    const adminClient = await admin.signIn();
    const secret = (await adminClient.post("/channels", { name: unique("wfsecret"), kind: "private" })).data.id as string;
    const open = (await adminClient.post("/channels", { name: unique("wfopen"), kind: "public" })).data.id as string;
    const wf = await make({ trigger: { type: "message_keyword", channelId: secret, keyword: "leak" }, actions: [{ type: "post_message", channelId: open, text: "relayed: {{text}}" }] }, adminClient);
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    expect((await adminClient.post(`/channels/${secret}/members`, { userIds: [member.id] })).status).toBeLessThan(300);
    // While the maker is in the channel it works.
    expect((await memberClient.post(`/channels/${secret}/messages`, { body: "leak one" })).status).toBe(201);
    await until(async () => (await runs(wf.data.id)).find((r) => r.status === "ok"), "the first run");
    // The maker leaves the private channel; the workflow must stop carrying what is said there.
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [secret, admin.id]);
    expect((await memberClient.post(`/channels/${secret}/messages`, { body: "leak two" })).status).toBe(201);
    const failed = await until(async () => (await runs(wf.data.id)).find((r) => r.status === "failed"), "a failed run");
    expect(failed.detail).toMatch(/not in that channel/);
    expect((await adminClient.get(`/channels/${open}/messages`)).data.items.map((m: { body: string }) => m.body).join("|")).not.toContain("leak two");
    await db().query(`DELETE FROM channels WHERE id = ANY($1)`, [[secret, open]]);
  });

  it("stops a workflow that runs too often", async () => {
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "flood" }, actions: [{ type: "post_message", channelId: side, text: "flood reply" }] });
    await db().query(`INSERT INTO workflow_runs (id, workflow_id, status) SELECT 'wr_f' || g, $1, 'ok' FROM generate_series(1, 30) g`, [wf.data.id]);
    const before = (await bodies(side)).filter((b) => b === "flood reply").length;
    await memberClient.post(`/channels/${channel}/messages`, { body: "flood" });
    await until(async () => (await runs(wf.data.id)).some((r) => r.status === "skipped"), "a skipped run");
    await sleep(300);
    expect((await bodies(side)).filter((b) => b === "flood reply").length).toBe(before);
  });

  it("can be changed: a new word, new steps or a new trigger take effect at once, and its history stays", async () => {
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "edit-old" }, actions: [{ type: "post_message", channelId: side, text: "old step for {{user}}" }] });
    await memberClient.post(`/channels/${channel}/messages`, { body: "edit-old one" });
    await until(async () => (await runs(wf.data.id)).length === 1, "the first run");

    const changed = await boss.patch(`/admin/workflows/${wf.data.id}`, {
      name: "Renamed flow",
      trigger: { type: "message_keyword", channelId: channel, keyword: "edit-new" },
      actions: [{ type: "post_message", channelId: side, text: "new step for {{user}}" }, { type: "post_message", channelId: channel, text: "and a second" }],
    });
    expect(changed.status, JSON.stringify(changed.data)).toBe(204);
    const listed = ((await boss.get("/admin/workflows")).data.items as { id: string; name: string; trigger: { keyword: string }; actions: unknown[] }[]).find((w) => w.id === wf.data.id)!;
    expect(listed).toMatchObject({ name: "Renamed flow", trigger: { keyword: "edit-new" } });
    expect(listed.actions).toHaveLength(2);

    await memberClient.post(`/channels/${channel}/messages`, { body: "edit-old two" }); // the old word no longer does anything
    await sleep(700);
    expect((await runs(wf.data.id)).length).toBe(1);
    await memberClient.post(`/channels/${channel}/messages`, { body: "edit-new now" });
    await until(async () => (await bodies(side)).includes(`new step for ${member.name}`), "the new step");
    await until(async () => (await runs(wf.data.id)).length === 2, "the second run"); // the first run is still in its history
  });

  it("can move to a different kind of trigger", async () => {
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "kind-change" }, actions: [{ type: "post_message", channelId: side, text: "x" }] });
    const column = (await cards(channel))[0];
    const moved = await boss.patch(`/admin/workflows/${wf.data.id}`, { trigger: { type: "card_moved", channelId: channel, columnId: column.id } });
    expect(moved.status, JSON.stringify(moved.data)).toBe(204);
    await memberClient.post(`/channels/${channel}/messages`, { body: "kind-change" });
    await sleep(700);
    expect((await runs(wf.data.id)).length).toBe(0); // no longer waits for words
  });

  it("checks what it is changed to, exactly as when it is made — and a refused change changes nothing", async () => {
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "edit-check" }, actions: [{ type: "post_message", channelId: side, text: "kept" }] });
    const patch = (body: Record<string, unknown>) => boss.patch(`/admin/workflows/${wf.data.id}`, body);
    expect((await patch({ actions: [{ type: "post_message", channelId: "nope", text: "x" }] })).status).toBe(422);
    expect((await patch({ trigger: { type: "card_moved", channelId: channel, columnId: "nope" } })).status).toBe(422);
    expect((await patch({ actions: [] })).status).toBe(400);
    expect((await patch({ actions: Array.from({ length: 6 }, () => ({ type: "post_message", channelId: side, text: "x" })) })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect((await patch({ name: "  " })).status).toBe(400);
    const now = ((await boss.get("/admin/workflows")).data.items as { id: string; name: string; actions: { text: string }[]; trigger: { keyword: string } }[]).find((w) => w.id === wf.data.id)!;
    expect(now.actions[0].text).toBe("kept");
    expect(now.trigger.keyword).toBe("edit-check");
    expect((await memberClient.patch(`/admin/workflows/${wf.data.id}`, { name: "hijack" })).status).toBe(403); // only administrators
    expect((await boss.patch(`/admin/workflows/wf_does-not-exist`, { name: "x" })).status).toBe(404);
  });

  it("makes the person who saves new steps the one it runs as — checked against their channels, not the old maker's — and says so in the audit log", async () => {
    const admin = await createUser("admin");
    const adminClient = await admin.signIn();
    const room = (await adminClient.post("/channels", { name: unique("wfown"), kind: "public" })).data.id as string;
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "edit-owner" }, actions: [{ type: "post_message", channelId: side, text: "by the owner" }] });
    const before = (await db().query(`SELECT created_by FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].created_by as string;

    // the admin is not in `channel`/`side`, so cannot take over steps that reach them
    const refused = await adminClient.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "post_message", channelId: side, text: "no" }] });
    expect(refused.status).toBe(422);
    expect((await db().query(`SELECT created_by FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].created_by).toBe(before);

    // renaming or switching off does not change who it runs as
    expect((await adminClient.patch(`/admin/workflows/${wf.data.id}`, { name: "renamed by admin", enabled: false })).status).toBe(204);
    expect((await db().query(`SELECT created_by FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].created_by).toBe(before);

    // the admin is put in both channels directly, so the change below is judged against channels they really are in
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [channel, admin.id]);
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [room, admin.id]);
    const taken = await adminClient.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "post_message", channelId: room, text: "now by the admin" }] });
    expect(taken.status, JSON.stringify(taken.data)).toBe(204);
    expect((await db().query(`SELECT created_by FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].created_by).toBe(admin.id);
    const logged = await db().query(`SELECT severity FROM audit_log WHERE action = 'workflow.updated' AND target LIKE $1`, [`%now runs as the editor; before: ${before})%`]);
    expect(logged.rows).toEqual([{ severity: "warning" }]);
    await db().query(`DELETE FROM channels WHERE id = $1`, [room]);
  });

  it("welcomes someone who joins a channel — however they were added — once, and only while a workflow waits on it", async () => {
    const room = (await boss.post("/channels", { name: unique("wfjoin"), kind: "public" })).data.id as string;
    const quiet = (await boss.post("/channels", { name: unique("wfquiet"), kind: "public" })).data.id as string;
    const wf = await make({ trigger: { type: "member_joined", channelId: room }, actions: [{ type: "post_message", channelId: room, text: "Welcome {{user}} to #{{channel}}!" }] });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    const newcomer = await createUser("member", "Wf Newcomer");

    expect((await boss.post(`/channels/${room}/members`, { userIds: [newcomer.id] })).status).toBe(200);
    await until(async () => (await bodies(room)).some((b) => b.startsWith("Welcome Wf Newcomer")), "the welcome");
    await sleep(2500); // a duplicate would have come by now
    expect((await bodies(room)).filter((b) => b.startsWith("Welcome Wf Newcomer")).length).toBe(1);
    expect((await runs(wf.data.id))[0].status).toBe("ok");

    // a join in another channel, where nothing waits, is not even noted
    await boss.post(`/channels/${quiet}/members`, { userIds: [newcomer.id] });
    expect((await db().query(`SELECT 1 FROM workflow_joins WHERE channel_id = $1`, [quiet])).rowCount).toBe(0);
    // the same person joining again is not a join
    await boss.post(`/channels/${room}/members`, { userIds: [newcomer.id] });
    await sleep(1800);
    expect((await bodies(room)).filter((b) => b.startsWith("Welcome Wf Newcomer")).length).toBe(1);

    // switched off, it notes nothing
    await boss.patch(`/admin/workflows/${wf.data.id}`, { enabled: false });
    const later = await createUser("member", "Wf Latecomer");
    await boss.post(`/channels/${room}/members`, { userIds: [later.id] });
    await sleep(1800);
    expect((await bodies(room)).some((b) => b.includes("Wf Latecomer"))).toBe(false);
    await db().query(`DELETE FROM channels WHERE id = ANY($1)`, [[room, quiet]]);
  });

  it("also catches a brand-new account being put into #general, which no add-a-member call is involved in", async () => {
    const spaces = (await boss.get("/workspaces")).data as { id: string }[];
    const general = ((await boss.get(`/workspaces/${spaces[0].id}/channels`)).data as { id: string; name: string }[]).find((c) => c.name === "general")!;
    const wf = await make({ trigger: { type: "member_joined", channelId: general.id }, actions: [{ type: "post_message", channelId: side, text: "New here: {{user}} in #{{channel}}" }] });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    await createUser("member", "Wf Brand New");
    await until(async () => (await bodies(side)).includes("New here: Wf Brand New in #general"), "the welcome for the new account");
  });

  it("does not welcome a join that is over an hour old (the gateway was down), or someone who is no longer in the channel", async () => {
    const room = (await boss.post("/channels", { name: unique("wfstale"), kind: "public" })).data.id as string;
    const wf = await make({ trigger: { type: "member_joined", channelId: room }, actions: [{ type: "post_message", channelId: room, text: "Hello {{user}}" }] });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    const stale = await createUser("member", "Wf Stale Join");
    const gone = await createUser("member", "Wf Gone Join");
    const fresh = await createUser("member", "Wf Fresh Join");
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [room, stale.id]); // this noted a join...
    await db().query(`UPDATE workflow_joins SET joined_at = now() - interval '2 hours' WHERE channel_id = $1 AND user_id = $2`, [room, stale.id]); // ...two hours ago
    await db().query(`INSERT INTO workflow_joins (channel_id, user_id) VALUES ($1,$2)`, [room, gone.id]); // a note for someone who is not a member
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [room, fresh.id]); // and one that is current
    await until(async () => (await bodies(room)).includes("Hello Wf Fresh Join"), "the current welcome");
    await sleep(1500);
    const said = await bodies(room);
    expect(said.some((b) => b.includes("Wf Stale Join"))).toBe(false);
    expect(said.some((b) => b.includes("Wf Gone Join"))).toBe(false);
    expect((await db().query(`SELECT 1 FROM workflow_joins WHERE channel_id = $1`, [room])).rowCount).toBe(0); // all three were taken off the queue
    await db().query(`DELETE FROM channels WHERE id = $1`, [room]);
  });

  it("answers a reaction — to any emoji or one it names — with the message reacted to in the template", async () => {
    const wf = await make({
      trigger: { type: "reaction_added", channelId: channel, emoji: "🎉" },
      actions: [{ type: "post_message", channelId: side, text: "{{user}} cheered {{emoji}} for: {{text}}" }],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    const posted = (await memberClient.post(`/channels/${channel}/messages`, { body: "Shipped the release" })).data.id as string;
    await memberClient.post(`/messages/${posted}/reactions`, { emoji: "👍", name: "thumbsup" }); // another emoji: nothing
    await sleep(700);
    expect((await runs(wf.data.id)).length).toBe(0);
    expect((await memberClient.post(`/messages/${posted}/reactions`, { emoji: "🎉", name: "tada" })).status).toBe(204);
    await until(async () => (await bodies(side)).includes(`${member.name} cheered 🎉 for: Shipped the release`), "the answer");
    expect((await runs(wf.data.id))[0].status).toBe("ok");
  });

  it("only runs when its conditions hold: text, and who did it — all of them", async () => {
    const other = await createUser("member", "Wf Other Writer");
    const otherClient = await other.signIn();
    await boss.post(`/channels/${channel}/members`, { userIds: [other.id] });
    const wf = await make({
      trigger: { type: "message_keyword", channelId: channel, keyword: "release" },
      conditions: [{ type: "text_excludes", value: "draft" }, { type: "person_is_not", userId: other.id }],
      actions: [{ type: "post_message", channelId: side, text: "cond-ok: {{text}}" }],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    await memberClient.post(`/channels/${channel}/messages`, { body: "release draft is ready" }); // has "draft": no
    await otherClient.post(`/channels/${channel}/messages`, { body: "release is out" }); // the excluded person: no
    await sleep(900);
    expect((await runs(wf.data.id)).length).toBe(0);
    await memberClient.post(`/channels/${channel}/messages`, { body: "release is out" }); // both hold: yes
    await until(async () => (await bodies(side)).includes("cond-ok: release is out"), "the run");
    expect((await runs(wf.data.id)).length).toBe(1);

    // the conditions are listed, and changed in place
    const listed = ((await boss.get("/admin/workflows")).data.items as { id: string; conditions: unknown[] }[]).find((w) => w.id === wf.data.id)!;
    expect(listed.conditions).toHaveLength(2);
    expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { conditions: [] })).status).toBe(204);
    await otherClient.post(`/channels/${channel}/messages`, { body: "release again" });
    await until(async () => (await runs(wf.data.id)).length === 2, "a run once the conditions were removed");
  });

  it("checks the new triggers and conditions when saved", async () => {
    const trigger = { type: "message_keyword", channelId: channel, keyword: "deploy" };
    const actions = [{ type: "post_message", channelId: side, text: "x" }];
    const joinTrigger = { type: "member_joined", channelId: channel };
    expect((await make({ trigger, actions, conditions: [{ type: "person_is", userId: "u_nobody" }] })).status).toBe(422); // not in this workspace
    expect((await make({ trigger: joinTrigger, actions, conditions: [{ type: "text_contains", value: "x" }] })).status).toBe(422); // a join has no text
    expect((await make({ trigger, actions, conditions: Array.from({ length: 4 }, () => ({ type: "text_contains", value: "x" })) })).status).toBe(400);
    expect((await make({ trigger, actions, conditions: [{ type: "text_contains", value: "  " }] })).status).toBe(400);
    expect((await make({ trigger, actions, conditions: [{ type: "mood_is", value: "happy" }] })).status).toBe(400);
    expect((await make({ trigger: { type: "reaction_added", channelId: channel, emoji: ":not_an_emoji:" }, actions })).status).toBe(422); // a custom emoji that does not exist
    expect((await make({ trigger: { type: "reaction_added", channelId: channel, emoji: "x".repeat(41) }, actions })).status).toBe(400);
    expect((await make({ trigger: { type: "member_joined", channelId: "nope" }, actions })).status).toBe(422);
    expect((await make({ trigger: joinTrigger, actions })).status).toBe(201);
    expect((await make({ trigger: { type: "reaction_added", channelId: channel }, actions })).status).toBe(201); // any emoji
    // a change that would leave text conditions on a join is refused, and changes nothing
    const wf = await make({ trigger, actions, conditions: [{ type: "text_contains", value: "x" }] });
    expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { trigger: joinTrigger })).status).toBe(422);
    const now = ((await boss.get("/admin/workflows")).data.items as { id: string; trigger: { type: string } }[]).find((w) => w.id === wf.data.id)!;
    expect(now.trigger.type).toBe("message_keyword");
  });

  it("does the other steps when the trigger fires but the only-if does not hold (otherwise)", async () => {
    const wf = await make({
      trigger: { type: "message_keyword", channelId: channel, keyword: "invoice" },
      conditions: [{ type: "text_contains", value: "paid" }],
      actions: [{ type: "post_message", channelId: side, text: "PAID: {{text}}" }],
      elseActions: [{ type: "post_message", channelId: side, text: "UNPAID: {{text}}" }],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    await memberClient.post(`/channels/${channel}/messages`, { body: "invoice 7 is paid" });
    await memberClient.post(`/channels/${channel}/messages`, { body: "invoice 8 is late" });
    await memberClient.post(`/channels/${channel}/messages`, { body: "no match at all" }); // the trigger itself did not fire: nothing either way
    await until(async () => { const said = await bodies(side); return said.includes("PAID: invoice 7 is paid") && said.includes("UNPAID: invoice 8 is late"); }, "both branches");
    await sleep(500);
    const said = await bodies(side);
    expect(said.filter((b) => b.startsWith("PAID:") || b.startsWith("UNPAID:")).length).toBeGreaterThanOrEqual(2);
    expect(said.some((b) => b.includes("no match at all"))).toBe(false);
    const history = await runs(wf.data.id);
    expect(history).toHaveLength(2);
    expect(history.map((r) => r.detail).sort()).toEqual(["", "Did the “otherwise” steps."]);
    // saved, listed, changed
    const listed = ((await boss.get("/admin/workflows")).data.items as { id: string; elseActions: unknown[] }[]).find((w) => w.id === wf.data.id)!;
    expect(listed.elseActions).toHaveLength(1);
    expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { elseActions: [] })).status).toBe(204);
    await memberClient.post(`/channels/${channel}/messages`, { body: "invoice 9 is late" });
    await sleep(900);
    expect((await runs(wf.data.id)).length).toBe(2); // no otherwise steps: nothing to do, nothing recorded
  });

  it("tries otherwise-if branches in order, the first that holds winning, then the final otherwise", async () => {
    const post = (text: string) => ({ type: "post_message", channelId: side, text });
    const wf = await make({
      trigger: { type: "message_keyword", channelId: channel, keyword: "ticket" },
      conditions: [{ type: "text_contains", value: "urgent" }],
      actions: [post("URGENT: {{text}}")],
      branches: [
        { conditions: [{ type: "text_contains", value: "billing" }], actions: [post("BILLING: {{text}}")] },
        { conditions: [{ type: "text_contains", value: "bug" }, { type: "person_is_not", userId: member.id }], actions: [post("BUG-by-someone-else: {{text}}")] },
        { conditions: [{ type: "text_contains", value: "bug" }], actions: [post("BUG: {{text}}")] },
      ],
      elseActions: [post("OTHER: {{text}}")],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    const say = (body: string, client = memberClient) => client.post(`/channels/${channel}/messages`, { body });
    await say("ticket urgent billing"); // main wins although the billing branch would hold too
    await say("ticket billing and bug"); // the first branch wins over the later ones
    await say("ticket a bug"); // the member wrote it: branch 2 fails (person_is_not), branch 3 holds
    await say("ticket a bug", boss); // anyone else: branch 2
    await say("ticket nothing special"); // none: the final otherwise
    const expected = ["URGENT: ticket urgent billing", "BILLING: ticket billing and bug", "BUG: ticket a bug", "BUG-by-someone-else: ticket a bug", "OTHER: ticket nothing special"];
    await until(async () => { const said = await bodies(side); return expected.every((text) => said.includes(text)); }, "every branch");
    await sleep(400);
    expect((await runs(wf.data.id)).map((r) => r.detail).sort()).toEqual(["", "Did the “otherwise” steps.", "Did “otherwise if” branch 1.", "Did “otherwise if” branch 2.", "Did “otherwise if” branch 3."].sort());
    // listed, changed whole, and removed
    const listed = ((await boss.get("/admin/workflows")).data.items as { id: string; branches: { actions: unknown[] }[] }[]).find((w) => w.id === wf.data.id)!;
    expect(listed.branches).toHaveLength(3);
    expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { branches: [] })).status).toBe(204);
    await say("ticket billing now"); // no branches any more: straight to the otherwise
    await until(async () => (await bodies(side)).includes("OTHER: ticket billing now"), "the otherwise");
  });

  it("checks the branches when saved, and keeps their outside addresses hidden and signed", async () => {
    const post = (text: string) => ({ type: "post_message", channelId: side, text });
    const keyword = { type: "message_keyword", channelId: channel, keyword: "k" };
    const when = [{ type: "text_contains", value: "x" }];
    const branch = (over: Record<string, unknown> = {}) => ({ conditions: [{ type: "text_contains", value: "y" }], actions: [post("b")], ...over });
    expect((await make({ trigger: keyword, actions: [post("a")], branches: [branch()] })).status).toBe(422); // no main condition to fail
    expect((await make({ trigger: keyword, conditions: when, actions: [post("a")], branches: [branch({ conditions: [] })] })).status).toBe(422); // a branch needs a condition
    expect((await make({ trigger: keyword, conditions: when, actions: [post("a")], branches: [branch({ actions: [] })] })).status).toBe(422); // and a step
    expect((await make({ trigger: keyword, conditions: when, actions: [post("a")], branches: Array.from({ length: 6 }, () => branch()) })).status).toBe(400);
    expect((await make({ trigger: keyword, conditions: when, actions: [post("a")], branches: [branch({ conditions: Array.from({ length: 4 }, () => ({ type: "text_contains", value: "z" })) })] })).status).toBe(400);
    expect((await make({ trigger: keyword, conditions: when, actions: [post("a")], branches: [branch({ conditions: [{ type: "person_is", userId: "u_nobody" }] })] })).status).toBe(422); // the same rules as the main conditions
    expect((await make({ trigger: { type: "webhook" }, conditions: when, actions: [post("a")], branches: [branch({ conditions: [{ type: "person_is", userId: member.id }] })] })).status).toBe(422);
    expect((await make({ trigger: { type: "member_joined", channelId: channel }, conditions: [{ type: "person_is_not", userId: member.id }], actions: [post("a")], branches: [branch()] })).status).toBe(422); // a join has no text
    expect((await make({ trigger: { type: "schedule", every: "day", time: "09:00", timeZone: "UTC" }, actions: [post("a")], branches: [branch()] })).status).toBe(422);
    expect((await make({ trigger: keyword, conditions: when, actions: [post("a")], branches: [branch({ actions: [{ type: "post_message", channelId: "nope", text: "x" }] })] })).status).toBe(422); // a channel that is not there
    // a branch can send outside: the address is hidden, kept through a change, and the workflow is signed
    const outside = { type: "call_url", url: "http://127.0.0.1:9/branch-secret-path", text: "hello" };
    const wf = await make({ trigger: keyword, conditions: when, actions: [post("a")], branches: [branch({ actions: [outside] })] });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    expect(wf.data.signingSecret).toMatch(/^hlx_wfs_/);
    expect(JSON.stringify((await boss.get("/admin/workflows")).data)).not.toContain("branch-secret-path");
    const kept = await boss.patch(`/admin/workflows/${wf.data.id}`, { branches: [branch({ actions: [{ type: "call_url", url: "http://127.0.0.1:9/(hidden)", text: "changed" }] })] });
    expect(kept.status).toBe(204);
    expect((await db().query(`SELECT branches->0->'actions'->0->>'url' AS url FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].url).toBe("http://127.0.0.1:9/branch-secret-path");
    // moved to another branch, a hidden address cannot be matched
    const moved = await boss.patch(`/admin/workflows/${wf.data.id}`, { branches: [branch(), branch({ actions: [{ type: "call_url", url: "http://127.0.0.1:9/(hidden)", text: "x" }] })] });
    expect(moved.status).toBe(422);
    // and a workflow whose only outside step is in a branch still has a signing secret to renew
    expect((await boss.post(`/admin/workflows/${wf.data.id}/signing-secret`, {})).status).toBe(200);
  });

  it("checks otherwise steps, and a schedule or webhook, when saved", async () => {
    const actions = [{ type: "post_message", channelId: side, text: "x" }];
    const keyword = { type: "message_keyword", channelId: channel, keyword: "k" };
    expect((await make({ trigger: keyword, actions, elseActions: actions })).status).toBe(422); // otherwise with nothing to fail
    expect((await make({ trigger: keyword, actions, conditions: [{ type: "text_contains", value: "x" }], elseActions: [{ type: "post_message", channelId: "nope", text: "x" }] })).status).toBe(422);
    const daily = { type: "schedule", every: "day", time: "09:00", timeZone: "Europe/London" };
    expect((await make({ trigger: daily, actions })).status).toBe(201);
    expect((await make({ trigger: { ...daily, time: "9am" }, actions })).status).toBe(400);
    expect((await make({ trigger: { ...daily, timeZone: "Mars/Olympus" }, actions })).status).toBe(422);
    expect((await make({ trigger: { ...daily, weekday: 2 }, actions })).status).toBe(422); // a day only goes with weekly
    expect((await make({ trigger: { type: "schedule", every: "week", time: "09:00", timeZone: "UTC" }, actions })).status).toBe(422); // weekly needs one
    expect((await make({ trigger: daily, actions, conditions: [{ type: "text_contains", value: "x" }] })).status).toBe(422); // nothing to check
    expect((await make({ trigger: { type: "webhook" }, actions, conditions: [{ type: "person_is", userId: member.id }] })).status).toBe(422);
    expect((await make({ trigger: { type: "webhook" }, actions, conditions: [{ type: "text_contains", value: "x" }] })).status).toBe(201);
    // a step in a channel the maker is not in is refused for these too
    const theirs = (await memberClient.post("/channels", { name: unique("wfpriv"), kind: "private", memberIds: [] })).data.id as string;
    expect((await make({ trigger: daily, actions: [{ type: "post_message", channelId: theirs, text: "x" }] })).status).toBe(422);
    await db().query(`DELETE FROM channels WHERE id = $1`, [theirs]);
  });

  it("runs a schedule when its time comes, once, as the person who made it — and not when it is off, or long overdue", async () => {
    const wf = await make({
      trigger: { type: "schedule", every: "day", time: "09:00", timeZone: "UTC" },
      actions: [{ type: "post_message", channelId: side, text: "Standup {{date}}" }],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    // first it works out its next time, without running (so a new one does not run the 09:00 that has just gone)
    const next = await until(async () => (await db().query(`SELECT next_run_at FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].next_run_at, "its next time");
    expect(new Date(next).getTime()).toBeGreaterThan(Date.now());
    await sleep(1500);
    expect((await runs(wf.data.id)).length).toBe(0);

    await db().query(`UPDATE workflows SET next_run_at = now() - interval '2 minutes' WHERE id = $1`, [wf.data.id]);
    await until(async () => (await bodies(side)).some((b) => /^Standup \d{4}-\d\d-\d\d$/.test(b)), "the run");
    await sleep(2500); // and not again
    expect((await bodies(side)).filter((b) => b.startsWith("Standup ")).length).toBe(1);
    expect((await runs(wf.data.id)).map((r) => r.status)).toEqual(["ok"]);
    const after = (await db().query(`SELECT next_run_at FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].next_run_at;
    expect(new Date(after).getTime()).toBeGreaterThan(Date.now()); // moved on to tomorrow
    const author = (await boss.get(`/channels/${side}/messages`)).data.items.find((m: { body: string }) => m.body.startsWith("Standup "));
    expect(author.authorId).toBeTruthy();

    // switched off: due, but nothing runs
    await boss.patch(`/admin/workflows/${wf.data.id}`, { enabled: false });
    await db().query(`UPDATE workflows SET next_run_at = now() - interval '2 minutes' WHERE id = $1`, [wf.data.id]);
    await sleep(2500);
    expect((await bodies(side)).filter((b) => b.startsWith("Standup ")).length).toBe(1);
    // switched back on: it works out its time afresh instead of running the old one
    await boss.patch(`/admin/workflows/${wf.data.id}`, { enabled: true });
    expect((await db().query(`SELECT next_run_at FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].next_run_at).toBeNull();
    await until(async () => (await db().query(`SELECT next_run_at FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].next_run_at, "a fresh time");
    expect((await bodies(side)).filter((b) => b.startsWith("Standup ")).length).toBe(1);

    // more than an hour late (the gateway was down): skipped, recorded, and carried on
    await db().query(`UPDATE workflows SET next_run_at = now() - interval '3 hours' WHERE id = $1`, [wf.data.id]);
    await until(async () => (await runs(wf.data.id)).some((r) => r.status === "skipped"), "the skipped note");
    expect((await bodies(side)).filter((b) => b.startsWith("Standup ")).length).toBe(1);
  });

  it("runs every N minutes on the clock — only 5, 10, 15 or 30 — and not more often", async () => {
    const actions = [{ type: "post_message", channelId: side, text: "Tick {{date}}" }];
    const every = (interval?: number) => ({ type: "schedule", every: "minutes", ...(interval === undefined ? {} : { interval }), timeZone: "UTC" });
    for (const bad of [undefined, 1, 2, 7, 60, 0, -5]) expect([bad, (await make({ trigger: every(bad), actions })).status]).toEqual([bad, 422]);
    expect((await make({ trigger: { type: "schedule", every: "day", time: "09:00", timeZone: "UTC", interval: 5 }, actions })).status).toBe(422); // only with minutes
    const wf = await make({ trigger: every(15), actions });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    const next = new Date(await until(async () => (await db().query(`SELECT next_run_at FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].next_run_at, "its next time"));
    expect(next.getUTCMinutes() % 15).toBe(0); // :00, :15, :30 or :45
    expect(next.getUTCSeconds()).toBe(0);
    expect(next.getTime() - Date.now()).toBeGreaterThan(0);
    expect(next.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    // when it is due it runs once and moves on to the next quarter-hour
    await db().query(`UPDATE workflows SET next_run_at = now() - interval '1 minute' WHERE id = $1`, [wf.data.id]);
    await until(async () => (await runs(wf.data.id)).length === 1, "the run");
    await sleep(2500);
    expect((await runs(wf.data.id)).length).toBe(1);
    const after = new Date((await db().query(`SELECT next_run_at FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].next_run_at);
    expect(after.getUTCMinutes() % 15).toBe(0);
    expect(after.getTime()).toBeGreaterThan(Date.now());
  });

  it("starts from its own secret address: shown once, a bare call or some text, with the text in the template and in the only-if", async () => {
    const wf = await make({
      trigger: { type: "webhook" },
      conditions: [{ type: "text_excludes", value: "ignore" }],
      actions: [{ type: "post_message", channelId: side, text: "Hook says: {{text}}" }],
      elseActions: [{ type: "post_message", channelId: side, text: "Hook ignored" }],
    });
    expect(wf.status, JSON.stringify(wf.data)).toBe(201);
    const url = wf.data.webhookUrl as string;
    expect(url).toMatch(/\/api\/v1\/hooks\/workflow\/hlx_wfh_/);
    const path = new URL(url).pathname.replace("/api/v1", "");
    // only the hash is kept, and the list does not give the address back
    const row = (await db().query(`SELECT webhook_hash FROM workflows WHERE id = $1`, [wf.data.id])).rows[0];
    expect(row.webhook_hash).toHaveLength(64);
    expect(JSON.stringify((await boss.get("/admin/workflows")).data)).not.toContain(url.split("/").pop()!);

    const call = (body?: unknown, p = path) => api("POST", p, { body: body as never, ip: newIp() });
    expect((await call({ text: "deploy finished" })).status).toBe(202);
    await until(async () => (await bodies(side)).includes("Hook says: deploy finished"), "the text");
    expect((await call({ text: "please ignore this" })).status).toBe(202);
    await until(async () => (await bodies(side)).includes("Hook ignored"), "the otherwise branch");
    expect((await call({ text: "x".repeat(2001) })).status).toBe(400);
    expect((await call({ text: 5 })).status).toBe(400);
    expect((await call({ text: "ping" }, "/hooks/workflow/hlx_wfh_not_a_real_secret")).status).toBe(404);

    // a new address replaces the old one at once
    const renewed = await boss.post(`/admin/workflows/${wf.data.id}/webhook`, {});
    expect(renewed.status).toBe(200);
    expect((await call({ text: "old address" })).status).toBe(404);
    expect((await call({ text: "new address" }, new URL(renewed.data.webhookUrl).pathname.replace("/api/v1", ""))).status).toBe(202);
    await until(async () => (await bodies(side)).includes("Hook says: new address"), "the new address");

    // off: the same answer as a wrong address
    await boss.patch(`/admin/workflows/${wf.data.id}`, { enabled: false });
    expect((await call({ text: "while off" }, new URL(renewed.data.webhookUrl).pathname.replace("/api/v1", ""))).status).toBe(404);
    // no longer a webhook: the address is gone for good
    await boss.patch(`/admin/workflows/${wf.data.id}`, { enabled: true, trigger: { type: "schedule", every: "day", time: "09:00", timeZone: "UTC" }, conditions: [], elseActions: [] });
    expect((await db().query(`SELECT webhook_hash FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].webhook_hash).toBeNull();
    // becoming one again makes a new address, handed over once
    const again = await boss.patch(`/admin/workflows/${wf.data.id}`, { trigger: { type: "webhook" } });
    expect(again.status).toBe(200);
    expect(again.data.webhookUrl).toMatch(/hlx_wfh_/);
  });

  describe("a step that calls a web address outside", () => {
    // A stand-in for the outside service: records what it was sent, and answers with whatever status it is told to.
    let service: Server;
    let base = "";
    let status = 200;
    const answers: Record<string, string> = {}; // what the stand-in answers, by path
    let tokenCalls = 0;
    let lastLogin = { type: "", raw: "", authorization: "" };
    const received: { sent: IncomingMessage["headers"]; path: string; raw: string; body: { text?: string; content?: string; workflow?: string }; workflowHeader: string | undefined; agent: string | undefined; timestamp: string | undefined; signature: string | undefined }[] = [];
    beforeAll(async () => {
      service = createServer((request: IncomingMessage, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => {
          received.push({ sent: request.headers, path: request.url ?? "", raw: Buffer.concat(chunks).toString(), body: (() => { try { return JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { return {}; } })(), timestamp: request.headers["x-helix-timestamp"] as string | undefined, signature: request.headers["x-helix-signature"] as string | undefined, workflowHeader: request.headers["x-helix-workflow"] as string | undefined, agent: request.headers["user-agent"] });
          const path = request.url ?? "";
          const raw = Buffer.concat(chunks).toString();
          // A token address: answers a token only for the right secret (as JSON or as a form); an API that wants that token.
          if (path === "/token") {
            tokenCalls += 1;
            lastLogin = { type: String(request.headers["content-type"]), raw, authorization: String(request.headers.authorization ?? "") };
            const good = raw.includes("client-secret-xyz") || request.headers.authorization === `Basic ${Buffer.from("svc-user:basic-secret-pw").toString("base64")}`;
            response.writeHead(good ? 200 : 401);
            response.end(good ? (answers["/token"] ?? JSON.stringify({ access_token: "tok-abc-123", expires_in: 3600 })) : "denied");
            return;
          }
          if (path === "/api") {
            const ok = request.headers.authorization === "Bearer tok-abc-123" || request.headers["x-token"] === "tok-abc-123";
            response.writeHead(ok ? 200 : 401);
            response.end(ok ? JSON.stringify({ hello: "from the api" }) : "no token");
            return;
          }
          if (status === 302) response.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
          else response.writeHead(status);
          response.end(answers[path] ?? "ok");
        });
      });
      await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
      base = `http://127.0.0.1:${(service.address() as { port: number }).port}`;
    });
    afterAll(() => new Promise<void>((resolve) => service.close(() => resolve())));

    const hookPath = "/services/T000/B000/secret-token-value";
    const call = (text: string, url = `${base}${hookPath}`) => ({ type: "call_url", url, text });

    it("sends the filled-in text as JSON, is run by the workflow, and keeps the address hidden afterwards", async () => {
      status = 200;
      const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "outsideping" }, actions: [call("{{user}} said: {{text}}")] });
      expect(wf.status, JSON.stringify(wf.data)).toBe(201);
      const before = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "outsideping hello" });
      await until(async () => received.length > before, "the call");
      const got = received[received.length - 1];
      expect(got.path).toBe(hookPath);
      expect(got.body.text).toBe(`${member.name} said: outsideping hello`);
      expect(got.body.content).toBe(got.body.text);
      expect(got.workflowHeader).toBe(wf.data.id);
      expect(got.agent).toBe("Helix-Workflows/1.0");
      await until(async () => (await runs(wf.data.id)).length === 1, "the history");
      expect((await runs(wf.data.id))[0].status).toBe("ok");

      // the list says where it goes, never the whole address
      const listed = ((await boss.get("/admin/workflows")).data.items as { id: string; actions: { url: string }[] }[]).find((w) => w.id === wf.data.id)!;
      expect(listed.actions[0].url).toBe(`${base}/(hidden)`);
      expect(JSON.stringify((await boss.get("/admin/workflows")).data)).not.toContain("secret-token-value");
      // nor the log of changes
      const audit = await db().query(`SELECT target FROM audit_log WHERE action = 'workflow.created' ORDER BY created_at DESC LIMIT 1`);
      expect(audit.rows[0].target).toContain("sends to 127.0.0.1");
      expect(audit.rows[0].target).not.toContain("secret-token-value");
    });

    it("keeps the hidden address through a change that does not touch it — and refuses one that cannot be matched", async () => {
      status = 200;
      const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "keepaddr" }, actions: [call("one {{text}}")] });
      const hidden = `${base}/(hidden)`;
      // the form sends back what it was shown, with new text
      expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "call_url", url: hidden, text: "two {{text}}" }] })).status).toBe(204);
      const before = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "keepaddr now" });
      await until(async () => received.length > before, "the call");
      expect(received[received.length - 1].path).toBe(hookPath); // still the real address
      expect(received[received.length - 1].body.text).toBe("two keepaddr now");
      // a hidden address that matches nothing already saved (another host, or another place in the list) is not guessed at
      const wrongHost = await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "call_url", url: "https://other.example.com/(hidden)", text: "x" }] });
      expect([wrongHost.status, wrongHost.data.code]).toEqual([422, "invalid_workflow"]);
      const moved = await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "post_message", channelId: side, text: "x" }, { type: "call_url", url: hidden, text: "x" }] });
      expect(moved.status).toBe(422);
      expect((await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "k" }, actions: [call("x", hidden)] })).status).toBe(422); // new, so nothing to restore
    });

    it("records a failure without the address in it: an error answer, a redirect (never followed), nothing listening", async () => {
      const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "failping" }, actions: [call("{{text}}")] });
      status = 500;
      await memberClient.post(`/channels/${channel}/messages`, { body: "failping 1" });
      await until(async () => (await runs(wf.data.id)).length === 1, "the first failure");
      expect((await runs(wf.data.id))[0]).toMatchObject({ status: "failed", detail: "Step 1: the service answered 500." });
      status = 302;
      await memberClient.post(`/channels/${channel}/messages`, { body: "failping 2" });
      await until(async () => (await runs(wf.data.id)).length === 2, "the redirect");
      expect((await runs(wf.data.id))[0].detail).toBe("Step 1: the service answered 302.");
      // nothing listening: the reason, but not the address
      await db().query(`UPDATE workflows SET actions = jsonb_set(actions, '{0,url}', '"http://127.0.0.1:9/secret-token-value"') WHERE id = $1`, [wf.data.id]);
      await memberClient.post(`/channels/${channel}/messages`, { body: "failping 3" });
      await until(async () => (await runs(wf.data.id)).length === 3, "the refused connection");
      const detail = (await runs(wf.data.id))[0].detail;
      expect(detail).toMatch(/^Step 1: could not reach the service/);
      expect(detail).not.toContain("secret-token-value");
      expect(detail).not.toContain("127.0.0.1:9/");
      status = 200;
    });

    it("refuses, when saved, addresses that cannot be used", async () => {
      const keyword = { type: "message_keyword", channelId: channel, keyword: "k" };
      for (const url of ["ftp://example.com/x", "not a url", "http://user:pass@example.com/x", "https://no-such-host.invalid/x"]) {
        const made = await make({ trigger: keyword, actions: [call("x", url)] });
        expect([url, made.status]).toEqual([url, 422]);
      }
      expect((await make({ trigger: keyword, actions: [call("x", `${base}/x?token={{text}}`)] })).status).toBe(422); // no templates in the address
      expect((await make({ trigger: keyword, actions: [{ type: "call_url", url: `${base}/x`, text: "" }] })).status).toBe(400);
      // works as an otherwise step, too
      expect((await make({ trigger: keyword, conditions: [{ type: "text_contains", value: "x" }], actions: [call("yes")], elseActions: [call("no")] })).status).toBe(201);
    });

    it("lets later steps use what the service answered: {{reply}} and {{reply.field}}, latest answer, inert and short", async () => {
      status = 200;
      answers["/one"] = JSON.stringify({ title: "Buy milk", items: [{ name: "first" }, { name: "second" }], note: `hello @${member.name} {{user}}` });
      answers["/two"] = "plain words from two";
      const outside = (path: string, text: string) => ({ type: "call_url", url: `${base}${path}`, text });
      const post = (text: string) => ({ type: "post_message", channelId: side, text });
      const wf = await make({
        trigger: { type: "message_keyword", channelId: channel, keyword: "replyping" },
        actions: [outside("/one", "ask"), post("R1 {{reply.title}} / {{reply.items.1.name}} / {{reply.nothing}}|"), post("R2 {{reply.note}}"), outside("/two", "relay {{reply.title}}"), post("R3 {{reply}} {{reply.title}}|")],
      });
      expect(wf.status, JSON.stringify(wf.data)).toBe(201);
      const before = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "replyping {{reply}} now" });
      await until(async () => (await bodies(side)).some((text) => text.startsWith("R3")), "the steps after the answers");
      const said = await bodies(side);
      expect(said).toContain("R1 Buy milk / second / |"); // a field, a place in a list, and an empty one
      expect(said.find((text) => text.startsWith("R2"))!.replace(/\u200b/g, "")).toBe(`R2 hello @${member.name} {{user}}`); // placeholders in an answer are not filled
      expect(said.find((text) => text.startsWith("R2"))).not.toContain(`@${member.name}`); // and the @ cannot ping anyone
      expect(said).toContain("R3 plain words from two |"); // the latest answer (not the first), and a field of non-JSON is empty
      expect(received.slice(before).map((r) => r.body.text)).toEqual(["ask", "relay Buy milk"]); // an answer can go to another service
      expect((await runs(wf.data.id))[0].status).toBe("ok");
    });

    it("checks where {{reply}} may be used, and fails a step whose answer leaves it empty", async () => {
      const keyword = { type: "message_keyword", channelId: channel, keyword: "replycheck" };
      const post = (text: string) => ({ type: "post_message", channelId: side, text });
      const outside = (text = "x") => ({ type: "call_url", url: `${base}/three`, text });
      expect((await make({ trigger: keyword, actions: [post("{{reply}}")] })).status).toBe(422); // nothing answered yet
      expect((await make({ trigger: keyword, actions: [outside("{{reply}}")] })).status).toBe(422); // not its own answer
      expect((await make({ trigger: keyword, actions: [post("{{reply.a}}"), outside()] })).status).toBe(422); // before, not after
      expect((await make({ trigger: keyword, conditions: [{ type: "text_contains", value: "x" }], actions: [outside(), post("{{reply}}")], elseActions: [post("{{reply}}")] })).status).toBe(422); // each list on its own
      expect((await make({ trigger: keyword, conditions: [{ type: "text_contains", value: "x" }], actions: [post("a")], branches: [{ conditions: [{ type: "text_contains", value: "y" }], actions: [post("{{reply}}")] }] })).status).toBe(422);
      expect((await make({ trigger: keyword, actions: [outside(), { type: "create_card", channelId: channel, columnId: "x", title: "{{reply}}" }] })).status).not.toBe(201); // (the column is checked too; but the answer is fine in a card title)
      expect((await make({ trigger: keyword, actions: [outside(), post("ok {{reply}}")] })).status).toBe(201);

      // an answer that is not JSON gives nothing for a field; a message with only that comes out empty and fails with words
      status = 200;
      answers["/three"] = "not json at all";
      const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "replyempty" }, actions: [outside(), post("{{reply.title}}")] });
      await memberClient.post(`/channels/${channel}/messages`, { body: "replyempty now" });
      await until(async () => (await runs(wf.data.id)).length === 1, "the history");
      expect((await runs(wf.data.id))[0]).toMatchObject({ status: "failed", detail: expect.stringContaining("Step 2: the message came out empty.") });

      // a very large answer fails the step, without the address
      answers["/three"] = "x".repeat(70 * 1024);
      await memberClient.post(`/channels/${channel}/messages`, { body: "replyempty again" });
      await until(async () => (await runs(wf.data.id)).length === 2, "the second run");
      const failed = (await runs(wf.data.id))[0];
      expect(failed.status).toBe("failed");
      expect(failed.detail).toContain("Step 1");
      expect(failed.detail).not.toContain(base);
    });

    describe("logging in first", () => {
      const login = (over: Record<string, unknown> = {}) => ({ url: `${base}/token`, format: "form", fields: [{ name: "client_id", value: "my-client" }, { name: "client_secret", value: "client-secret-xyz" }], tokenField: "access_token", header: "Authorization", prefix: "Bearer ", ...over });
      const step = (over: Record<string, unknown> = {}, loginOver: Record<string, unknown> = {}) => ({ type: "call_url", url: `${base}/api`, text: "go {{text}}", login: login(loginOver), ...over });
      const post = (text: string) => ({ type: "post_message", channelId: side, text });

      it("gets a token first, sends it with the call, and keeps the credentials sealed and hidden", async () => {
        const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginfirst" }, actions: [step(), post("API says {{reply.hello}}|")] });
        expect(wf.status, JSON.stringify(wf.data)).toBe(201);
        const stored = JSON.stringify((await db().query(`SELECT actions FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].actions);
        expect(stored).not.toContain("client-secret-xyz");
        expect(stored).not.toContain("my-client");
        expect(stored).toContain("client_id"); // names are not secret
        const listed = JSON.stringify((await boss.get("/admin/workflows")).data);
        expect(listed).not.toContain("client-secret-xyz");
        const shown = ((await boss.get("/admin/workflows")).data.items as { id: string; actions: { login: { url: string; fields: { value: string }[] } }[] }[]).find((w) => w.id === wf.data.id)!.actions[0].login;
        expect(shown.fields.map((f) => f.value)).toEqual(["(hidden)", "(hidden)"]);
        expect(shown.url).toBe(`${base}/(hidden)`);
        expect(JSON.stringify((await db().query(`SELECT target FROM audit_log WHERE action = 'workflow.created' ORDER BY created_at DESC LIMIT 1`)).rows)).not.toContain("secret-xyz");

        const calls = tokenCalls;
        const before = received.length;
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginfirst now" });
        await until(async () => (await bodies(side)).includes("API says from the api|"), "the call that logged in first");
        expect(tokenCalls).toBe(calls + 1); // logged in once for the call
        expect(lastLogin.type).toContain("application/x-www-form-urlencoded");
        expect(new URLSearchParams(lastLogin.raw).get("client_secret")).toBe("client-secret-xyz");
        const api = received.slice(before).find((r) => r.path === "/api")!;
        expect(api.sent.authorization).toBe("Bearer tok-abc-123");
        expect(api.sent["x-helix-workflow"]).toBe(wf.data.id);
        const detail = (await runs(wf.data.id))[0];
        expect(detail.status).toBe("ok");
        expect(JSON.stringify(await runs(wf.data.id))).not.toContain("tok-abc-123"); // the login's answer is not in the history
        // {{reply}} is the call's answer, never the login's (which holds the token)
        expect((await bodies(side)).join("|")).not.toContain("tok-abc-123");
      });

      it("can send the fields as JSON and the token in another header, with no prefix", async () => {
        const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginjson" }, actions: [step({}, { format: "json", header: "X-Token", prefix: "" })] });
        expect(wf.status, JSON.stringify(wf.data)).toBe(201);
        const before = received.length;
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginjson now" });
        await until(async () => received.slice(before).some((r) => r.path === "/api"), "the call");
        expect(lastLogin.type).toContain("application/json");
        expect(JSON.parse(lastLogin.raw)).toEqual({ client_id: "my-client", client_secret: "client-secret-xyz" });
        const api = received.slice(before).find((r) => r.path === "/api")!;
        expect(api.sent["x-token"]).toBe("tok-abc-123");
        expect(api.sent.authorization).toBeUndefined();
      });

      it("can log in with Basic: the username and password go in the Authorization header, not the body, and the token is used as before", async () => {
        const basic = { format: "basic", fields: [{ name: "username", value: "svc-user" }, { name: "password", value: "basic-secret-pw" }] };
        const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginbasic" }, actions: [step({}, basic)] });
        expect(wf.status, JSON.stringify(wf.data)).toBe(201);
        const before = received.length;
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginbasic now" });
        await until(async () => received.slice(before).some((r) => r.path === "/api"), "the call");
        expect(lastLogin.authorization).toBe(`Basic ${Buffer.from("svc-user:basic-secret-pw").toString("base64")}`);
        expect(lastLogin.raw).toBe(""); // nothing in the body
        expect(received.slice(before).find((r) => r.path === "/api")!.sent.authorization).toBe("Bearer tok-abc-123");
        // the credentials are kept encrypted and never given back
        const shown = JSON.stringify(((await boss.get("/admin/workflows")).data.items as { id: string }[]).find((w) => w.id === wf.data.id));
        expect(shown).not.toContain("basic-secret-pw");
        expect(shown).not.toContain("svc-user");
        // a wrong password is a failed login, said in words, without the password
        const wrong = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginbasicbad" }, actions: [step({}, { format: "basic", fields: [{ name: "username", value: "svc-user" }, { name: "password", value: "WRONG-pw-value" }] })] });
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginbasicbad now" });
        await until(async () => (await runs(wrong.data.id)).length === 1, "the history");
        const run = (await runs(wrong.data.id))[0];
        expect(run.status).toBe("failed");
        expect(run.detail).toContain("logging in failed (the service answered 401)");
        expect(JSON.stringify(run)).not.toContain("WRONG-pw-value");
      });

      it("refuses a Basic login that does not have exactly a username and a password, or a username with a colon", async () => {
        const post = (over: Record<string, unknown>) => make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginbasicrule" }, actions: [step({}, { format: "basic", ...over })] });
        const odd = await post({ fields: [{ name: "client_id", value: "a" }, { name: "client_secret", value: "b" }] });
        expect(odd.status).toBe(422);
        expect(JSON.stringify(odd.data)).toContain("called username and password");
        expect((await post({ fields: [{ name: "username", value: "svc-user" }] })).status).toBe(422);
        const colon = await post({ fields: [{ name: "username", value: "svc:user" }, { name: "password", value: "pw" }] });
        expect(colon.status).toBe(422);
        expect(JSON.stringify(colon.data)).toContain("colon");
      });

      it("fails with words, and never shows the address, the credentials or the token", async () => {
        // a wrong secret: the service answers 401
        const wrong = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginbad" }, actions: [step({}, { fields: [{ name: "client_secret", value: "WRONG-secret-value" }] })] });
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginbad now" });
        await until(async () => (await runs(wrong.data.id)).length === 1, "the failed run");
        const failed = (await runs(wrong.data.id))[0];
        expect(failed.status).toBe("failed");
        expect(failed.detail).toContain("Step 1: logging in failed (the service answered 401).");
        for (const secret of [base, "WRONG-secret-value", "/token"]) expect(failed.detail).not.toContain(secret);
        // an answer without the token field, and one that is not JSON
        const none = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginnone" }, actions: [step({}, { tokenField: "data.token" })] });
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginnone now" });
        await until(async () => (await runs(none.data.id)).length === 1, "the run");
        expect((await runs(none.data.id))[0].detail).toContain("no “data.token”");
        answers["/token"] = "this is not json";
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginnone again" });
        await until(async () => (await runs(none.data.id)).length === 2, "the second run");
        expect((await runs(none.data.id))[0].detail).toContain("no “data.token”");
        // the call itself refused after a good login: the error does not carry the token
        delete answers["/token"];
        const refused = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginrefused" }, actions: [step({ url: `${base}/other` })] });
        status = 500;
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginrefused now" });
        await until(async () => (await runs(refused.data.id)).length === 1, "the run");
        status = 200;
        const detail = (await runs(refused.data.id))[0].detail;
        expect(detail).toContain("Step 1: the service answered 500.");
        expect(detail).not.toContain("tok-abc-123");
      });

      it("keeps credentials through a change on the same host, and never carries them to another one", async () => {
        const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginkeep" }, actions: [step()] });
        const hidden = (over: Record<string, unknown> = {}) => ({ type: "call_url", url: `${base}/(hidden)`, text: "kept {{text}}", login: { url: `${base}/(hidden)`, format: "form", fields: [{ name: "client_id", value: "(hidden)" }, { name: "client_secret", value: "(hidden)" }], tokenField: "access_token", header: "Authorization", prefix: "Bearer ", ...over } });
        // the hidden call address restores to /api, the hidden login address to /token (same place, same host)
        expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [hidden()] })).status).toBe(204);
        const row = (await db().query(`SELECT actions->0->'login'->>'url' AS login_url, actions->0->>'url' AS call_url FROM workflows WHERE id = $1`, [wf.data.id])).rows[0];
        expect(row.login_url).toBe(`${base}/token`);
        expect(row.call_url).toBe(`${base}/api`);
        let before = received.length;
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginkeep one" });
        await until(async () => received.slice(before).some((r) => r.path === "/api" && r.body.text === "kept loginkeep one"), "the call after a change");
        expect(received.slice(before).find((r) => r.path === "/api")!.sent.authorization).toBe("Bearer tok-abc-123");
        // one field replaced, the other kept
        expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [hidden({ fields: [{ name: "client_id", value: "other-client" }, { name: "client_secret", value: "(hidden)" }] })] })).status).toBe(204);
        before = received.length;
        await memberClient.post(`/channels/${channel}/messages`, { body: "loginkeep two" });
        await until(async () => received.slice(before).some((r) => r.path === "/api"), "the call after a replaced field");
        expect(new URLSearchParams(lastLogin.raw).get("client_id")).toBe("other-client");
        expect(new URLSearchParams(lastLogin.raw).get("client_secret")).toBe("client-secret-xyz");
        // a login address on another host cannot take the saved secret along; nor can a different name or place
        const other = `http://localhost:${new URL(base).port}/token`;
        expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [hidden({ url: other })] })).status).toBe(422);
        expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [hidden({ fields: [{ name: "renamed", value: "(hidden)" }] })] })).status).toBe(422);
        expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [post("x"), hidden()] })).status).toBe(422);
        // taking the login away takes the secrets away
        expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "call_url", url: `${base}/(hidden)`, text: "plain" }] })).status).toBe(204);
        expect(JSON.stringify((await db().query(`SELECT actions FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].actions)).not.toContain("login");
      });

      it("is checked when saved", async () => {
        const keyword = { type: "message_keyword", channelId: channel, keyword: "logincheck" };
        const save = (loginOver: Record<string, unknown>, over: Record<string, unknown> = {}) => make({ trigger: keyword, actions: [step(over, loginOver)] });
        expect((await save({})).status).toBe(201);
        expect((await save({ url: "ftp://example.com/token" })).status).toBe(422); // the same safe-address rules as the call itself
        expect((await save({ url: "not a web address" })).status).toBe(422);
        expect((await save({ url: `${base}/(hidden)` })).status).toBe(422); // nothing to restore on a new step
        expect((await save({ fields: [{ name: "bad name", value: "v" }] })).status).toBe(422);
        expect((await save({ fields: [{ name: "a", value: "1" }, { name: "a", value: "2" }] })).status).toBe(422);
        expect((await save({ fields: [{ name: "a", value: "(hidden)" }] })).status).toBe(422);
        expect((await save({ fields: [] })).status).toBe(400);
        expect((await save({ fields: Array.from({ length: 6 }, (_, i) => ({ name: `f${i}`, value: "v" })) })).status).toBe(400);
        expect((await save({ fields: [{ name: "a", value: "line\r\nbreak" }] })).status).toBe(400);
        expect((await save({ tokenField: "not a path" })).status).toBe(422);
        expect((await save({ tokenField: "a..b" })).status).toBe(422);
        expect((await save({ format: "xml" })).status).toBe(400);
        for (const header of ["Host", "Content-Type", "X-Helix-Signature", "Cookie", "bad header"]) expect((await save({ header })).status, header).toBe(422);
        expect((await save({ prefix: "x".repeat(21) })).status).toBe(400);
        expect((await save({ header: "Authorization" }, { headers: [{ name: "authorization", value: "v" }] })).status).toBe(422); // the step already sends it
        expect((await save({ header: "X-Token" }, { headers: [{ name: "Authorization", value: "v" }] })).status).toBe(201); // another one is fine
      });
    });

    it("sends login headers, keeps their values encrypted and hidden, and never carries them to another host", async () => {
      status = 200;
      const login = (value = "Bearer super-secret-token-1") => ({ type: "call_url", url: `${base}${hookPath}`, text: "login {{text}}", headers: [{ name: "Authorization", value }, { name: "X-Api-Key", value: "key-abc-123" }] });
      const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "loginping" }, actions: [login()] });
      expect(wf.status, JSON.stringify(wf.data)).toBe(201);
      // sealed in the database, hidden in the list and the log of changes
      const stored = JSON.stringify((await db().query(`SELECT actions FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].actions);
      expect(stored).not.toContain("super-secret-token-1");
      expect(stored).not.toContain("key-abc-123");
      expect(stored).toContain("Authorization"); // the names are not secret
      const listed = JSON.stringify((await boss.get("/admin/workflows")).data);
      expect(listed).not.toContain("super-secret-token-1");
      const shownHeaders = ((await boss.get("/admin/workflows")).data.items as { id: string; actions: { headers?: { name: string; value: string }[] }[] }[]).find((w) => w.id === wf.data.id)!.actions[0].headers;
      expect(shownHeaders).toEqual([{ name: "Authorization", value: "(hidden)" }, { name: "X-Api-Key", value: "(hidden)" }]); // not even the sealed form
      expect(JSON.stringify((await db().query(`SELECT target FROM audit_log WHERE action = 'workflow.created' ORDER BY created_at DESC LIMIT 1`)).rows)).not.toContain("super-secret");
      // the service gets them, next to our own headers
      const before = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "loginping one" });
      await until(async () => received.length > before, "the logged-in call");
      let got = received[received.length - 1];
      expect(got.sent.authorization).toBe("Bearer super-secret-token-1");
      expect(got.sent["x-api-key"]).toBe("key-abc-123");
      expect(got.sent["x-helix-workflow"]).toBe(wf.data.id);
      // a change that leaves the values hidden keeps them
      const hidden = { type: "call_url", url: `${base}/(hidden)`, text: "login again {{text}}", headers: [{ name: "Authorization", value: "(hidden)" }, { name: "X-Api-Key", value: "(hidden)" }] };
      expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [hidden] })).status).toBe(204);
      let next = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "loginping two" });
      await until(async () => received.length > next, "the call after a change");
      got = received[received.length - 1];
      expect(got.sent.authorization).toBe("Bearer super-secret-token-1");
      expect(got.body.text).toBe("login again loginping two");
      // one value replaced, the other kept
      expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ ...hidden, headers: [{ name: "Authorization", value: "Bearer second-token" }, { name: "X-Api-Key", value: "(hidden)" }] }] })).status).toBe(204);
      next = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "loginping three" });
      await until(async () => received.length > next, "the call with a replaced value");
      got = received[received.length - 1];
      expect([got.sent.authorization, got.sent["x-api-key"]]).toEqual(["Bearer second-token", "key-abc-123"]);
      // a secret is never carried to another host: the same hidden value with a different address is refused
      const elsewhere = await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ ...hidden, url: `http://localhost:${new URL(base).port}/new-place` }] });
      expect(elsewhere.status).toBe(422);
      expect(elsewhere.data.error?.message ?? JSON.stringify(elsewhere.data)).toMatch(/type the value/);
      // nor to a different name or place
      expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ ...hidden, headers: [{ name: "X-Other", value: "(hidden)" }] }] })).status).toBe(422);
      expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "post_message", channelId: side, text: "x" }, hidden] })).status).toBe(422);
      // dropping the headers drops the secrets
      expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ ...hidden, headers: undefined }] })).status).toBe(204);
      next = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "loginping four" });
      await until(async () => received.length > next, "the call without a login");
      expect(received[received.length - 1].sent.authorization).toBeUndefined();
    });

    it("checks login headers when saved", async () => {
      const keyword = { type: "message_keyword", channelId: channel, keyword: "headcheck" };
      const withHeaders = (headers: unknown) => make({ trigger: keyword, actions: [{ type: "call_url", url: `${base}${hookPath}`, text: "x", headers }] });
      expect((await withHeaders([{ name: "Authorization", value: "Bearer ok" }])).status).toBe(201);
      for (const name of ["Host", "content-type", "Content-Length", "X-Helix-Signature", "X-Helix-Workflow", "Cookie", "Proxy-Authorization", "User-Agent", "X-Forwarded-For"]) {
        expect((await withHeaders([{ name, value: "v" }])).status, name).toBe(422); // set by the system
      }
      expect((await withHeaders([{ name: "bad name", value: "v" }])).status).toBe(422);
      expect((await withHeaders([{ name: "Authorization", value: "a" }, { name: "authorization", value: "b" }])).status).toBe(422); // twice, whatever the case
      expect((await withHeaders([{ name: "A", value: "(hidden)" }])).status).toBe(422); // nothing to restore on a new step
      expect((await withHeaders([{ name: "A", value: "line\r\nInjected: yes" }])).status).toBe(400); // no line breaks
      expect((await withHeaders([{ name: "A", value: "" }])).status).toBe(400);
      expect((await withHeaders(Array.from({ length: 4 }, (_, i) => ({ name: `H${i}`, value: "v" })))).status).toBe(400);
    });

    it("signs what it sends with a secret shown once, kept encrypted, and replaceable", async () => {
      status = 200;
      const verifies = (got: (typeof received)[number], secret: string) =>
        got.signature === `v0=${createHmac("sha256", secret).update(`v0:${got.timestamp}:${got.raw}`).digest("hex")}`;
      const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "signme" }, actions: [call("signed {{text}}")] });
      const secret = wf.data.signingSecret as string;
      expect(secret).toMatch(/^hlx_wfs_/);
      // kept encrypted (it has to be known to sign with), never in the list or the log of changes
      const stored = (await db().query(`SELECT signing_secret_enc FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].signing_secret_enc as string;
      expect(stored).toMatch(/^v2\./);
      expect(stored).not.toContain(secret);
      expect(JSON.stringify((await boss.get("/admin/workflows")).data)).not.toContain(secret);
      const listed = ((await boss.get("/admin/workflows")).data.items as { id: string; signed: boolean }[]).find((w) => w.id === wf.data.id)!;
      expect(listed.signed).toBe(true);
      const audit = await db().query(`SELECT target FROM audit_log WHERE action = 'workflow.created' ORDER BY created_at DESC LIMIT 1`);
      expect(audit.rows[0].target).not.toContain(secret);

      const before = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "signme once" });
      await until(async () => received.length > before, "the signed call");
      const got = received[received.length - 1];
      expect(Math.abs(Date.now() / 1000 - Number(got.timestamp))).toBeLessThan(60); // the time is part of what is signed
      expect(verifies(got, secret)).toBe(true);
      expect(verifies(got, "hlx_wfs_some-other-secret")).toBe(false);
      expect(verifies({ ...got, raw: got.raw.replace("signed", "forged") }, secret)).toBe(false); // a changed body does not verify

      // a change that keeps the outside step does not make (or show) another secret
      const same = await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "call_url", url: `${base}/(hidden)`, text: "again {{text}}" }] });
      expect(same.status).toBe(204);
      // a new secret replaces the old at once, and is shown once
      const renewed = await boss.post(`/admin/workflows/${wf.data.id}/signing-secret`, {});
      expect(renewed.status).toBe(200);
      const fresh = renewed.data.signingSecret as string;
      expect(fresh).not.toBe(secret);
      const next = received.length;
      await memberClient.post(`/channels/${channel}/messages`, { body: "signme twice" });
      await until(async () => received.length > next, "the call after renewing");
      expect(verifies(received[received.length - 1], fresh)).toBe(true);
      expect(verifies(received[received.length - 1], secret)).toBe(false);

      // an older workflow with no secret is not given one by a mere switch on or off (nobody would ever see it)
      await db().query(`UPDATE workflows SET signing_secret_enc = NULL WHERE id = $1`, [wf.data.id]);
      expect((await boss.patch(`/admin/workflows/${wf.data.id}`, { enabled: true })).status).toBe(204);
      expect((await db().query(`SELECT signing_secret_enc FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].signing_secret_enc).toBeNull();
      await boss.post(`/admin/workflows/${wf.data.id}/signing-secret`, {}); // (made again, to carry on)

      // no outside step any more: nothing to sign, and the secret is gone
      await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [{ type: "post_message", channelId: side, text: "x" }] });
      expect((await db().query(`SELECT signing_secret_enc FROM workflows WHERE id = $1`, [wf.data.id])).rows[0].signing_secret_enc).toBeNull();
      expect((await boss.post(`/admin/workflows/${wf.data.id}/signing-secret`, {})).status).toBe(404);
      // and a step added later gets one, once
      const added = await boss.patch(`/admin/workflows/${wf.data.id}`, { actions: [call("back again")] });
      expect(added.status).toBe(200);
      expect(added.data.signingSecret).toMatch(/^hlx_wfs_/);
    });

    it("cannot be used to make a workflow start a workflow", async () => {
      const hook = await make({ trigger: { type: "webhook" }, actions: [{ type: "post_message", channelId: side, text: "started" }] });
      const path = new URL(hook.data.webhookUrl as string).pathname.replace("/api/v1", "");
      expect((await api("POST", path, { body: { text: "x" }, ip: newIp(), headers: { "x-helix-workflow": "wf_other" } })).status).toBe(403);
      expect((await api("POST", path, { body: { text: "x" }, ip: newIp() })).status).toBe(202);
    });
  });

  it("can be deleted, taking its history with it", async () => {
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "bye" }, actions: [{ type: "post_message", channelId: side, text: "bye" }] });
    expect((await boss.delete(`/admin/workflows/${wf.data.id}`)).status).toBe(204);
    expect((await boss.delete(`/admin/workflows/${wf.data.id}`)).status).toBe(404);
    expect((await boss.get(`/admin/workflows/${wf.data.id}`)).status).toBe(404);
  });
});
