/**
 * WebSocket gateway.
 *
 * Runs as its own process because Next.js route handlers cannot take over an
 * HTTP upgrade. It owns no business logic: the API writes to Postgres and
 * publishes to Redis, and this process only decides which sockets should see
 * each event.
 */
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { env } from "../env";
import { callsRepo, validSignal } from "../lib/calls";
import { connectionAlive, connectionClosed } from "../lib/connections";
import { isGuest } from "../lib/guests";
import { notificationsRepo } from "../repo/notifications";
import { installJsonConsole } from "../lib/log";
import { query, queryOne } from "../db/client";
import { startDirectorySyncJob } from "../jobs/directory-sync";
import { startRetentionJob } from "../jobs/retention";
import { startGuestExpiryJob } from "../jobs/guest-expiry";
import { startScheduledMessagesJob } from "../jobs/scheduled-messages";
import { startWorkflowJoinsJob } from "../jobs/workflow-joins";
import { startWorkflowScheduleJob } from "../jobs/workflow-schedule";
import { assertProductionConfig } from "../lib/production-check";
import { sessionIdFor } from "../lib/session-token";
import { sessionIdleOk } from "../lib/session-idle";
import { createSubscriber, presenceKey, redis, REALTIME_CHANNEL, sessionKey } from "../lib/redis";

interface Client {
  socket: WebSocket;
  userId: string;
  /** Channels the user belongs to, cached for the life of the connection. */
  channelIds: Set<string>;
  /** Their workspace, for events addressed to a whole workspace (presence). */
  workspaceId: string;
  /** A guest gets nothing addressed to the whole workspace (who is online elsewhere in the company). */
  isGuest: boolean;
  isAlive: boolean;
  /** Which session opened it, so a revoked session can be cut off. */
  sessionId: string;
  /** Frames received in the current second, for flood control. */
  frames: number;
  windowStart: number;
  /** A fresh id for this connection, to tell it from the same person's other tabs in a call. */
  socketId: string;
  /** Channels this connection is in a call in. */
  calls: Set<string>;
  /** Call signalling frames this second: allowed more than other frames, as a connection sends a burst of candidates. */
  signals: number;
  signalWindowStart: number;
}

const clients = new Set<Client>();

/** The only client frames are small typing notices; anything bigger is abuse. */
const MAX_FRAME_BYTES = 4 * 1024;
/** Call signalling carries session descriptions, which are bigger than a typing notice. */
const MAX_SIGNAL_FRAME_BYTES = 24 * 1024;
const MAX_SIGNALS_PER_SECOND = 150;
const MAX_FRAMES_PER_SECOND = 20;
const MAX_SOCKETS_PER_USER = 10;
const MAX_SOCKETS_TOTAL = 5_000;
/**
 * How often dead sockets are dropped and every open one's session is re-checked, so signing out or
 * deactivating someone ends their live connection within this long. 30 s unless told otherwise; the
 * tests shorten it. Never below one second.
 */
/** How long a new connection may take to prove who it is before it is closed. */
const AUTH_DEADLINE_MS = 5_000;
const HEARTBEAT_MS = Math.max(1_000, Number(process.env.WS_HEARTBEAT_MS) || 30_000);

/** Browsers always send Origin on a WebSocket handshake; tools may not. */
function originAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(env.publicUrl).host;
  } catch {
    return false;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  return Object.fromEntries(
    header.split(";").map((part) => {
      const [name, ...rest] = part.trim().split("=");
      const raw = rest.join("=");
      // A cookie header is the client's to write: "a=%" must not throw (it used to leave the socket open and unaccounted for).
      try { return [name, decodeURIComponent(raw)]; } catch { return [name, raw]; }
    }),
  );
}

/** Whether this session still exists. Redis first; Postgres if Redis lost it. */
async function sessionUser(sessionId: string): Promise<string | null> {
  const cached = await redis.get(sessionKey(sessionId));
  if (cached) return cached;
  const row = await queryOne<{ user_id: string }>(
    `SELECT user_id FROM sessions WHERE id = $1 AND expires_at > now()`,
    [sessionId],
  );
  return row?.user_id ?? null;
}

async function authenticate(cookieHeader: string | undefined) {
  // The cookie only. A token in the URL would end up in access logs and in
  // browser history, so it is not accepted.
  const raw = parseCookies(cookieHeader)[env.sessionCookie];
  if (!raw || raw.length > 200) return null;
  const sessionId = sessionIdFor(raw);
  const userId = await sessionUser(sessionId);
  if (!userId) return null;
  // Someone who has been away past the workspace's limit is not let back in by a reconnecting tab (that is not them doing anything,
  // so it does not count as activity either).
  if (!(await sessionIdleOk(sessionId, userId))) return null;
  return { userId, sessionId };
}

async function channelsFor(userId: string): Promise<Set<string>> {
  const rows = await query<{ channel_id: string }>(
    `SELECT channel_id FROM channel_members WHERE user_id = $1`,
    [userId],
  );
  return new Set(rows.map((row) => row.channel_id));
}

async function workspaceOf(userId: string): Promise<string> {
  const row = await queryOne<{ workspace_id: string }>(
    `SELECT workspace_id FROM users WHERE id = $1`,
    [userId],
  );
  return row?.workspace_id ?? "";
}

/**
 * An event reaches a client if it is addressed to them, to a channel they are
 * in, or to their workspace. Nothing is broadcast to every connection: an
 * unaddressed event reaches nobody, since "everyone" would span workspaces.
 */
function shouldDeliver(
  client: Client,
  audience: { userIds?: string[]; channelId?: string; workspaceId?: string },
): boolean {
  if (audience.userIds?.includes(client.userId)) return true;
  if (audience.channelId && client.channelIds.has(audience.channelId)) return true;
  if (audience.workspaceId && !client.isGuest && audience.workspaceId === client.workspaceId) return true;
  return false;
}

/** Puts an event on the same Redis channel the web process uses, so it reaches every gateway process. */
async function emit(event: string, payload: unknown, audience: { userIds?: string[]; channelId?: string }): Promise<void> {
  await redis.publish(REALTIME_CHANNEL, JSON.stringify({ event, seq: await redis.incr("helix:seq"), emittedAt: new Date().toISOString(), payload, audience }));
}

const sendTo = (client: Client, event: string, payload: unknown) => {
  if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify({ event, payload }));
};

/** Tells the other people in a direct message that a call started in it. Channels are not rung: they show a Join button. */
const rangRecently = new Map<string, number>();
async function notifyCallStarted(client: Client, channelId: string): Promise<void> {
  // Once a minute per person and conversation: joining and leaving over and over must not ring the other person each time.
  const key = `${client.userId}:${channelId}`;
  const now = Date.now();
  if (now - (rangRecently.get(key) ?? 0) < 60_000) return;
  rangRecently.set(key, now);
  if (rangRecently.size > 5_000) for (const [k, at] of rangRecently) if (now - at >= 60_000) rangRecently.delete(k);
  const channel = await queryOne<{ kind: string }>(`SELECT kind FROM channels WHERE id = $1`, [channelId]);
  if (!channel || (channel.kind !== "dm" && channel.kind !== "group_dm")) return;
  const caller = await queryOne<{ display_name: string }>(`SELECT display_name FROM users WHERE id = $1`, [client.userId]);
  const others = await query<{ user_id: string }>(`SELECT user_id FROM channel_members WHERE channel_id = $1 AND user_id <> $2`, [channelId, client.userId]);
  for (const { user_id } of others) {
    const title = `${caller?.display_name ?? "Someone"} started a call`;
    const notification = await notificationsRepo.createNotice({ userId: user_id, actorId: client.userId, channelId, title, preview: "Open the conversation to join." });
    await emit("notification.created", notification, { userIds: [user_id] });
  }
}

async function leaveCall(client: Client, channelId: string): Promise<void> {
  client.calls.delete(channelId);
  if (await callsRepo.leave(channelId, client.userId, client.socketId)) {
    await emit("call.state", { channelId, participants: await callsRepo.participants(channelId) }, { channelId });
  }
}

/**
 * Calls. A person can only join a call in a channel they are in, can only signal people in the same call,
 * and only from the connection they joined on. Media goes between browsers; this relays small setup messages.
 */
async function handleCallFrame(client: Client, event: string, payload: unknown): Promise<void> {
  const body = (payload ?? {}) as { channelId?: unknown; to?: unknown; data?: unknown };
  const channelId = typeof body.channelId === "string" ? body.channelId : "";
  if (!channelId) return;

  if (event === "call.join") {
    if (!client.channelIds.has(channelId)) return sendTo(client, "call.error", { channelId, code: "not_member" });
    if (client.calls.size >= 1 && !client.calls.has(channelId)) return sendTo(client, "call.error", { channelId, code: "already_in_call" });
    if (!(await callsRepo.join(channelId, client.userId, client.socketId))) return sendTo(client, "call.error", { channelId, code: "full" });
    client.calls.add(channelId);
    const participants = await callsRepo.participants(channelId);
    await emit("call.state", { channelId, participants }, { channelId });
    if (participants.length === 1) void notifyCallStarted(client, channelId).catch((error) => console.error("[ws] call notice failed:", String(error)));
    return;
  }
  if (event === "call.leave") return leaveCall(client, channelId);

  // call.signal
  const to = typeof body.to === "string" ? body.to : "";
  if (!to || to === client.userId || !validSignal(body.data)) return;
  if (!client.calls.has(channelId) || !(await callsRepo.isIn(channelId, client.userId, client.socketId))) return;
  if (!(await callsRepo.has(channelId, to))) return;
  await emit("call.signal", { channelId, from: client.userId, data: body.data }, { userIds: [to] });
}

async function main() {
  installJsonConsole("ws");
  assertProductionConfig();
  const httpServer = createServer((request, response) => {
    if (request.url === "/health") {
      // Nothing about load or who is connected: this port is reachable by anyone.
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(426);
    response.end("Upgrade required");
  });

  const wss = new WebSocketServer({
    server: httpServer,
    // The library default is 100 MiB per frame, held in memory.
    maxPayload: MAX_SIGNAL_FRAME_BYTES,
    // Refused during the handshake, before a socket exists: a page on another
    // origin must not be able to open this connection with the visitor's cookie.
    verifyClient: (info: { origin?: string }) => originAllowed(info.origin),
  });

  // A malformed or oversized frame makes the library emit "error" on that one
  // connection. With no listener Node treats it as fatal, so a single bad frame
  // from any client used to take the whole gateway down for everyone.
  wss.on("error", (error) => console.error("[ws] server error:", String(error)));

  wss.on("connection", async (socket, request) => {
    // Attached first, before anything is awaited: an error during sign-in checks
    // must be absorbed too. The library closes the socket itself (1009 for too
    // big, 1002 for a protocol error) after emitting.
    socket.on("error", (error) => console.error("[ws] socket error:", (error as Error).message));
    // Sign-in has a deadline, and any failure closes the socket: one that is neither authenticated nor
    // counted must never be left open (a script could otherwise hold thousands of them).
    const auth = await Promise.race([
      authenticate(request.headers.cookie).catch((error) => {
        console.error("[ws] sign-in check failed:", String(error));
        return null;
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), AUTH_DEADLINE_MS)),
    ]);

    if (!auth) {
      socket.close(4001, "Unauthorized");
      return;
    }
    const { userId, sessionId } = auth;

    if (clients.size >= MAX_SOCKETS_TOTAL || [...clients].filter((c) => c.userId === userId).length >= MAX_SOCKETS_PER_USER) {
      socket.close(4008, "Too many connections");
      return;
    }

    // Registered and counted from the first instant, with its listeners attached
    // before anything is awaited. They used to be attached after the lookups
    // below, so frames sent in that window were dropped (the flood limit never
    // saw them) and a socket that closed during it was never cleaned up, leaving
    // a phantom entry that counted against the connection caps.
    const client: Client = {
      socket,
      userId,
      channelIds: new Set(),
      workspaceId: "",
      isGuest: false,
      isAlive: true,
      sessionId,
      frames: 0,
      windowStart: Date.now(),
      socketId: randomUUID(),
      calls: new Set(),
      signals: 0,
      signalWindowStart: Date.now(),
    };
    clients.add(client);
    let ready = false;

    socket.on("pong", () => {
      client.isAlive = true;
    });

    socket.on("message", async (raw) => {
      // Each frame fans out through Redis, so a flood from one socket would be
      // amplified to everyone in the channel.
      const now = Date.now();
      const text = raw.toString();
      // The frame is read first and the allowance chosen from the event it really names: looking at the raw text is not enough, because
      // JSON.parse reads the LAST of two "event" keys and decodes escapes (\u0065vent), so text that looks like a call signal can be a
      // typing notice. (The transport already caps every frame at the signal size.)
      let frame: { event?: unknown; payload?: unknown } | null = null;
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) frame = parsed as { event?: unknown; payload?: unknown };
      } catch {
        /* malformed: counted below as an ordinary frame, then ignored */
      }
      // Only a call signal may be bigger than a typing notice, and it has its own, larger allowance.
      if (frame?.event === "call.signal") {
        if (now - client.signalWindowStart >= 1_000) {
          client.signalWindowStart = now;
          client.signals = 0;
        }
        if (++client.signals > MAX_SIGNALS_PER_SECOND) {
          socket.close(4029, "Slow down");
          return;
        }
      } else {
        if (text.length > MAX_FRAME_BYTES) {
          socket.close(1009, "Frame too big");
          return;
        }
        if (now - client.windowStart >= 1_000) {
          client.windowStart = now;
          client.frames = 0;
        }
        if (++client.frames > MAX_FRAMES_PER_SECOND) {
          socket.close(4029, "Slow down");
          return;
        }
      }
      if (!ready) return; // still loading who this is; nothing to relay yet
      if (!frame) return;
      try {
        if (frame.event === "call.join" || frame.event === "call.leave" || frame.event === "call.signal") {
          await handleCallFrame(client, frame.event, frame.payload);
          return;
        }
        // Typing is the only client-originated event, and it is relayed rather
        // than stored — the sender is taken from the session, never the frame.
        if (frame.event === "typing.started" || frame.event === "typing.stopped") {
          const payload = frame.payload as { channelId?: string };
          if (!payload?.channelId || !client.channelIds.has(payload.channelId)) return;

          await redis.publish(
            REALTIME_CHANNEL,
            JSON.stringify({
              event: frame.event,
              seq: await redis.incr("helix:seq"),
              emittedAt: new Date().toISOString(),
              payload: { channelId: payload.channelId, userId },
              audience: { channelId: payload.channelId },
              origin: userId,
            }),
          );
        }
      } catch {
        /* malformed frame — ignore rather than dropping the connection */
      }
    });

    socket.on("close", async () => {
      try {
      clients.delete(client);
      for (const channelId of [...client.calls]) await leaveCall(client, channelId).catch((error) => console.error("[ws] could not leave a call:", String(error)));
      // Still connected to this gateway or to another one: not offline.
      const elsewhere = await connectionClosed(userId, client.socketId); // always: this connection's own entry must go
      const stillConnected = [...clients].some((other) => other.userId === userId) || elsewhere > 0;
      if (stillConnected) return;

      await redis.del(presenceKey(userId));
      await query(`UPDATE users SET presence = 'offline' WHERE id = $1`, [userId]);
      await redis.publish(
        REALTIME_CHANNEL,
        JSON.stringify({
          event: "user.offline",
          seq: await redis.incr("helix:seq"),
          emittedAt: new Date().toISOString(),
          payload: { userId, status: "offline" },
          audience: { workspaceId: client.workspaceId },
        }),
      );
      } catch (error) {
        // A database or Redis hiccup while announcing someone left must not
        // become an unhandled rejection, which also stops the process.
        console.error("[ws] could not announce disconnect:", String(error));
      }
    });

    try {
      const [channelIds, workspaceId, guest] = await Promise.all([channelsFor(userId), workspaceOf(userId), isGuest(userId)]);
      client.channelIds = channelIds;
      client.workspaceId = workspaceId;
      client.isGuest = guest;
      // Gone already? The close handler has run; announcing "online" now would
      // leave them shown as online with nobody connected.
      if (socket.readyState !== socket.OPEN) return;
      ready = true;
      await connectionAlive(userId, client.socketId);

      await redis.set(presenceKey(userId), "online", "EX", 120);
      await query(`UPDATE users SET presence = 'online', last_active_at = now() WHERE id = $1`, [userId]);
      await redis.publish(
        REALTIME_CHANNEL,
        JSON.stringify({
          event: "user.online",
          seq: await redis.incr("helix:seq"),
          emittedAt: new Date().toISOString(),
          payload: { userId, status: "online" },
          audience: { workspaceId: client.workspaceId },
        }),
      );
    } catch (error) {
      console.error("[ws] could not set up a connection:", String(error));
      socket.close(1011, "Server error");
    }
  });

  // Fan events from Redis out to the sockets this process owns.
  const subscriber = createSubscriber();
  await subscriber.subscribe(REALTIME_CHANNEL);
  subscriber.on("message", (_channel, raw) => {
    let envelope: {
      event?: string;
      audience?: { userIds?: string[]; channelId?: string; workspaceId?: string };
      origin?: string;
      payload?: unknown;
    };
    try {
      envelope = JSON.parse(raw);
    } catch {
      return;
    }
    // Valid JSON is not necessarily an event: `null`, a number or a list would throw on the first property read.
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return;
    if (envelope.audience !== undefined && (!envelope.audience || typeof envelope.audience !== "object" || Array.isArray(envelope.audience))) return;
    if (envelope.audience?.userIds !== undefined && !Array.isArray(envelope.audience.userIds)) return;

    // Membership is cached for the life of a connection, so a member added to a
    // channel would receive nothing from it until they reloaded. Re-read the
    // set for anyone the change names.
    if (envelope.event === "channel.membership") {
      const affected = envelope.audience?.userIds;
      for (const client of clients) {
        // Named people, or (for a change addressed to a channel) the people who are in it: not every connection on the gateway.
        const isNamed = affected ? affected.includes(client.userId) : false;
        if (!isNamed && !shouldDeliver(client, envelope.audience ?? {})) continue;
        // Cut off at once, then re-read: if this change removed the person from the channel, nothing more may reach them while the
        // database is being asked (the re-read puts the channel back if they are still in it).
        const changed = (envelope.payload as { channelId?: unknown } | null)?.channelId;
        if (isNamed && typeof changed === "string") client.channelIds.delete(changed);
        void channelsFor(client.userId)
          .then(async (channelIds) => {
            client.channelIds = channelIds;
            // Removed from a channel: out of its call too.
            for (const channelId of [...client.calls]) if (!channelIds.has(channelId)) await leaveCall(client, channelId);
          })
          .catch(() => undefined);
      }
    }

    for (const client of clients) {
      if (envelope.origin === client.userId) continue; // don't echo to the sender
      if (!shouldDeliver(client, envelope.audience ?? {})) continue;
      if (client.socket.readyState === client.socket.OPEN) client.socket.send(raw);
    }
  });

  // Drop sockets that stop answering rather than leaking them.
  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.isAlive) {
        client.socket.terminate();
        clients.delete(client);
        continue;
      }
      client.isAlive = false;
      client.socket.ping();
      void connectionAlive(client.userId, client.socketId).catch(() => undefined);
      // Signing out, a password change or a deactivation ends the session; the
      // socket it opened must end too, not keep receiving messages.
      void sessionUser(client.sessionId)
        .then((still) => {
          if (!still) {
            client.socket.close(4001, "Signed out");
            clients.delete(client);
          }
        })
        .catch(() => undefined);
    }
  }, HEARTBEAT_MS);

  httpServer.listen(env.wsPort, env.wsHost, () => {
    console.log(`[ws] listening on ${env.wsHost ?? ""}:${env.wsPort}`);
  });

  // The only long-running process besides the web server, so scheduled work
  // lives here rather than in a separate one nobody would remember to start.
  const stopRetention = startRetentionJob();
  const stopDirectorySync = startDirectorySyncJob();
  const stopScheduled = startScheduledMessagesJob();
  const stopGuestExpiry = startGuestExpiryJob();
  const stopWorkflowJoins = startWorkflowJoinsJob();
  const stopWorkflowSchedule = startWorkflowScheduleJob();
  const stopJobs = () => {
    stopWorkflowSchedule();
    stopWorkflowJoins();
    stopGuestExpiry();
    stopScheduled();
    stopRetention();
    stopDirectorySync();
  };

  const shutdown = async () => {
    clearInterval(heartbeat);
    stopJobs();
    wss.close();
    httpServer.close();
    await subscriber.quit();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// One misbehaving connection or one failed query must not stop the gateway for
// everyone else; log it and keep serving.
process.on("unhandledRejection", (reason) => console.error("[ws] unhandled rejection:", String(reason)));
process.on("uncaughtException", (error) => console.error("[ws] uncaught exception:", error));

main().catch((error) => {
  console.error("[ws] failed to start", error);
  process.exit(1);
});
