import type {
  DlpRule,
  ScimMapping,
  LegalHold,
  AdminUser,
  AuditLogEntry,
  Channel,
  DailyMetric,
  ID,
  Permission,
  Role,
  StorageBucket,
  BotAccount,
  IncomingWebhook,
  IntegrationToken,
  OAuthApp,
  OutgoingOAuthConnection,
  OutgoingWebhook,
  SlashCommand,
  SystemHealth,
  SystemSettings,
  WorkspaceStats,
} from "@/types";
import {
  adminUsers,
  auditLog,
  channels,
  dailyMetrics,
  permissions,
  roles,
  storageBuckets,
  systemHealth,
  systemSettings,
  workspaceStats,
} from "@/data";
import { mockResolve, request, USE_MOCK_TRANSPORT } from "./http";

/**
 * Administration endpoints.
 *
 * Kept separate from the product services because they sit behind a different
 * authorisation boundary — the API will gate this whole surface on the
 * `p_admin_*` permissions rather than channel membership.
 */
/** The single sign-on setting as an administrator sees it. The secret is never part of it. */
export interface SecurityAlerts {
  /** Accounts locked out this moment (first 20). */
  lockedNow: { id: string; displayName: string; email: string }[];
  lockedNowTotal: number;
  last24h: {
    passwordLockouts: number;
    /** Right password, wrong second step: the password is known to someone. */
    twoFactorLockouts: number;
    accountsTwoFactor: number;
  };
}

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
  /** Where the groups are, to give roles by group. */
  groupBase: string | null;
  nestedGroups: boolean;
  roleMappings: { group: string; roleId: string }[];
  defaultRoleId: string | null;
  sessionHours: number;
}

/** What is sent to save or test: the settings, plus the service account's password (blank keeps the saved one). */
export type LdapDraft = Omit<LdapSettings, "hasBindPassword"> & { bindPassword?: string };

export interface LdapUserCheck {
  found: boolean;
  dn?: string;
  email?: string | null;
  name?: string | null;
  title?: string | null;
  department?: string | null;
  /** The groups they are directly in (null when groups are not read). */
  groups?: string[] | null;
  /** The role their groups would give under these settings (null: unchanged). */
  roleName?: string | null;
  /** null when no password was tried. */
  passwordOk?: boolean | null;
}

export interface ScimTokenInfo {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  createdBy: string | null;
  lastUsedAt: string | null;
}

export interface ScimStatus {
  enabled: boolean;
  baseUrl: string;
  maxTokens: number;
  tokens: ScimTokenInfo[];
  tokenPrefix: string | null;
  createdAt: string | null;
  createdBy: string | null;
  lastUsedAt: string | null;
}

export interface SsoSettings {
  enabled: boolean;
  label: string;
  issuer: string;
  clientId: string;
  hasSecret: boolean;
  allowedDomains: string[];
  autoCreate: boolean;
  enforced: boolean;
  /** Where the provider must be told to send people back to. */
  redirectUri: string;
}

export type SsoInput = Omit<SsoSettings, "hasSecret" | "redirectUri"> & { clientSecret?: string };

const emptySso: SsoSettings = {
  enabled: false,
  label: "Single sign-on",
  issuer: "",
  clientId: "",
  hasSecret: false,
  allowedDomains: [],
  autoCreate: false,
  enforced: false,
  redirectUri: "",
};

export interface SamlSettings {
  enabled: boolean;
  label: string;
  idpEntityId: string;
  ssoUrl: string;
  idpCerts: string[];
  emailAttribute: string;
  nameAttribute: string | null;
  allowedDomains: string[];
  autoCreate: boolean;
  enforced: boolean;
}

/** What the identity provider's administrator needs from this server. */
export interface SamlServiceProvider {
  entityId: string;
  acsUrl: string;
  metadataUrl: string;
}

const emptySaml: { settings: SamlSettings; sp: SamlServiceProvider } = {
  settings: {
    enabled: false, label: "Single sign-on", idpEntityId: "", ssoUrl: "", idpCerts: [], emailAttribute: "email",
    nameAttribute: null, allowedDomains: [], autoCreate: false, enforced: false,
  },
  sp: { entityId: "", acsUrl: "", metadataUrl: "" },
};

export const adminService = {
  async stats(): Promise<WorkspaceStats> {
    if (USE_MOCK_TRANSPORT) return mockResolve(workspaceStats, 260);
    return request<WorkspaceStats>("/admin/stats");
  },

  async activity(days = 30): Promise<DailyMetric[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(dailyMetrics.slice(-days), 300);
    return request<DailyMetric[]>(`/admin/activity?days=${days}`);
  },

  async listUsers(): Promise<AdminUser[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(adminUsers, 340);
    return request<AdminUser[]>("/admin/users");
  },

  async setUserRole(userId: ID, roleId: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 260);
    return request<void>(`/admin/users/${userId}/role`, { method: "PUT", body: { roleId } });
  },

  /**
   * Creates an account. Not an invitation — there is no mail transport, so the
   * administrator sets the first password and passes it on themselves.
   */
  async createUser(input: {
    email: string;
    fullName: string;
    password: string;
    username?: string;
    roleId?: string;
    title?: string;
    department?: string;
    channels?: string[];
    /** When the account stops working by itself (ISO time); left out for open-ended access. */
    accessExpiresAt?: string;
    /** Guests only: keep them to exactly the channels they are put in. */
    lockChannels?: boolean;
    /** Guests only: the most channels they may be in. */
    maxChannels?: number;
  }): Promise<AdminUser> {
    if (USE_MOCK_TRANSPORT) return mockResolve(adminUsers[0], 320);
    return request<AdminUser>("/admin/users", { method: "POST", body: input });
  },

  /** Sets a temporary password and ends their sessions. The password is returned once. */
  async resetPassword(userId: ID): Promise<{ password: string; username: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ password: "mock-temporary-pw", username: "mock" }, 300);
    return request<{ password: string; username: string }>(`/admin/users/${userId}/password`, { method: "POST" });
  },

  async ldapSettings(): Promise<{ settings: LdapSettings | null; allowInsecure: boolean }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ settings: null, allowInsecure: false }, 100);
    return request("/admin/ldap");
  },

  async saveLdap(draft: LdapDraft): Promise<{ settings: LdapSettings }> {
    if (USE_MOCK_TRANSPORT) throw new Error("LDAP needs the real server.");
    return request("/admin/ldap", { method: "PUT", body: draft });
  },

  /** Tries the settings as typed, saved or not. */
  async testLdap(settings: LdapDraft): Promise<{ ok: true; message: string }> {
    if (USE_MOCK_TRANSPORT) throw new Error("LDAP needs the real server.");
    return request("/admin/ldap/test", { method: "POST", body: { settings } });
  },

  /** Looks one person up with the settings as typed; with a password, also checks it. */
  async testLdapUser(settings: LdapDraft, username: string, password?: string): Promise<LdapUserCheck> {
    if (USE_MOCK_TRANSPORT) throw new Error("LDAP needs the real server.");
    return request("/admin/ldap/test-user", { method: "POST", body: { settings, username, password: password || undefined } });
  },

  async scimStatus(): Promise<ScimStatus> {
    if (USE_MOCK_TRANSPORT) {
      return mockResolve({ enabled: false, baseUrl: "https://example.com/api/v1/scim/v2", maxTokens: 5, tokens: [], tokenPrefix: null, createdAt: null, createdBy: null, lastUsedAt: null }, 100);
    }
    return request<ScimStatus>("/admin/scim");
  },

  /** Adds a token (turning provisioning on). The token is returned once. */
  async createScimToken(label = ""): Promise<{ token: string; baseUrl: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ token: "hlx_scim_mock", baseUrl: "https://example.com/api/v1/scim/v2" }, 200);
    return request<{ token: string; baseUrl: string }>("/admin/scim", { method: "POST", body: { label } });
  },

  /** One token, or — with no id — all of them (provisioning off). */
  async revokeScimToken(id?: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 200);
    return request<void>(id ? `/admin/scim?id=${encodeURIComponent(id)}` : "/admin/scim", { method: "DELETE" });
  },

  async legalHolds(): Promise<{ holds: LegalHold[]; maxActive: number }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ holds: [], maxActive: 50 }, 100);
    return request<{ holds: LegalHold[]; maxActive: number }>("/admin/legal-holds");
  },

  async placeLegalHold(input: { name: string; reason: string; scope: LegalHold["scope"]; channelIds: ID[]; userIds: ID[] }): Promise<{ id: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ id: "hold_mock" }, 200);
    return request<{ id: string }>("/admin/legal-holds", { method: "POST", body: input });
  },

  async releaseLegalHold(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 200);
    return request<void>(`/admin/legal-holds/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async dlpRules(): Promise<{ rules: DlpRule[]; builtins: { id: string; label: string }[]; maxRules: number }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ rules: [], builtins: [], maxRules: 50 }, 100);
    return request<{ rules: DlpRule[]; builtins: { id: string; label: string }[]; maxRules: number }>("/admin/dlp");
  },

  async addDlpRule(input: { name: string; builtin?: string; pattern?: string; action: DlpRule["action"] }): Promise<{ id: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ id: "dlp_mock" }, 200);
    return request<{ id: string }>("/admin/dlp", { method: "POST", body: input });
  },

  async updateDlpRule(id: ID, patch: { name?: string; action?: DlpRule["action"]; enabled?: boolean }): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    return request<void>(`/admin/dlp/${encodeURIComponent(id)}`, { method: "PATCH", body: patch });
  },

  async deleteDlpRule(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    return request<void>(`/admin/dlp/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async scimMapping(): Promise<{ mapping: ScimMapping; choices: Record<keyof ScimMapping, string[]> }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ mapping: { displayName: "displayName", fullName: "name", title: "title", department: "department", email: "userName" }, choices: { displayName: [], fullName: [], title: [], department: [], email: [] } }, 100);
    return request("/admin/scim/mapping");
  },

  async saveScimMapping(mapping: ScimMapping): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 200);
    return request<void>("/admin/scim/mapping", { method: "PUT", body: mapping });
  },

  /** What a sample SCIM user would become under a mapping (or the saved one). Writes nothing. */
  async previewScimMapping(user: unknown, mapping?: ScimMapping): Promise<{ email: string | null; fullName: string; displayName: string; title: string; department: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ email: null, fullName: "", displayName: "", title: "", department: "" }, 100);
    return (await request<{ fields: { email: string | null; fullName: string; displayName: string; title: string; department: string } }>("/admin/scim/mapping/preview", { method: "POST", body: { user, mapping } })).fields;
  },

  /** Who is locked out now, and recent lockouts — for the banner across Administration. */
  async securityAlerts(): Promise<SecurityAlerts> {
    if (USE_MOCK_TRANSPORT) {
      return mockResolve({ lockedNow: [], lockedNowTotal: 0, last24h: { passwordLockouts: 0, twoFactorLockouts: 0, accountsTwoFactor: 0 } }, 100);
    }
    return request<SecurityAlerts>("/admin/security/alerts");
  },

  /** Lets someone back in after too many failed sign-ins, without waiting out the window. */
  async unlockUser(userId: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>(`/admin/users/${userId}/unlock`, { method: "POST" });
  },

  /** An administrator vouches that the address is the person's own (or takes that back). */
  async setEmailVerified(userId: ID, verified: boolean): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>(`/admin/users/${userId}/email-verified`, { method: "PUT", body: { verified } });
  },

  /** When an account stops working by itself (a guest, a contractor); null makes the access open-ended again. */
  async setAccessEnd(userId: ID, expiresAt: string | null): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>(`/admin/users/${userId}/access-end`, { method: "PUT", body: { expiresAt } });
  },

  /** Keeps a guest to exactly these channels (null: no limit; an empty list: direct messages only). `removeOthers` takes them out of the channels they are in that are not listed. */
  async setChannelLimit(userId: ID, channelIds: string[] | null, removeOthers = false): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>(`/admin/users/${userId}/channel-limit`, { method: "PUT", body: { channelIds, removeOthers } });
  },

  /** Keeps a guest to at most this many channels (null: no cap; 0: direct messages only). A guest already in more is refused (409). */
  async setChannelCap(userId: ID, maxChannels: number | null): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>(`/admin/users/${userId}/channel-cap`, { method: "PUT", body: { maxChannels } });
  },

  /** Turns off their two-factor sign-in (a lost phone) and ends their sessions. */
  async resetTwoFactor(userId: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>(`/admin/users/${userId}/two-factor`, { method: "DELETE" });
  },

  /** Passkey only: the password is refused at sign-in. Needs a passkey already; ends their sessions. */
  async setPasskeyOnly(userId: ID, enabled: boolean): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>(`/admin/users/${userId}/passkey-only`, { method: "PUT", body: { enabled } });
  },

  async setUserStatus(userId: ID, status: AdminUser["status"]): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 260);
    return request<void>(`/admin/users/${userId}/status`, { method: "PUT", body: { status } });
  },

  async health(): Promise<SystemHealth> {
    if (USE_MOCK_TRANSPORT) return mockResolve(systemHealth, 200);
    return request<SystemHealth>("/admin/metrics");
  },

  /* ---------------------------------------------------------------------- */
  /*  Integrations                                                           */
  /* ---------------------------------------------------------------------- */

  /**
   * Every create here returns a secret exactly once. Nothing stores it, so the
   * caller must show it to the administrator before the response is discarded.
   */
  integrations: {
    listBots: () => request<BotAccount[]>("/admin/integrations/bots"),

    createBot: (input: { displayName: string; username: string; description?: string }) =>
      request<{ bot: BotAccount; token: string }>("/admin/integrations/bots", {
        method: "POST",
        body: input,
      }),

    setBotActive: (botId: ID, isActive: boolean) =>
      request<void>(`/admin/integrations/bots/${botId}`, { method: "PUT", body: { isActive } }),

    listTokens: (botId: ID) =>
      request<IntegrationToken[]>(`/admin/integrations/bots/${botId}/tokens`),

    issueToken: (botId: ID, name: string) =>
      request<{ token: string }>(`/admin/integrations/bots/${botId}/tokens`, {
        method: "POST",
        body: { name },
      }),

    revokeToken: (botId: ID, tokenId: ID) =>
      request<void>(`/admin/integrations/bots/${botId}/tokens/${tokenId}`, { method: "DELETE" }),

    listIncoming: () => request<IncomingWebhook[]>("/admin/integrations/incoming-webhooks"),

    createIncoming: (input: { name: string; channelId: ID; botUserId: ID }) =>
      request<{ id: ID; url: string }>("/admin/integrations/incoming-webhooks", {
        method: "POST",
        body: input,
      }),

    /** Disabling stops an integration working without discarding its history. */
    setEnabled: (
      kind: "incoming-webhooks" | "outgoing-webhooks" | "slash-commands" | "oauth-apps",
      id: ID,
      isEnabled: boolean,
    ) =>
      request<void>(`/admin/integrations/${kind}/${id}/enabled`, {
        method: "PUT",
        body: { isEnabled },
      }),

    deleteIncoming: (id: ID) =>
      request<void>(`/admin/integrations/incoming-webhooks/${id}`, { method: "DELETE" }),

    listOutgoing: () => request<OutgoingWebhook[]>("/admin/integrations/outgoing-webhooks"),

    createOutgoing: (input: {
      name: string;
      channelId: ID | null;
      targetUrl: string;
      triggerWords: string[];
      connectionId?: ID | null;
    }) =>
      request<{ id: ID; signingSecret: string }>("/admin/integrations/outgoing-webhooks", {
        method: "POST",
        body: input,
      }),

    deleteOutgoing: (id: ID) =>
      request<void>(`/admin/integrations/outgoing-webhooks/${id}`, { method: "DELETE" }),

    listCommands: () => request<SlashCommand[]>("/admin/integrations/slash-commands"),

    createCommand: (input: {
      command: string;
      name: string;
      description?: string;
      usageHint?: string;
      targetUrl: string;
      connectionId?: ID | null;
    }) =>
      request<{ id: ID; signingSecret: string }>("/admin/integrations/slash-commands", {
        method: "POST",
        body: input,
      }),

    deleteCommand: (id: ID) =>
      request<void>(`/admin/integrations/slash-commands/${id}`, { method: "DELETE" }),

    listApps: () => request<OAuthApp[]>("/admin/integrations/oauth-apps"),

    createApp: (input: {
      name: string;
      description?: string;
      redirectUris: string[];
      scopes?: string[];
    }) =>
      request<{ id: ID; clientId: string; clientSecret: string }>(
        "/admin/integrations/oauth-apps",
        { method: "POST", body: input },
      ),

    deleteApp: (id: ID) =>
      request<void>(`/admin/integrations/oauth-apps/${id}`, { method: "DELETE" }),

    listConnections: () =>
      request<OutgoingOAuthConnection[]>("/admin/integrations/oauth-connections"),

    createConnection: (input: {
      name: string;
      provider?: string;
      clientId: string;
      clientSecret: string;
      authorizeUrl: string;
      tokenUrl: string;
      scopes?: string[];
    }) =>
      request<{ id: ID }>("/admin/integrations/oauth-connections", { method: "POST", body: input }),

    authorizeUrlFor: (id: ID) =>
      request<{ authorizeUrl: string }>(`/admin/integrations/oauth-connections/${id}/authorize`),

    deleteConnection: (id: ID) =>
      request<void>(`/admin/integrations/oauth-connections/${id}`, { method: "DELETE" }),
  },

  async listChannels(): Promise<Channel[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(channels, 280);
    return request<Channel[]>("/admin/channels");
  },

  async listRoles(): Promise<Role[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(roles, 200);
    return request<Role[]>("/admin/roles");
  },

  async createRole(input: {
    name: string;
    description?: string;
    copyFromRoleId?: ID | null;
  }): Promise<Role> {
    return request<Role>("/admin/roles", { method: "POST", body: input });
  },

  /** Its members move to Member; the result says how many. */
  async deleteRole(roleId: ID): Promise<{ movedMembers: number; movedTo: ID }> {
    return request<{ movedMembers: number; movedTo: ID }>(`/admin/roles/${roleId}`, {
      method: "DELETE",
    });
  },

  /** Saves matrix edits together; either all land or none do. */
  async savePermissionChanges(
    changes: { roleId: ID; permissionId: ID; granted: boolean }[],
  ): Promise<{ applied: number }> {
    return request<{ applied: number }>("/admin/permissions", {
      method: "PUT",
      body: { changes },
    });
  },

  async listPermissions(): Promise<Permission[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(permissions, 200);
    return request<Permission[]>("/admin/permissions");
  },

  async setRolePermission(roleId: ID, permissionId: ID, granted: boolean): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 200);
    return request<void>(`/admin/roles/${roleId}/permissions/${permissionId}`, {
      method: granted ? "PUT" : "DELETE",
    });
  },

  async storage(): Promise<StorageBucket[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(storageBuckets, 240);
    return request<StorageBucket[]>("/admin/storage");
  },

  /** Whether uploads are scanned for malware: a fact about how the server is set up. */
  async storageScanning(): Promise<{ enabled: boolean; engine: string | null; onError: "closed" | "open" | null }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ enabled: false, engine: null, onError: null }, 120);
    return request("/admin/storage/scanning");
  },

  async sso(): Promise<SsoSettings> {
    if (USE_MOCK_TRANSPORT) return mockResolve(emptySso, 120);
    return request<SsoSettings>("/admin/sso");
  },

  /** Leave `clientSecret` out to keep the stored one; it is never returned. */
  async saveSso(input: SsoInput): Promise<SsoSettings> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ ...emptySso, ...input, hasSecret: true }, 200);
    return request<SsoSettings>("/admin/sso", { method: "PUT", body: input });
  },

  /** Can this issuer address be reached, and is it what it says? */
  async testSso(issuer: string): Promise<{ ok: true }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ ok: true as const }, 200);
    return request<{ ok: true }>("/admin/sso/test", { method: "POST", body: { issuer } });
  },

  async saml(): Promise<{ settings: SamlSettings; sp: SamlServiceProvider }> {
    if (USE_MOCK_TRANSPORT) return mockResolve(emptySaml, 120);
    return request<{ settings: SamlSettings; sp: SamlServiceProvider }>("/admin/saml");
  },

  async saveSaml(input: SamlSettings): Promise<{ settings: SamlSettings; sp: SamlServiceProvider }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ ...emptySaml, settings: input }, 200);
    return request<{ settings: SamlSettings; sp: SamlServiceProvider }>("/admin/saml", { method: "PUT", body: input });
  },

  async settings(): Promise<SystemSettings> {
    if (USE_MOCK_TRANSPORT) return mockResolve(systemSettings, 200);
    return request<SystemSettings>("/admin/settings");
  },

  async updateSettings(patch: Partial<SystemSettings>): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 300);
    return request<void>("/admin/settings", { method: "PATCH", body: patch });
  },

  /** How many messages a retention of this many days would delete right now. */
  async retentionPreview(days: number): Promise<{ days: number; messages: number }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ days, messages: 0 }, 200);
    return request<{ days: number; messages: number }>(`/admin/retention?days=${days}`);
  },

  /** Replaces the workspace logo with this image. Resolves to its new URL. */
  async uploadLogo(file: File): Promise<{ logoUrl: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ logoUrl: URL.createObjectURL(file) }, 300);
    return request<{ logoUrl: string }>("/admin/workspace/logo", { method: "PUT", body: file });
  },

  async removeLogo(): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 200);
    return request<void>("/admin/workspace/logo", { method: "DELETE" });
  },

  async auditLog(): Promise<AuditLogEntry[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(auditLog, 320);
    return request<AuditLogEntry[]>("/admin/audit-log");
  },
};
