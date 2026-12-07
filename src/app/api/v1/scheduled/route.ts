import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { scheduledRepo } from "@server/repo/scheduled";

/** The signed-in person's own scheduled messages, soonest first — including any that could not be sent. */
export const GET = handler(async () => {
  const { user } = await requireSession();
  return json({ items: await scheduledRepo.forAuthor(user.id) });
});
