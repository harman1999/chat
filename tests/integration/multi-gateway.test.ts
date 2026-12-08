import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { cache, createUser, db, owner, unique, type Client, type TestUser } from "./helpers";

/**
 * Running more than one gateway: a second real gateway process next to the one the runner starts, both on
 * the same Redis and database, as in a multi-server deployment.
 */

const PORT_ONE = Number(process.env.WS_PORT ?? 3399);
const PORT_TWO = PORT_ONE - 1;
const ORIGIN = process.env.PUBLIC_URL ?? "https://localhost:3300";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Frame { event: string; payload: any }
interface Conn { socket: WebSocket; frames: Frame[]; heard: (event: string) => Frame[]; send: (event: string, payload: unknown) => void; close: () => void }
const open: Conn[] = [];

async function connect(client: Client, port: number): Promise<Conn> {
  const socket = new WebSocket(`ws://localhost:${port}`, { headers: { cookie: client.cookie }, origin: ORIGIN });
  const frames: Frame[] = [];
  socket.on("message", (raw) => { try { frames.push(JSON.parse(raw.toString())); } catch { /* not ours */ } });
  socket.on("error", () => undefined);
  const conn: Conn = { socket, frames, heard: (event) => frames.filter((f) => f.event === event), send: (event, payload) => socket.send(JSON.stringify({ event, payload })), close: () => socket.close() };
  open.push(conn);
  await until(() => frames.some((f) => f.event === "user.online" && f.payload.userId === client.userId), `${client.userId} to be set up on :${port}`);
  return conn;
}
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("two gateways", () => {
  let second: ChildProcess;
  let boss: Client;
  let alice: TestUser, bob: TestUser, carol: TestUser;
  let aliceIn: Client, bobIn: Client, carolIn: Client;
  let channel = "";
  let log = "";

  beforeAll(async () => {
    second = spawn("node_modules/.bin/tsx", ["server/ws/server.ts"], { env: { ...process.env, WS_PORT: String(PORT_TWO), WS_HEARTBEAT_MS: "1000" }, stdio: ["ignore", "pipe", "pipe"] });
    second.stdout?.on("data", (chunk) => { log += chunk; });
    second.stderr?.on("data", (chunk) => { log += chunk; });
    await until(async () => (await fetch(`http://localhost:${PORT_TWO}/health`).then((r) => r.ok).catch(() => false)), `the second gateway to start\n${log}`, 30_000);
    boss = await owner();
    [alice, bob, carol] = [await createUser("member"), await createUser("member"), await createUser("member")];
    [aliceIn, bobIn, carolIn] = [await alice.signIn(), await bob.signIn(), await carol.signIn()];
    channel = (await boss.post("/channels", { name: unique("multi"), kind: "private" })).data.id;
    await boss.post(`/channels/${channel}/members`, { userIds: [alice.id, bob.id] });
  }, 60_000);
  afterAll(async () => {
    for (const conn of open) conn.close();
    second?.kill("SIGTERM");
    await sleep(300);
    if (channel) await db().query(`DELETE FROM channels WHERE id = $1`, [channel]);
    await cache().del(`helix:call:${channel}`);
  });

  it("delivers a message, and typing, to people on the other gateway", async () => {
    const [a, b] = [await connect(aliceIn, PORT_ONE), await connect(bobIn, PORT_TWO)];
    const sent = await aliceIn.post(`/channels/${channel}/messages`, { body: "across gateways" });
    expect(sent.status).toBe(201);
    await until(() => a.heard("message.created").length === 1 && b.heard("message.created").length === 1, "both gateways to deliver it");
    a.send("typing.started", { channelId: channel });
    await until(() => b.heard("typing.started").length === 1, "typing on the other gateway");
    expect(b.heard("typing.started")[0].payload).toEqual({ channelId: channel, userId: alice.id });
    expect(a.heard("typing.started")).toHaveLength(0); // not echoed to the sender
    a.close();
    b.close();
    await sleep(1_500); // let both be seen to go, so the next test starts from nobody connected
  });

  it("keeps someone online while any gateway still has them, and offline once none does", async () => {
    const watcher = await connect(carolIn, PORT_ONE); // sees presence across the workspace
    const [one, two, three] = [await connect(bobIn, PORT_ONE), await connect(bobIn, PORT_TWO), await connect(bobIn, PORT_ONE)];
    await until(() => watcher.heard("user.online").some((f) => f.payload.userId === bob.id), "bob online");
    three.close(); // a second connection on the same gateway goes first: its record must still be removed
    await sleep(500);
    expect(await cache().zcard(`helix:conns:${bob.id}`)).toBe(2);
    one.close(); // he is still on the other gateway
    await sleep(1_500);
    expect(watcher.heard("user.offline").some((f) => f.payload.userId === bob.id)).toBe(false);
    expect((await db().query(`SELECT presence FROM users WHERE id = $1`, [bob.id])).rows[0].presence).toBe("online");
    two.close();
    await until(() => watcher.heard("user.offline").some((f) => f.payload.userId === bob.id), "bob offline once his last connection closed");
    expect((await db().query(`SELECT presence FROM users WHERE id = $1`, [bob.id])).rows[0].presence).toBe("offline");
    expect(await cache().zcard(`helix:conns:${bob.id}`)).toBe(0);
  });

  it("runs a call across gateways: one roster, setup messages that cross, and a takeover from the other gateway", async () => {
    const [a, b] = [await connect(aliceIn, PORT_ONE), await connect(bobIn, PORT_TWO)];
    a.send("call.join", { channelId: channel });
    b.send("call.join", { channelId: channel });
    await until(() => a.heard("call.state").some((f) => f.payload.participants.length === 2) && b.heard("call.state").some((f) => f.payload.participants.length === 2), "both in, seen on both gateways");
    a.send("call.signal", { channelId: channel, to: bob.id, data: { type: "offer", sdp: "v=0 cross" } });
    await until(() => b.heard("call.signal").length === 1, "the signal to cross");
    expect(b.heard("call.signal")[0].payload.from).toBe(alice.id);

    const a2 = await connect(aliceIn, PORT_TWO); // alice joins from the other gateway: she is still one participant
    a2.send("call.join", { channelId: channel });
    await sleep(500);
    expect((await aliceIn.get(`/channels/${channel}/call`)).data.participants).toHaveLength(2);
    a.send("call.signal", { channelId: channel, to: bob.id, data: { type: "offer", sdp: "from the replaced connection" } });
    await sleep(500);
    expect(b.heard("call.signal")).toHaveLength(1); // the replaced connection is ignored
    a2.send("call.signal", { channelId: channel, to: bob.id, data: { type: "offer", sdp: "from the new one" } });
    await until(() => b.heard("call.signal").length === 2, "the new connection's signal");
  });

  it("sends each scheduled message once when both gateways are running the job", async () => {
    const tag = unique("sched");
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const made = await aliceIn.post(`/channels/${channel}/scheduled`, { body: `${tag}-${i}`, sendAt: new Date(Date.now() + 3_600_000).toISOString() });
      expect(made.status, JSON.stringify(made.data)).toBe(201);
      ids.push(made.data.id);
    }
    await db().query(`UPDATE scheduled_messages SET send_at = now() - interval '1 second' WHERE id = ANY($1)`, [ids]);
    await until(async () => (await db().query(`SELECT count(*)::int AS n FROM scheduled_messages WHERE id = ANY($1)`, [ids])).rows[0].n === 0, "every scheduled message to be sent", 40_000);
    const rows = (await db().query(`SELECT body, count(*)::int AS n FROM messages WHERE channel_id = $1 AND body LIKE $2 GROUP BY body`, [channel, `${tag}-%`])).rows;
    expect(rows).toHaveLength(12);
    expect(rows.every((row) => row.n === 1)).toBe(true);
  }, 60_000);
});
