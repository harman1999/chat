import { handler, json, parseBody } from "@server/lib/http";
import { refuseIfSensitive } from "@server/lib/dlp-http";
import { requireSession } from "@server/lib/session";
import { announceBoardChange, notifyCardComment } from "@server/lib/board-notify";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardCommentSchema } from "@server/lib/schemas";
import { boardsRepo } from "@server/repo/boards";

type Ctx = { params: Promise<{ id: string; cardId: string }> };

export const GET = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, cardId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const result = await boardsRepo.comments(id, cardId);
  return result.ok ? json({ items: result.value }) : boardProblem(result);
});

/** Comments on a card (up to 200). The person the card is given to is told, unless they wrote it. */
export const POST = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  const { id, cardId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardCommentSchema);
  const sensitive = await refuseIfSensitive(workspaceId, id, [body.body], user.id);
  if (sensitive) return sensitive;
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.addComment(id, cardId, user.id, body.body);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  await notifyCardComment({ assigneeIds: result.value.assigneeIds, actor: user, channelId: id, cardTitle: result.value.cardTitle, comment: body.body });
  return json({ id: result.value.id }, { status: 201 });
});
