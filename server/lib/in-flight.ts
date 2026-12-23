import { randomUUID } from "node:crypto";
import { env } from "../env";
import { MAX_UPLOAD_BYTES } from "../../src/lib/upload-limit";
import { increment, logThrottled } from "./metrics";
import { redis } from "./redis";

/**
 * A cap on uploads in flight.
 *
 * An upload is held whole in memory while it is read and scanned (about twice its size), and the rate limit counts
 * requests per minute, not how many are running at once. One signed-in person could start dozens of large uploads in
 * parallel and take the server down. So two things are limited, across every web process (the counts live in Redis):
 *
 *  - how many uploads one person may have running at once (a browser sends them one after another, so 3 is generous);
 *  - how many declared bytes are being received in total, so a few big files or many small ones both fit, but not enough
 *    to run the host out of memory.
 *
 * A lease expires on its own after `LEASE_MS`, so a process that dies mid-upload cannot hold its place forever. If Redis
 * cannot be reached the counts fall back to this process alone (still a cap, only no longer shared): losing Redis must not
 * turn the protection off.
 */

export interface InFlightLimits {
  perUser: number;
  budgetBytes: number;
}

export type Refusal = "user_cap" | "budget";

export interface Lease {
  release(): Promise<void>;
}

/** Longer than Node's own limit for receiving one request (5 minutes), so a live upload never loses its place. */
export const LEASE_MS = 6 * 60_000;

interface Store {
  acquire(userId: string, token: string, sizeBytes: number, now: number, limits: InFlightLimits): Promise<Refusal | null>;
  release(userId: string, token: string, sizeBytes: number): Promise<void>;
}

/** The limits in force: the budget is never below one maximum-size upload, or that upload could never start. */
export function currentLimits(): InFlightLimits {
  const perUser = Number.isFinite(env.uploadMaxConcurrentPerUser) && env.uploadMaxConcurrentPerUser >= 1 ? Math.floor(env.uploadMaxConcurrentPerUser) : 3;
  const budget = Number.isFinite(env.uploadInFlightBudgetBytes) && env.uploadInFlightBudgetBytes > 0 ? env.uploadInFlightBudgetBytes : 300 * 1024 * 1024;
  return { perUser, budgetBytes: Math.max(budget, MAX_UPLOAD_BYTES) };
}

/* ------------------------------ one process ------------------------------ */

export function createMemoryStore(): Store {
  const perUser = new Map<string, Map<string, number>>(); // user -> token -> expiry
  const all = new Map<string, { size: number; expiry: number }>(); // token -> size and expiry
  const sweep = (now: number) => {
    for (const [token, entry] of all) if (entry.expiry <= now) all.delete(token);
    for (const [user, tokens] of perUser) {
      for (const [token, expiry] of tokens) if (expiry <= now) tokens.delete(token);
      if (tokens.size === 0) perUser.delete(user);
    }
  };
  return {
    async acquire(userId, token, sizeBytes, now, limits) {
      sweep(now);
      if ((perUser.get(userId)?.size ?? 0) >= limits.perUser) return "user_cap";
      let total = 0;
      for (const entry of all.values()) total += entry.size;
      if (total + sizeBytes > limits.budgetBytes) return "budget";
      const expiry = now + LEASE_MS;
      const tokens = perUser.get(userId) ?? new Map<string, number>();
      tokens.set(token, expiry);
      perUser.set(userId, tokens);
      all.set(token, { size: sizeBytes, expiry });
      return null;
    },
    async release(userId, token) {
      const tokens = perUser.get(userId);
      tokens?.delete(token);
      if (tokens && tokens.size === 0) perUser.delete(userId);
      all.delete(token);
    },
  };
}

/* --------------------------------- Redis --------------------------------- */

/**
 * One atomic step: forget what has expired, refuse if this person is at their limit or the total would pass the budget,
 * otherwise record the lease. Members of the total are "token|size", so the sum is read back from the set itself.
 * Returns 0 (allowed), 1 (person's limit) or 2 (budget).
 */
const ACQUIRE = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 1 end
local total = 0
for _, member in ipairs(redis.call('ZRANGE', KEYS[2], 0, -1)) do
  total = total + tonumber(string.match(member, '|(%d+)$') or '0')
end
if total + tonumber(ARGV[5]) > tonumber(ARGV[4]) then return 2 end
local expiry = tonumber(ARGV[1]) + tonumber(ARGV[2])
redis.call('ZADD', KEYS[1], expiry, ARGV[6])
redis.call('ZADD', KEYS[2], expiry, ARGV[6] .. '|' .. ARGV[5])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
redis.call('PEXPIRE', KEYS[2], ARGV[2])
return 0
`;

const userKey = (userId: string) => `inflight:upload:user:${userId}`;
const TOTAL_KEY = "inflight:upload:all";

const redisStore: Store = {
  async acquire(userId, token, sizeBytes, now, limits) {
    const code = Number(
      await redis.eval(ACQUIRE, 2, userKey(userId), TOTAL_KEY, now, LEASE_MS, limits.perUser, limits.budgetBytes, sizeBytes, token),
    );
    return code === 1 ? "user_cap" : code === 2 ? "budget" : null;
  },
  async release(userId, token, sizeBytes) {
    await redis.zrem(userKey(userId), token);
    await redis.zrem(TOTAL_KEY, `${token}|${sizeBytes}`);
  },
};

/* ------------------------------- the entry point ------------------------------- */

const localStore = createMemoryStore();

/**
 * Takes a place for one upload, or says why not. Always `release()` the lease when the upload is over, whatever its outcome.
 * `limits` and `store` exist so tests can use their own.
 */
export async function acquireUpload(
  userId: string,
  sizeBytes: number,
  limits: InFlightLimits = currentLimits(),
  store?: Store,
): Promise<{ lease: Lease } | { refused: Refusal }> {
  const token = randomUUID();
  const size = Math.max(0, Math.floor(sizeBytes));
  let used: Store = store ?? redisStore;
  let refused: Refusal | null;
  try {
    refused = await used.acquire(userId, token, size, Date.now(), limits);
  } catch (error) {
    if (store) throw error;
    increment("ratelimit.degraded", "upload-inflight");
    logThrottled("inflight-degraded", 60_000, () => `[uploads] Redis unavailable — the in-flight cap counts this process only: ${String(error)}`);
    used = localStore;
    refused = await used.acquire(userId, token, size, Date.now(), limits);
  }
  if (refused) {
    increment("ratelimit.rejected", `upload-inflight-${refused}`);
    return { refused };
  }
  const taken = used;
  return {
    lease: {
      release: async () => {
        // Release where it was taken; if Redis went away meanwhile, the lease simply expires there.
        await taken.release(userId, token, size).catch(() => undefined);
      },
    },
  };
}
