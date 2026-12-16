import { z } from "zod";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { sidebarRepo } from "@server/repo/sidebar";

/** Files this conversation in one of your categories, or (with null) takes it out of its category. */
export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const { categoryId } = await parseBody(request, z.object({ categoryId: z.string().min(1).max(200).nullable() }));
  if (!(await sidebarRepo.assign(user.id, workspaceId, id, categoryId))) {
    return problem(404, "not_found", "That conversation or category does not exist.");
  }
  return noContent();
});
