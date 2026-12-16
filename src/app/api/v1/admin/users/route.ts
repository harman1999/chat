import { handler, json, parseBody, problem } from "@server/lib/http";
import { checkPassword, WEAK_MESSAGES } from "@server/lib/password-policy";
import { audit } from "@server/lib/audit";
import { query } from "@server/db/client";
import { accessEndProblem, guestsAllowed, isGuestRole } from "@server/lib/guests";
import { requirePermission } from "@server/lib/permissions";
import { createUserSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { assertMayAssign, rankOfRole, rankOfUser } from "@server/lib/rank";
import { adminRepo } from "@server/repo/admin";
import { usersRepo } from "@server/repo/users";

export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_manage_roles");
  return json(await adminRepo.listUsers(workspaceId));
});

/**
 * Creates an account directly.
 *
 * Not an invitation: there is no mail transport here, so the administrator sets
 * the first password and passes it on out of band. The distinction is kept
 * honest in the copy rather than papered over with the word "invite".
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_invite");

  const body = await parseBody(request, createUserSchema);

  // An account created with a chosen password and a chosen role is the easiest
  // way to mint a higher level than your own, so the role is checked first.
  if (body.roleId) {
    const [actorRank, roleRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfRole(workspaceId, body.roleId)]);
    if (!actorRank) return problem(403, "forbidden", "Not permitted");
    if (roleRank) assertMayAssign(actorRank, roleRank);
  }
  // Guest accounts are off until an administrator turns them on (Administration → System).
  if (body.roleId && (await isGuestRole(workspaceId, body.roleId)) && !(await guestsAllowed(workspaceId))) {
    return problem(422, "guests_not_allowed", "Guest accounts are turned off. Turn them on under Administration → System first.");
  }
  const accessEnd = body.accessExpiresAt ? new Date(body.accessExpiresAt) : null;
  const endProblem = accessEnd ? accessEndProblem(accessEnd) : null;
  if (endProblem) return problem(422, "invalid_time", endProblem);
  const weak = await checkPassword(body.password, { email: body.email, name: body.fullName });
  if (weak) return problem(422, "weak_password", WEAK_MESSAGES[weak]);
  // A limit or a cap is for a guest; asking for one on anyone else is a mistake, not something to ignore.
  const isGuest = Boolean(body.roleId) && (await isGuestRole(workspaceId, body.roleId!));
  if (!isGuest && (body.lockChannels || body.maxChannels !== undefined)) {
    return problem(422, "not_a_guest", "A channel limit or cap can only be set on a guest.");
  }
  const namedChannels = new Set(body.channels ?? []).size;
  if (isGuest && body.maxChannels !== undefined && body.maxChannels < namedChannels) {
    return problem(422, "cap_below_channels", `You named ${namedChannels} channel${namedChannels === 1 ? "" : "s"}, more than the ${body.maxChannels} you allow. Allow at least ${namedChannels}, or name fewer.`);
  }
  const { accessExpiresAt: _accessEnd, lockChannels, maxChannels, ...account } = body;
  void _accessEnd;
  const result = await usersRepo.create({ workspaceId, ...account });

  if (!result.ok) {
    // 409 for a collision with an existing row, 422 for a value that names
    // something which does not exist.
    switch (result.reason) {
      case "email_taken":
        return problem(409, "email_taken", "Someone in this workspace already uses that address");
      case "username_taken":
        return problem(409, "username_taken", `The username @${result.username} is taken`);
      case "unknown_role":
        return problem(422, "unknown_role", "That role does not exist in this workspace");
      case "unknown_channels":
        return problem(
          422,
          "unknown_channels",
          `No public channel named: ${result.names.join(", ")}`,
        );
    }
  }

  if (accessEnd) await query(`UPDATE users SET access_expires_at = $2 WHERE id = $1`, [result.user.id, accessEnd]);
  // After the channels they were put in (the database refuses a join outside the list or past the cap, so it must come last):
  // the list is exactly those channels, the cap is the number.
  if (isGuest && lockChannels) {
    await query(
      `UPDATE users SET channel_limit = COALESCE((SELECT array_agg(cm.channel_id) FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
                                                    WHERE cm.user_id = users.id AND c.kind IN ('public','private')), '{}')
        WHERE id = $1`,
      [result.user.id],
    );
  }
  if (isGuest && maxChannels !== undefined) await query(`UPDATE users SET channel_cap = $2 WHERE id = $1`, [result.user.id, maxChannels]);

  await audit({
    actorId: user.id,
    action: "user.created",
    category: "user",
    severity: "warning",
    target: `${result.user.email} (${body.roleId ?? "Member"})${accessEnd ? ` · access ends ${accessEnd.toISOString()}` : ""}`,
    request,
  });

  // The password is never echoed back, not even to the administrator who set it.
  return json(result.user, { status: 201 });
});
