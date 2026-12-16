import { handler, json, parseBody, problem } from "@server/lib/http";
import { checkUser } from "@server/lib/ldap";
import { configFor, directoryProblem, validateSettings } from "@server/lib/ldap-admin";
import { requirePermission } from "@server/lib/permissions";
import { LDAP_TEST_RULE } from "@server/lib/rate-limit";
import { ldapTestUserSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { chooseRole } from "@server/lib/ldap-roles";
import { rankOfKind } from "@server/lib/rank";
import { query } from "@server/db/client";

async function roleNameFor(workspaceId: string, input: { roleMappings: { group: string; roleId: string }[]; defaultRoleId: string | null }, groups: string[] | null): Promise<string | null> {
  const roles = await query<{ id: string; name: string; kind: string | null }>(`SELECT id, name, kind FROM roles WHERE workspace_id = $1`, [workspaceId]);
  const byId = new Map(roles.filter((role) => role.kind !== "owner").map((role) => [role.id, role]));
  const id = chooseRole(input.roleMappings.filter((m) => byId.has(m.roleId)), input.defaultRoleId && byId.has(input.defaultRoleId) ? input.defaultRoleId : null, groups, (roleId) => rankOfKind(byId.get(roleId)?.kind ?? null));
  return id ? byId.get(id)?.name ?? null : null;
}

/**
 * Tries one person against the settings as typed: is there exactly one match, what would
 * Helix read from their entry, and — if a password is given — does the directory accept it.
 * Nothing is saved and no session is made; the password is used once and not kept or logged.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  if (user.role !== "owner") return problem(403, "owner_only", "Only the Owner can test directory settings: a test uses the saved service-account password.");
  const { settings, username, password } = await parseBody(request, ldapTestUserSchema);
  const { bindPassword, ...input } = settings;

  const invalid = validateSettings(input);
  if (invalid) return problem(422, "invalid_settings", invalid);
  const config = await configFor(workspaceId, input, bindPassword);
  if (!config) return problem(422, "invalid_settings", "Enter the service account's password.");

  try {
    const { entry, passwordOk } = await checkUser(config, username, password ? password : null);
    if (!entry) return json({ found: false });
    return json({
      found: true,
      dn: entry.dn,
      // What would be used to match or make the account.
      email: entry.email || null,
      name: entry.name,
      title: entry.title,
      department: entry.department,
      groups: entry.groups,
      // The role the groups would give, under these settings (null: unchanged).
      roleName: await roleNameFor(workspaceId, input, entry.groups),
      passwordOk,
    });
  } catch (error) {
    return directoryProblem(error);
  }
}, { rateLimit: LDAP_TEST_RULE });
