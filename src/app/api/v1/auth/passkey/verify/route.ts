import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { TWO_FACTOR_IP_RULE } from "@server/lib/rate-limit";
import { passkeyLoginSchema } from "@server/lib/schemas";
import { signInAs } from "@server/lib/session";
import { takeLoginChallenge, userIdFromHandle, verifyAssertion } from "@server/lib/webauthn";
import { queryOne } from "@server/db/client";
import { passkeysRepo } from "@server/repo/passkeys";
import { ssoRepo } from "@server/repo/sso";
import { usersRepo } from "@server/repo/users";

/** One answer for every way this can fail, so it cannot be used to find out which passkeys exist. */
const REFUSED = "That passkey could not be used to sign in.";

/**
 * Finishes signing in with a passkey. The device has signed this request's challenge
 * after checking the person (fingerprint, face or PIN), so this is a password and a
 * second factor in one step: no further code is asked for.
 *
 * It is not a way round the workspace's rules: a deactivated account stays out, and
 * where single sign-on is required passkeys stop working for everyone but the owner,
 * exactly as passwords do.
 */
export const POST = handler(async (request: Request) => {
  const { token, response, remember } = await parseBody(request, passkeyLoginSchema);

  const challenge = await takeLoginChallenge(token);
  if (!challenge) return problem(401, "challenge_expired", "This sign-in has expired. Try again.");

  const passkey = await passkeysRepo.find(String(response.id ?? ""));
  if (!passkey) return problem(401, "invalid_passkey", REFUSED);
  // A discoverable credential names its owner; it must match the key's recorded owner.
  const claimed = userIdFromHandle((response as { response?: { userHandle?: string } }).response?.userHandle);
  if (claimed && claimed !== passkey.user_id) return problem(401, "invalid_passkey", REFUSED);

  const verified = await verifyAssertion(response as unknown as AuthenticationResponseJSON, challenge, {
    id: passkey.id,
    publicKey: passkey.public_key,
    counter: Number(passkey.counter),
    transports: passkey.transports,
  });
  if (!verified) return problem(401, "invalid_passkey", REFUSED);

  const person = await queryOne<{ role: string; workspace_id: string; account_status: string }>(
    `SELECT role, workspace_id, account_status FROM users WHERE id = $1`,
    [passkey.user_id],
  );
  if (!person) return problem(401, "invalid_passkey", REFUSED);
  if (person.account_status === "deactivated") return problem(403, "account_deactivated", "This account has been deactivated");
  if (person.role !== "owner" && (await ssoRepo.isEnforced(person.workspace_id))) {
    return problem(403, "sso_required", "Your workspace requires single sign-on. Use the single sign-on button.");
  }

  const user = await usersRepo.get(passkey.user_id);
  if (!user) return problem(401, "invalid_passkey", REFUSED);

  await passkeysRepo.used(passkey.id, verified.newCounter);
  const { expiresAt } = await signInAs(user.id, request, undefined, remember);
  await audit({ actorId: user.id, action: "auth.passkey_login", category: "auth", severity: "info", target: `${user.email} (${passkey.name})`, request });
  return json({ user, expiresAt: expiresAt.toISOString() });
}, { rateLimit: TWO_FACTOR_IP_RULE });
