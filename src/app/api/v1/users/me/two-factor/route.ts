import { handler, json } from "@server/lib/http";
import { requireUserSession } from "@server/lib/session";
import { twoFactorRepo } from "@server/repo/twoFactor";

/**
 * Whether a second step is on for the caller (an authenticator app, passkeys, or both),
 * which of those, how many recovery codes remain, and whether the workspace requires it.
 */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  const [methods, recoveryCodesLeft, required] = await Promise.all([
    twoFactorRepo.methods(user.id),
    twoFactorRepo.recoveryCodesLeft(user.id),
    twoFactorRepo.isRequired(workspaceId),
  ]);
  return json({ enabled: methods.totp || methods.passkeys > 0, totp: methods.totp, passkeys: methods.passkeys, recoveryCodesLeft, required });
});
