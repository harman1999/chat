import { handler, json, parseBody, problem } from "@server/lib/http";
import { TWO_FACTOR_IP_RULE } from "@server/lib/rate-limit";
import { twoFactorChallengeSchema } from "@server/lib/schemas";
import { readChallenge } from "@server/lib/two-factor-challenge";
import { beginRegistration } from "@server/lib/webauthn";
import { passkeysRepo } from "@server/repo/passkeys";
import { usersRepo } from "@server/repo/users";

/**
 * Options for registering a passkey in the middle of signing in — where the workspace
 * requires two-factor (the person may pick a passkey instead of an app) or requires
 * passkeys. Authorised by the sign-in challenge alone, like the app setup next to it.
 */
export const POST = handler(async (request: Request) => {
  const { challenge } = await parseBody(request, twoFactorChallengeSchema);
  const pending = await readChallenge(challenge);
  if (!pending || pending.mode === "verify") {
    return problem(401, "challenge_expired", "This sign-in has expired. Enter your email and password again.");
  }
  const user = await usersRepo.get(pending.userId);
  if (!user) return problem(401, "challenge_expired", "This sign-in has expired. Enter your email and password again.");
  const existing = await passkeysRepo.credentialsFor(user.id);
  return json(await beginRegistration(user, existing.map((credential) => credential.id)));
}, { rateLimit: TWO_FACTOR_IP_RULE });
