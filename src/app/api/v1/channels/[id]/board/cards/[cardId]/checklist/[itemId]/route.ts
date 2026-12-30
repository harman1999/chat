import { handler, noContent, parseBody } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardChecklistItemPatchSchema } from "@server/lib/schemas";
import { announceBoardChange } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

type Ctx = { params: Promise<{ id: string; cardId: string; itemId: string }> };

/** Checks or unchecks one item. */
export const PATCH = handler(async (request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, cardId, itemId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardChecklistItemPatchSchema);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.setChecklistItemDone(id, cardId, itemId, body.isDone);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return noContent();
});

export const DELETE = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, cardId, itemId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.removeChecklistItem(id, cardId, itemId);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return noContent();
});
