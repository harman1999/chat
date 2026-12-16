import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { TWO_FACTOR_IP_RULE } from "@server/lib/rate-limit";
import { passkeyEnrolSchema } from "@server/lib/schemas";
import { notifySecurity } from "@server/lib/security-mail";
import { signInAs } from "@server/lib/session";
import { endChallenge, readChallenge } from "@server/lib/two-factor-challenge";
import { finishRegistration } from "@server/lib/webauthn";
import { passkeysRepo } from "@server/repo/passkeys";
import { twoFactorRepo } from "@server/repo/twoFactor";
import { usersRepo } from "@server/repo/users";

/**
 * Finishes registering a passkey during a required setup. Only then is the person let
 * in, with recovery codes to keep (the way back in if the device is lost).
 */
export const POST = handler(async (request: Request) => {
  const { challenge, name, response } = await parseBody(request, passkeyEnrolSchema);
  const pending = await readChallenge(challenge);
  if (!pending || pending.mode === "verify") {
    return problem(401, "challenge_expired", "This sign-in has expired. Enter your email and password again.");
  }
  const user = await usersRepo.get(pending.userId);
  const status = await usersRepo.accountStatus(pending.userId);
  if (!user || status === "deactivated") return problem(403, "account_deactivated", "This account has been deactivated");

  const registration = await finishRegistration(user.id, response as unknown as RegistrationResponseJSON);
  if (!registration) return problem(400, "invalid_passkey", "That passkey could not be verified. Start again.");
  const { credential } = registration;
  const added = await passkeysRepo.add({
    id: credential.id,
    userId: user.id,
    publicKey: credential.publicKey,
    counter: credential.counter,
    transports: credential.transports ?? [],
    deviceType: registration.credentialDeviceType,
    backedUp: registration.credentialBackedUp,
    name,
  });
  if (!added) return problem(409, "already_registered", "That passkey is already registered.");

  await endChallenge(challenge);
  const had = await twoFactorRepo.methods(user.id);
  // Someone who already has an app keeps the codes they were given.
  const recoveryCodes = (await twoFactorRepo.recoveryCodesLeft(user.id)) === 0 && !had.totp ? await twoFactorRepo.regenerateRecoveryCodes(user.id) : [];

  const { expiresAt } = await signInAs(user.id, request, undefined, pending.remember);
  await audit({ actorId: user.id, action: "auth.passkey_added", category: "auth", severity: "warning", target: `${user.email} (${name}, required by the workspace)`, request });
  void notifySecurity(user.id, { kind: "passkey_added", name }, { request });
  return json({ user, expiresAt: expiresAt.toISOString(), recoveryCodes });
}, { rateLimit: TWO_FACTOR_IP_RULE });
