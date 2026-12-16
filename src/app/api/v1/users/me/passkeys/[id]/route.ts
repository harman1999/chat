import { queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { passkeyRenameSchema, twoFactorPasswordSchema } from "@server/lib/schemas";
import { notifySecurity } from "@server/lib/security-mail";
import { requireUserSession } from "@server/lib/session";
import { passwordIsCorrect } from "@server/lib/two-factor-setup";
import { passkeysRepo } from "@server/repo/passkeys";
import { twoFactorRepo } from "@server/repo/twoFactor";

/** Renames a passkey, so a person can tell their phone from their laptop. */
export const PATCH = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireUserSession();
  const { id } = await ctx.params;
  const { name } = await parseBody(request, passkeyRenameSchema);
  if (!(await passkeysRepo.rename(user.id, id, name))) return problem(404, "not_found", "Passkey not found");
  return json({ id, name });
});

/**
 * Removes a passkey. Needs the password, like adding one. Refused when it is the last
 * second factor and the workspace requires one — that would lock the person out at
 * their next sign-in.
 */
export const DELETE = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireUserSession();
  const { id } = await ctx.params;
  const { password } = await parseBody(request, twoFactorPasswordSchema);
  if (!(await passwordIsCorrect(user.id, password))) {
    return problem(403, "invalid_credentials", "Password is incorrect");
  }

  const passkey = (await passkeysRepo.list(user.id)).find((item) => item.id === id);
  if (!passkey) return problem(404, "not_found", "Passkey not found");

  const { totp, passkeys } = await twoFactorRepo.methods(user.id);
  // A passkey-only account signs in with nothing else; removing the last one would lock it out.
  if (passkeys === 1 && (await queryOne(`SELECT 1 FROM users WHERE id = $1 AND passkey_only`, [user.id]))) {
    return problem(403, "passkey_only", "Your account signs in with a passkey only, and this is your last one. Add another first.");
  }

  if (!totp && passkeys === 1 && (await twoFactorRepo.isRequired(workspaceId))) {
    return problem(403, "required_by_workspace", "Your workspace requires two-factor sign-in, and this is your only one. Add another first.");
  }

  if (passkeys === 1 && (await twoFactorRepo.passkeysRequired(workspaceId))) {
    return problem(403, "required_by_workspace", "Your workspace requires a passkey, and this is your only one. Add another first.");
  }

  await passkeysRepo.remove(user.id, id);
  // With nothing left to protect, the recovery codes have no use.
  if (!totp && passkeys === 1) await twoFactorRepo.removeRecoveryCodes(user.id);

  await audit({ actorId: user.id, action: "auth.passkey_removed", category: "auth", severity: "warning", target: `${user.email} (${passkey.name})`, request });
  void notifySecurity(user.id, { kind: "passkey_removed", name: passkey.name }, { request });
  return noContent();
}, { rateLimit: PASSWORD_RULE });
