/**
 * Sets up a brand-new installation: the first workspace and its owner.
 *
 * A fresh database has migrations applied but no workspace, no roles and no
 * people, so nobody can sign in. The demo seed would fill it with fake accounts
 * that share a published password and refuses to run in production, so this is
 * the production way in: one workspace, its built-in roles and permissions, a
 * #general channel, and an Owner account.
 *
 *   npm run bootstrap -- --workspace "Acme" \
 *     --email owner@acme.com --name "Ada Lovelace" --password "a long password"
 *
 * In the production container:
 *   docker compose -f docker-compose.prod.yml exec web node dist/scripts/bootstrap.mjs \
 *     --workspace "Acme" --email owner@acme.com --name "Ada Lovelace" --password "…"
 *
 * It refuses to run when a workspace already exists, so it cannot be used to
 * add a second owner by accident. (More people: Administration → Users, or
 * `create-user`.) Turn on two-factor for the owner straight after signing in.
 */
import { randomUUID } from "node:crypto";
import { config } from "dotenv";
import { permissions as permissionCatalogue, roles as roleFixtures } from "../src/data";
import { initialsOf } from "../src/lib/format";
import { query, queryOne, transaction } from "../server/db/client";
import { adminRepo } from "../server/repo/admin";
import { usersRepo } from "../server/repo/users";
import { defaultSettings, slugFrom } from "../server/repo/workspaces";

config({ path: ".env.local", quiet: true });

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

function fail(message: string): never {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

async function main() {
  const workspaceName = arg("workspace")?.trim();
  const email = arg("email")?.trim();
  const fullName = arg("name")?.trim();
  const password = arg("password");

  if (!workspaceName || !email || !fullName || !password) {
    fail('Required: --workspace "Name" --email <address> --name "Full Name" --password <password>');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("That email address does not look valid.");
  // Matched to the API's own minimum, so the two ways in cannot disagree.
  if (password.length < 12) fail("The password must be at least 12 characters.");

  const existing = await queryOne<{ n: string }>(`SELECT count(*) AS n FROM workspaces`);
  if (Number(existing?.n ?? 0) > 0) {
    fail("This installation already has a workspace, so nothing was changed. Add people in Administration → Users, or with `create-user`.");
  }

  const slug = slugFrom(workspaceName);
  const workspaceId = `ws_${randomUUID()}`;
  const generalId = `ch_${randomUUID()}`;
  const roleIds: Record<string, string> = {};

  // The workspace, its four built-in roles with their permissions, and #general.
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
    fail(`Could not create the owner (${created.reason}). Nothing was changed.`);
  }

  await query(`UPDATE channels SET created_by = $2 WHERE id = $1`, [generalId, created.user.id]);
  await adminRepo.updateSettings(workspaceId, { defaultChannelIds: [generalId] });

  console.log(`
  Workspace "${workspaceName}" is ready.
    workspace  ${workspaceId}   (slug: ${slug})
    owner      ${created.user.displayName} <${created.user.email}>

  Sign in at /login with that email and password, then turn on two-factor in
  Settings → Profile.
`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
