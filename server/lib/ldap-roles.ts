import { query, queryOne } from "../db/client";
import { audit } from "./audit";
import { rankOfKind } from "./rank";
import type { DirectoryEntry } from "./ldap";

export interface RoleMapping {
  /** The group's distinguished name. */
  group: string;
  roleId: string;
}

/** A DN compared the way a directory does: case and the spaces around "," and "=" do not matter. */
export function normaliseDn(dn: string): string {
  return dn.trim().toLowerCase().replace(/\s*([,=+])\s*/g, "$1");
}

/**
 * The role the directory's groups give someone: the highest-ranked among the mapped groups they are in
 * (Administrator over everything else; among equals the one listed first), else the default, else null —
 * "leave them as they are". `groups` null (not read, or the directory could not answer) is always null.
 */
export function chooseRole(
  mappings: RoleMapping[],
  defaultRoleId: string | null,
  groups: string[] | null,
  rankOf: (roleId: string) => number,
): string | null {
  if (groups === null) return null;
  const have = new Set(groups.map(normaliseDn));
  let best: { roleId: string; rank: number } | null = null;
  for (const mapping of mappings) {
    if (!have.has(normaliseDn(mapping.group))) continue;
    const rank = rankOf(mapping.roleId);
    if (!best || rank > best.rank) best = { roleId: mapping.roleId, rank };
  }
  return best?.roleId ?? defaultRoleId;
}

export interface DirectoryRoles {
  workspaceId: string;
  roleMappings: RoleMapping[];
  defaultRoleId: string | null;
}

/**
 * Brings a person's role in line with their groups at sign-in. Never touches an Owner, never gives the
 * Owner role, and only uses roles that still exist in this workspace. Returns the new role id if it changed.
 */
export async function applyDirectoryRole(directory: DirectoryRoles, userId: string, entry: DirectoryEntry): Promise<string | null> {
  if (directory.roleMappings.length === 0 && !directory.defaultRoleId) return null;
  const roles = await query<{ id: string; kind: string | null; name: string }>(`SELECT id, kind, name FROM roles WHERE workspace_id = $1`, [directory.workspaceId]);
  const byId = new Map(roles.map((role) => [role.id, role]));
  // A role that is gone, or is the Owner's, is as good as not mapped.
  const usable = (id: string) => byId.has(id) && byId.get(id)?.kind !== "owner";
  const chosen = chooseRole(
    directory.roleMappings.filter((m) => usable(m.roleId)),
    directory.defaultRoleId && usable(directory.defaultRoleId) ? directory.defaultRoleId : null,
    entry.groups,
    (id) => rankOfKind(byId.get(id)?.kind ?? null),
  );
  if (!chosen) return null;

  const current = await queryOne<{ role_id: string | null; kind: string | null }>(
    `SELECT u.role_id, r.kind FROM users u LEFT JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id WHERE u.id = $1`,
    [userId],
  );
  if (!current || current.kind === "owner" || current.role_id === chosen) return null;

  await query(
    `UPDATE users u SET role_id = r.id, role = COALESCE(r.kind, 'member') FROM roles r WHERE u.id = $1 AND r.id = $2 AND r.workspace_id = $3`,
    [userId, chosen, directory.workspaceId],
  );
  await audit({
    actorId: userId, action: "ldap.role_changed", category: "role", severity: "warning",
    target: `${entry.email}: ${byId.get(current.role_id ?? "")?.name ?? "no role"} → ${byId.get(chosen)?.name} (from directory groups)`,
  });
  return chosen;
}
