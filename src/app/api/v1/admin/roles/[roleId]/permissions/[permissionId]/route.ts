import { handler, noContent, problem } from "@server/lib/http";
import { queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { requirePermission } from "@server/lib/permissions";
import { OWNER_RANK, permissionsHeldBy, rankOfRole, rankOfUser } from "@server/lib/rank";
import { requireSession } from "@server/lib/session";
import { adminRepo } from "@server/repo/admin";

type Ctx = { params: Promise<{ roleId: string; permissionId: string }> };

/**
 * The role must be in the caller's workspace — role ids are global, so without
 * that an administrator elsewhere could edit this workspace's roles. The owner
 * role is immutable: removing its permissions could lock everyone out.
 */
async function guard(workspaceId: string, roleId: string) {
  const role = await queryOne<{ kind: string | null }>(
    `SELECT kind FROM roles WHERE id = $1 AND workspace_id = $2`,
    [roleId, workspaceId],
  );
  if (!role) return problem(404, "not_found", "Role not found");
  if (role.kind === "owner") return problem(403, "forbidden", "The owner role cannot be changed");
  return null;
}

/**
 * The same rules as saving the whole matrix (admin/permissions): only the Owner edits a role as high as
 * their own, and nobody grants a permission they do not hold. Without this, an administrator could write
 * themselves any permission one request at a time.
 */
async function mayChange(workspaceId: string, userId: string, roleId: string, permissionId: string, granting: boolean) {
  const actorRank = await rankOfUser(workspaceId, userId);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (actorRank === OWNER_RANK) return null;
  const roleRank = await rankOfRole(workspaceId, roleId);
  if (roleRank && roleRank >= actorRank) {
    return problem(403, "above_your_level", "Only the owner can change the permissions of the Administrator role");
  }
  if (granting && !(await permissionsHeldBy(userId)).has(permissionId)) {
    return problem(403, "above_your_level", "You can only grant permissions you hold yourself");
  }
  return null;
}

export const PUT = handler(async (_request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_manage_roles");
  const { roleId, permissionId } = await ctx.params;

  const blocked = await guard(workspaceId, roleId);
  if (blocked) return blocked;

  const denied = await mayChange(workspaceId, user.id, roleId, permissionId, true);
  if (denied) return denied;
  if (!(await queryOne(`SELECT 1 FROM permissions WHERE id = $1`, [permissionId]))) return problem(422, "unknown_permission", `No such permission: ${permissionId}`);

  await adminRepo.setRolePermission(roleId, permissionId, true);
  await audit({
    actorId: user.id,
    action: "role.permission_granted",
    category: "role",
    severity: "critical",
    target: `${roleId} + ${permissionId}`,
  });
  return noContent();
});

export const DELETE = handler(async (_request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_manage_roles");
  const { roleId, permissionId } = await ctx.params;

  const blocked = await guard(workspaceId, roleId);
  if (blocked) return blocked;

  const denied = await mayChange(workspaceId, user.id, roleId, permissionId, false);
  if (denied) return denied;
  if (!(await queryOne(`SELECT 1 FROM permissions WHERE id = $1`, [permissionId]))) return problem(422, "unknown_permission", `No such permission: ${permissionId}`);

  await adminRepo.setRolePermission(roleId, permissionId, false);
  await audit({
    actorId: user.id,
    action: "role.permission_revoked",
    category: "role",
    severity: "critical",
    target: `${roleId} − ${permissionId}`,
  });
  return noContent();
});
