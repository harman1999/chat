import { describeDevice } from "@server/lib/device";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { validPushEndpoint, validSubscriptionKeys } from "@server/lib/push";
import { pushRemoveSchema, pushSubscribeSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { pushRepo } from "@server/repo/push";

/** The devices this person has notifications turned on for. */
export const GET = handler(async () => {
  const { user } = await requireUserSession();
  return json(await pushRepo.list(user.id));
});

/**
 * Turns notifications on for the device making the request. The browser has already asked the
 * person's permission and made a subscription; this stores it. The address must be a real push
 * service (see server/lib/push.ts): it is somewhere this server will send to.
 */
export const POST = handler(async (request: Request) => {
  const { user } = await requireUserSession();
  const { subscription } = await parseBody(request, pushSubscribeSchema);
  if (!validPushEndpoint(subscription.endpoint) || !validSubscriptionKeys(subscription.keys.p256dh, subscription.keys.auth)) {
    return problem(422, "invalid_subscription", "That does not look like a browser notification subscription.");
  }
  const label = describeDevice(request.headers.get("user-agent") ?? "").label;
  const id = await pushRepo.save(user.id, { endpoint: subscription.endpoint, p256dh: subscription.keys.p256dh, auth: subscription.keys.auth, label });
  return json({ id, label }, { status: 201 });
});

/** Turns notifications off for the device making the request, which knows its subscription's address but not our id for it. */
export const DELETE = handler(async (request: Request) => {
  const { user } = await requireUserSession();
  const { endpoint } = await parseBody(request, pushRemoveSchema);
  await pushRepo.removeEndpoint(user.id, endpoint);
  return noContent();
});
