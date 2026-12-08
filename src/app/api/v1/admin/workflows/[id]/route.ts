import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { workflowPatchSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { recentRuns } from "@server/lib/workflow-admin";

type Ctx = { params: Promise<{ id: string }> };

async function own(workspaceId: string, id: string) {
  return queryOne<{ name: string }>(`SELECT name FROM workflows WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
}

/** The last 20 times it ran, newest first. */
export const GET = handler(async (_request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  if (!(await own(workspaceId, id))) return problem(404, "not_found", "Not found");
  return json({ runs: await recentRuns(id) });
});

/** Turns it on or off, or renames it. */
export const PATCH = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const body = await parseBody(request, workflowPatchSchema);
  const existing = await own(workspaceId, id);
  if (!existing) return problem(404, "not_found", "Not found");
  await query(`UPDATE workflows SET name = COALESCE($3, name), enabled = COALESCE($4, enabled) WHERE id = $1 AND workspace_id = $2`, [id, workspaceId, body.name ?? null, body.enabled ?? null]);
  await audit({ actorId: user.id, action: "workflow.updated", category: "system", severity: "info", target: `${existing.name}${body.enabled === undefined ? "" : body.enabled ? " (on)" : " (off)"}`, request });
  return noContent();
});

export const DELETE = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const existing = await own(workspaceId, id);
  if (!existing) return problem(404, "not_found", "Not found");
  await query(`DELETE FROM workflows WHERE id = $1`, [id]);
  await audit({ actorId: user.id, action: "workflow.deleted", category: "system", severity: "warning", target: existing.name, request });
  return noContent();
});
