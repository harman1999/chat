import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { query } from "@server/db/client";
import { redis, sessionKey } from "@server/lib/redis";
import { audit } from "@server/lib/audit";
import { requirePermission } from "@server/lib/permissions";
import { accountStatusSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { assertOutranks, rankOfUser } from "@server/lib/rank";
import { adminRepo } from "@server/repo/admin";

export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_deactivate");
  const { id } = await ctx.params;
  const body = await parseBody(request, accountStatusSchema);
  if (id === user.id) return problem(400, "invalid_request", "You cannot change your own status");

  // Deactivating someone ends their sessions, so it is only for people below you.
  const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, id)]);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (!targetRank) return problem(404, "not_found", "User not found");
  assertOutranks(actorRank, targetRank, "change the status of");

  // Someone in another workspace is "not found" here, and their sessions are
  // never touched below.
  if (!(await adminRepo.setUserStatus(workspaceId, id, body.status))) {
    return problem(404, "not_found", "User not found");
  }

  // Deactivating must take effect immediately, not at session expiry.
  if (body.status === "deactivated") {
    // And their phones must stop lighting up with messages.
    await query(`DELETE FROM push_subscriptions WHERE user_id = $1`, [id]);
    await query(`DELETE FROM device_tokens WHERE user_id = $1`, [id]);
    const revoked = await query<{ id: string }>(
      `DELETE FROM sessions WHERE user_id = $1 RETURNING id`,
      [id],
    );
    if (revoked.length) await redis.del(...revoked.map((session) => sessionKey(session.id)));
  }

  await audit({
    actorId: user.id,
    action: body.status === "deactivated" ? "user.deactivated" : "user.status_changed",
    category: "user",
    severity: body.status === "deactivated" ? "warning" : "info",
    target: `${id} → ${body.status}`,
    request,
  });
  return noContent();
});
