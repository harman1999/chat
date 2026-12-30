import { env } from "../env";
import { UnavailableError } from "./busy";
import { increment, logThrottled } from "./metrics";
import { clientIpFromHeaders, limitKeyFor } from "./client-ip";
import { sessionIdFor } from "./session-token";
import { redis, sessionKey } from "./redis";
import { bearerToken } from "./bearer";
import { hashSecret } from "./secrets";
import { query } from "../db/client";

export interface RateLimitRule {
  /** Requests allowed per window. */
  limit: number;
  windowSeconds: number;
  /** Bucket by caller identity (session, else IP) or strictly by IP. */
  scope?: "identity" | "ip";
  /** Distinguishes buckets when several routes share a scope. */
  name?: string;
  /**
   * What to do when Redis cannot be reached. Default: carry on, so a Redis outage does not
   * take the whole app down (and say so loudly). Set it on limits that stand between a guesser
   * and an account — with them off, the lockout and the attempt counters are gone — and the
   * request is refused with a 503 instead (UnavailableError).
   */
  failClosed?: boolean;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** The Redis key of one bucket, so code that inspects or clears it need not spell it out. */
export function bucketKey(rule: RateLimitRule, identity: string): string {
  return `ratelimit:${rule.name ?? "default"}:${identity}`;
}

/**
 * Fixed-window counter in Redis.
 *
 * Deliberately not a sliding window: a fixed window is two commands and is
 * accurate enough to stop credential stuffing and runaway clients. It lives in
 * the `handler()` wrapper rather than Next middleware because middleware runs on
 * the Edge runtime, where ioredis cannot connect.
 */
const COUNT_AND_EXPIRE = "local c = redis.call('INCR', KEYS[1]); if c == 1 or redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return c";

export async function consume(
  request: Request | undefined,
  rule: RateLimitRule,
  /** Overrides the derived identity — used to bucket sign-ins by account. */
  subject?: string,
): Promise<RateLimitResult> {
  const identity = subject ?? (await identify(request, rule.scope ?? "identity"));
  const ruleName = rule.name ?? "default";
  const bucket = bucketKey(rule, identity);

  try {
    // One atomic step: counted and given its expiry together. As two calls, a crash between them left a
    // counter that never expired, blocking that person or address for good.
    const count = Number(await redis.eval(COUNT_AND_EXPIRE, 1, bucket, rule.windowSeconds));

    if (count > rule.limit) {
      const ttl = await redis.ttl(bucket);
      increment("ratelimit.rejected", ruleName);
      return { allowed: false, remaining: 0, retryAfterSeconds: ttl > 0 ? ttl : rule.windowSeconds };
    }
    increment("ratelimit.allowed", ruleName);
    return { allowed: true, remaining: rule.limit - count, retryAfterSeconds: 0 };
  } catch (error) {
    if (rule.failClosed) return refuseWhileRedisDown(ruleName, error);
    // Redis being unavailable must not take the API down with it — but failing
    // open means every limit silently stops applying, which is exactly the
    // state an operator needs told about rather than left to infer.
    increment("ratelimit.degraded", ruleName);
    logThrottled("ratelimit-degraded", 60_000, () =>
      `[ratelimit] Redis unavailable — limits are failing OPEN: ${String(error)}`,
    );
    return { allowed: true, remaining: rule.limit, retryAfterSeconds: 0 };
  }
}

/**
 * For limits that guard against guessing: with no way to count attempts there is no lockout and
 * no attempt limit, so the request is refused (a 503, see UnavailableError) rather than allowed.
 */
function refuseWhileRedisDown(ruleName: string, error: unknown): never {
  increment("ratelimit.unavailable", ruleName);
  logThrottled("ratelimit-unavailable", 60_000, () =>
    `[ratelimit] Redis unavailable — sign-in and other guess-sensitive routes are REFUSING requests (503) until it is back: ${String(error)}`,
  );
  throw new UnavailableError();
}

/** Clears a bucket — used after a successful sign-in so one typo isn't punished. */
export async function reset(
  request: Request | undefined,
  rule: RateLimitRule,
  subject?: string,
): Promise<void> {
  const identity = subject ?? (await identify(request, rule.scope ?? "identity"));
  await redis.del(bucketKey(rule, identity)).catch(() => undefined);
}

/**
 * Whether the bucket still has room, without spending from it. For paths that
 * count only failures: check first, and `penalise` after one. (Using `consume` for
 * the check as well would count every failure twice.)
 */
export async function peek(
  request: Request | undefined,
  rule: RateLimitRule,
  subject?: string,
): Promise<RateLimitResult> {
  const identity = subject ?? (await identify(request, rule.scope ?? "identity"));
  const bucket = bucketKey(rule, identity);
  try {
    const count = Number(await redis.get(bucket)) || 0;
    if (count >= rule.limit) {
      const ttl = await redis.ttl(bucket);
      return { allowed: false, remaining: 0, retryAfterSeconds: ttl > 0 ? ttl : rule.windowSeconds };
    }
    return { allowed: true, remaining: rule.limit - count, retryAfterSeconds: 0 };
  } catch (error) {
    if (rule.failClosed) return refuseWhileRedisDown(rule.name ?? "default", error);
    // Same stance as `consume`: the rest of the app keeps working without the limit.
    return { allowed: true, remaining: rule.limit, retryAfterSeconds: 0 };
  }
}

/** Gives back one spend (a reservation that turned out not to be a failure, such as a directory that could not be reached). */
export async function refund(rule: RateLimitRule, subject: string): Promise<void> {
  await redis
    .eval("local c = tonumber(redis.call('GET', KEYS[1])); if c and c > 0 then return redis.call('DECR', KEYS[1]) end return 0", 1, bucketKey(rule, subject))
    .catch(() => undefined);
}

/**
 * Records a spend, for paths that only count failures. `remaining` is 0 on the
 * failure that fills the bucket — the moment the account becomes locked.
 */
export async function penalise(
  request: Request | undefined,
  rule: RateLimitRule,
  subject?: string,
): Promise<RateLimitResult> {
  return consume(request, rule, subject);
}

async function identify(request: Request | undefined, scope: "identity" | "ip"): Promise<string> {
  // "unknown" when no trusted proxy is configured: such callers share one
  // address-scoped bucket rather than each getting a fresh one by lying.
  const rawIp = request && clientIpFromHeaders(request.headers);
  const ip = rawIp ? limitKeyFor(rawIp) : "unknown";

  if (scope === "ip") return `ip:${ip}`;

  let cookieToken: string | undefined;
  try {
    // Loaded when needed, not at start-up: the command-line tools share this file
    // but run outside Next.js, where this module does not exist.
    const { cookies } = await import("next/headers");
    cookieToken = (await cookies()).get(env.sessionCookie)?.value;
  } catch {
    /* outside a request context — fall through to IP */
  }
  return identityFor({ ip, bearer: bearerToken(request?.headers.get("authorization")), cookieToken });
}

/**
 * The bucket a caller is counted in. Someone who is signed in is counted as themselves (so a whole office behind one address
 * does not share an allowance), but only when what they sent is a live session or token: a cookie or a bearer token that
 * belongs to nothing must not give the caller a fresh, empty bucket each time it changes (a random cookie value per request
 * would otherwise lift every limit, and a bot's token plus a junk cookie would be counted under the junk). A token that is
 * checked first is the one that signs the request in, so it is the one that is counted.
 */
export async function identityFor(who: { ip: string; bearer?: string | null; cookieToken?: string | null }): Promise<string> {
  try {
    if (who.bearer?.startsWith("hlx_") && who.bearer.length <= 200 && (await tokenIsLive(who.bearer, who.ip))) return `token:${hashSecret(who.bearer)}`;
    const token = who.cookieToken;
    // The hash, never the cookie itself: a bucket name is a Redis key, and keys
    // can be listed — they must not spell out live session tokens.
    if (token && token.length <= 200) {
      const id = sessionIdFor(token);
      if ((await redis.exists(sessionKey(id))) === 1) return `session:${id}`;
      // Redis only caches "this session is alive" (after a restart or an eviction the key is gone while the person is still signed in):
      // ask the database, as sign-in does, so a whole office is not counted as one address meanwhile. A made-up cookie costs this query
      // only a few times a minute per address.
      if ((await mayProbe(who.ip)) && (await sessionIsLive(id))) return `session:${id}`;
    }
  } catch {
    /* Redis or the database is unreachable: count by address rather than not at all */
  }
  return `ip:${who.ip}`;
}

/**
 * How many times a minute one address may make us look a credential up in the database to find out whether it is real. Real ones are
 * remembered (a token for a minute; a session in Redis), so a person or a bot asks once; an address sending a stream of made-up
 * cookies or tokens is counted by address after this many and costs nothing more.
 */
const PROBES_PER_MINUTE = 120;
async function mayProbe(ip: string): Promise<boolean> {
  const key = `rl:probe:${ip}`;
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 60);
  return n <= PROBES_PER_MINUTE;
}

async function sessionIsLive(sessionId: string): Promise<boolean> {
  const rows = await query<{ ok: boolean }>(
    `SELECT true AS ok FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now() AND u.account_status <> 'deactivated'`,
    [sessionId],
  );
  return rows.length > 0;
}

/**
 * Whether a bot or OAuth token is currently valid, by the same conditions sign-in applies (an active account, a workspace that is not
 * archived, an app of the account's own workspace). A yes is remembered for a minute (a revoked token is refused by the sign-in itself).
 */
async function tokenIsLive(token: string, ip: string): Promise<boolean> {
  const hash = hashSecret(token);
  const key = `rl:token-live:${hash}`;
  if ((await redis.get(key)) === "1") return true;
  if (!(await mayProbe(ip))) return false;
  const rows = await query<{ ok: boolean }>(
    `SELECT true AS ok FROM integration_tokens t
       JOIN users u ON u.id = t.user_id AND u.workspace_id = t.workspace_id AND u.is_bot AND u.account_status = 'active'
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.id = u.workspace_id AND w.archived_at IS NOT NULL)
     UNION ALL
     SELECT true FROM oauth_access_tokens t
       JOIN users u ON u.id = t.user_id AND u.account_status = 'active'
       JOIN oauth_apps a ON a.id = t.app_id AND a.workspace_id = u.workspace_id
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()
        AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.id = u.workspace_id AND w.archived_at IS NOT NULL)
     LIMIT 1`,
    [hash],
  );
  if (rows.length === 0) return false;
  await redis.set(key, "1", "EX", 60);
  return true;
}

/** Applied to every route that does not name its own rule. */
export const DEFAULT_RULE: RateLimitRule = {
  limit: 300,
  windowSeconds: 60,
  scope: "identity",
  name: "default",
};

/**
 * Sign-in uses two buckets, because one is always wrong.
 *
 * Per-account is the credential-stuffing defence and can be tight. Per-IP has
 * to be loose: a whole office behind one NAT shares an address, and a tight IP
 * bucket locks out colleagues for someone else's typo. Only *failed* attempts
 * are counted, so normal sign-ins never approach either limit.
 *
 * This is also the account lockout: ten wrong passwords in fifteen minutes lock
 * the account until the window ends (and the person is emailed). A successful
 * password reset lifts it at once.
 */
export const LOGIN_ACCOUNT_RULE: RateLimitRule = {
  limit: 10,
  windowSeconds: 900,
  scope: "identity",
  name: "login:account",
  failClosed: true,
};

/**
 * Every sign-in request from one address counts here, successful or not — this is a flood
 * guard, not the guessing defence (that is the per-account bucket, the sign-in puzzle and
 * two-factor). It must be far above what a whole office sharing one address does at 9 am:
 * a load test with 500 people behind one address found the earlier limit of 100 per five
 * minutes refused two thirds of them. 3000 per five minutes is 10 a second, about what the
 * password hashing can serve anyway.
 */
export const LOGIN_IP_RULE: RateLimitRule = {
  limit: 3000,
  windowSeconds: 300,
  scope: "ip",
  name: "login:ip",
  failClosed: true,
};

/**
 * Second-factor codes are six digits, so guessing has to be made impractical
 * rather than merely slow. Per account (across every challenge, because someone
 * holding the password can always ask for a fresh one) and, looser, per address.
 */
export const TWO_FACTOR_ACCOUNT_RULE: RateLimitRule = {
  limit: 10,
  windowSeconds: 900,
  scope: "identity",
  name: "mfa:account",
  failClosed: true,
};

export const TWO_FACTOR_IP_RULE: RateLimitRule = {
  limit: 60,
  windowSeconds: 300,
  scope: "ip",
  name: "mfa:ip",
  failClosed: true,
};

/** Password change re-hashes on every attempt, so it is cheap to abuse. */
export const PASSWORD_RULE: RateLimitRule = {
  limit: 5,
  windowSeconds: 300,
  scope: "identity",
  name: "password",
  failClosed: true,
};

/**
 * "Forgot password" sends mail to whoever is named, so it is limited per
 * address (to stop someone flooding one inbox) and per IP (to stop one caller
 * sweeping many addresses).
 */
export const FORGOT_ACCOUNT_RULE: RateLimitRule = {
  limit: 3,
  windowSeconds: 900,
  scope: "identity",
  name: "forgot:account",
  failClosed: true,
};

export const FORGOT_IP_RULE: RateLimitRule = {
  limit: 20,
  windowSeconds: 900,
  scope: "ip",
  name: "forgot:ip",
  failClosed: true,
};

/** Offering a channel to another workspace names that workspace by address, so an answer of "no such workspace" must not be a free guessing game. */
export const SHARE_OFFER_RULE: RateLimitRule = {
  limit: 10,
  windowSeconds: 3600,
  scope: "identity",
  name: "share-offer",
};

/** Creating an invite can send up to 20 emails, so creating them is limited. */
export const INVITE_RULE: RateLimitRule = {
  limit: 10,
  windowSeconds: 3600,
  scope: "identity",
  name: "invite",
};

/** Starting or finishing a single sign-on attempt; both redirect, so by IP only. */
export const SSO_RULE: RateLimitRule = {
  limit: 60,
  windowSeconds: 300,
  scope: "ip",
  name: "sso",
};

/** A message's link previews may mean fetching pages from outside, so this is kept modest. */
export const LINK_PREVIEW_RULE: RateLimitRule = {
  limit: 120,
  windowSeconds: 60,
  scope: "identity",
  name: "link-previews",
};

/** Each call is a paid request to an outside translator. */
export const TRANSLATE_RULE: RateLimitRule = {
  limit: 60,
  windowSeconds: 60,
  scope: "identity",
  name: "translate",
};

/** Search runs four queries per call. */
export const SEARCH_RULE: RateLimitRule = {
  limit: 60,
  windowSeconds: 60,
  scope: "identity",
  name: "search",
};

/** A compliance export reads every message in the range; a few an hour is plenty. */
export const EXPORT_RULE: RateLimitRule = {
  limit: 10,
  windowSeconds: 3600,
  scope: "identity",
  name: "compliance-export",
};

/** Uploads buffer the whole body in memory. */
export const UPLOAD_RULE: RateLimitRule = {
  limit: 30,
  windowSeconds: 60,
  scope: "identity",
  name: "upload",
};

/**
 * Wrong directory passwords, per person. Every failed attempt here is also a failed attempt
 * in the company directory, and Active Directory commonly locks an account after 5 — for
 * everything the person uses, not just Helix. So the directory is asked at most this many
 * times with a wrong password per window; beyond that it is not contacted at all (and Helix's
 * own lockout, which is more generous, still applies to the rest).
 */
export const LDAP_ATTEMPT_RULE: RateLimitRule = { limit: 4, windowSeconds: 900, scope: "identity", name: "login:ldap", failClosed: true };

/** The "test the connection" and "try a person" buttons: pressed over and over while tuning a directory's settings. */
export const LDAP_TEST_RULE: RateLimitRule = { limit: 40, windowSeconds: 300, scope: "identity", name: "ldap-test" };

/**
 * An identity provider's calls to the SCIM endpoints: a first sync of a large directory is
 * thousands of requests, so this is generous — but per provider token, not per address, and
 * bounded. Wrong tokens are limited per address, hard.
 */
export const SCIM_RULE: RateLimitRule = { limit: 1_000, windowSeconds: 60, scope: "identity", name: "scim" };
export const SCIM_AUTH_FAILURE_RULE: RateLimitRule = { limit: 30, windowSeconds: 60, scope: "ip", name: "scim:auth-failure", failClosed: true };
