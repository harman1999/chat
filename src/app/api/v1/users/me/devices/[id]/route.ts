import { handler, noContent, problem } from "@server/lib/http";
import { requireUserSession } from "@server/lib/session";
import { deviceTokensRepo } from "@server/repo/device-tokens";

/** Turns notifications off for one phone. */
export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireUserSession();
  const { id } = await ctx.params;
  return (await deviceTokensRepo.remove(user.id, id)) ? noContent() : problem(404, "not_found", "That phone is not on the list.");
});
