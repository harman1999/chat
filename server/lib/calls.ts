import { redis } from "./redis";

/**
 * Who is in a channel's call. One call per channel (a "huddle" in a channel, a call in a direct message),
 * kept in Redis so the web process can show who is in it. Media never passes through the server: people
 * connect to each other (a mesh), so the number in one call is capped.
 */
export const MAX_PARTICIPANTS = 8;
/** The biggest signalling message (a session description with video is a few KB). */
export const MAX_SIGNAL_BYTES = 16 * 1024;

const rosterKey = (channelId: string) => `helix:call:${channelId}`;
/** A call nobody left properly (the process died) clears itself after this long. */
const ROSTER_TTL_SECONDS = 6 * 3600;

// Adds (or replaces) the person unless the call is full. Returns 1 when added or replaced, 0 when full.
const JOIN = `
local key, user, socket, max = KEYS[1], ARGV[1], ARGV[2], tonumber(ARGV[3])
if redis.call('HEXISTS', key, user) == 0 and redis.call('HLEN', key) >= max then return 0 end
redis.call('HSET', key, user, socket)
redis.call('EXPIRE', key, tonumber(ARGV[4]))
return 1`;

// Removes the person only if this socket is the one that joined (a newer tab may have taken over).
const LEAVE = `
if redis.call('HGET', KEYS[1], ARGV[1]) == ARGV[2] then redis.call('HDEL', KEYS[1], ARGV[1]) return 1 end
return 0`;

export const callsRepo = {
  /** Joins; false when the call is full. A person is in a call once: joining from another tab takes over. */
  async join(channelId: string, userId: string, socketId: string): Promise<boolean> {
    return (await redis.eval(JOIN, 1, rosterKey(channelId), userId, socketId, MAX_PARTICIPANTS, ROSTER_TTL_SECONDS)) === 1;
  },

  /** Leaves, but only if `socketId` is the connection the person joined with. True if they were removed. */
  async leave(channelId: string, userId: string, socketId: string): Promise<boolean> {
    return (await redis.eval(LEAVE, 1, rosterKey(channelId), userId, socketId)) === 1;
  },

  async participants(channelId: string): Promise<string[]> {
    return (await redis.hkeys(rosterKey(channelId))).sort();
  },

  /** Whether this exact connection is in the call. */
  async isIn(channelId: string, userId: string, socketId: string): Promise<boolean> {
    return (await redis.hget(rosterKey(channelId), userId)) === socketId;
  },

  /** Whether the person is in the call at all (on any connection), for addressing a signal. */
  async has(channelId: string, userId: string): Promise<boolean> {
    return (await redis.hexists(rosterKey(channelId), userId)) === 1;
  },
};

/** What a signal may carry: a session description or an ICE candidate, small, and nothing else. */
export function validSignal(data: unknown): data is { type?: string; sdp?: string; candidate?: unknown } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (JSON.stringify(data).length > MAX_SIGNAL_BYTES) return false;
  const signal = data as { type?: unknown; sdp?: unknown; candidate?: unknown };
  if (signal.type === "offer" || signal.type === "answer" || signal.type === "pranswer") return typeof signal.sdp === "string";
  if ("candidate" in signal) return signal.candidate === null || typeof signal.candidate === "object" || typeof signal.candidate === "string";
  return false;
}
