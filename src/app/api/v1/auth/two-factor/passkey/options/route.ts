import { handler, json, parseBody, problem } from "@server/lib/http";
import { TWO_FACTOR_IP_RULE } from "@server/lib/rate-limit";
import { twoFactorChallengeSchema } from "@server/lib/schemas";
import { readChallenge, setPasskeyChallenge } from "@server/lib/two-factor-challenge";
import { secondFactorOptions } from "@server/lib/webauthn";
import { passkeysRepo } from "@server/repo/passkeys";

/**
 * Second step of a password sign-in, with a passkey instead of a code: the challenge
 * the password step handed out is traded for the browser's options, asking for one of
 * this person's own passkeys. Only for someone who has one.
 */
export const POST = handler(async (request: Request) => {
  const { challenge } = await parseBody(request, twoFactorChallengeSchema);
  const pending = await readChallenge(challenge);
  if (!pending || pending.mode !== "verify") {
    return problem(401, "challenge_expired", "This sign-in has expired. Enter your email and password again.");
  }
  const credentials = await passkeysRepo.credentialsFor(pending.userId);
  if (credentials.length === 0) return problem(400, "no_passkey", "No passkey is set up for this account.");

  const options = await secondFactorOptions(credentials);
  await setPasskeyChallenge(challenge, options.challenge);
  return json(options);
}, { rateLimit: TWO_FACTOR_IP_RULE });
