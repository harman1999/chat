import { env } from "@server/env";
import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";

/** The servers a browser uses to set up a call. Only for signed-in people: the TURN credential is shared with them. */
export const GET = handler(async () => {
  await requireSession();
  const iceServers: { urls: string; username?: string; credential?: string }[] = [{ urls: env.stunUrl }];
  if (env.turn) iceServers.push({ urls: env.turn.url, username: env.turn.username, credential: env.turn.credential });
  return json({ iceServers });
});
