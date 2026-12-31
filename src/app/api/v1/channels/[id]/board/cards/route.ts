import { handler, json, parseBody, problem } from "@server/lib/http";
import { refuseIfSensitive } from "@server/lib/dlp-http";
import { requireSession } from "@server/lib/session";
import { boardProblem, mayAssign, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardCardSchema } from "@server/lib/schemas";
import { announceBoardChange, notifyCardAssigned } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardCardSchema);
  const sensitive = await refuseIfSensitive(workspaceId, id, [body.title, body.description], user.id);
  if (sensitive) return sensitive;
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  for (const assigneeId of body.assigneeIds) {
    if (!(await mayAssign(id, assigneeId))) return problem(400, "bad_assignee", "Cards can only be given to people in the channel.");
  }
  const result = await boardsRepo.addCard(id, body.columnId, user.id, { title: body.title, description: body.description, assigneeIds: body.assigneeIds, dueDate: body.dueDate });
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  await notifyCardAssigned({ assigneeIds: body.assigneeIds, actor: user, channelId: id, cardTitle: body.title });
  return json({ id: result.value }, { status: 201 });
});
