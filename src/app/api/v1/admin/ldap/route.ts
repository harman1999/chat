import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { validateRoleMappings, validateSettings } from "@server/lib/ldap-admin";
import { rankOfUser } from "@server/lib/rank";
import { requirePermission } from "@server/lib/permissions";
import { ldapSettingsSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { ldapRepo } from "@server/repo/ldap";
import { env } from "@server/env";

/** The directory settings — never the service account's password. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  return json({ settings: await ldapRepo.settings(workspaceId), allowInsecure: env.ldapAllowInsecure });
});

/** Saves the directory settings. The password is kept when left blank. */
export const PUT = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  // Owner only (not every holder of the permission): see docs/security-scan.md.
  if (user.role !== "owner") return problem(403, "owner_only", "Only the Owner can change how people sign in through an outside provider: a provider can vouch for anyone's email address, so whoever sets it up could sign in as another administrator.");
  const { bindPassword, ...input } = await parseBody(request, ldapSettingsSchema);

  const invalid = validateSettings(input);
  if (invalid) return problem(422, "invalid_settings", invalid);
  const rolesProblem = await validateRoleMappings(workspaceId, (await rankOfUser(workspaceId, user.id)) ?? 1, input);
  if (rolesProblem) return problem(422, "invalid_settings", rolesProblem);
  // Without a directory switched on, "required" would mean nothing.
  if (input.enforced && !input.enabled) return problem(422, "invalid_settings", "Turn on LDAP sign-in before requiring it.");

  if (!(await ldapRepo.save(workspaceId, input, bindPassword || undefined))) {
    return problem(422, "invalid_settings", "Enter the service account's password.");
  }
  await audit({
    actorId: user.id,
    action: "ldap.settings_updated",
    category: "auth",
    severity: "critical",
    // What changed in kind, never the password.
    target: `${input.enabled ? "on" : "off"}${input.enforced ? ", required" : ""}${input.autoCreate ? ", creates accounts" : ""}${input.roleMappings.length ? `, ${input.roleMappings.length} group→role mappings` : ""} — ${input.url}`,
    request,
  });
  return json({ settings: await ldapRepo.settings(workspaceId) });
});
