import { handler, json, parseBody, problem } from "@server/lib/http";
import { checkUser } from "@server/lib/ldap";
import { configFor, directoryProblem, validateSettings } from "@server/lib/ldap-admin";
import { requirePermission } from "@server/lib/permissions";
import { LDAP_TEST_RULE } from "@server/lib/rate-limit";
import { ldapTestUserSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";

/**
 * Tries one person against the settings as typed: is there exactly one match, what would
 * Helix read from their entry, and — if a password is given — does the directory accept it.
 * Nothing is saved and no session is made; the password is used once and not kept or logged.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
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
      passwordOk,
    });
  } catch (error) {
    return directoryProblem(error);
  }
}, { rateLimit: LDAP_TEST_RULE });
