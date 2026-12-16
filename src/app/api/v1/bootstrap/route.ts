import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { channelsFor, inboxFor, notificationsFor, preferencesFor, teamsFor, usersFor, workspacesFor } from "@server/lib/startup-data";

/**
 * Everything the app asks for when it opens, in one request.
 *
 * Opening the app used to make eight separate requests, each paying the fixed cost of a request (routing, the rate limit, the
 * session lookup, the log line): about 4 ms of server time each, which with a whole company opening the app at once was the
 * main cost. The answers are exactly those of the separate routes (they call the same functions); the app uses this once on
 * start and asks for each thing on its own afterwards, and on its own if this fails.
 */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  const [workspaces, channels, users, teams, notifications, inbox, preferences] = await Promise.all([
    workspacesFor(user, workspaceId),
    channelsFor(user, workspaceId),
    usersFor(user, workspaceId),
    teamsFor(user, workspaceId),
    notificationsFor(user),
    inboxFor(user, workspaceId),
    preferencesFor(user),
  ]);
  return json({ workspaceId, me: user, workspaces, channels, users, teams, notifications, inbox, preferences });
}, { lane: "open" });
