import { query, queryOne } from "../db/client";
import { ForbiddenError } from "./session";

/**
 * Who may act on whom.
 *
 * Holding a permission such as "manage roles" says what someone may do, not to
 * whom. Without a rank, an administrator could make themselves Owner, demote the
 * Owner, or deactivate them — taking over the workspace with a permission they
 * were meant to use on members. So: the Owner ranks above everyone, an
 * Administrator above everyone else, and anyone with a custom role, Moderator,
 * Member or Guest alike at the bottom. A person may only act on someone ranked
 * below them, and only hand out roles ranked below their own; the Owner is the
 * exception for the roles, since only an Owner can make another one.
 */
export type Rank = 1 | 2 | 3;
export const OWNER_RANK: Rank = 3;

export function rankOfKind(kind: string | null, holdsMoreThanAdmin = false): Rank {
  return kind === "owner" ? 3 : kind === "admin" || holdsMoreThanAdmin ? 2 : 1;
}

/**
 * SQL for "this custom role holds a permission the Administrator role does not" (`roleAlias` is the roles row). Such a role ranks with
 * the Administrator: otherwise an Administrator could take over an account of that role (reset its password, switch off its two-factor)
 * and so gain permissions they were never given.
 */
export const holdsMoreThanAdminSql = (roleAlias: string) => `(${roleAlias}.kind IS NULL AND EXISTS (
  SELECT 1 FROM role_permissions rp WHERE rp.role_id = ${roleAlias}.id AND NOT EXISTS (
    SELECT 1 FROM role_permissions ap JOIN roles ar ON ar.id = ap.role_id AND ar.kind = 'admin' AND ar.workspace_id = ${roleAlias}.workspace_id
     WHERE ap.permission_id = rp.permission_id)))`;

export async function rankOfUser(workspaceId: string, userId: string): Promise<Rank | null> {
  const row = await queryOne<{ kind: string | null; above: boolean | null }>(
    `SELECT r.kind, ${holdsMoreThanAdminSql("r")} AS above FROM users u
       LEFT JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
      WHERE u.id = $1 AND u.workspace_id = $2`,
    [userId, workspaceId],
  );
  return row ? rankOfKind(row.kind, Boolean(row.above)) : null;
}

/** Null when there is no such role in this workspace. */
export async function rankOfRole(workspaceId: string, roleId: string): Promise<Rank | null> {
  const row = await queryOne<{ kind: string | null; above: boolean | null }>(
    `SELECT r.kind, ${holdsMoreThanAdminSql("r")} AS above FROM roles r WHERE r.id = $1 AND r.workspace_id = $2`,
    [roleId, workspaceId],
  );
  return row ? rankOfKind(row.kind, Boolean(row.above)) : null;
}

export async function permissionsHeldBy(userId: string): Promise<Set<string>> {
  const rows = await query<{ permission_id: string }>(
    `SELECT rp.permission_id FROM users u
       JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
       JOIN role_permissions rp ON rp.role_id = r.id
      WHERE u.id = $1`,
    [userId],
  );
  return new Set(rows.map((row) => row.permission_id));
}

/** Refuses unless the actor outranks the person they are acting on (the Owner outranks all but themselves). */
export function assertOutranks(actorRank: Rank, targetRank: Rank, what: string): void {
  if (actorRank !== OWNER_RANK && targetRank >= actorRank) {
    throw new ForbiddenError(`You can only ${what} people below your own level`);
  }
}

/** Refuses a role the actor may not hand out: below their own, or any role for the Owner. */
export function assertMayAssign(actorRank: Rank, roleRank: Rank): void {
  if (actorRank !== OWNER_RANK && roleRank >= actorRank) {
    throw new ForbiddenError("You can only assign roles below your own level");
  }
}
