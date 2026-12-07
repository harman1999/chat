import { handler, json } from "@server/lib/http";
import { guestViewer } from "@server/lib/guests";
import { requireSession } from "@server/lib/session";
import { usersRepo } from "@server/repo/users";

export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  // A guest is shown only the people they share a channel with, never the whole company.
  return json(await usersRepo.list(workspaceId, 1_000, await guestViewer(user.id)));
});
