import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { passkeyRegisterSchema } from "@server/lib/schemas";
import { notifySecurity } from "@server/lib/security-mail";
import { requireUserSession } from "@server/lib/session";
import { finishRegistration } from "@server/lib/webauthn";
import { passkeysRepo } from "@server/repo/passkeys";
import { twoFactorRepo } from "@server/repo/twoFactor";

/** The caller's passkeys: names and dates, never the keys. */
export const GET = handler(async () => {
  const { user } = await requireUserSession();
  return json(await passkeysRepo.list(user.id));
});

/**
 * Saves a new passkey, once the browser has made it and the device has proved the
 * person is present and verified (fingerprint, face or PIN).
 *
 * The first second factor an account gets also gets its recovery codes — the way back
 * in if the device is lost — returned here once.
 */
export const POST = handler(async (request: Request) => {
  const { user } = await requireUserSession();
  const body = await parseBody(request, passkeyRegisterSchema);

  const had = await twoFactorRepo.methods(user.id);
  const registration = await finishRegistration(user.id, body.response as unknown as RegistrationResponseJSON);
  if (!registration) {
    return problem(400, "invalid_passkey", "That passkey could not be verified. Start again.");
  }

  const { credential } = registration;
  const added = await passkeysRepo.add({
    id: credential.id,
    userId: user.id,
    publicKey: credential.publicKey,
    counter: credential.counter,
    transports: credential.transports ?? [],
    deviceType: registration.credentialDeviceType,
    backedUp: registration.credentialBackedUp,
    name: body.name,
  });
  if (!added) return problem(409, "already_registered", "That passkey is already registered.");

  const recoveryCodes =
    !had.totp && had.passkeys === 0 && (await twoFactorRepo.recoveryCodesLeft(user.id)) === 0
      ? await twoFactorRepo.regenerateRecoveryCodes(user.id)
      : undefined;

  await audit({ actorId: user.id, action: "auth.passkey_added", category: "auth", severity: "warning", target: `${user.email} (${body.name})`, request });
  void notifySecurity(user.id, { kind: "passkey_added", name: body.name }, { request });
  const passkey = (await passkeysRepo.list(user.id)).find((item) => item.id === credential.id);
  return json({ passkey, recoveryCodes }, { status: 201 });
}, { rateLimit: PASSWORD_RULE });
