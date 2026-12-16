import { handler, noContent, problem } from "@server/lib/http";
import { requireUserSession } from "@server/lib/session";
import { pushRepo } from "@server/repo/push";

/** Turns notifications off for one device. */
export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireUserSession();
  const { id } = await ctx.params;
  return (await pushRepo.remove(user.id, id)) ? noContent() : problem(404, "not_found", "That device is not on the list.");
});
