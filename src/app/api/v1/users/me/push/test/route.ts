import { handler, json } from "@server/lib/http";
import { sendPush } from "@server/lib/push";
import { requireUserSession } from "@server/lib/session";

/** Sends a test notification to the caller's own devices, so they can see it works. */
export const POST = handler(async () => {
  const { user } = await requireUserSession();
  const result = await sendPush([user.id], {
    title: "Notifications are on",
    body: "This is a test. You'll get messages like this when someone mentions you or sends you a direct message.",
    url: "/workspace",
    tag: "helix-test",
  });
  return json({ sent: result.sent });
}, { rateLimit: { limit: 10, windowSeconds: 300, scope: "identity", name: "push-test" } });
