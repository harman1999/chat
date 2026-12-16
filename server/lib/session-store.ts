import { query } from "../db/client";
import { redis, sessionKey } from "./redis";

/**
 * Ending sessions. Needs only Postgres and Redis — no request, no cookies — so
 * the command-line tools (reset-two-factor) can use it without pulling Next.js
 * into their bundle.
 */

/** Ends every session a person has, on every device. */
export async function revokeAllSessions(userId: string): Promise<number> {
  // Notifications to this person's devices stop with their sessions: a phone that is signed out
  // everywhere (or whose owner was deactivated) must not keep lighting up with messages.
  await query(`DELETE FROM push_subscriptions WHERE user_id = $1`, [userId]);
  await query(`DELETE FROM device_tokens WHERE user_id = $1`, [userId]); // the phone apps too
  const revoked = await query<{ id: string }>(`DELETE FROM sessions WHERE user_id = $1 RETURNING id`, [userId]);
  if (revoked.length) await redis.del(...revoked.map((session) => sessionKey(session.id)));
  return revoked.length;
}

export async function destroySession(sessionId: string): Promise<void> {
  await redis.del(sessionKey(sessionId));
  await query(`DELETE FROM sessions WHERE id = $1`, [sessionId]);
}
