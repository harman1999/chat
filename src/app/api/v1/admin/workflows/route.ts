import { randomUUID } from "node:crypto";
import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { workflowSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { workflowProblem } from "@server/lib/workflow-admin";
import { MAX_WORKFLOWS } from "@server/lib/workflows";

/** The workspace's workflows, each with how its last run went. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const items = await query(
    `SELECT w.id, w.name, w.enabled, w.trigger, w.conditions, w.actions, w.created_by AS "createdBy", w.created_at AS "createdAt",
            u.display_name AS "creatorName",
            (SELECT r.status FROM workflow_runs r WHERE r.workflow_id = w.id ORDER BY r.ran_at DESC, r.id LIMIT 1) AS "lastStatus",
            (SELECT r.detail FROM workflow_runs r WHERE r.workflow_id = w.id ORDER BY r.ran_at DESC, r.id LIMIT 1) AS "lastDetail",
            (SELECT r.ran_at FROM workflow_runs r WHERE r.workflow_id = w.id ORDER BY r.ran_at DESC, r.id LIMIT 1) AS "lastRanAt"
       FROM workflows w LEFT JOIN users u ON u.id = w.created_by
      WHERE w.workspace_id = $1 ORDER BY w.created_at`,
    [workspaceId],
  );
  return json({ items, max: MAX_WORKFLOWS });
});

/** Makes a workflow. Its actions are done as you, so they can only reach channels you are in. */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const input = await parseBody(request, workflowSchema);
  const count = await queryOne<{ n: number }>(`SELECT count(*)::int AS n FROM workflows WHERE workspace_id = $1`, [workspaceId]);
  if ((count?.n ?? 0) >= MAX_WORKFLOWS) return problem(409, "too_many", `A workspace can have at most ${MAX_WORKFLOWS} workflows.`);
  const bad = await workflowProblem(workspaceId, user.id, input.trigger, input.actions, input.conditions);
  if (bad) return problem(422, "invalid_workflow", bad);
  const id = `wf_${randomUUID()}`;
  await query(`INSERT INTO workflows (id, workspace_id, name, enabled, trigger, conditions, actions, created_by) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8)`,
    [id, workspaceId, input.name, input.enabled, JSON.stringify(input.trigger), JSON.stringify(input.conditions), JSON.stringify(input.actions), user.id]);
  await audit({ actorId: user.id, action: "workflow.created", category: "system", severity: "warning", target: input.name, request });
  return json({ id }, { status: 201 });
});
