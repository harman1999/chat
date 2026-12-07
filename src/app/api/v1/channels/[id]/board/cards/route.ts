import { handler, json, parseBody, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardProblem, mayAssign, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardCardSchema } from "@server/lib/schemas";
import { boardsRepo } from "@server/repo/boards";

export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardCardSchema);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  if (body.assigneeId && !(await mayAssign(id, body.assigneeId))) return problem(400, "bad_assignee", "Cards can only be given to people in the channel.");
  const result = await boardsRepo.addCard(id, body.columnId, user.id, { title: body.title, description: body.description, assigneeId: body.assigneeId, dueDate: body.dueDate });
  return result.ok ? json({ id: result.value }, { status: 201 }) : boardProblem(result);
});
