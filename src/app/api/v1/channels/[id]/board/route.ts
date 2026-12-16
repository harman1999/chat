import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { requireBoardAccess } from "@server/lib/board-access";
import { boardsRepo } from "@server/repo/boards";

/** The channel's board: columns in order, each with its cards. Made with To do / In progress / Done the first time. */
export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id);
  return json({ columns: await boardsRepo.get(id) });
});
