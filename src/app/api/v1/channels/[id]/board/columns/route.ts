import { handler, json, parseBody } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardColumnSchema } from "@server/lib/schemas";
import { announceBoardChange } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardColumnSchema);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.addColumn(id, body.name);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return json({ id: result.value }, { status: 201 });
});
