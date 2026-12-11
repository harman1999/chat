import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { workflowPatchSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { callsOf, recentRuns, workflowProblem } from "@server/lib/workflow-admin";
import { branchSteps, callsOutside, restoreBranchUrls, restoreUrls, sealBranchHeaders, sealHeaders, type Action, type Branch, type Condition, type Trigger } from "@server/lib/workflows";
import { env } from "@server/env";
import { encryptSecret, generateSecret } from "@server/lib/secrets";

type Ctx = { params: Promise<{ id: string }> };

async function own(workspaceId: string, id: string) {
  return queryOne<{ name: string; trigger: Trigger; conditions: Condition[]; actions: Action[]; else_actions: Action[]; branches: Branch[]; created_by: string | null; webhook_hash: string | null; signing_secret_enc: string | null }>(
    `SELECT name, trigger, conditions, actions, else_actions, branches, created_by, webhook_hash, signing_secret_enc FROM workflows WHERE id = $1 AND workspace_id = $2`,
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

  // A step whose address came back still hidden (the form did not touch it) keeps the address it had.
  const newActions = body.actions ? restoreUrls(existing.actions, body.actions) : undefined;
  const newElse = body.elseActions ? restoreUrls(existing.else_actions ?? [], body.elseActions) : undefined;
  const newBranches = body.branches ? restoreBranchUrls(existing.branches, body.branches) : undefined;
  const changesWhatItDoes = body.trigger !== undefined || body.actions !== undefined || body.conditions !== undefined || body.elseActions !== undefined || body.branches !== undefined;
  if (changesWhatItDoes) {
    const bad = await workflowProblem(workspaceId, user.id, body.trigger ?? existing.trigger, newActions ?? existing.actions, body.conditions ?? existing.conditions ?? [], newElse ?? existing.else_actions ?? [], newBranches ?? existing.branches ?? []);
    if (bad) return problem(422, "invalid_workflow", bad);
  }
  // The webhook address: made when the trigger becomes a webhook (and none exists), dropped when it stops being one.
  const finalTrigger = body.trigger ?? existing.trigger;
  const secret = finalTrigger.type === "webhook" && !existing.webhook_hash ? generateSecret("wfh") : null;
  const dropHook = finalTrigger.type !== "webhook";
  // Signing: a workflow that has an outside step needs a secret (made now if it has none, shown once); one that no longer has any drops it.
  const calls = callsOutside(newActions ?? existing.actions, newElse ?? existing.else_actions ?? [], branchSteps(newBranches ?? existing.branches));
  const signing = calls && !existing.signing_secret_enc && changesWhatItDoes ? generateSecret("wfs") : null;
  const dropSigning = !calls;
  // A schedule works out its next time afresh (NULL) whenever it is switched on or its trigger changes.
  const rescheduled = body.trigger !== undefined || body.enabled !== undefined;
  await query(
    `UPDATE workflows SET name = COALESCE($3, name), enabled = COALESCE($4, enabled),
            trigger = COALESCE($5::jsonb, trigger), actions = COALESCE($6::jsonb, actions), conditions = COALESCE($9::jsonb, conditions),
            else_actions = COALESCE($10::jsonb, else_actions),
            branches = COALESCE($17::jsonb, branches),
            created_by = CASE WHEN $7 THEN $8 ELSE created_by END,
            next_run_at = CASE WHEN $11 THEN NULL ELSE next_run_at END,
            webhook_hash = CASE WHEN $12 THEN NULL WHEN $13::text IS NOT NULL THEN $13 ELSE webhook_hash END,
            webhook_prefix = CASE WHEN $12 THEN NULL WHEN $14::text IS NOT NULL THEN $14 ELSE webhook_prefix END,
            signing_secret_enc = CASE WHEN $15 THEN NULL WHEN $16::text IS NOT NULL THEN $16 ELSE signing_secret_enc END
      WHERE id = $1 AND workspace_id = $2`,
    [id, workspaceId, body.name ?? null, body.enabled ?? null, body.trigger ? JSON.stringify(body.trigger) : null, newActions ? JSON.stringify(sealHeaders(newActions)) : null, changesWhatItDoes, user.id, body.conditions ? JSON.stringify(body.conditions) : null, newElse ? JSON.stringify(sealHeaders(newElse)) : null, rescheduled, dropHook, secret?.hash ?? null, secret?.prefix ?? null, dropSigning, signing ? encryptSecret(signing.plaintext) : null, newBranches ? JSON.stringify(sealBranchHeaders(newBranches)) : null],
  );
  const handedOver = changesWhatItDoes && existing.created_by !== user.id;
  await audit({
    actorId: user.id,
    action: "workflow.updated",
    category: "system",
    severity: changesWhatItDoes ? "warning" : "info",
    target: `${existing.name}${body.name ? ` → ${body.name}` : ""}${body.enabled === undefined ? "" : body.enabled ? " (on)" : " (off)"}${changesWhatItDoes ? " (trigger or steps changed)" : ""}${callsOf([...(newActions ?? []), ...(newElse ?? []), ...branchSteps(newBranches)])}${handedOver ? ` (now runs as the editor; before: ${existing.created_by ?? "nobody"})` : ""}`,
    request,
  });
  if (secret || signing) return json({ ...(secret ? { webhookUrl: `${env.publicUrl}/api/v1/hooks/workflow/${secret.plaintext}` } : {}), ...(signing ? { signingSecret: signing.plaintext } : {}) });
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
