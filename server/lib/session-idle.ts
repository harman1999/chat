import { queryOne } from "../db/client";
import { destroySession } from "./session-store";

/**
 * Signing people out after they have been away.
 *
 * Separate from how long a sign-in lasts in all: this is about inactivity. The workspace chooses how long (Admin → Authentication,
 * `sessionIdleHours`), for everyone; a person who has done nothing for that long is signed out, and their session is deleted.
 *
 * "Doing something" is any request they make: every one records `sessions.last_active_at`. The time is read from Postgres, in the
 * query that already looks the person up, so this adds no round trip and does not depend on Redis (which is down in an outage, when
 * people must still be able to work). The limit is read on each request too, so shortening it reaches people already signed in.
 * Needs only Postgres, so the realtime gateway can use it as well.
 */

/** What a workspace that never chose gets. */
export const DEFAULT_IDLE_HOURS = 24;
const MAX_IDLE_HOURS = 8_760;

/** The limit in seconds, from the stored setting (text or number); anything that is not a sensible number means the default. */
export function idleSecondsFrom(stored: unknown): number {
  const hours = Number(stored);
  return (Number.isInteger(hours) && hours >= 1 && hours <= MAX_IDLE_HOURS ? hours : DEFAULT_IDLE_HOURS) * 3_600;
}

/** True when the session may carry on. Otherwise it was idle for longer than the limit, and has just been deleted. */
export async function enforceIdle(sessionId: string, lastActiveMs: number | null, idleSeconds: number, now = Date.now()): Promise<boolean> {
  // No record of when (a session row that is not there): not this check's business; the session lookup decides about that.
  if (lastActiveMs === null || !Number.isFinite(lastActiveMs)) return true;
  if (now - lastActiveMs <= idleSeconds * 1000) return true;
  await destroySession(sessionId);
  return false;
}

/** For the realtime gateway: the same check from a session id and its person, without counting it as activity. */
export async function sessionIdleOk(sessionId: string, userId: string): Promise<boolean> {
  const row = await queryOne<{ hours: string | null; ms: string | null }>(
    `SELECT w.settings->>'sessionIdleHours' AS hours,
            (SELECT (extract(epoch FROM s.last_active_at) * 1000)::bigint FROM sessions s WHERE s.id = $2) AS ms
       FROM users u JOIN workspaces w ON w.id = u.workspace_id WHERE u.id = $1`,
    [userId, sessionId],
  );
  return enforceIdle(sessionId, row?.ms == null ? null : Number(row.ms), idleSecondsFrom(row?.hours));
}
