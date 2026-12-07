import { handler, noContent, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { remindersRepo } from "@server/repo/reminders";

/** Removes one of your own reminders. Someone else's is the same as one that does not exist. */
export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await remindersRepo.cancel(id, user.id))) return problem(404, "not_found", "That reminder does not exist.");
  return noContent();
});
