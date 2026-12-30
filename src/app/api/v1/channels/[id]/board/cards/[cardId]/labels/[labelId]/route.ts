import { handler, noContent } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { announceBoardChange } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

type Ctx = { params: Promise<{ id: string; cardId: string; labelId: string }> };

/** Puts a label on a card. Already there is not an error. */
export const PUT = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, cardId, labelId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.setCardLabel(id, cardId, labelId, true);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return noContent();
});

export const DELETE = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, cardId, labelId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.setCardLabel(id, cardId, labelId, false);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return noContent();
});
