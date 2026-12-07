import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { remindersRepo } from "@server/repo/reminders";

/** The signed-in person's own reminders, soonest first. */
export const GET = handler(async () => {
  const { user } = await requireSession();
  return json({ items: await remindersRepo.forUser(user.id) });
});
