import { createHmac } from "node:crypto";
import { env } from "@server/env";
import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";

/** The servers a browser uses to set up a call. Only for signed-in people. With TURN_SECRET each gets a credential of their own that lasts an hour. */
export const GET = handler(async () => {
  const { user } = await requireSession();
  const iceServers: { urls: string; username?: string; credential?: string }[] = [{ urls: env.stunUrl }];
  if (env.turn?.secret) {
    // coturn's time-limited credentials: the name carries when it stops working, the password is its signature.
    const username = `${Math.floor(Date.now() / 1000) + 3600}:${user.id}`;
    iceServers.push({ urls: env.turn.url, username, credential: createHmac("sha1", env.turn.secret).update(username).digest("base64") });
  } else if (env.turn) {
    iceServers.push({ urls: env.turn.url, username: env.turn.username, credential: env.turn.credential });
  }
  return json({ iceServers });
});
