import { handler, json, parseBody } from "@server/lib/http";
import { refuseIfSensitive } from "@server/lib/dlp-http";
import { requireSession } from "@server/lib/session";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardChecklistItemSchema } from "@server/lib/schemas";
import { announceBoardChange } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

type Ctx = { params: Promise<{ id: string; cardId: string }> };

export const GET = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, cardId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const result = await boardsRepo.checklist(id, cardId);
  return result.ok ? json({ items: result.value }) : boardProblem(result);
});

/** A checklist item on a card (up to 100). */
export const POST = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  const { id, cardId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardChecklistItemSchema);
  const sensitive = await refuseIfSensitive(workspaceId, id, [body.text], user.id);
  if (sensitive) return sensitive;
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.addChecklistItem(id, cardId, body.text);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return json({ id: result.value }, { status: 201 });
});
