import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { cache, createUser, db, owner, unique, type Client, type TestUser } from "./helpers";

/** Call signalling through the gateway: who may join, who may signal whom, and what is dropped. */

const WS = `ws://localhost:${process.env.WS_PORT ?? 3399}`;
const ORIGIN = process.env.PUBLIC_URL ?? "https://localhost:3300";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Frame { event: string; payload: any }
interface Conn { socket: WebSocket; frames: Frame[]; send: (event: string, payload: unknown) => void; heard: (event: string) => Frame[]; close: () => void }
const open: Conn[] = [];

async function connect(client: Client): Promise<Conn> {
  const socket = new WebSocket(WS, { headers: { cookie: client.cookie }, origin: ORIGIN });
  const frames: Frame[] = [];
  socket.on("message", (raw) => { try { frames.push(JSON.parse(raw.toString())); } catch { /* not ours */ } });
  socket.on("error", () => undefined);
  const conn: Conn = {
    socket, frames,
    send: (event, payload) => socket.send(JSON.stringify({ event, payload })),
    heard: (event) => frames.filter((frame) => frame.event === event),
    close: () => socket.close(),
  };
  open.push(conn);
  // The gateway announces someone online once it has set their connection up; before that it ignores frames.
  const end = Date.now() + 6_000;
  while (!frames.some((frame) => frame.event === "user.online" && frame.payload.userId === client.userId) && Date.now() < end) await sleep(40);
  return conn;
}
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 6_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("call signalling", () => {
  let boss: Client;
  let alice: TestUser, bob: TestUser, carol: TestUser;
  let aliceIn: Client, bobIn: Client, carolIn: Client;
  let channel = "";
  const channels: string[] = [];
  const fresh = async () => {
    const id = (await boss.post("/channels", { name: unique("call"), kind: "private" })).data.id as string;
    channels.push(id);
    await boss.post(`/channels/${id}/members`, { userIds: [alice.id, bob.id] });
    return id;
  };

  beforeAll(async () => {
    boss = await owner();
    [alice, bob, carol] = [await createUser("member"), await createUser("member"), await createUser("member")];
    [aliceIn, bobIn, carolIn] = [await alice.signIn(), await bob.signIn(), await carol.signIn()];
    channel = await fresh();
  });
  afterAll(async () => {
    for (const conn of open) conn.close();
    await sleep(200);
    if (channels.length) await db().query(`DELETE FROM channels WHERE id = ANY($1)`, [channels]);
    for (const id of channels) await cache().del(`helix:call:${id}`);
  });

  it("lets members join, tells the channel who is in, and shows it to members only", async () => {
    const [a, b, c] = [await connect(aliceIn), await connect(bobIn), await connect(carolIn)];
    c.send("call.join", { channelId: channel }); // not a member
    await until(() => c.heard("call.error").length === 1, "the refusal");
    expect(c.heard("call.error")[0].payload).toEqual({ channelId: channel, code: "not_member" });

    a.send("call.join", { channelId: channel });
    await until(() => b.heard("call.state").length >= 1, "bob to hear");
    expect(b.heard("call.state").at(-1)?.payload).toEqual({ channelId: channel, participants: [alice.id] });
    b.send("call.join", { channelId: channel });
    await until(() => a.heard("call.state").length >= 2, "alice to hear bob");
    expect(a.heard("call.state").at(-1)?.payload.participants).toEqual([alice.id, bob.id].sort());
    expect((await aliceIn.get(`/channels/${channel}/call`)).data.participants).toEqual([alice.id, bob.id].sort());
    expect((await carolIn.get(`/channels/${channel}/call`)).status).toBe(404);
    expect(c.heard("call.state")).toHaveLength(0); // the outsider heard nothing about it
  });

  it("relays a signal only to the person it names, with the sender taken from the connection", async () => {
    const id = await fresh();
    const [a, b] = [await connect(aliceIn), await connect(bobIn)];
    a.send("call.join", { channelId: id });
    b.send("call.join", { channelId: id });
    await until(() => b.heard("call.state").some((f) => f.payload.channelId === id && f.payload.participants.length === 2), "both in");
    a.send("call.signal", { channelId: id, to: bob.id, from: carol.id, data: { type: "offer", sdp: "v=0 test" } });
    await until(() => b.heard("call.signal").length === 1, "the signal");
    expect(b.heard("call.signal")[0].payload).toEqual({ channelId: id, from: alice.id, data: { type: "offer", sdp: "v=0 test" } });
    b.send("call.signal", { channelId: id, to: alice.id, data: { candidate: { candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host" } } });
    await until(() => a.heard("call.signal").length === 1, "the candidate");
    expect(a.heard("call.signal")[0].payload.from).toBe(bob.id);
  });

  it("drops signals that break the rules: to nobody in the call, to yourself, from outside it, malformed or too big", async () => {
    const id = await fresh();
    const [a, b, c] = [await connect(aliceIn), await connect(bobIn), await connect(carolIn)];
    a.send("call.join", { channelId: id });
    await until(() => a.heard("call.state").some((f) => f.payload.channelId === id), "alice in");
    const offer = { type: "offer", sdp: "v=0" };
    a.send("call.signal", { channelId: id, to: bob.id, data: offer }); // bob has not joined
    a.send("call.signal", { channelId: id, to: alice.id, data: offer }); // herself
    b.send("call.signal", { channelId: id, to: alice.id, data: offer }); // bob is not in the call
    c.send("call.signal", { channelId: id, to: alice.id, data: offer }); // carol is not in the channel
    await sleep(500); // let those be judged while bob is still outside the call
    b.send("call.join", { channelId: id });
    await until(() => b.heard("call.state").some((f) => f.payload.channelId === id), "bob in");
    a.send("call.signal", { channelId: id, to: bob.id, data: { type: "offer" } }); // no sdp
    a.send("call.signal", { channelId: id, to: bob.id, data: "just a string" });
    a.send("call.signal", { channelId: id, to: bob.id, data: { type: "offer", sdp: "x".repeat(17_000) } }); // over 16 KB, under the frame limit
    a.send("call.signal", { channelId: id, to: bob.id, data: { hello: "world" } });
    await sleep(700);
    expect(b.heard("call.signal")).toHaveLength(0);
    expect(a.heard("call.signal")).toHaveLength(0);
    a.send("call.signal", { channelId: id, to: bob.id, data: { type: "offer", sdp: "y".repeat(10_000) } }); // a big but valid description goes through
    await until(() => b.heard("call.signal").length === 1, "the big valid one");
  });

  it("is full at eight, and a person who is already in takes over rather than being counted twice", async () => {
    const id = await fresh();
    const redis = cache();
    for (let i = 0; i < 6; i += 1) await redis.hset(`helix:call:${id}`, `fake-${i}`, `socket-${i}`); // six others already in
    const [a, b] = [await connect(aliceIn), await connect(bobIn)];
    a.send("call.join", { channelId: id });
    await until(() => a.heard("call.state").length === 1, "alice in (7)");
    a.send("call.join", { channelId: id }); // again from the same tab: still 7
    await sleep(300);
    const a2 = await connect(aliceIn); // another tab takes over, still 7
    a2.send("call.join", { channelId: id });
    await until(() => a2.heard("call.state").length >= 1, "the takeover");
    expect((await aliceIn.get(`/channels/${id}/call`)).data.participants).toHaveLength(7);
    b.send("call.join", { channelId: id });
    await until(() => b.heard("call.state").length >= 1, "bob in (8)");
    const c = await connect(carolIn);
    await boss.post(`/channels/${id}/members`, { userIds: [carol.id] });
    await sleep(300); // the gateway refreshes carol's channels
    c.send("call.join", { channelId: id });
    await until(() => c.heard("call.error").length === 1, "the refusal");
    expect(c.heard("call.error")[0].payload.code).toBe("full");
    // The first tab was replaced, so its signals are no longer accepted.
    a.send("call.signal", { channelId: id, to: bob.id, data: { type: "offer", sdp: "old tab" } });
    await sleep(500);
    expect(b.heard("call.signal")).toHaveLength(0);
    a2.send("call.signal", { channelId: id, to: bob.id, data: { type: "offer", sdp: "new tab" } });
    await until(() => b.heard("call.signal").length === 1, "the new tab's signal");
    await redis.del(`helix:call:${id}`);
  });

  it("takes someone out of the call when they disconnect, and when they are removed from the channel", async () => {
    const id = await fresh();
    const [a, b] = [await connect(aliceIn), await connect(bobIn)];
    a.send("call.join", { channelId: id });
    b.send("call.join", { channelId: id });
    await until(() => a.heard("call.state").some((f) => f.payload.participants.length === 2), "both in");
    b.close();
    await until(() => a.heard("call.state").some((f) => f.payload.participants.length === 1), "bob gone after disconnecting");
    const b2 = await connect(bobIn);
    b2.send("call.join", { channelId: id });
    await until(() => a.heard("call.state").at(-1)?.payload.participants.length === 2, "bob back");
    expect((await boss.delete(`/channels/${id}/members/${bob.id}`)).status).toBeLessThan(300);
    await until(() => a.heard("call.state").at(-1)?.payload.participants.length === 1, "bob out after removal");
    expect((await aliceIn.get(`/channels/${id}/call`)).data.participants).toEqual([alice.id]);
  });

  it("tells the other person when a call starts in a direct message, and not for a channel", async () => {
    const dm = (await aliceIn.post("/dms", { userId: bob.id })).data.id as string;
    channels.push(dm);
    const a = await connect(aliceIn);
    a.send("call.join", { channelId: dm });
    await until(async () => ((await bobIn.get("/notifications")).data as { title: string }[]).some((n) => n.title.includes("started a call")), "the notice");
    const notice = ((await bobIn.get("/notifications")).data as { title: string; channelId: string; actorId: string }[]).find((n) => n.title.includes("started a call"));
    expect(notice).toMatchObject({ channelId: dm, actorId: alice.id });
    expect(((await aliceIn.get("/notifications")).data as { title: string }[]).some((n) => n.title.includes("started a call"))).toBe(false);
    const before = ((await bobIn.get("/notifications")).data as unknown[]).length;
    const inChannel = await connect(aliceIn);
    inChannel.send("call.join", { channelId: await fresh() });
    await sleep(500);
    expect(((await bobIn.get("/notifications")).data as unknown[]).length).toBe(before);
  });

  it("is only for signed-in people: the ICE configuration needs a session", async () => {
    const config = await aliceIn.get("/calls/config");
    expect(config.status).toBe(200);
    expect(config.data.iceServers[0].urls).toMatch(/^stun:/);
    const { api } = await import("./helpers");
    expect((await api("GET", "/calls/config")).status).toBe(401);
  });
});
