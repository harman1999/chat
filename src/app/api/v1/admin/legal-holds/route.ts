import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { legalHoldSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { MAX_ACTIVE_HOLDS, legalHoldsRepo } from "@server/repo/legal-holds";

/** Every hold, active ones first, with how many messages each covers. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  return json({ holds: await legalHoldsRepo.list(workspaceId), maxActive: MAX_ACTIVE_HOLDS });
});

/** Places a hold. From this moment what it covers cannot be deleted, by retention or by anyone. */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  if (user.role !== "owner") return problem(403, "owner_only", "Only the Owner can place a legal hold: it overrides every deletion rule.");
  const input = await parseBody(request, legalHoldSchema);
  const id = await legalHoldsRepo.create(workspaceId, user.id, input);
  if (!id) return problem(409, "too_many_holds", `A workspace can have at most ${MAX_ACTIVE_HOLDS} active holds. Release one you no longer need.`);
  await audit({ actorId: user.id, action: "legal_hold.placed", category: "system", severity: "critical", target: `${input.name} (${input.scope})`, request });
  return json({ id }, { status: 201 });
});
