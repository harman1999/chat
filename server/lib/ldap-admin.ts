import { ldapRepo, type LdapInput } from "../repo/ldap";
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
  return (
    validateDn("The service account", input.bindDn) ??
    validateDn("The search base", input.userBase) ??
    validateFilterTemplate(input.userFilter)
  );
}

export async function configFor(workspaceId: string, input: LdapInput, bindPassword: string | undefined): Promise<LdapConfig | null> {
  const password = bindPassword || (await ldapRepo.saved(workspaceId))?.config.bindPassword;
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
