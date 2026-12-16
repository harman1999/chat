import { handler, json, parseBody, problem } from "@server/lib/http";
import { query, queryOne } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { verifyPassword } from "@server/lib/password";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { emailChangeSchema } from "@server/lib/schemas";
import { notifySecurity } from "@server/lib/security-mail";
import { redis, sessionKey } from "@server/lib/redis";
import { requireUserSession } from "@server/lib/session";

/**
 * Changes the caller's sign-in email, at once.
 *
 * The current password proves the change is made by the account holder and
 * not by someone at an unlocked screen; the address being replaced is told, and
 * every other session ends. Only this
 * workspace's account changes — accounts in other workspaces are separate.
 */
export const PUT = handler(async (request: Request) => {
  const { user, workspaceId, sessionId } = await requireUserSession();
  const { email, password } = await parseBody(request, emailChangeSchema);

  const row = await queryOne<{ email: string; password_hash: string | null }>(
    `SELECT email, password_hash FROM users WHERE id = $1`,
    [user.id],
  );
  if (!row?.password_hash || !(await verifyPassword(password, row.password_hash))) {
    return problem(403, "invalid_credentials", "Your current password is incorrect");
  }
  if (row.email.toLowerCase() === email) {
    return problem(400, "invalid_request", "That is already your email address");
  }

  // Unique per workspace; checked in the same statement that writes, so two
  // people claiming one address at once cannot both succeed.
  const rows = await query<{ id: string }>(
    `UPDATE users SET email = $2, email_unverified = true WHERE id = $1
       AND NOT EXISTS (SELECT 1 FROM users o WHERE o.workspace_id = $3
                        AND lower(o.email) = $2 AND o.id <> $1)
     RETURNING id`,
    [user.id, email, workspaceId],
  );
  if (rows.length === 0) {
    return problem(409, "email_taken", "Someone in this workspace already uses that email");
  }

  // The address is where reset links go, so a change ends every other session, as a password change does.
  const revoked = await query<{ id: string }>(`DELETE FROM sessions WHERE user_id = $1 AND id <> $2 RETURNING id`, [user.id, sessionId]);
  if (revoked.length) await redis.del(...revoked.map((session) => sessionKey(session.id)));

  await audit({
    actorId: user.id,
    action: "auth.email_changed",
    category: "auth",
    severity: "warning",
    target: `${row.email} → ${email} (${revoked.length} other sessions revoked)`,
    request,
  });
  // To the address that is being replaced — whoever just took the password may
  // not control that inbox, and the real owner is the one to warn.
  void notifySecurity(user.id, { kind: "email_changed", newEmail: email }, { request, to: row.email });
  return json({ email });
}, { rateLimit: PASSWORD_RULE });
