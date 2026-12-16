import Redis from "ioredis";
import { env } from "../env";

/**
 * Redis carries three things: session lookups, presence (which expires on its
 * own), and the pub/sub channel that fans realtime events out across every
 * WebSocket process.
 */
const globalForRedis = globalThis as unknown as { helixRedis?: Redis };

export const redis =
  globalForRedis.helixRedis ??
  new Redis(env.redisUrl, {
    maxRetriesPerRequest: 3,
    lazyConnect: false,
    // A command stuck on a half-dead connection must fail in seconds, not hang the request.
    commandTimeout: 3_000,
  });

if (process.env.NODE_ENV !== "production") globalForRedis.helixRedis = redis;

export const REALTIME_CHANNEL = "helix:events";

/** A separate connection: a subscriber cannot issue normal commands. */
export function createSubscriber(): Redis {
  return new Redis(env.redisUrl, { maxRetriesPerRequest: 3 });
}

export const presenceKey = (userId: string) => `presence:${userId}`;
export const sessionKey = (sessionId: string) => `session:${sessionId}`;

/**
 * Whether an error means Redis itself could not be reached (down, restarting, or the
 * connection stuck), as opposed to a bug. Request handlers answer these with a clean 503.
 */
export function isRedisUnavailable(error: unknown): boolean {
  const seen = new Set<unknown>();
  const check = (e: unknown): boolean => {
    if (!e || typeof e !== "object" || seen.has(e)) return false;
    seen.add(e);
    const { name = "", message = "", code = "" } = e as { name?: string; message?: string; code?: string };
    if (name === "MaxRetriesPerRequestError") return true;
    if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND/.test(String(code))) return true;
    if (/Connection is closed|Command timed out|Stream isn't writeable|Redis is already connecting|connect ECONNREFUSED/i.test(message)) return true;
    const inner = (e as { errors?: unknown[] }).errors;
    return Array.isArray(inner) && inner.length > 0 && inner.every(check);
  };
  return check(error);
}
