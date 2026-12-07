import { handler, json, parseBody } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { announceBoardChange } from "@server/lib/board-notify";
import { refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { playbookProblem } from "@server/lib/playbook-http";
import { playbookRunSchema } from "@server/lib/schemas";
import { boardsRepo } from "@server/repo/boards";
import { playbooksRepo } from "@server/repo/playbooks";

/** Runs a playbook on this board: one card per step, at the end of the chosen column (the first by default). */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, playbookRunSchema);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  await boardsRepo.get(id); // a board that was never opened has no columns yet
  const result = await playbooksRepo.run(workspaceId, body.playbookId, id, user.id, body.columnId);
  if (!result.ok) return playbookProblem(result);
  await announceBoardChange(id);
  return json({ created: result.value.created }, { status: 201 });
});
