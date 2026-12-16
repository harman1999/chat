import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, json, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { encryptSecret, generateSecret } from "@server/lib/secrets";
import { requireUserSession } from "@server/lib/session";
import { branchSteps, callsOutside, type Action, type Branch } from "@server/lib/workflows";

/** A new signing secret for a workflow that sends to an outside address, shown once. Whoever checks the signature has to be given it. */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const workflow = await queryOne<{ name: string; actions: Action[]; else_actions: Action[]; branches: Branch[] }>(`SELECT name, actions, else_actions, branches FROM workflows WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
  if (!workflow || !callsOutside(workflow.actions, workflow.else_actions ?? [], branchSteps(workflow.branches))) return problem(404, "not_found", "Not found");
  const secret = generateSecret("wfs");
  await query(`UPDATE workflows SET signing_secret_enc = $2 WHERE id = $1`, [id, encryptSecret(secret.plaintext)]);
  await audit({ actorId: user.id, action: "workflow.signing_secret_renewed", category: "system", severity: "warning", target: workflow.name, request });
  return json({ signingSecret: secret.plaintext });
});
