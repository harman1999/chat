import { handler, noContent, parseBody } from "@server/lib/http";
import { refuseIfSensitive } from "@server/lib/dlp-http";
import { requireSession } from "@server/lib/session";
import { hasPermission } from "@server/lib/permissions";
import { playbookProblem } from "@server/lib/playbook-http";
import { playbookPatchSchema } from "@server/lib/schemas";
import { playbooksRepo } from "@server/repo/playbooks";

type Ctx = { params: Promise<{ id: string }> };

/** Changed by whoever made it, or by someone who can change workspace settings. */
export const PATCH = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const body = await parseBody(request, playbookPatchSchema);
  const sensitive = await refuseIfSensitive(workspaceId, null, [body.name, ...(body.steps ?? [])], user.id);
  if (sensitive) return sensitive;
  const result = await playbooksRepo.update(workspaceId, id, user.id, await hasPermission(user.id, "p_admin_settings"), body);
  return result.ok ? noContent() : playbookProblem(result);
});

export const DELETE = handler(async (_request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const result = await playbooksRepo.remove(workspaceId, id, user.id, await hasPermission(user.id, "p_admin_settings"));
  return result.ok ? noContent() : playbookProblem(result);
});
