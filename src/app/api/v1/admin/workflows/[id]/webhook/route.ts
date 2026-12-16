import { query, queryOne } from "@server/db/client";
import { env } from "@server/env";
import { audit } from "@server/lib/audit";
import { handler, json, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { generateSecret } from "@server/lib/secrets";
import { requireUserSession } from "@server/lib/session";

/** A new secret address for a webhook workflow, shown once. The old one stops working at once. */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const workflow = await queryOne<{ name: string }>(`SELECT name FROM workflows WHERE id = $1 AND workspace_id = $2 AND trigger->>'type' = 'webhook'`, [id, workspaceId]);
  if (!workflow) return problem(404, "not_found", "Not found");
  const secret = generateSecret("wfh");
  await query(`UPDATE workflows SET webhook_hash = $2, webhook_prefix = $3 WHERE id = $1`, [id, secret.hash, secret.prefix]);
  await audit({ actorId: user.id, action: "workflow.webhook_renewed", category: "system", severity: "warning", target: workflow.name, request });
  return json({ webhookUrl: `${env.publicUrl}/api/v1/hooks/workflow/${secret.plaintext}` });
});
