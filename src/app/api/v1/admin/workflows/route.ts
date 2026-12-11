import { randomUUID } from "node:crypto";
import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { workflowSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { callsOf, workflowProblem } from "@server/lib/workflow-admin";
import { branchSteps, callsOutside, hideBranchUrls, hideUrls, MAX_WORKFLOWS, sealBranchSecrets, sealSecrets, type Action, type Branch } from "@server/lib/workflows";
import { env } from "@server/env";
import { encryptSecret, generateSecret } from "@server/lib/secrets";

/** The workspace's workflows, each with how its last run went. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const items = await query(
    `SELECT w.id, w.name, w.enabled, w.trigger, w.conditions, w.actions, w.else_actions AS "elseActions", w.branches, w.webhook_prefix AS "webhookPrefix", (w.signing_secret_enc IS NOT NULL) AS "signed", w.next_run_at AS "nextRunAt", w.created_by AS "createdBy", w.created_at AS "createdAt",
            u.display_name AS "creatorName",
            (SELECT r.status FROM workflow_runs r WHERE r.workflow_id = w.id ORDER BY r.ran_at DESC, r.id LIMIT 1) AS "lastStatus",
            (SELECT r.detail FROM workflow_runs r WHERE r.workflow_id = w.id ORDER BY r.ran_at DESC, r.id LIMIT 1) AS "lastDetail",
            (SELECT r.ran_at FROM workflow_runs r WHERE r.workflow_id = w.id ORDER BY r.ran_at DESC, r.id LIMIT 1) AS "lastRanAt"
       FROM workflows w LEFT JOIN users u ON u.id = w.created_by
      WHERE w.workspace_id = $1 ORDER BY w.created_at`,
    [workspaceId],
  );
  // A web address a step calls is the credential for most services, so it is not given back (see hideUrl).
  const shown = (items as { actions: Action[]; elseActions: Action[]; branches: Branch[] }[]).map((workflow) => ({ ...workflow, actions: hideUrls(workflow.actions), elseActions: hideUrls(workflow.elseActions ?? []), branches: hideBranchUrls(workflow.branches) }));
  return json({ items: shown, max: MAX_WORKFLOWS });
});

/** Makes a workflow. Its actions are done as you, so they can only reach channels you are in. */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const input = await parseBody(request, workflowSchema);
  const count = await queryOne<{ n: number }>(`SELECT count(*)::int AS n FROM workflows WHERE workspace_id = $1`, [workspaceId]);
  if ((count?.n ?? 0) >= MAX_WORKFLOWS) return problem(409, "too_many", `A workspace can have at most ${MAX_WORKFLOWS} workflows.`);
  const bad = await workflowProblem(workspaceId, user.id, input.trigger, input.actions, input.conditions, input.elseActions, input.branches);
  if (bad) return problem(422, "invalid_workflow", bad);
  const id = `wf_${randomUUID()}`;
  // A webhook workflow gets its own secret address, shown now and never again (only its hash is kept).
  const secret = input.trigger.type === "webhook" ? generateSecret("wfh") : null;
  // A workflow that sends to an outside address signs what it sends; the secret is shown now and never again.
  const signing = callsOutside(input.actions, input.elseActions, branchSteps(input.branches)) ? generateSecret("wfs") : null;
  await query(`INSERT INTO workflows (id, workspace_id, name, enabled, trigger, conditions, actions, else_actions, branches, created_by, webhook_hash, webhook_prefix, signing_secret_enc) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$13::jsonb,$9,$10,$11,$12)`,
    [id, workspaceId, input.name, input.enabled, JSON.stringify(input.trigger), JSON.stringify(input.conditions), JSON.stringify(sealSecrets(input.actions)), JSON.stringify(sealSecrets(input.elseActions)), user.id, secret?.hash ?? null, secret?.prefix ?? null, signing ? encryptSecret(signing.plaintext) : null, JSON.stringify(sealBranchSecrets(input.branches))]);
  await audit({ actorId: user.id, action: "workflow.created", category: "system", severity: "warning", target: `${input.name}${secret ? " (webhook)" : ""}${callsOf([...input.actions, ...input.elseActions, ...branchSteps(input.branches)])}`, request });
  return json({ id, ...(secret ? { webhookUrl: `${env.publicUrl}/api/v1/hooks/workflow/${secret.plaintext}` } : {}), ...(signing ? { signingSecret: signing.plaintext } : {}) }, { status: 201 });
});
