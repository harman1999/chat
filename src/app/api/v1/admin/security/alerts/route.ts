import { query } from "@server/db/client";
import { handler, json } from "@server/lib/http";
import { lockedUserIds } from "@server/lib/lockout";
import { requirePermission } from "@server/lib/permissions";
import { requireUserSession } from "@server/lib/session";

/**
 * What an administrator should notice right now: who is locked out this moment, and
 * how many lockouts — especially second-step ones, which mean a password is known —
 * there have been in the last day. The same events that email owners and administrators,
 * shown where they are already looking.
 */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");

  const people = await query<{ id: string; display_name: string; email: string }>(
    `SELECT id, display_name, email FROM users WHERE workspace_id = $1 AND account_status = 'active' AND NOT is_bot`,
    [workspaceId],
  );
  const locked = await lockedUserIds(people.map((person) => ({ id: person.id, email: person.email })));
  const lockedNow = people
    .filter((person) => locked.has(person.id))
    .slice(0, 20)
    .map((person) => ({ id: person.id, displayName: person.display_name, email: person.email }));

  const recent = await query<{ action: string; events: string; accounts: string }>(
    `SELECT action, count(*) AS events, count(DISTINCT actor_id) AS accounts
       FROM audit_log
      WHERE workspace_id = $1 AND created_at > now() - interval '24 hours'
        AND action IN ('auth.account_locked', 'auth.two_factor_locked')
      GROUP BY action`,
    [workspaceId],
  );
  const count = (action: string, field: "events" | "accounts") => Number(recent.find((row) => row.action === action)?.[field] ?? 0);

  return json({
    lockedNow,
    lockedNowTotal: locked.size,
    last24h: {
      passwordLockouts: count("auth.account_locked", "events"),
      // Someone had the right password and failed the second step.
      twoFactorLockouts: count("auth.two_factor_locked", "events"),
      accountsTwoFactor: count("auth.two_factor_locked", "accounts"),
    },
  });
});
