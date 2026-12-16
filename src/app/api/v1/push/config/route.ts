import { handler, json } from "@server/lib/http";
import { vapidKeys } from "@server/lib/push";
import { requireUserSession } from "@server/lib/session";

/**
 * What a browser needs to subscribe to this server's notifications: the public half of its signing
 * key (public by design — it is how the browser knows who may push to it). Signed-in people only.
 */
export const GET = handler(async () => {
  await requireUserSession();
  return json({ publicKey: (await vapidKeys()).publicKey });
});
