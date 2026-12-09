import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearPasswordLimits, createUser, db, owner, unique, type Client, type TestUser } from "./helpers";

/** Workflows: a trigger in a channel, and actions done as the person who made it. */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(check: () => Promise<T | false | undefined>, what: string, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await check();
    if (found) return found;
    await sleep(60);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("workflows", () => {
  let boss: Client;
  let member: TestUser;
  let memberClient: Client;
  let channel = "";
  let side = "";
  const made: string[] = [];

  const bodies = async (channelId: string) => ((await boss.get(`/channels/${channelId}/messages`)).data.items as { body: string }[]).map((m) => m.body);
  const cards = async (channelId: string) => ((await boss.get(`/channels/${channelId}/board`)).data.columns as { id: string; name: string; cards: { title: string; description: string }[] }[]);
  const make = async (body: Record<string, unknown>, client: Client = boss) => {
    const reply = await client.post("/admin/workflows", { name: unique("wf"), ...body });
    if (reply.status === 201) made.push(reply.data.id);
    return reply;
  };
  const runs = async (id: string) => (await boss.get(`/admin/workflows/${id}`)).data.runs as { status: string; detail: string }[];

  beforeAll(async () => {
    await clearPasswordLimits();
    boss = await owner();
    member = await createUser("member");
    memberClient = await member.signIn();
    channel = (await boss.post("/channels", { name: unique("wf"), kind: "public" })).data.id;
    side = (await boss.post("/channels", { name: unique("wfside"), kind: "public" })).data.id;
    await boss.post(`/channels/${channel}/members`, { userIds: [member.id] });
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

  it("can be deleted, taking its history with it", async () => {
    const wf = await make({ trigger: { type: "message_keyword", channelId: channel, keyword: "bye" }, actions: [{ type: "post_message", channelId: side, text: "bye" }] });
    expect((await boss.delete(`/admin/workflows/${wf.data.id}`)).status).toBe(204);
    expect((await boss.delete(`/admin/workflows/${wf.data.id}`)).status).toBe(404);
    expect((await boss.get(`/admin/workflows/${wf.data.id}`)).status).toBe(404);
  });
});
