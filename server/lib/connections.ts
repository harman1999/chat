import { redis } from "./redis";

/**
 * Who has a live connection, across every gateway process. Each connection is an entry in a per-person
 * sorted set scored by when it was last known alive, so one gateway closing a person's connection does not
 * make them "offline" while they are still connected to another. An entry nobody refreshed for
 * STALE_MS (its gateway died) no longer counts.
 */
export const STALE_MS = 120_000;
const key = (userId: string) => `helix:conns:${userId}`;

/** A connection opened, or is still alive (call again on every heartbeat). */
export async function connectionAlive(userId: string, socketId: string): Promise<void> {
  await redis.zadd(key(userId), Date.now(), socketId);
  await redis.expire(key(userId), Math.ceil((STALE_MS * 3) / 1000));
}

/** A connection closed. Returns how many other live connections the person still has, on any gateway. */
export async function connectionClosed(userId: string, socketId: string): Promise<number> {
  await redis.zrem(key(userId), socketId);
  await redis.zremrangebyscore(key(userId), "-inf", Date.now() - STALE_MS);
  return redis.zcard(key(userId));
}
