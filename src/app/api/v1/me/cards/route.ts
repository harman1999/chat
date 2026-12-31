import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { boardsRepo } from "@server/repo/boards";

/** Every board card across every channel you're in where you're the assignee or the one who added it. */
export const GET = handler(async () => {
  const { user } = await requireSession();
  return json({ items: await boardsRepo.myCards(user.id) });
});
