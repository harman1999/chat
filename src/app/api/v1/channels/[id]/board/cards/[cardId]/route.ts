import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { refuseIfSensitive } from "@server/lib/dlp-http";
import { requireSession } from "@server/lib/session";
import { boardProblem, mayAssign, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardCardPatchSchema } from "@server/lib/schemas";
import { runCardMovedWorkflows } from "@server/lib/workflow-engine";
import { announceBoardChange, notifyCardAssigned } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

type Ctx = { params: Promise<{ id: string; cardId: string }> };

/** Edits a card; with `columnId` (and `position`) it is moved. */
export const PATCH = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  const { id, cardId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardCardPatchSchema);
  const sensitive = await refuseIfSensitive(workspaceId, id, [body.title, body.description], user.id);
  if (sensitive) return sensitive;
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  if (body.assigneeIds) {
    for (const assigneeId of body.assigneeIds) {
      if (!(await mayAssign(id, assigneeId))) return problem(400, "bad_assignee", "Cards can only be given to people in the channel.");
    }
  }
  const { columnId, position, ...fields } = body;
  const result = await boardsRepo.updateCard(id, cardId, fields, columnId ? { columnId, position } : undefined);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  if (columnId && columnId !== result.value.previousColumnId) {
    void runCardMovedWorkflows({ workspaceId, channelId: id, columnId, cardTitle: result.value.title, userName: user.displayName, userId: user.id });
  }
  if (fields.assigneeIds) {
    const newlyAssigned = fields.assigneeIds.filter((assigneeId) => !result.value.previousAssigneeIds.includes(assigneeId));
    if (newlyAssigned.length) await notifyCardAssigned({ assigneeIds: newlyAssigned, actor: user, channelId: id, cardTitle: result.value.title });
  }
  return noContent();
});

export const DELETE = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id, cardId } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.removeCard(id, cardId);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return noContent();
});
