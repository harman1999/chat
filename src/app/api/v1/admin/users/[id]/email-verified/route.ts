import { z } from "zod";
import { query } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { assertOutranks, rankOfUser } from "@server/lib/rank";
import { requireSession } from "@server/lib/session";

const schema = z.object({ verified: z.boolean() });

/**
 * Says whether an account's email address has been checked. An address a person changed to themselves, or typed on an
 * invite link, is only a claim; single sign-on and the directory will not link a sign-in to such an account. An
 * administrator who knows the address is theirs marks it checked (or marks it unchecked again).
 */
export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_manage_roles");
  const { id } = await ctx.params;
  const { verified } = await parseBody(request, schema);
  const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, id)]);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (!targetRank) return problem(404, "not_found", "User not found");
  // Not one's own: someone who claimed an address cannot also vouch for it.
  if (id === user.id) return problem(403, "forbidden", "Another administrator has to confirm your address");
  assertOutranks(actorRank, targetRank, "change the email check of");
  const rows = await query<{ email: string }>(`UPDATE users SET email_unverified = $3 WHERE id = $1 AND workspace_id = $2 RETURNING email`, [id, workspaceId, !verified]);
  if (rows.length === 0) return problem(404, "not_found", "User not found");
  await audit({ actorId: user.id, action: "user.email_verification_set", category: "user", severity: "info", target: `${rows[0].email}: ${verified ? "checked" : "unchecked"}`, request });
  return noContent();
});
