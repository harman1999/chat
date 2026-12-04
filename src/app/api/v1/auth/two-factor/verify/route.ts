import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { consume, reset, TWO_FACTOR_ACCOUNT_RULE, TWO_FACTOR_IP_RULE } from "@server/lib/rate-limit";
import { recordLockout } from "@server/lib/lockout";
import { notifySecurity } from "@server/lib/security-mail";
import { signInAs } from "@server/lib/session";
import { createChallenge, endChallenge, failChallenge, readChallenge } from "@server/lib/two-factor-challenge";
import { twoFactorVerifySchema } from "@server/lib/schemas";
import { twoFactorRepo } from "@server/repo/twoFactor";
import { usersRepo } from "@server/repo/users";

const EXPIRED = "This sign-in has expired. Enter your email and password again.";

/**
 * Second step of signing in: the code from the authenticator app, or one of the
 * recovery codes. The password was proved a moment ago in /auth/login, which handed
 * back the challenge this answers.
 */
export const POST = handler(async (request: Request) => {
  const { challenge, code } = await parseBody(request, twoFactorVerifySchema);
  const pending = await readChallenge(challenge);
  if (!pending || pending.mode !== "verify") return problem(401, "challenge_expired", EXPIRED);

  // Per account, across every challenge: whoever has the password can always ask for another.
  const subject = `mfa:${pending.userId}`;
  const allowance = await consume(request, TWO_FACTOR_ACCOUNT_RULE, subject);
  if (!allowance.allowed) {
    return problem(429, "rate_limited", "Too many attempts. Try again in a few minutes.", {
      "Retry-After": String(allowance.retryAfterSeconds),
    });
  }

  const kind = await twoFactorRepo.verify(pending.userId, code);
  if (!kind) {
    await failChallenge(challenge);
    // The password was right and the code is not: this is the one failure that
    // says someone else has the password. The tenth fills the bucket.
    if (allowance.remaining === 0) {
      void recordLockout(pending.userId, "two_factor");
      void notifySecurity(pending.userId, { kind: "two_factor_locked", minutes: 15 }, { request });
      void audit({ actorId: pending.userId, action: "auth.two_factor_locked", category: "auth", severity: "critical", target: "10 failed codes after a correct password", request });
    }
    return problem(401, "invalid_code", "That code is not right, or it has already been used.");
  }

  await endChallenge(challenge);
  await reset(request, TWO_FACTOR_ACCOUNT_RULE, subject);

  const user = await usersRepo.get(pending.userId);
  const status = await usersRepo.accountStatus(pending.userId);
  if (!user || status === "deactivated") return problem(403, "account_deactivated", "This account has been deactivated");

  // Where passkeys are required and this person has none yet, the code only gets them as
  // far as adding one: no session until they have.
  if ((await twoFactorRepo.methods(user.id)).passkeys === 0 && (await twoFactorRepo.passkeysRequiredForUser(user.id))) {
    return json(
      {
        code: "two_factor_setup_required",
        message: "Your workspace requires a passkey. Add one to continue.",
        status: 403,
        challenge: await createChallenge(user.id, "enrol_passkey", pending.remember),
        passkeyOnly: true,
      },
      { status: 403 },
    );
  }

  const { expiresAt } = await signInAs(user.id, request, undefined, pending.remember);
  const recoveryCodesLeft = await twoFactorRepo.recoveryCodesLeft(user.id);
  if (kind === "recovery") void notifySecurity(user.id, { kind: "recovery_used", left: recoveryCodesLeft }, { request });
  await audit({
    actorId: user.id,
    action: kind === "recovery" ? "auth.two_factor_recovery_used" : "auth.two_factor_login",
    category: "auth",
    severity: kind === "recovery" ? "warning" : "info",
    target: kind === "recovery" ? `${user.email} (${recoveryCodesLeft} recovery codes left)` : user.email,
    request,
  });

  return json({ user, expiresAt: expiresAt.toISOString(), usedRecoveryCode: kind === "recovery", recoveryCodesLeft });
}, { rateLimit: TWO_FACTOR_IP_RULE });
