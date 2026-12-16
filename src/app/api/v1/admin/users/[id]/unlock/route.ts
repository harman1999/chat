import { audit } from "@server/lib/audit";
import { handler, noContent, problem } from "@server/lib/http";
import { liftLockout, lockedUserIds } from "@server/lib/lockout";
import { requirePermission } from "@server/lib/permissions";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { assertOutranks, rankOfUser } from "@server/lib/rank";
import { requireUserSession } from "@server/lib/session";
import { queryOne } from "@server/db/client";

/**
 * Lets someone back in after too many failed sign-ins, without waiting out the
 * window.
 *
 * Only for people below the caller's own level, like a password reset: an
 * administrator who could unlock the Owner could also keep guessing at the Owner's
 * password for them. It clears the failed-attempt counts only — it does not touch the
 * password, so whoever was guessing is no better off. If the person did not make the
 * failed attempts, they should still change their password.
 */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const { id } = await ctx.params;

  const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, id)]);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (!targetRank) return problem(404, "not_found", "User not found");
  if (id !== user.id) assertOutranks(actorRank, targetRank, "unlock");

  const target = await queryOne<{ email: string }>(`SELECT email FROM users WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
  if (!target) return problem(404, "not_found", "User not found");
  if (!(await lockedUserIds([{ id, email: target.email }])).has(id)) {
    return problem(409, "not_locked", "That account is not locked.");
  }

  await liftLockout(id);
  await audit({
    actorId: user.id,
    action: "user.unlocked",
    category: "user",
    severity: "warning",
    target: `${target.email} (unlocked by an administrator)`,
    request,
  });
  return noContent();
}, { rateLimit: PASSWORD_RULE });
