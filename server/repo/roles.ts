import { queryOne } from "../db/client";
import type { RoleKind } from "../../src/types";

/**
 * The id of one of a workspace's built-in roles.
 *
 * Role ids are global, so "role_member" is Northwind's Member role and no one
 * else's. Code that means "this workspace's Member role" asks here.
 */
export async function roleIdFor(workspaceId: string, kind: RoleKind): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM roles WHERE workspace_id = $1 AND kind = $2`,
    [workspaceId, kind],
  );
  // Every workspace is created with all four (see workspacesRepo.create); a
  // missing one is a broken workspace, not something to paper over.
  if (!row) throw new Error(`Workspace ${workspaceId} has no ${kind} role`);
  return row.id;
}

/** The name of a person's role, for showing which one they hold. */
export async function roleNameOf(userId: string): Promise<string | null> {
  const row = await queryOne<{ name: string }>(
    `SELECT r.name FROM users u JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
      WHERE u.id = $1`,
    [userId],
  );
  return row?.name ?? null;
}
