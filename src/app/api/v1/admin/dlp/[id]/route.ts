import { queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { dlpRulePatchSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";

/** Renames a rule, switches it between blocking and flagging, or turns it on or off. */
export const PATCH = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const patch = await parseBody(request, dlpRulePatchSchema);
  const row = await queryOne<{ name: string }>(
    `UPDATE dlp_rules SET name = coalesce($3, name), action = coalesce($4, action), enabled = coalesce($5, enabled)
      WHERE id = $1 AND workspace_id = $2 RETURNING name`,
    [id, workspaceId, patch.name ?? null, patch.action ?? null, patch.enabled ?? null],
  );
  if (!row) return problem(404, "not_found", "That rule does not exist.");
  await audit({ actorId: user.id, action: "dlp.rule_changed", category: "system", severity: "warning", target: `${row.name}: ${JSON.stringify(patch)}`, request });
  return noContent();
});

export const DELETE = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const row = await queryOne<{ name: string }>(`DELETE FROM dlp_rules WHERE id = $1 AND workspace_id = $2 RETURNING name`, [id, workspaceId]);
  if (!row) return problem(404, "not_found", "That rule does not exist.");
  await audit({ actorId: user.id, action: "dlp.rule_removed", category: "system", severity: "warning", target: row.name, request });
  return noContent();
});
