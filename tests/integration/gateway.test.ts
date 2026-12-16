import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { sessionIdFor } from "@server/lib/session-token";
import { api, cache, clearAddressLimits, createUser, db, newIp, owner, unique, type Client, type TestUser } from "./helpers";

/**
 * The live-connection gateway, started by the integration runner on WS_PORT with a one-second
 * heartbeat (WS_HEARTBEAT_MS) so that "signed out" shows up quickly.
 */
const WS_PORT = Number(process.env.WS_PORT ?? 3399);
const HTTP = `http://localhost:${WS_PORT}`;
const ALLOWED_ORIGIN = process.env.PUBLIC_URL ?? "https://localhost:3300";
const EVENTS = "helix:events";

interface Frame { event: string; payload: any }
interface Conn {
  socket: WebSocket;
  frames: Frame[];
  closed: Promise<{ code: number; reason: string }>;
  /** Becomes true once the gateway has finished setting the connection up. */
  ready: Promise<void>;
  send: (data: string | Buffer) => void;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const open: Conn[] = [];
/**
 * Opens a connection the way a browser does (a cookie, and an Origin). `ready` resolves when the gateway
 * has announced this person online, which is the moment it will relay what they send.
 */
function connect(as: { cookie: string; userId?: string } | null, options: { origin?: string | null; path?: string; headers?: Record<string, string> } = {}): Conn {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (as?.cookie) headers.cookie = as.cookie;
  const socket = new WebSocket(`ws://localhost:${WS_PORT}${options.path ?? "/"}`, {
    headers,
    origin: options.origin === null ? undefined : (options.origin ?? ALLOWED_ORIGIN),
  });
  const frames: Frame[] = [];
  socket.on("message", (raw) => {
    try {
      frames.push(JSON.parse(raw.toString()));
    } catch {
      /* not ours */
    }
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    // A refused handshake never opens; report it like a close so tests can read the status.
    socket.on("unexpected-response", (_request, response) => {
      resolve({ code: response.statusCode ?? 0, reason: "handshake refused" });
      response.resume();
    });
    socket.on("error", () => undefined);
  });
  const conn: Conn = {
    socket,
    frames,
    closed,
    ready: as?.userId
      ? until(() => frames.some((frame) => frame.event === "user.online" && frame.payload?.userId === as.userId), "the gateway to finish setting up the connection")
      : Promise.resolve(),
    send: (data) => socket.send(data),
  };
  open.push(conn);
  return conn;
}
async function connected(user: { cookie: string; userId: string }, options?: Parameters<typeof connect>[1]) {
  const conn = connect(user, options);
  await conn.ready;
  return conn;
}
const gone = (conn: Conn, ms = 400) => Promise.race([conn.closed.then(() => true), sleep(ms).then(() => false)]);
const heard = (conn: Conn, event: string, match: (payload: any) => boolean = () => true) => conn.frames.some((frame) => frame.event === event && match(frame.payload));

/** What the API publishes to Redis for the gateway to fan out. */
const publish = (envelope: Record<string, unknown>) => cache().publish(EVENTS, JSON.stringify({ seq: 1, emittedAt: new Date().toISOString(), ...envelope }));

describe("the live-connection gateway", () => {
  let boss: Client;
  let workspaceId: string;
  let alice: TestUser, bob: TestUser, carol: TestUser;
  let aliceIn: Client, bobIn: Client, carolIn: Client;
  const channelId = `ch_${randomBytes(6).toString("hex")}`;
  const otherChannelId = `ch_${randomBytes(6).toString("hex")}`;

  beforeAll(async () => {
    await clearAddressLimits();
    boss = await owner();
    workspaceId = (await db().query(`SELECT workspace_id FROM users WHERE id = $1`, [boss.userId])).rows[0].workspace_id;
    [alice, bob, carol] = [await createUser("member"), await createUser("member"), await createUser("member")];
    [aliceIn, bobIn, carolIn] = [await alice.signIn(), await bob.signIn(), await carol.signIn()];
    // Alice and Bob share a channel; Carol is in another one only.
    for (const [id, name] of [[channelId, "gw-shared"], [otherChannelId, "gw-other"]]) {
      await db().query(`INSERT INTO channels (id, workspace_id, kind, name) VALUES ($1, $2, 'private', $3)`, [id, workspaceId, `${name}-${unique("x")}`]);
    }
    await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2), ($1, $3), ($4, $5)`, [channelId, alice.id, bob.id, otherChannelId, carol.id]);
    // Make sure the gateway is up before anything else.
    await until(async () => (await fetch(`${HTTP}/health`).catch(() => null))?.ok === true, "the gateway to answer on /health", 20_000);
  });
  beforeEach(() => clearAddressLimits());
  afterAll(async () => {
    for (const conn of open) conn.socket.terminate();
    await db().query(`DELETE FROM channels WHERE id = ANY($1)`, [[channelId, otherChannelId]]);
  });

  describe("plain requests", () => {
    it("answers /health without saying anything about load or who is connected", async () => {
      const reply = await fetch(`${HTTP}/health`);
      expect(reply.status).toBe(200);
      expect(await reply.json()).toEqual({ ok: true });
    });
    it("answers anything else that is not an upgrade with 426", async () => {
      expect((await fetch(`${HTTP}/anything`)).status).toBe(426);
    });
  });

  describe("who may connect", () => {
    it("closes a connection with no cookie (4001)", async () => {
      expect((await connect(null).closed).code).toBe(4001);
    });
    it("closes a connection with a cookie that is not a session (4001)", async () => {
      expect((await connect({ cookie: "helix_session=not-a-real-token" }).closed).code).toBe(4001);
    });
    it("closes a connection whose cookie header is malformed, instead of leaving it open", async () => {
      // "a=%" used to throw while reading the cookie, leaving the socket open and uncounted.
      const closed = await Promise.race([connect(null, { headers: { cookie: "a=%; helix_session=%E0%A4%A" } }).closed, new Promise<{ code: number }>((resolve) => setTimeout(() => resolve({ code: -1 }), 4_000))]);
      expect(closed.code).toBe(4001);
    });
    it("does not accept a session token in the address (it would end up in logs and history)", async () => {
      const raw = aliceIn.cookie.split("=")[1];
      expect((await connect(null, { path: `/?token=${raw}&session=${raw}&access_token=${raw}` }).closed).code).toBe(4001);
    });
    it("rejects an absurdly long cookie (4001)", async () => {
      expect((await connect({ cookie: `helix_session=${"a".repeat(500)}` }).closed).code).toBe(4001);
    });
    it("accepts a signed-in person, and marks them online", async () => {
      const conn = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      expect(conn.socket.readyState).toBe(WebSocket.OPEN);
      await until(async () => (await db().query(`SELECT presence FROM users WHERE id = $1`, [alice.id])).rows[0].presence === "online", "presence to turn online");
      conn.socket.close();
      await conn.closed;
    });
    it("still accepts a session Redis has forgotten, if the database still has it", async () => {
      const id = sessionIdFor(bobIn.cookie.split("=")[1]);
      await cache().del(`session:${id}`);
      const conn = await connected({ cookie: bobIn.cookie, userId: bob.id });
      expect(conn.socket.readyState).toBe(WebSocket.OPEN);
      conn.socket.close();
    });
  });

  describe("the origin check", () => {
    it("refuses a handshake from another site, before any socket exists (an HTTP refusal, not a close)", async () => {
      for (const origin of ["https://evil.example", "https://localhost:3301", "http://attacker.localhost:3300", "not a url"]) {
        const conn = connect({ cookie: aliceIn.cookie }, { origin });
        const result = await Promise.race([conn.closed, sleep(4_000).then(() => ({ code: 101, reason: "it connected" }))]);
        expect([401, 403], `${origin} -> ${result.code}`).toContain(result.code);
        expect(conn.socket.readyState, origin).not.toBe(WebSocket.OPEN);
      }
    });
    it("accepts the app's own origin, and a client that sends none (a tool, not a browser)", async () => {
      for (const origin of [ALLOWED_ORIGIN, null]) {
        const conn = await connected({ cookie: aliceIn.cookie, userId: alice.id }, { origin });
        expect(conn.socket.readyState).toBe(WebSocket.OPEN);
        conn.socket.close();
        await conn.closed;
      }
    });
  });

  describe("what a client may send", () => {
    it("relays typing to the other members of the channel, not back to the sender, and not to outsiders", async () => {
      const [a, b, c] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id }), await connected({ cookie: carolIn.cookie, userId: carol.id })];
      a.send(JSON.stringify({ event: "typing.started", payload: { channelId } }));
      await until(() => heard(b, "typing.started"), "Bob to see Alice typing");
      const seen = b.frames.find((frame) => frame.event === "typing.started")!;
      expect(seen.payload).toEqual({ channelId, userId: alice.id });
      await sleep(300);
      expect(heard(a, "typing.started"), "no echo to the sender").toBe(false);
      expect(heard(c, "typing.started"), "an outsider must not see it").toBe(false);
      for (const conn of [a, b, c]) conn.socket.close();
    });

    it("takes who is typing from the session, never from the frame", async () => {
      const [a, b] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id })];
      a.send(JSON.stringify({ event: "typing.started", payload: { channelId, userId: carol.id } }));
      await until(() => heard(b, "typing.started"), "the typing notice");
      expect(b.frames.find((frame) => frame.event === "typing.started")!.payload.userId).toBe(alice.id);
      a.socket.close(); b.socket.close();
    });

    it("does not relay typing for a channel the sender is not in", async () => {
      const [a, b] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id })];
      const carolConn = await connected({ cookie: carolIn.cookie, userId: carol.id });
      carolConn.send(JSON.stringify({ event: "typing.started", payload: { channelId } })); // Carol is not in the shared channel
      a.send(JSON.stringify({ event: "typing.started", payload: { channelId: otherChannelId } })); // Alice is not in Carol's
      await sleep(500);
      expect(heard(a, "typing.started") || heard(b, "typing.started") || heard(carolConn, "typing.started")).toBe(false);
      for (const conn of [a, b, carolConn]) conn.socket.close();
    });

    it("ignores any other event a client invents (clients cannot publish messages or presence)", async () => {
      const [a, b] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id })];
      for (const event of ["message.created", "user.online", "channel.membership", "admin.anything"]) {
        a.send(JSON.stringify({ event, payload: { channelId, userId: bob.id, text: "forged" } }));
      }
      await sleep(500);
      expect(b.frames.filter((frame) => frame.event !== "user.online" && frame.event !== "user.offline")).toEqual([]);
      a.socket.close(); b.socket.close();
    });

    it("survives garbage: malformed JSON, binary, null and arrays do not drop the connection", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      for (const junk of ["{not json", "null", "[]", "42", '"text"', '{"event":5}', '{"event":"typing.started"}', '{"event":"typing.started","payload":null}']) a.send(junk);
      a.send(Buffer.from([0, 255, 1, 2]));
      expect(await gone(a, 600)).toBe(false);
      a.socket.close();
    });
  });

  describe("limits", () => {
    it("closes a frame larger than 4 KiB (1009) and keeps serving everyone else", async () => {
      const [a, b] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id })];
      a.send("x".repeat(4 * 1024 + 1));
      expect((await Promise.race([a.closed, sleep(4_000).then(() => ({ code: -1 }))])).code).toBe(1009);
      expect((await fetch(`${HTTP}/health`)).status).toBe(200);
      expect(b.socket.readyState, "another person's connection is unaffected").toBe(WebSocket.OPEN);
      b.socket.close();
    });

    it("accepts a frame right at the limit", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      a.send(JSON.stringify({ event: "typing.started", payload: { channelId, pad: "x".repeat(4 * 1024 - 80) } }));
      expect(await gone(a, 500)).toBe(false);
      a.socket.close();
    });

    it("closes a connection that sends more than 20 frames in a second (4029)", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      for (let i = 0; i < 40; i++) a.send(JSON.stringify({ event: "typing.started", payload: { channelId } }));
      expect((await Promise.race([a.closed, sleep(4_000).then(() => ({ code: -1 }))])).code).toBe(4029);
    });

    it("does not give an ordinary frame the call-signal allowance by starting it like one (a repeated key)", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      const sneaky = `{"event":"call.signal","event":"typing.started","payload":${JSON.stringify({ channelId })}}`;
      for (let i = 0; i < 60; i++) a.send(sneaky);
      expect((await Promise.race([a.closed, sleep(4_000).then(() => ({ code: -1 }))])).code).toBe(4029);
    });

    it("does not give an ordinary frame the call-signal allowance by escaping the key (\\u0065vent reads as event)", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      const sneaky = `{"event":"call.signal","\\u0065vent":"typing.started","payload":${JSON.stringify({ channelId })}}`;
      for (let i = 0; i < 60; i++) a.send(sneaky);
      expect((await Promise.race([a.closed, sleep(4_000).then(() => ({ code: -1 }))])).code).toBe(4029);
    });

    it("lets a connection send steadily below the limit", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      for (let i = 0; i < 15; i++) a.send(JSON.stringify({ event: "typing.started", payload: { channelId } }));
      expect(await gone(a, 600)).toBe(false);
      a.socket.close();
    });

    it("allows 10 connections for one person and refuses the 11th (4008), without disturbing the others", async () => {
      const dave = await createUser("member");
      const daveIn = await dave.signIn();
      const conns: Conn[] = [];
      for (let i = 0; i < 10; i++) conns.push(await connected({ cookie: daveIn.cookie, userId: dave.id }));
      const eleventh = connect({ cookie: daveIn.cookie });
      expect((await eleventh.closed).code).toBe(4008);
      expect(conns.every((conn) => conn.socket.readyState === WebSocket.OPEN)).toBe(true);
      // Closing one frees a place.
      conns[0].socket.close();
      await conns[0].closed;
      const again = await connected({ cookie: daveIn.cookie, userId: dave.id });
      expect(again.socket.readyState).toBe(WebSocket.OPEN);
      for (const conn of conns) conn.socket.close();
      again.socket.close();
    });
  });

  describe("who receives what the server publishes", () => {
    it("delivers to the members of a channel only", async () => {
      const [a, b, c] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id }), await connected({ cookie: carolIn.cookie, userId: carol.id })];
      await publish({ event: "message.created", audience: { channelId }, payload: { text: "for the shared channel" } });
      await until(() => heard(a, "message.created") && heard(b, "message.created"), "both members to get it");
      await sleep(300);
      expect(heard(c, "message.created"), "a non-member must not").toBe(false);
      for (const conn of [a, b, c]) conn.socket.close();
    });

    it("delivers to named people only", async () => {
      const [a, b] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id })];
      await publish({ event: "notification.created", audience: { userIds: [bob.id] }, payload: { n: 1 } });
      await until(() => heard(b, "notification.created"), "Bob to get it");
      await sleep(300);
      expect(heard(a, "notification.created")).toBe(false);
      a.socket.close(); b.socket.close();
    });

    it("delivers workspace events to the workspace, and nothing addressed to another workspace", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      await publish({ event: "workspace.updated", audience: { workspaceId: "some-other-workspace" }, payload: {} });
      await publish({ event: "workspace.renamed", audience: { workspaceId }, payload: {} });
      await until(() => heard(a, "workspace.renamed"), "the event for her own workspace");
      expect(heard(a, "workspace.updated"), "another workspace's event").toBe(false);
      a.socket.close();
    });

    it("does not tell a guest who is online elsewhere in the company — only members hear it", async () => {
      const guest = await createUser("member", "Gw Guest");
      const role = (await db().query(`SELECT id FROM roles WHERE kind = 'guest' AND workspace_id = $1`, [workspaceId])).rows[0].id;
      await db().query(`UPDATE users SET role_id = $2, role = 'guest' WHERE id = $1`, [guest.id, role]);
      const guestIn = await guest.signIn();
      const g = connect({ cookie: guestIn.cookie });
      await until(() => g.socket.readyState === WebSocket.OPEN, "the guest's connection to open");
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      await sleep(1_000); // the gateway has finished setting the guest's connection up
      const b = await connected({ cookie: bobIn.cookie, userId: bob.id });
      await until(() => heard(a, "user.online", (payload) => payload.userId === bob.id), "a member to hear Bob come online");
      await sleep(400);
      expect(heard(g, "user.online"), "a guest hears about people elsewhere in the company").toBe(false);
      for (const conn of [g, a, b]) conn.socket.close();
    });

    it("delivers an event with no audience to nobody", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      await publish({ event: "oops.everyone", payload: {} });
      await publish({ event: "oops.empty", audience: {}, payload: {} });
      await sleep(500);
      expect(heard(a, "oops.everyone") || heard(a, "oops.empty")).toBe(false);
      a.socket.close();
    });

    it("does not send an event back to the person who caused it", async () => {
      const [a, b] = [await connected({ cookie: aliceIn.cookie, userId: alice.id }), await connected({ cookie: bobIn.cookie, userId: bob.id })];
      await publish({ event: "message.created", audience: { channelId }, origin: alice.id, payload: { text: "from alice" } });
      await until(() => heard(b, "message.created"), "Bob to get it");
      await sleep(300);
      expect(heard(a, "message.created")).toBe(false);
      a.socket.close(); b.socket.close();
    });

    it("delivers to every connection of a person (two tabs)", async () => {
      const [tab1, tab2] = [await connected({ cookie: bobIn.cookie, userId: bob.id }), await connected({ cookie: bobIn.cookie, userId: bob.id })];
      await publish({ event: "notification.created", audience: { userIds: [bob.id] }, payload: {} });
      await until(() => heard(tab1, "notification.created") && heard(tab2, "notification.created"), "both tabs");
      tab1.socket.close(); tab2.socket.close();
    });

    it("keeps serving after a malformed message on the Redis channel (and logs no crash for it)", async () => {
      const a = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      await cache().publish(EVENTS, "{this is not json");
      for (const odd of ["null", "42", '"text"', "[]", '{"event":"x","audience":"nobody"}', '{"event":"x","audience":null}', '{"event":"x","audience":{"userIds":"abc"}}']) await cache().publish(EVENTS, odd);
      await publish({ event: "still.alive", audience: { userIds: [alice.id] }, payload: {} });
      await until(() => heard(a, "still.alive"), "the next event to arrive");
      // The process-wide handler keeps it alive, but a crash in the handler is still a bug: it must not be logged.
      const log = process.env.TEST_WS_LOG;
      if (log && existsSync(log)) expect(readFileSync(log, "utf8")).not.toMatch(/uncaught exception|unhandled rejection/);
      a.socket.close();
    });

    it("stops sending a channel to someone an administrator removed from it (guest channel limit), without waiting for a reconnect", async () => {
      const boss = await owner();
      const room = (await boss.post("/channels", { name: unique("gw-removed"), kind: "public" })).data.id as string;
      const setGuests = (on: boolean) => db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', $1::jsonb)`, [JSON.stringify(on)]);
      await setGuests(true);
      const guest = await createUser("guest").finally(() => setGuests(false));
      expect((await boss.post(`/channels/${room}/members`, { userIds: [guest.id] })).status).toBeLessThan(300);
      const guestIn = await guest.signIn();
      // (no userId: a guest is not announced online to anyone, so there is no "online" frame to wait for)
      const c = connect({ cookie: guestIn.cookie });
      await until(() => c.socket.readyState === WebSocket.OPEN, "the connection to open");
      await sleep(1_000);
      await publish({ event: "message.created", audience: { channelId: room }, payload: { n: "while-a-member" } });
      await until(() => heard(c, "message.created", (payload) => payload.n === "while-a-member"), "the guest to hear the channel while a member");
      expect((await boss.put(`/admin/users/${guest.id}/channel-limit`, { channelIds: [], removeOthers: true })).status).toBe(204);
      await sleep(600);
      await publish({ event: "message.created", audience: { channelId: room }, payload: { n: "after-removal" } });
      await sleep(600);
      expect(heard(c, "message.created", (payload) => payload.n === "after-removal"), "a removed guest must not keep receiving the channel").toBe(false);
      c.socket.close();
    });

    it("picks up a channel someone is added to without a reconnect", async () => {
      const c = await connected({ cookie: carolIn.cookie, userId: carol.id });
      await publish({ event: "message.created", audience: { channelId }, payload: { n: "before" } });
      await sleep(300);
      expect(heard(c, "message.created")).toBe(false);
      await db().query(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`, [channelId, carol.id]);
      await publish({ event: "channel.membership", audience: { userIds: [carol.id] }, payload: {} });
      await sleep(400);
      await publish({ event: "message.created", audience: { channelId }, payload: { n: "after" } });
      await until(() => heard(c, "message.created", (payload) => payload.n === "after"), "Carol to hear the shared channel after joining");
      await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [channelId, carol.id]);
      c.socket.close();
    });
  });

  describe("when a session ends the live connection ends too", () => {
    it("closes (4001) within the heartbeat after signing out, and keeps the person's other session", async () => {
      const person = await createUser("member");
      const [first, second] = [await person.signIn(), await person.signIn()];
      const [one, two] = [await connected({ cookie: first.cookie, userId: person.id }), await connected({ cookie: second.cookie, userId: person.id })];
      expect((await first.post("/auth/logout")).status).toBeLessThan(300);
      const closed = await Promise.race([one.closed, sleep(6_000).then(() => null)]);
      expect(closed, "the signed-out connection should close").not.toBeNull();
      expect(closed!.code).toBe(4001);
      expect(closed!.reason).toBe("Signed out");
      expect(two.socket.readyState, "the other session is unaffected").toBe(WebSocket.OPEN);
      two.socket.close();
    });

    it("closes after the person is deactivated", async () => {
      const person = await createUser("member");
      const signedIn = await person.signIn();
      const conn = await connected({ cookie: signedIn.cookie, userId: person.id });
      expect((await boss.put(`/admin/users/${person.id}/status`, { status: "deactivated" })).status).toBe(204);
      const closed = await Promise.race([conn.closed, sleep(6_000).then(() => null)]);
      expect(closed?.code).toBe(4001);
      // And they cannot come back with the old cookie.
      expect((await connect({ cookie: signedIn.cookie }).closed).code).toBe(4001);
    });

    it("closes after the session is removed from the database and Redis (a password change, an admin ending it)", async () => {
      const person = await createUser("member");
      const signedIn = await person.signIn();
      const conn = await connected({ cookie: signedIn.cookie, userId: person.id });
      const id = sessionIdFor(signedIn.cookie.split("=")[1]);
      await db().query(`DELETE FROM sessions WHERE id = $1`, [id]);
      await cache().del(`session:${id}`);
      const closed = await Promise.race([conn.closed, sleep(6_000).then(() => null)]);
      expect(closed?.code).toBe(4001);
    });
  });

  describe("presence", () => {
    it("goes offline, and tells the workspace, only when a person's last connection closes", async () => {
      const person = await createUser("member");
      const signedIn = await person.signIn();
      const watcher = await connected({ cookie: aliceIn.cookie, userId: alice.id });
      const [tab1, tab2] = [await connected({ cookie: signedIn.cookie, userId: person.id }), await connected({ cookie: signedIn.cookie, userId: person.id })];
      tab1.socket.close();
      await tab1.closed;
      await sleep(500);
      expect((await db().query(`SELECT presence FROM users WHERE id = $1`, [person.id])).rows[0].presence).toBe("online");
      expect(heard(watcher, "user.offline", (payload) => payload.userId === person.id), "still has a tab open").toBe(false);
      tab2.socket.close();
      await tab2.closed;
      await until(() => heard(watcher, "user.offline", (payload) => payload.userId === person.id), "the workspace to be told");
      expect((await db().query(`SELECT presence FROM users WHERE id = $1`, [person.id])).rows[0].presence).toBe("offline");
      watcher.socket.close();
    });
  });

  it("is still answering after all of the above", async () => {
    expect((await fetch(`${HTTP}/health`)).status).toBe(200);
    const sanity = await api("GET", "/health", { ip: newIp() });
    expect(sanity.status).toBe(200);
  });
});
