import { randomUUID } from "node:crypto";
import { permissions as permissionCatalogue, roles as roleFixtures } from "../../src/data";
import { initialsOf } from "../../src/lib/format";
import { query, queryOne, transaction } from "../db/client";
import { adminRepo } from "../repo/admin";
import { usersRepo } from "../repo/users";
import { defaultSettings, slugFrom } from "../repo/workspaces";

export type BootstrapResult =
  | { ok: true; workspaceId: string; userId: string; slug: string; ownerName: string; ownerEmail: string }
  | { ok: false; reason: "invalid_email" | "password_too_short" | "workspace_exists" | "owner_failed"; detail?: string };

/**
 * Creates the first workspace of an installation and its Owner: the workspace, the
 * permission catalogue, the four built-in roles with their permissions, #general,
 * and the owner account.
 *
 * The one place this lives, so the command-line tool (`scripts/bootstrap.ts`) and
 * the test setup make exactly the same thing. Refuses when a workspace already
 * exists, so it cannot add a second owner by accident.
 */
export async function createFirstWorkspace(input: {
  workspaceName: string;
  email: string;
  fullName: string;
  password: string;
}): Promise<BootstrapResult> {
  const { workspaceName, email, fullName, password } = input;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, reason: "invalid_email" };
  // Matched to the API's own minimum, so the two ways in cannot disagree.
  if (password.length < 12) return { ok: false, reason: "password_too_short" };

  const existing = await queryOne<{ n: string }>(`SELECT count(*) AS n FROM workspaces`);
  if (Number(existing?.n ?? 0) > 0) return { ok: false, reason: "workspace_exists" };

  const slug = slugFrom(workspaceName);
  const workspaceId = `ws_${randomUUID()}`;
  const generalId = `ch_${randomUUID()}`;
  const roleIds: Record<string, string> = {};

  await transaction(async (client) => {
    await client.query(
      `INSERT INTO workspaces (id, name, slug, initials, settings) VALUES ($1,$2,$3,$4,$5)`,
      [workspaceId, workspaceName, slug, initialsOf(workspaceName), JSON.stringify(defaultSettings(slug, generalId))],
    );

    // The catalogue is shared by every workspace (migrations leave it nearly empty).
    for (const permission of permissionCatalogue) {
      await client.query(
        `INSERT INTO permissions (id, grp, label, description) VALUES ($1,$2,$3,$4)
         ON CONFLICT (id) DO UPDATE SET grp = EXCLUDED.grp, label = EXCLUDED.label, description = EXCLUDED.description`,
        [permission.id, permission.group, permission.label, permission.description],
      );
    }

    // Only the built-in roles: Moderator and any other custom role is something a
    // workspace makes for itself.
    for (const role of roleFixtures.filter((candidate) => candidate.kind !== null)) {
      const roleId = `role_${randomUUID()}`;
      roleIds[role.kind as string] = roleId;
      await client.query(
        `INSERT INTO roles (id, workspace_id, name, description, is_system, kind) VALUES ($1,$2,$3,$4,true,$5)`,
        [roleId, workspaceId, role.name, role.description, role.kind],
      );
      for (const permissionId of role.permissionIds) {
        await client.query(`INSERT INTO role_permissions (role_id, permission_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [
          roleId,
          permissionId,
        ]);
      }
    }

    await client.query(
      `INSERT INTO channels (id, workspace_id, kind, name, purpose) VALUES ($1,$2,'public','general',$3)`,
      [generalId, workspaceId, "Company-wide announcements and discussions"],
    );
  });

  const created = await usersRepo.create({
    workspaceId,
    fullName,
    email,
    password,
    roleId: roleIds.owner,
    channels: ["general"],
  });

  if (!created.ok) {
    // Leave nothing half-made: removing the workspace removes what hangs off it.
    await query(`DELETE FROM workspaces WHERE id = $1`, [workspaceId]);
    return { ok: false, reason: "owner_failed", detail: created.reason };
  }

  await query(`UPDATE channels SET created_by = $2 WHERE id = $1`, [generalId, created.user.id]);
  await adminRepo.updateSettings(workspaceId, { defaultChannelIds: [generalId] });

  return {
    ok: true,
    workspaceId,
    userId: created.user.id,
    slug,
    ownerName: created.user.displayName,
    ownerEmail: created.user.email,
  };
}
