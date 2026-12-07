import { handler, noContent, parseBody } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardColumnSchema } from "@server/lib/schemas";
import { boardsRepo } from "@server/repo/boards";

type Ctx = { params: Promise<{ id: string; columnId: string }> };

export const PATCH = handler(async (request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, columnId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardColumnSchema);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.renameColumn(id, columnId, body.name);
  return result.ok ? noContent() : boardProblem(result);
});

/** Only an empty column can be removed. */
export const DELETE = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, columnId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.removeColumn(id, columnId);
  return result.ok ? noContent() : boardProblem(result);
});
