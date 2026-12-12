import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { usersFor } from "@server/lib/startup-data";

export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  return json(await usersFor(user, workspaceId));
});
