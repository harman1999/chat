import { describeDevice } from "@server/lib/device";
import { handler, json, noContent, parseBody } from "@server/lib/http";
import { deviceRegisterSchema, deviceRemoveSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { deviceTokensRepo } from "@server/repo/device-tokens";

/** The phones (native apps) this person has notifications turned on for. */
export const GET = handler(async () => {
  const { user } = await requireUserSession();
  return json(await deviceTokensRepo.list(user.id));
});

/** The native app hands over the device token it got from Firebase; notifications for this person then also go to that phone. */
export const POST = handler(async (request: Request) => {
  const { user } = await requireUserSession();
  const body = await parseBody(request, deviceRegisterSchema);
  const label = describeDevice(request.headers.get("user-agent") ?? "").label || (body.platform === "ios" ? "iPhone app" : "Android app");
  const id = await deviceTokensRepo.save(user.id, { ...body, label });
  return json({ id, label }, { status: 201 });
});

/** Signing out of the app: it knows its token, not our id for it. */
export const DELETE = handler(async (request: Request) => {
  const { user } = await requireUserSession();
  const { token } = await parseBody(request, deviceRemoveSchema);
  await deviceTokensRepo.removeToken(user.id, token);
  return noContent();
});
