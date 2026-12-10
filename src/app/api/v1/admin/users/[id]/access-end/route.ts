import { z } from "zod";
import { query } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { accessEndProblem } from "@server/lib/guests";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { assertOutranks, OWNER_RANK, rankOfUser } from "@server/lib/rank";
import { requireSession } from "@server/lib/session";

const schema = z.object({ expiresAt: z.string().datetime({ offset: true }).nullable() });

/**
 * Sets when an account stops working by itself (a guest, a contractor), moves that date, or removes it
 * (`null`: open-ended). At that time the gateway deactivates the account and ends its sessions. This never
 * switches an account back on: a deactivated one stays deactivated until it is reinstated (which also clears
 * any old date). Not for one's own account, and never for an Owner: someone who could end their own or the
 * owner's access with a typo could lock the workspace out.
 */
export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_manage_roles");
  const { id } = await ctx.params;
  const { expiresAt } = await parseBody(request, schema);

  const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, id)]);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (!targetRank) return problem(404, "not_found", "User not found");
  if (id === user.id) return problem(403, "forbidden", "Another administrator has to change the end date of your access");
  if (targetRank === OWNER_RANK) return problem(403, "forbidden", "An Owner's access cannot be set to end");
  assertOutranks(actorRank, targetRank, "change the access end date of");

  const at = expiresAt ? new Date(expiresAt) : null;
  const wrong = at ? accessEndProblem(at) : null;
  if (wrong) return problem(422, "invalid_time", wrong);

  const rows = await query<{ email: string }>(
    `UPDATE users SET access_expires_at = $3 WHERE id = $1 AND workspace_id = $2 RETURNING email`,
    [id, workspaceId, at],
  );
  if (rows.length === 0) return problem(404, "not_found", "User not found");
  await audit({
    actorId: user.id,
    action: "user.access_end_set",
    category: "user",
    severity: "warning",
    target: `${rows[0].email}: ${at ? `ends ${at.toISOString()}` : "open-ended"}`,
    request,
  });
  return noContent();
});
