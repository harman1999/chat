import { query } from "../db/client";
import { ldapRepo, type LdapInput } from "../repo/ldap";
import { normaliseDn } from "./ldap-roles";
import { assertMayAssign, rankOfKind, type Rank } from "./rank";
import { assertEncrypted, LdapError, parseLdapUrls, validateDn, validateFilterTemplate, type LdapConfig } from "./ldap";
import { problem } from "./http";

/**
 * Shared by the administration routes: checks settings the way a directory needs them to
 * be, and turns a draft (possibly with the password left blank, meaning "keep the saved one")
 * into a connection configuration.
 */
export function validateSettings(input: LdapInput): string | null {
  try {
    parseLdapUrls(input.url);
    assertEncrypted(input);
  } catch (error) {
    if (error instanceof LdapError) return error.message;
    throw error;
  }
  if (input.startTls && parseLdapUrls(input.url).every((server) => server.secure)) return "STARTTLS is for ldap:// addresses; ldaps:// is already encrypted.";
  if (input.caPem && !/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(input.caPem)) return "The CA certificate must be in PEM form (-----BEGIN CERTIFICATE-----).";
  const groupsUsed = input.roleMappings.length > 0 || input.defaultRoleId !== null;
  if (groupsUsed && !input.groupBase) return "Enter the group base (where the groups are) to map groups to roles.";
  const seen = new Set<string>();
  for (const mapping of input.roleMappings) {
    const bad = validateDn("A group", mapping.group);
    if (bad) return bad;
    const key = normaliseDn(mapping.group);
    if (seen.has(key)) return `The group ${mapping.group} is listed twice.`;
    seen.add(key);
  }
  return (
    validateDn("The service account", input.bindDn) ??
    validateDn("The search base", input.userBase) ??
    (input.groupBase ? validateDn("The group base", input.groupBase) : null) ??
    validateFilterTemplate(input.userFilter)
  );
}

/**
 * The roles a mapping hands out must exist here, must not be the Owner's, and must be ones the person
 * saving may hand out (an administrator cannot map a group to Administrator and so make themselves one's
 * equal; only the Owner does that). Roles already mapped as saved are left as they are.
 */
export async function validateRoleMappings(workspaceId: string, actorRank: Rank, input: LdapInput): Promise<string | null> {
  const wanted = [...new Set([...input.roleMappings.map((m) => m.roleId), ...(input.defaultRoleId ? [input.defaultRoleId] : [])])];
  if (wanted.length === 0) return null;
  const roles = await query<{ id: string; kind: string | null }>(`SELECT id, kind FROM roles WHERE workspace_id = $1 AND id = ANY($2::text[])`, [workspaceId, wanted]);
  const kinds = new Map(roles.map((role) => [role.id, role.kind]));
  const saved = await ldapRepo.settings(workspaceId);
  const already = new Set([...(saved?.roleMappings ?? []).map((m) => m.roleId), ...(saved?.defaultRoleId ? [saved.defaultRoleId] : [])]);
  for (const id of wanted) {
    if (!kinds.has(id)) return "One of the roles no longer exists.";
    if (kinds.get(id) === "owner") return "A directory group cannot give the Owner role.";
    if (!already.has(id)) {
      try {
        assertMayAssign(actorRank, rankOfKind(kinds.get(id) ?? null));
      } catch {
        return "You can only map groups to roles below your own level.";
      }
    }
  }
  return null;
}

export async function configFor(workspaceId: string, input: LdapInput, bindPassword: string | undefined): Promise<LdapConfig | null> {
  // The saved password is only ever sent to the directory it was saved for: typing another address (or account) needs the password again.
  const saved = bindPassword ? null : (await ldapRepo.saved(workspaceId))?.config;
  const password = bindPassword || (saved && saved.url === input.url && saved.bindDn === input.bindDn && saved.startTls === input.startTls ? saved.bindPassword : undefined);
  if (!password) return null;
  return {
    url: input.url,
    startTls: input.startTls,
    caPem: input.caPem,
    bindDn: input.bindDn,
    bindPassword: password,
    userBase: input.userBase,
    userFilter: input.userFilter,
    emailAttribute: input.emailAttribute,
    nameAttribute: input.nameAttribute,
    titleAttribute: input.titleAttribute,
    departmentAttribute: input.departmentAttribute,
    groupBase: input.groupBase,
    nestedGroups: input.nestedGroups,
  };
}

/** A directory problem as an API answer — never containing a password. */
export function directoryProblem(error: unknown) {
  if (error instanceof LdapError) {
    const status = error.kind === "service_account" || error.kind === "config" || error.kind === "insecure" || error.kind === "blocked" ? 422 : 502;
    return problem(status, `ldap_${error.kind}`, error.message);
  }
  throw error;
}
