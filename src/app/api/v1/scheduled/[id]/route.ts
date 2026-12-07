import { handler, noContent, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { scheduledRepo } from "@server/repo/scheduled";

/** Cancels one of your own (or clears one that failed). Someone else's is the same as one that does not exist. */
export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await scheduledRepo.cancel(id, user.id))) return problem(404, "not_found", "That scheduled message does not exist.");
  return noContent();
});
