import { handler, noContent } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { announceBoardChange } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

/** Removing a label takes it off every card that had it, not just this one. */
export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string; labelId: string }> }) => {
  const { user } = await requireSession();
  const { id, labelId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.removeLabel(id, labelId);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return noContent();
});
