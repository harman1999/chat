import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { recordLockout } from "@server/lib/lockout";
import { consume, reset, TWO_FACTOR_ACCOUNT_RULE, TWO_FACTOR_IP_RULE } from "@server/lib/rate-limit";
import { passkeySecondFactorSchema } from "@server/lib/schemas";
import { notifySecurity } from "@server/lib/security-mail";
import { signInAs } from "@server/lib/session";
import { endChallenge, failChallenge, readChallenge, setPasskeyChallenge } from "@server/lib/two-factor-challenge";
import { verifyAssertion } from "@server/lib/webauthn";
import { passkeysRepo } from "@server/repo/passkeys";
import { usersRepo } from "@server/repo/users";

/**
 * Finishes a password sign-in with a passkey as the second factor. Counted against the
 * same limits as wrong codes: five wrong tries end the challenge, ten lock second-step
 * attempts for the account.
 */
export const POST = handler(async (request: Request) => {
  const { challenge, response } = await parseBody(request, passkeySecondFactorSchema);
  const pending = await readChallenge(challenge);
  if (!pending || pending.mode !== "verify") {
    return problem(401, "challenge_expired", "This sign-in has expired. Enter your email and password again.");
  }

  const subject = `mfa:${pending.userId}`;
  const allowance = await consume(request, TWO_FACTOR_ACCOUNT_RULE, subject);
  if (!allowance.allowed) {
    return problem(429, "rate_limited", "Too many attempts. Try again in a few minutes.", {
      "Retry-After": String(allowance.retryAfterSeconds),
    });
  }

  const fail = async () => {
    await failChallenge(challenge);
    if (allowance.remaining === 0) {
      void recordLockout(pending.userId, "two_factor");
      void notifySecurity(pending.userId, { kind: "two_factor_locked", minutes: 15 }, { request });
      void audit({ actorId: pending.userId, action: "auth.two_factor_locked", category: "auth", severity: "critical", target: "10 failed second-step attempts after a correct password", request });
    }
    return problem(401, "invalid_passkey", "That passkey could not be used. Try again, or use a code.");
  };

  // The challenge issued for this sign-in, used once.
  const expected = pending.passkeyChallenge;
  await setPasskeyChallenge(challenge, undefined);
  if (!expected) return problem(400, "no_passkey_challenge", "Ask for the passkey first.");

  const passkey = await passkeysRepo.find(String(response.id ?? ""));
  // Only this person's own keys count — a valid passkey of someone else is no help.
  if (!passkey || passkey.user_id !== pending.userId) return fail();
  const verified = await verifyAssertion(response as unknown as AuthenticationResponseJSON, expected, {
    id: passkey.id,
    publicKey: passkey.public_key,
    counter: Number(passkey.counter),
    transports: passkey.transports,
  });
  if (!verified) return fail();

  await endChallenge(challenge);
  await reset(request, TWO_FACTOR_ACCOUNT_RULE, subject);

  const user = await usersRepo.get(pending.userId);
  const status = await usersRepo.accountStatus(pending.userId);
  if (!user || status === "deactivated") return problem(403, "account_deactivated", "This account has been deactivated");

  await passkeysRepo.used(passkey.id, verified.newCounter);
  const { expiresAt } = await signInAs(user.id, request, undefined, pending.remember);
  await audit({ actorId: user.id, action: "auth.two_factor_login", category: "auth", severity: "info", target: `${user.email} (passkey ${passkey.name})`, request });
  return json({ user, expiresAt: expiresAt.toISOString() });
}, { rateLimit: TWO_FACTOR_IP_RULE });
