import { z } from "zod";
import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { assertOutranks, rankOfUser } from "@server/lib/rank";
import { requireUserSession, revokeAllSessions } from "@server/lib/session";
import { passkeysRepo } from "@server/repo/passkeys";

const bodySchema = z.object({ enabled: z.boolean() });

/**
 * Makes an account passkey-only (or lets it use its password again). A passkey-only account's
 * password is refused at sign-in and by "Forgot password?", so a leaked password gets nobody in.
 *
 * Only for someone who already has a passkey — otherwise they would be locked out — and never for the
 * Owner, who keeps a password as the way back in. Turning it on ends their sessions, so nothing opened
 * with the password stays open. Turning it off is the way back for someone who lost every passkey:
 * reset their password, then switch this off.
 */
export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const { id } = await ctx.params;
  const { enabled } = await parseBody(request, bodySchema);

  const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, id)]);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (!targetRank) return problem(404, "not_found", "User not found");
  if (id !== user.id) assertOutranks(actorRank, targetRank, "change sign-in for");

  const target = await queryOne<{ role: string; is_bot: boolean; email: string }>(
    `SELECT role, is_bot, email FROM users WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
  if (!target) return problem(404, "not_found", "User not found");
  if (target.is_bot) return problem(422, "not_a_person", "Bot accounts sign in with a token");
  if (enabled && target.role === "owner") return problem(409, "owner_keeps_password", "The Owner keeps a password as the way back in.");
  if (enabled && (await passkeysRepo.count(id)) === 0) {
    return problem(409, "no_passkey", "They have no passkey yet. They can add one in Settings first.");
  }

  await query(`UPDATE users SET passkey_only = $2 WHERE id = $1`, [id, enabled]);
  const signedOut = enabled ? await revokeAllSessions(id) : 0;
  await audit({
    actorId: user.id, action: enabled ? "user.passkey_only_on" : "user.passkey_only_off", category: "user", severity: "critical", request,
    target: `${id}${enabled ? ` (${signedOut} sessions ended)` : ""}`,
  });
  return noContent();
}, { rateLimit: PASSWORD_RULE });
