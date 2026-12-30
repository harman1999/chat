import { handler, json, parseBody } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardProblem, refuseIfArchived, requireBoardAccess } from "@server/lib/board-access";
import { boardLabelSchema } from "@server/lib/schemas";
import { announceBoardChange } from "@server/lib/board-notify";
import { boardsRepo } from "@server/repo/boards";

type Ctx = { params: Promise<{ id: string }> };

/** The labels defined for this board — shared across its cards. */
export const GET = handler(async (_request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const items = await boardsRepo.labels(id);
  return json({ items });
});

/** A new label (up to 20 per board), from a small fixed palette. */
export const POST = handler(async (request: Request, ctx: Ctx) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id);
  const body = await parseBody(request, boardLabelSchema);
  const archived = await refuseIfArchived(id);
  if (archived) return archived;
  const result = await boardsRepo.addLabel(id, body.name, body.color);
  if (!result.ok) return boardProblem(result);
  await announceBoardChange(id);
  return json({ id: result.value }, { status: 201 });
});
