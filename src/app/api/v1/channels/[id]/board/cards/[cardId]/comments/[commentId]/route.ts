import { handler, noContent } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { announceBoardChange } from "@server/lib/board-notify";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardsRepo } from "@server/repo/boards";

export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string; cardId: string; commentId: string }> }) => {
  const { user } = await requireSession();
  const { id, cardId, commentId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.removeComment(id, cardId, commentId, user.id);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return noContent();
});
