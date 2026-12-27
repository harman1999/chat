import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, newIp, owner, request, unique, type Client } from "./helpers";

/**
 * Webhooks and group chat, driven by hand the way a person or another system would: a real post to an incoming webhook's address, a
 * real delivery of an outgoing webhook to a receiver (verified by its signature), and a private channel shared by several people.
 */

interface Seen { headers: IncomingMessage["headers"]; body: string }

describe("webhooks, triggered for real", () => {
  let boss: Client;
  let receiver: Server;
  let receiverUrl = "";
  let answerWith = 200;
  const received: Seen[] = [];
  const hooks: string[] = [];

  const waitFor = async (test: () => boolean, ms = 10_000) => {
    const until = Date.now() + ms;
    while (!test() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
    return test();
  };

  beforeAll(async () => {
    boss = await owner();
    receiver = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => { received.push({ headers: req.headers, body }); res.writeHead(answerWith); res.end("ok"); });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    receiverUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}/hook`;
  });
  afterAll(async () => {
    receiver.close();
    if (hooks.length) await db().query(`DELETE FROM outgoing_webhooks WHERE id = ANY($1::text[])`, [hooks]);
  });

  it("an incoming webhook posts into its channel when its address is called, and stops when switched off", async () => {
    const member = await (await createUser("member")).signIn();
    const channel = (await boss.post("/channels", { name: unique("hookin"), kind: "public" })).data.id as string;
    await boss.post(`/channels/${channel}/members`, { userIds: [member.userId] });
    const bot = await boss.post("/admin/integrations/bots", { displayName: "Alert bot", username: unique("alertbot") });
    const made = await boss.post("/admin/integrations/incoming-webhooks", { name: "alerts", channelId: channel, botUserId: bot.data.bot.id });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const path = new URL(made.data.url ?? made.data.webhookUrl ?? made.data.postUrl).pathname;

    // the manual trigger: a plain POST from outside, no login, like curl from a monitoring script
    const called = await request("POST", path, { body: { text: "Disk is 91% full on db-1" }, origin: null, ip: newIp() });
    expect(called.status, JSON.stringify(called.data)).toBe(201);

    // a member of the channel sees it, written by the bot
    const list = (await member.get(`/channels/${channel}/messages`)).data;
    const messages = (list.items ?? list.messages ?? list) as { body: string; authorId: string }[];
    expect(messages.some((m) => m.body === "Disk is 91% full on db-1" && m.authorId === bot.data.bot.id)).toBe(true);

    // wrong address, no text, and switched off: refused, and nothing is posted
    expect((await request("POST", `${path.slice(0, -4)}aaaa`, { body: { text: "x" }, origin: null, ip: newIp() })).status).toBe(404);
    expect((await request("POST", path, { body: {}, origin: null, ip: newIp() })).status).toBe(400);
    expect((await boss.put(`/admin/integrations/incoming-webhooks/${made.data.id}/enabled`, { isEnabled: false })).status).toBeLessThan(300);
    expect((await request("POST", path, { body: { text: "after off" }, origin: null, ip: newIp() })).status).toBe(404);
  });

  it("an outgoing webhook delivers a signed message to its receiver when a trigger word is said, and only then", async () => {
    received.length = 0;
    answerWith = 200;
    const word = unique("deploy").toLowerCase();
    const made = await boss.post("/admin/integrations/outgoing-webhooks", { name: unique("out"), targetUrl: receiverUrl, triggerWords: [word] });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    hooks.push(made.data.id);
    const channel = (await boss.post("/channels", { name: unique("hookout"), kind: "public" })).data.id as string;
    const priv = (await boss.post("/channels", { name: unique("hookprv"), kind: "private" })).data.id as string;

    expect((await boss.post(`/channels/${channel}/messages`, { body: "nothing to see here" })).status).toBe(201);
    expect((await boss.post(`/channels/${priv}/messages`, { body: `${word} in private` })).status).toBe(201);
    expect((await boss.post(`/channels/${channel}/messages`, { body: `${word} now please` })).status).toBe(201);

    expect(await waitFor(() => received.length >= 1), "no delivery arrived").toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(received).toHaveLength(1); // not the quiet message, not the private channel

    const [seen] = received;
    const payload = JSON.parse(seen.body);
    expect(payload).toMatchObject({ type: "message", channelId: channel, text: `${word} now please` });
    // the signature proves it came from here and was not changed on the way
    const timestamp = String(seen.headers["x-helix-timestamp"]);
    const expected = `v0=${createHmac("sha256", made.data.signingSecret).update(`v0:${timestamp}:${seen.body}`).digest("hex")}`;
    expect(seen.headers["x-helix-signature"]).toBe(expected);
    expect(Math.abs(Date.now() / 1000 - Number(timestamp))).toBeLessThan(120);

    const row = (await db().query(`SELECT last_status, failure_count FROM outgoing_webhooks WHERE id = $1`, [made.data.id])).rows[0];
    expect(row).toMatchObject({ last_status: 200, failure_count: 0 });
  });

  it("a receiver that is down is recorded against the webhook, and the message is still sent", async () => {
    received.length = 0;
    answerWith = 500;
    const word = unique("broken").toLowerCase();
    const made = await boss.post("/admin/integrations/outgoing-webhooks", { name: unique("down"), targetUrl: receiverUrl, triggerWords: [word] });
    hooks.push(made.data.id);
    const channel = (await boss.post("/channels", { name: unique("hookdown"), kind: "public" })).data.id as string;
    const sent = await boss.post(`/channels/${channel}/messages`, { body: `${word} please` });
    expect(sent.status).toBe(201);
    expect(await waitFor(() => received.length >= 1)).toBe(true);
    let row = { last_status: null as number | null, failure_count: 0 };
    await waitFor(() => false, 1500);
    row = (await db().query(`SELECT last_status, failure_count FROM outgoing_webhooks WHERE id = $1`, [made.data.id])).rows[0];
    expect(row.last_status).toBe(500);
    expect(row.failure_count).toBe(1);
    answerWith = 200;
  });
});

describe("a group chat: a private channel shared by several people", () => {
  it("is read and written by its members only, follows people added and removed, and carries replies, mentions and reactions", async () => {
    const boss = await owner();
    const [ann, ben, cat, outsider] = await Promise.all([1, 2, 3, 4].map(() => createUser("member")));
    const [a, b, c, o] = await Promise.all([ann, ben, cat, outsider].map((person) => person.signIn()));
    const annName = (await db().query(`SELECT username FROM users WHERE id = $1`, [ann.id])).rows[0].username as string;
    const channel = (await a.post("/channels", { name: unique("group"), kind: "private", memberIds: [ben.id, cat.id] })).data.id as string;

    const bodies = async (client: Client) => {
      const r = await client.get(`/channels/${channel}/messages`);
      if (r.status !== 200) return r.status;
      const items = (r.data.items ?? r.data.messages ?? r.data) as { body: string }[];
      return items.map((m) => m.body);
    };

    // three people talk
    const first = await a.post(`/channels/${channel}/messages`, { body: "hello group" });
    expect(first.status).toBe(201);
    expect((await b.post(`/channels/${channel}/messages`, { body: `welcome @${annName}` })).status).toBe(201);
    expect((await c.post(`/channels/${channel}/messages`, { body: "hi all", threadRootId: first.data.id })).status).toBe(201);
    for (const client of [a, b, c]) expect(await bodies(client)).toEqual(expect.arrayContaining(["hello group", `welcome @${annName}`]));

    // the outsider sees and does nothing in it
    expect(await bodies(o)).toBe(403);
    expect((await o.post(`/channels/${channel}/messages`, { body: "let me in" })).status).toBe(403);
    expect((await o.get(`/channels/${channel}`)).status).toBeLessThan(500);
    expect(((await o.get("/bootstrap")).data.channels as { id: string }[]).some((ch) => ch.id === channel)).toBe(false);

    // a reply is in the thread, an @mention reached the person, a reaction counts
    const thread = (await b.get(`/messages/${first.data.id}/replies`)).data;
    expect(JSON.stringify(thread)).toContain("hi all");
    const bell = (await a.get("/notifications")).data;
    expect(JSON.stringify(bell)).toContain(channel);
    expect((await b.post(`/messages/${first.data.id}/reactions`, { emoji: "👍" })).status).toBe(204);

    // someone added later joins in; someone removed is out at once
    expect((await a.post(`/channels/${channel}/members`, { userIds: [outsider.id] })).status).toBeLessThan(300);
    expect(await bodies(o)).toEqual(expect.arrayContaining(["hello group"]));
    expect((await a.delete(`/channels/${channel}/members/${cat.id}`)).status).toBeLessThan(300);
    expect(await bodies(c)).toBe(403);
    expect((await c.post(`/channels/${channel}/messages`, { body: "still here?" })).status).toBe(403);

    // and the owner of the workspace has no secret way in either
    expect(await bodies(boss)).toBe(403);
    // clean up
    await db().query(`DELETE FROM channels WHERE id = $1`, [channel]);
  });
});
