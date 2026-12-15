import { handler, json, parseBody, problem } from "@server/lib/http";
import { testConnection } from "@server/lib/ldap";
import { configFor, directoryProblem, validateSettings } from "@server/lib/ldap-admin";
import { requirePermission } from "@server/lib/permissions";
import { LDAP_TEST_RULE } from "@server/lib/rate-limit";
import { ldapTestSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";

/**
 * Tries the settings as typed (saved or not): reaches the directory, signs in the service
 * account, finds the search base and checks the filter is one the directory accepts.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  if (user.role !== "owner") return problem(403, "owner_only", "Only the Owner can test directory settings: a test uses the saved service-account password.");
  const { settings } = await parseBody(request, ldapTestSchema);
  const { bindPassword, ...input } = settings;

  const invalid = validateSettings(input);
  if (invalid) return problem(422, "invalid_settings", invalid);
  const config = await configFor(workspaceId, input, bindPassword);
  if (!config) return problem(422, "invalid_settings", "Enter the service account's password.");

  try {
    await testConnection(config);
    return json({ ok: true, message: "Reached the directory, signed in the service account and found the search base." });
  } catch (error) {
    return directoryProblem(error);
  }
}, { rateLimit: LDAP_TEST_RULE });
