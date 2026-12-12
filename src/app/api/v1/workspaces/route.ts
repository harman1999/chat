import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { workspacesFor } from "@server/lib/startup-data";

/**
 * The workspace the caller is in.
 *
 * There is one, and it is fixed: groups of people inside it are teams. This
 * still answers with a list because the menu and the top bar read a list, and
 * because a second workspace, provisioned by an operator, would not change the
 * client.
 */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  return json(await workspacesFor(user, workspaceId));
});
