import { randomUUID } from "node:crypto";
import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { BUILTINS, patternProblem } from "@server/lib/dlp";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { dlpRuleSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";

const MAX_RULES = 50;

/** The workspace's data-loss rules, and the built-in detectors they can use. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const rules = await query(
    `SELECT id, name, builtin, pattern, action, enabled, created_at AS "createdAt"
       FROM dlp_rules WHERE workspace_id = $1 ORDER BY created_at`,
    [workspaceId],
  );
  return json({ rules, builtins: Object.entries(BUILTINS).map(([id, b]) => ({ id, label: b.label })), maxRules: MAX_RULES });
});

/** Adds a rule. It applies to the next message anyone sends or edits, in every channel. */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  const input = await parseBody(request, dlpRuleSchema);
  if (input.builtin !== undefined && !(input.builtin in BUILTINS)) return problem(422, "unknown_detector", "That built-in detector does not exist.");
  if (input.pattern !== undefined) {
    const bad = patternProblem(input.pattern);
    if (bad) return problem(422, "invalid_pattern", bad);
  }
  const count = await queryOne<{ n: number }>(`SELECT count(*)::int AS n FROM dlp_rules WHERE workspace_id = $1`, [workspaceId]);
  if ((count?.n ?? 0) >= MAX_RULES) return problem(409, "too_many_rules", `A workspace can have at most ${MAX_RULES} rules.`);
  const id = `dlp_${randomUUID()}`;
  await query(
    `INSERT INTO dlp_rules (id, workspace_id, name, builtin, pattern, action, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, workspaceId, input.name, input.builtin ?? null, input.pattern ?? null, input.action, user.id],
  );
  await audit({ actorId: user.id, action: "dlp.rule_added", category: "system", severity: "warning", target: `${input.name} (${input.action})`, request });
  return json({ id }, { status: 201 });
});
