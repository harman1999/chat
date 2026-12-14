import { query, queryOne } from "../db/client";
import type { LdapConfig } from "../lib/ldap";
import type { RoleMapping } from "../lib/ldap-roles";
import { decryptSecret, encryptSecret } from "../lib/secrets";

/** What an administrator sees: everything but the service account's password. */
export interface LdapSettings {
  enabled: boolean;
  enforced: boolean;
  autoCreate: boolean;
  url: string;
  startTls: boolean;
  caPem: string | null;
  bindDn: string;
  hasBindPassword: boolean;
  userBase: string;
  userFilter: string;
  emailAttribute: string;
  nameAttribute: string;
  titleAttribute: string | null;
  departmentAttribute: string | null;
  groupBase: string | null;
  nestedGroups: boolean;
  roleMappings: RoleMapping[];
  defaultRoleId: string | null;
  sessionHours: number;
}

/** What sign-in needs: the connection details, with the password decrypted. */
export interface ActiveDirectory {
  workspaceId: string;
  config: LdapConfig;
  enforced: boolean;
  autoCreate: boolean;
  sessionHours: number;
  roleMappings: RoleMapping[];
  defaultRoleId: string | null;
}

interface Row {
  workspace_id: string;
  enabled: boolean;
  enforced: boolean;
  auto_create: boolean;
  url: string;
  start_tls: boolean;
  ca_pem: string | null;
  bind_dn: string;
  bind_password_enc: string;
  user_base: string;
  user_filter: string;
  email_attribute: string;
  name_attribute: string;
  title_attribute: string | null;
  department_attribute: string | null;
  group_base: string | null;
  nested_groups: boolean;
  role_mappings: RoleMapping[] | null;
  default_role_id: string | null;
  session_hours: number;
}

const toActive = (row: Row): ActiveDirectory => ({
  workspaceId: row.workspace_id,
  enforced: row.enforced,
  autoCreate: row.auto_create,
  sessionHours: row.session_hours,
  roleMappings: row.role_mappings ?? [],
  defaultRoleId: row.default_role_id,
  config: {
    url: row.url,
    startTls: row.start_tls,
    caPem: row.ca_pem,
    bindDn: row.bind_dn,
    bindPassword: decryptSecret(row.bind_password_enc),
    userBase: row.user_base,
    userFilter: row.user_filter,
    emailAttribute: row.email_attribute,
    nameAttribute: row.name_attribute,
    titleAttribute: row.title_attribute,
    departmentAttribute: row.department_attribute,
    groupBase: row.group_base,
    nestedGroups: row.nested_groups,
  },
});

export interface LdapInput {
  enabled: boolean;
  enforced: boolean;
  autoCreate: boolean;
  url: string;
  startTls: boolean;
  caPem: string | null;
  bindDn: string;
  userBase: string;
  userFilter: string;
  emailAttribute: string;
  nameAttribute: string;
  titleAttribute: string | null;
  departmentAttribute: string | null;
  groupBase: string | null;
  nestedGroups: boolean;
  roleMappings: RoleMapping[];
  defaultRoleId: string | null;
  sessionHours: number;
}

export const ldapRepo = {
  async settings(workspaceId: string): Promise<LdapSettings | null> {
    const row = await queryOne<Row>(`SELECT * FROM ldap_providers WHERE workspace_id = $1`, [workspaceId]);
    if (!row) return null;
    return {
      enabled: row.enabled,
      enforced: row.enforced,
      autoCreate: row.auto_create,
      url: row.url,
      startTls: row.start_tls,
      caPem: row.ca_pem,
      bindDn: row.bind_dn,
      hasBindPassword: Boolean(row.bind_password_enc),
      userBase: row.user_base,
      userFilter: row.user_filter,
      emailAttribute: row.email_attribute,
      nameAttribute: row.name_attribute,
      titleAttribute: row.title_attribute,
      departmentAttribute: row.department_attribute,
      groupBase: row.group_base,
      nestedGroups: row.nested_groups,
      roleMappings: row.role_mappings ?? [],
      defaultRoleId: row.default_role_id,
      sessionHours: row.session_hours,
    };
  },

  /** The saved connection, secret and all — for testing a draft that leaves the password blank. */
  async saved(workspaceId: string): Promise<ActiveDirectory | null> {
    const row = await queryOne<Row>(`SELECT * FROM ldap_providers WHERE workspace_id = $1`, [workspaceId]);
    return row ? toActive(row) : null;
  },

  /** Directories that are switched on, among these workspaces. */
  async activeFor(workspaceIds: string[]): Promise<Map<string, ActiveDirectory>> {
    if (workspaceIds.length === 0) return new Map();
    const rows = await query<Row>(`SELECT * FROM ldap_providers WHERE enabled AND workspace_id = ANY($1::text[])`, [workspaceIds]);
    return new Map(rows.map((row) => [row.workspace_id, toActive(row)]));
  },

  /** Every directory that is switched on (for the background check). */
  async allActive(onlyWorkspaceIds?: string[]): Promise<ActiveDirectory[]> {
    const rows = await query<Row>(
      `SELECT l.* FROM ldap_providers l JOIN workspaces w ON w.id = l.workspace_id
        WHERE l.enabled AND w.archived_at IS NULL AND ($1::text[] IS NULL OR l.workspace_id = ANY($1::text[]))`,
      [onlyWorkspaceIds ?? null],
    );
    return rows.map(toActive);
  },

  /**
   * Directories that make accounts for people they vouch for — optionally only one workspace's.
   * With `anyDirectory`, every directory that is switched on (for a sign-in by bare username, where
   * the directory is the only way to learn who the person is).
   */
  async autoCreateTargets(workspaceSlug?: string, anyDirectory = false): Promise<ActiveDirectory[]> {
    const rows = await query<Row>(
      `SELECT l.* FROM ldap_providers l JOIN workspaces w ON w.id = l.workspace_id
        WHERE l.enabled AND (l.auto_create OR $2::boolean) AND w.archived_at IS NULL AND ($1::text IS NULL OR w.slug = $1)
        ORDER BY w.created_at
        LIMIT 5`,
      [workspaceSlug ?? null, anyDirectory],
    );
    return rows.map(toActive);
  },

  /** How many directories are switched on across the installation. */
  async enabledCount(): Promise<number> {
    const row = await queryOne<{ n: string }>(`SELECT count(*)::text AS n FROM ldap_providers l JOIN workspaces w ON w.id = l.workspace_id WHERE l.enabled AND w.archived_at IS NULL`);
    return Number(row?.n ?? 0);
  },

  /** Whether passwords are off for this workspace's members (the owner always keeps one). */
  async isEnforced(workspaceId: string): Promise<boolean> {
    const row = await queryOne<{ x: boolean }>(`SELECT (enabled AND enforced) AS x FROM ldap_providers WHERE workspace_id = $1`, [workspaceId]);
    return row?.x ?? false;
  },

  /**
   * Saves the settings. Without a new service-account password the old one is kept, but only while the directory it
   * belongs to is unchanged (address, account, STARTTLS): pointing the settings at another server must not hand it the old password.
   */
  async save(workspaceId: string, input: LdapInput, bindPassword: string | undefined): Promise<boolean> {
    const existing = await queryOne<{ bind_password_enc: string; url: string; bind_dn: string; start_tls: boolean }>(`SELECT bind_password_enc, url, bind_dn, start_tls FROM ldap_providers WHERE workspace_id = $1`, [workspaceId]);
    const sameDirectory = !!existing && existing.url === input.url && existing.bind_dn === input.bindDn && existing.start_tls === input.startTls;
    if (!bindPassword && !(existing && sameDirectory)) return false; // a first save, or a different directory, needs the password
    const secret = bindPassword ? encryptSecret(bindPassword) : (existing as { bind_password_enc: string }).bind_password_enc;
    await query(
      `INSERT INTO ldap_providers (workspace_id, enabled, enforced, auto_create, url, start_tls, ca_pem, bind_dn, bind_password_enc,
                                   user_base, user_filter, email_attribute, name_attribute, title_attribute, department_attribute, session_hours,
                                   group_base, role_mappings, default_role_id, nested_groups)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20)
       ON CONFLICT (workspace_id) DO UPDATE SET
         enabled = $2, enforced = $3, auto_create = $4, url = $5, start_tls = $6, ca_pem = $7, bind_dn = $8, bind_password_enc = $9,
         user_base = $10, user_filter = $11, email_attribute = $12, name_attribute = $13, title_attribute = $14,
         department_attribute = $15, session_hours = $16, group_base = $17, role_mappings = $18::jsonb,
         default_role_id = $19, nested_groups = $20, updated_at = now()`,
      [
        workspaceId, input.enabled, input.enforced, input.autoCreate, input.url, input.startTls, input.caPem, input.bindDn, secret,
        input.userBase, input.userFilter, input.emailAttribute, input.nameAttribute, input.titleAttribute, input.departmentAttribute, input.sessionHours,
        input.groupBase, JSON.stringify(input.roleMappings), input.defaultRoleId, input.nestedGroups,
      ],
    );
    return true;
  },
};
