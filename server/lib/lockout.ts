import { queryOne } from "../db/client";
import { LDAP_ATTEMPT_RULE, LOGIN_ACCOUNT_RULE, TWO_FACTOR_ACCOUNT_RULE, bucketKey } from "./rate-limit";
import { redis } from "./redis";
import { notifyAdmins } from "./security-mail";

/**
 * Account lockout: seeing it, lifting it, and noticing when it looks like an attack.
 *
 * The lock itself is just a full rate-limit bucket (see rate-limit.ts): ten wrong
 * passwords, or ten wrong two-factor codes after the right password, within fifteen
 * minutes. Everything here reads or clears those buckets.
 */

const passwordBucket = (email: string) => bucketKey(LOGIN_ACCOUNT_RULE, `account:${email.toLowerCase()}`);
const twoFactorBucket = (userId: string) => bucketKey(TWO_FACTOR_ACCOUNT_RULE, `mfa:${userId}`);

/** Which of these people are locked out right now, for either reason. */
export async function lockedUserIds(users: { id: string; email: string }[]): Promise<Set<string>> {
  if (users.length === 0) return new Set();
  try {
    const pipeline = redis.pipeline();
    for (const user of users) {
      pipeline.get(passwordBucket(user.email));
      pipeline.get(twoFactorBucket(user.id));
    }
    const results = (await pipeline.exec()) ?? [];
    const locked = new Set<string>();
    users.forEach((user, index) => {
      const password = Number(results[index * 2]?.[1]) || 0;
      const code = Number(results[index * 2 + 1]?.[1]) || 0;
      // Full bucket = locked: the next attempt is refused before any checking.
      if (password >= LOGIN_ACCOUNT_RULE.limit || code >= TWO_FACTOR_ACCOUNT_RULE.limit) locked.add(user.id);
    });
    return locked;
  } catch {
    return new Set(); // Redis down: nothing is being enforced either
  }
}

/**
 * Lifts a lockout — after a password reset (the person has shown they can get in some
 * other way) or when an administrator unlocks the account. Clears both counters and the
 * "already emailed them" markers, so a later lockout is announced again.
 */
export async function liftLockout(userId: string): Promise<void> {
  try {
    const row = await queryOne<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [userId]);
    const keys = [twoFactorBucket(userId), `secmail:locked:${userId}`, `secmail:two_factor_locked:${userId}`];
    if (row) {
      keys.push(passwordBucket(row.email));
      keys.push(bucketKey(LDAP_ATTEMPT_RULE, `account:${row.email.toLowerCase()}`));
    }
    await redis.del(...keys);
  } catch (error) {
    console.error("[lockout] could not lift lockout:", String(error));
  }
}

const SPREAD_ACCOUNTS = 3;
const SPREAD_WINDOW_SECONDS = 3_600;
const REPEAT_TIMES = 3;
const REPEAT_WINDOW_SECONDS = 86_400;

/** Sends `alert` unless the same one went out recently — administrators need telling once, not per guess. */
async function once(key: string, seconds: number): Promise<boolean> {
  return (await redis.set(`lockalert:${key}`, "1", "EX", seconds, "NX")) === "OK";
}

/**
 * Called each time an account becomes locked. One lockout is usually a typo, so it only
 * reaches the person; administrators are told when it stops looking like one:
 *   - three different accounts locked within an hour (someone is trying many);
 *   - the same account locked three times in a day (someone keeps coming back);
 *   - a wrong two-factor code streak after a correct password (the password is known).
 */
export async function recordLockout(userId: string, kind: "password" | "two_factor"): Promise<void> {
  try {
    const who = await queryOne<{ workspace_id: string; display_name: string; email: string }>(
      `SELECT workspace_id, display_name, email FROM users WHERE id = $1 AND NOT is_bot`,
      [userId],
    );
    if (!who) return;
    const account = { name: who.display_name, email: who.email };
    const now = Date.now();

    // Distinct accounts in the last hour: a sorted set keyed by account, scored by time.
    const spreadKey = `lockouts:accounts:${who.workspace_id}`;
    await redis.zadd(spreadKey, now, userId);
    await redis.zremrangebyscore(spreadKey, 0, now - SPREAD_WINDOW_SECONDS * 1000);
    await redis.expire(spreadKey, SPREAD_WINDOW_SECONDS);

    // This account, in the last day.
    const repeatKey = `lockouts:repeat:${userId}`;
    const times = await redis.incr(repeatKey);
    if (times === 1) await redis.expire(repeatKey, REPEAT_WINDOW_SECONDS);

    if (kind === "two_factor" && (await once(`2fa:${userId}`, 3_600))) {
      await notifyAdmins(who.workspace_id, { kind: "two_factor_attack", account });
    }

    if (times >= REPEAT_TIMES && (await once(`repeat:${userId}`, REPEAT_WINDOW_SECONDS))) {
      await notifyAdmins(who.workspace_id, { kind: "lockout_repeated", account, times });
    }

    const lockedIds = await redis.zrange(spreadKey, "0", "-1");
    if (lockedIds.length >= SPREAD_ACCOUNTS && (await once(`spread:${who.workspace_id}`, SPREAD_WINDOW_SECONDS))) {
      const rows = await Promise.all(
        lockedIds.slice(0, 10).map((id) =>
          queryOne<{ display_name: string; email: string }>(`SELECT display_name, email FROM users WHERE id = $1`, [id]),
        ),
      );
      await notifyAdmins(who.workspace_id, {
        kind: "lockouts_spread",
        accounts: rows.filter((row) => row !== null).map((row) => ({ name: row.display_name, email: row.email })),
      });
    }
  } catch (error) {
    console.error("[lockout] could not record lockout:", String(error));
  }
}
