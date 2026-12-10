import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { workflowPatchSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { recentRuns, workflowProblem } from "@server/lib/workflow-admin";
import type { Action, Condition, Trigger } from "@server/lib/workflows";

type Ctx = { params: Promise<{ id: string }> };

async function own(workspaceId: string, id: string) {
  return queryOne<{ name: string; trigger: Trigger; conditions: Condition[]; actions: Action[]; created_by: string | null }>(
    `SELECT name, trigger, conditions, actions, created_by FROM workflows WHERE id = $1 AND workspace_id = $2`,
    [id, workspaceId],
  );
}

/** The last 20 times it ran, newest first. */
export const GET = handler(async (_request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  if (!(await own(workspaceId, id))) return problem(404, "not_found", "Not found");
  return json({ runs: await recentRuns(id) });
});

/**
 * Turns it on or off, renames it, or changes what it waits for and what it does (each replaced whole).
 *
 * The steps are done as a person and may only reach channels that person is in, and that is checked when they are
 * saved. So whoever saves a new trigger or new steps becomes the person it runs as (checked against *their* channels,
 * not the previous maker's), and the audit log says who it was before. Renaming and switching on or off change nobody.
 */
export const PATCH = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const body = await parseBody(request, workflowPatchSchema);
  const existing = await own(workspaceId, id);
  if (!existing) return problem(404, "not_found", "Not found");

  const changesWhatItDoes = body.trigger !== undefined || body.actions !== undefined || body.conditions !== undefined;
  if (changesWhatItDoes) {
    const bad = await workflowProblem(workspaceId, user.id, body.trigger ?? existing.trigger, body.actions ?? existing.actions, body.conditions ?? existing.conditions ?? []);
    if (bad) return problem(422, "invalid_workflow", bad);
  }
  await query(
    `UPDATE workflows SET name = COALESCE($3, name), enabled = COALESCE($4, enabled),
            trigger = COALESCE($5::jsonb, trigger), actions = COALESCE($6::jsonb, actions), conditions = COALESCE($9::jsonb, conditions),
            created_by = CASE WHEN $7 THEN $8 ELSE created_by END
      WHERE id = $1 AND workspace_id = $2`,
    [id, workspaceId, body.name ?? null, body.enabled ?? null, body.trigger ? JSON.stringify(body.trigger) : null, body.actions ? JSON.stringify(body.actions) : null, changesWhatItDoes, user.id, body.conditions ? JSON.stringify(body.conditions) : null],
  );
  const handedOver = changesWhatItDoes && existing.created_by !== user.id;
  await audit({
    actorId: user.id,
    action: "workflow.updated",
    category: "system",
    severity: changesWhatItDoes ? "warning" : "info",
    target: `${existing.name}${body.name ? ` → ${body.name}` : ""}${body.enabled === undefined ? "" : body.enabled ? " (on)" : " (off)"}${changesWhatItDoes ? " (trigger or steps changed)" : ""}${handedOver ? ` (now runs as the editor; before: ${existing.created_by ?? "nobody"})` : ""}`,
    request,
  });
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
