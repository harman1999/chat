import { query, queryOne } from "../db/client";
import { audit } from "../lib/audit";
import { rankOfKind } from "../lib/rank";
import { DEFAULT_MAPPING, MAPPING_CHOICES, readMapping, splitName, SCHEMA, type ScimAttributes, type ScimFilter, type ScimMapping } from "../lib/scim";
import { randomBytes } from "node:crypto";
import { revokeAllSessions } from "../lib/session-store";
import { notifySecurity } from "../lib/security-mail";
import { usersRepo } from "./users";

/** A person as SCIM needs to see them. */
export interface ScimRow {
  id: string;
  email: string;
  display_name: string;
  full_name: string;
  title: string;
  department: string;
  account_status: string;
  external_id: string | null;
  created_at: Date;
  updated_at: Date;
  role_kind: string | null;
}

const COLUMNS = `u.id, u.email, u.display_name, u.full_name, u.title, u.department, u.account_status,
  u.external_id, u.created_at, u.updated_at, COALESCE(r.kind, u.role) AS role_kind`;
const FROM = `FROM users u LEFT JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id`;

/** SCIM manages ordinary people. Owners and administrators are never changed by a provider. */
export const isProtected = (row: ScimRow) => rankOfKind(row.role_kind) > 1;

export function userResource(row: ScimRow, baseUrl: string) {
  const { givenName, familyName } = splitName(row.full_name);
  return {
    schemas: [SCHEMA.user, ...(row.department ? [SCHEMA.enterprise] : [])],
    id: row.id,
    ...(row.external_id ? { externalId: row.external_id } : {}),
    userName: row.email,
    name: { formatted: row.full_name, givenName, familyName },
    displayName: row.display_name,
    ...(row.title ? { title: row.title } : {}),
    emails: [{ value: row.email, type: "work", primary: true }],
    active: row.account_status === "active",
    ...(row.department ? { [SCHEMA.enterprise]: { department: row.department } } : {}),
    meta: {
      resourceType: "User",
      created: row.created_at.toISOString(),
      lastModified: row.updated_at.toISOString(),
      location: `${baseUrl}/Users/${row.id}`,
    },
  };
}

export type CreateResult = { ok: true; row: ScimRow } | { ok: false; reason: "email_taken" | "external_id_taken" };
export type UpdateResult = { ok: true; row: ScimRow } | { ok: false; reason: "email_taken" | "external_id_taken" };

async function ownerOf(workspaceId: string): Promise<string | null> {
  const row = await queryOne<{ id: string }>(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
      WHERE u.workspace_id = $1 AND r.kind = 'owner' AND u.account_status = 'active' ORDER BY u.created_at LIMIT 1`,
    [workspaceId],
  );
  return row?.id ?? null;
}

/** How many provisioning tokens a workspace may have at once. */
export const MAX_SCIM_TOKENS = 5;
export { MAPPING_CHOICES };

export const scimRepo = {
  /* ------------------------------- the token ------------------------------- */

  async tokenByHash(hash: string): Promise<{ id: string; workspaceId: string; createdBy: string | null } | null> {
    const row = await queryOne<{ id: string; workspace_id: string; created_by: string | null }>(
      `SELECT t.id, t.workspace_id, t.created_by FROM scim_tokens t JOIN workspaces w ON w.id = t.workspace_id
        WHERE t.token_hash = $1 AND w.archived_at IS NULL`,
      [hash],
    );
    return row ? { id: row.id, workspaceId: row.workspace_id, createdBy: row.created_by } : null;
  },

  /** At most once a minute, so a busy sync does not turn every request into a write. */
  async touchToken(id: string): Promise<void> {
    await query(`UPDATE scim_tokens SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`, [id]);
  },

  /** Every token (never the secret), oldest first. */
  async tokens(workspaceId: string) {
    return query<{ id: string; label: string; prefix: string; created_at: Date; last_used_at: Date | null; created_by_name: string | null }>(
      `SELECT t.id, t.label, t.prefix, t.created_at, t.last_used_at, u.display_name AS created_by_name
         FROM scim_tokens t LEFT JOIN users u ON u.id = t.created_by WHERE t.workspace_id = $1 ORDER BY t.created_at, t.id`,
      [workspaceId],
    );
  },

  /** Adds a token — one per identity provider. Returns null when the workspace already has the most allowed. */
  async addToken(workspaceId: string, createdBy: string, hash: string, prefix: string, label: string): Promise<string | null> {
    const rows = await query<{ id: string }>(
      `INSERT INTO scim_tokens (id, workspace_id, token_hash, prefix, created_by, label)
       SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT count(*) FROM scim_tokens WHERE workspace_id = $2) < $7
       RETURNING id`,
      [randomBytes(12).toString("hex"), workspaceId, hash, prefix, createdBy, label, MAX_SCIM_TOKENS],
    );
    return rows[0]?.id ?? null;
  },

  /** One token (`id`), or all of them — which turns provisioning off. */
  async revokeToken(workspaceId: string, id?: string): Promise<{ revoked: number; label: string | null }> {
    const rows = await query<{ label: string }>(
      `DELETE FROM scim_tokens WHERE workspace_id = $1 AND ($2::text IS NULL OR id = $2) RETURNING label`,
      [workspaceId, id ?? null],
    );
    return { revoked: rows.length, label: rows[0]?.label ?? null };
  },

  async mapping(workspaceId: string): Promise<ScimMapping> {
    const row = await queryOne<{ mapping: unknown }>(`SELECT settings->'scimMapping' AS mapping FROM workspaces WHERE id = $1`, [workspaceId]);
    return readMapping(row?.mapping);
  },

  async setMapping(workspaceId: string, mapping: ScimMapping): Promise<void> {
    await query(`UPDATE workspaces SET settings = settings || jsonb_build_object('scimMapping', $2::jsonb) WHERE id = $1`, [workspaceId, JSON.stringify(mapping)]);
  },

  /** Who actions are recorded against: whoever made the token, or the owner if they have gone. */
  async actor(workspaceId: string, createdBy: string | null): Promise<string | null> {
    return createdBy ?? (await ownerOf(workspaceId));
  },

  /* -------------------------------- reading --------------------------------- */

  async get(workspaceId: string, id: string): Promise<ScimRow | null> {
    return queryOne<ScimRow>(`SELECT ${COLUMNS} ${FROM} WHERE u.workspace_id = $1 AND u.id = $2 AND NOT u.is_bot`, [workspaceId, id]);
  },

  async list(workspaceId: string, filter: ScimFilter | null, startIndex: number, count: number): Promise<{ total: number; rows: ScimRow[] }> {
    const conditions = ["u.workspace_id = $1", "NOT u.is_bot"];
    const params: unknown[] = [workspaceId];
    if (filter) {
      params.push(filter.value);
      conditions.push(
        {
          userName: "lower(u.email) = lower($2)",
          email: "lower(u.email) = lower($2)",
          externalId: "u.external_id = $2",
          id: "u.id = $2",
          displayName: "lower(u.display_name) = lower($2)",
        }[filter.attribute],
      );
    }
    const where = conditions.join(" AND ");
    const total = await queryOne<{ n: string }>(`SELECT count(*) AS n ${FROM} WHERE ${where}`, params);
    const rows =
      count === 0
        ? []
        : await query<ScimRow>(`SELECT ${COLUMNS} ${FROM} WHERE ${where} ORDER BY u.created_at, u.id OFFSET ${startIndex - 1} LIMIT ${count}`, params);
    return { total: Number(total?.n ?? 0), rows };
  },

  /* -------------------------------- writing --------------------------------- */

  /**
   * Creates a Member. Never an administrator: a provider's say-so is not a reason to hand
   * out authority, so a role in the request is simply not read.
   */
  async create(workspaceId: string, attributes: ScimAttributes, actorId: string | null): Promise<CreateResult> {
    const email = (attributes.userName ?? attributes.email) as string;
    if (attributes.externalId && (await queryOne(`SELECT 1 FROM users WHERE workspace_id = $1 AND external_id = $2`, [workspaceId, attributes.externalId]))) {
      return { ok: false, reason: "external_id_taken" };
    }

    const fullName =
      attributes.formatted ||
      [attributes.givenName, attributes.familyName].filter(Boolean).join(" ") ||
      attributes.displayName ||
      email.split("@")[0];
    // Nobody knows this password: the person signs in through the provider (single sign-on)
    // or sets their own with "Forgot password".
    const password = randomBytes(32).toString("base64url");

    let created: Awaited<ReturnType<typeof usersRepo.create>> | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      const base = fullName.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "") || "user";
      const input = {
        workspaceId, fullName, email, password,
        username: attempt === 0 ? undefined : `${base}.${Math.floor(100 + Math.random() * 900)}`,
        title: attributes.title, department: attributes.department,
      };
      created = await usersRepo.create({ ...input, channels: ["general"] });
      // A workspace without a #general channel still gets the person.
      if (!created.ok && created.reason === "unknown_channels") created = await usersRepo.create(input);
      if (created.ok || created.reason !== "username_taken") break;
    }
    if (!created?.ok) return { ok: false, reason: "email_taken" };

    const id = created.user.id;
    await query(
      `UPDATE users SET display_name = COALESCE($2, display_name), external_id = $3, updated_at = now() WHERE id = $1`,
      [id, attributes.displayName ?? null, attributes.externalId ?? null],
    );
    if (attributes.active === false) await query(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, [id]);

    if (actorId) await audit({ actorId, action: "scim.user_created", category: "user", severity: "warning", target: `SCIM: ${email}` });
    return { ok: true, row: (await scimRepo.get(workspaceId, id)) as ScimRow };
  },

  /**
   * Applies attributes to a person. `replace` is a PUT, where optional attributes that are
   * not mentioned are cleared; otherwise only what was named changes.
   */
  async update(workspaceId: string, row: ScimRow, attributes: ScimAttributes, replace: boolean, actorId: string | null, mapping: ScimMapping = DEFAULT_MAPPING): Promise<UpdateResult> {
    const newEmail = attributes.userName ?? attributes.email;
    if (newEmail && newEmail !== row.email.toLowerCase()) {
      if (await queryOne(`SELECT 1 FROM users WHERE workspace_id = $1 AND lower(email) = $2 AND id <> $3`, [workspaceId, newEmail, row.id])) {
        return { ok: false, reason: "email_taken" };
      }
    }
    if (attributes.externalId && attributes.externalId !== row.external_id) {
      if (await queryOne(`SELECT 1 FROM users WHERE workspace_id = $1 AND external_id = $2 AND id <> $3`, [workspaceId, attributes.externalId, row.id])) {
        return { ok: false, reason: "external_id_taken" };
      }
    }

    const current = splitName(row.full_name);
    const given = attributes.givenName ?? current.givenName;
    const family = attributes.familyName ?? current.familyName;
    const fullName =
      attributes.formatted ?? (attributes.givenName !== undefined || attributes.familyName !== undefined ? `${given} ${family}`.trim() || row.full_name : row.full_name);

    await query(
      `UPDATE users SET email = $2, full_name = $3, display_name = $4, title = $5, department = $6,
                        external_id = $7, updated_at = now() WHERE id = $1`,
      [
        row.id,
        newEmail ?? row.email,
        fullName,
        attributes.displayName ?? row.display_name,
        attributes.title ?? (replace && mapping.title !== "ignore" ? "" : row.title),
        attributes.department ?? (replace && mapping.department !== "ignore" ? "" : row.department),
        attributes.externalId === undefined ? row.external_id : attributes.externalId,
      ],
    );

    if (newEmail && newEmail !== row.email.toLowerCase()) {
      // The old address is told, like any other email change.
      void notifySecurity(row.id, { kind: "email_changed", newEmail }, { to: row.email });
      if (actorId) await audit({ actorId, action: "scim.email_changed", category: "user", severity: "warning", target: `SCIM: ${row.email} → ${newEmail}` });
    }
    if (attributes.active !== undefined) await scimRepo.setActive(workspaceId, row.id, attributes.active, actorId);
    return { ok: true, row: (await scimRepo.get(workspaceId, row.id)) as ScimRow };
  },

  /** Deactivation signs the person out everywhere at once, like an administrator's would. */
  async setActive(workspaceId: string, id: string, active: boolean, actorId: string | null): Promise<void> {
    const rows = await query<{ account_status: string; email: string }>(
      `UPDATE users SET account_status = $3, updated_at = now()
        WHERE id = $1 AND workspace_id = $2 AND account_status IS DISTINCT FROM $3 RETURNING account_status, email`,
      [id, workspaceId, active ? "active" : "deactivated"],
    );
    if (rows.length === 0) return; // already in that state
    if (!active) await revokeAllSessions(id);
    if (actorId) {
      await audit({
        actorId,
        action: active ? "scim.user_reactivated" : "scim.user_deactivated",
        category: "user",
        severity: active ? "info" : "warning",
        target: `SCIM: ${rows[0].email}`,
      });
    }
  },
};
