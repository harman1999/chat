import { audit } from "@server/lib/audit";
import { handler, noContent, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { requireUserSession } from "@server/lib/session";
import { legalHoldsRepo } from "@server/repo/legal-holds";

/** Releases a hold. What it covered is again subject to retention, at the next hourly run. */
export const DELETE = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  if (user.role !== "owner") return problem(403, "owner_only", "Only the Owner can release a legal hold: releasing lets retention delete what it kept.");
  const { id } = await ctx.params;
  const name = await legalHoldsRepo.release(workspaceId, id, user.id);
  if (name === null) return problem(404, "not_found", "That hold does not exist or is already released.");
  await audit({ actorId: user.id, action: "legal_hold.released", category: "system", severity: "critical", target: name, request });
  return noContent();
});
