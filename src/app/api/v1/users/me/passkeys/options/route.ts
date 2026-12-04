import { handler, json, parseBody, problem } from "@server/lib/http";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { twoFactorPasswordSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { passwordIsCorrect } from "@server/lib/two-factor-setup";
import { beginRegistration } from "@server/lib/webauthn";
import { passkeysRepo } from "@server/repo/passkeys";

/**
 * Starts adding a passkey: the password first (a borrowed session must not be able to
 * add a key it controls), then the options the browser needs to make one. The matching
 * challenge is kept for five minutes and works once.
 */
export const POST = handler(async (request: Request) => {
  const { user } = await requireUserSession();
  const { password } = await parseBody(request, twoFactorPasswordSchema);
  if (!(await passwordIsCorrect(user.id, password))) {
    return problem(403, "invalid_credentials", "Password is incorrect");
  }
  const existing = await passkeysRepo.credentialsFor(user.id);
  return json(await beginRegistration(user, existing.map((credential) => credential.id)));
}, { rateLimit: PASSWORD_RULE });
