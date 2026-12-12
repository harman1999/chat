import { queryOne } from "../db/client";

// The checks that only read the database. They live apart from permissions.ts because that file also reads the session (through
// Next's cookies), and the gateway reaches these checks (a workflow posting a message) but must not carry Next in its bundle.

/**
 * True when the user's role grants the permission.
 *
 * The role must belong to the user's own workspace. Role ids are global and
 * `users.role_id` has no foreign key, so without that join a role id from
 * another workspace would carry that workspace's powers into this one.
 */
export async function hasPermission(userId: string, permissionId: string): Promise<boolean> {
  const row = await queryOne<{ ok: boolean }>(
    `SELECT true AS ok
     FROM users u
     JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
     JOIN role_permissions rp ON rp.role_id = r.id AND rp.permission_id = $2
     WHERE u.id = $1`,
    [userId, permissionId],
  );
  return Boolean(row);
}

/** True when the user's role grants at least one of the permissions. */
export async function hasAnyPermission(userId: string, permissionIds: readonly string[]): Promise<boolean> {
  const row = await queryOne<{ ok: boolean }>(
    `SELECT true AS ok
     FROM users u
     JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
     JOIN role_permissions rp ON rp.role_id = r.id AND rp.permission_id = ANY($2::text[])
     WHERE u.id = $1
     LIMIT 1`,
    [userId, permissionIds],
  );
  return Boolean(row);
}

/**
 * Whether this account holds a permission, for the everyday switches (send messages, upload, pin, edit and delete one's
 * own). A bot is not governed by a role's switches: what an integration may do is its token's business.
 */
export async function mayDo(user: { id: string; isBot?: boolean }, permissionId: string): Promise<boolean> {
  return user.isBot === true || (await hasPermission(user.id, permissionId));
}
