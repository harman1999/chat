import { queryOne } from "../db/client";

/**
 * Guests: people from outside the company (a contractor, a client) who are given only the channels
 * they are invited to. A guest is anyone whose role is of the Guest kind. What makes them different is
 * enforced here and in the routes that call these helpers — not by what the screen shows:
 *
 *  - they see only themselves and the people who share a channel or direct message with them (so the
 *    company directory, search, profile photos and teams are closed to them);
 *  - they cannot start a conversation with someone they cannot see, add people to a channel, or create
 *    channels or teams;
 *  - they get no live "online" notices about people in the rest of the workspace;
 *  - they are made only by an administrator, only while the workspace allows guest accounts, and join no
 *    channel by default.
 */
export async function isGuest(userId: string): Promise<boolean> {
  const row = await queryOne<{ kind: string | null }>(
    `SELECT r.kind FROM users u LEFT JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id WHERE u.id = $1`,
    [userId],
  );
  return row?.kind === "guest";
}

/** Whether the workspace's settings allow guest accounts (off unless an administrator turned it on). */
export async function guestsAllowed(workspaceId: string): Promise<boolean> {
  const row = await queryOne<{ allowed: string | null }>(`SELECT settings->>'allowGuestAccounts' AS allowed FROM workspaces WHERE id = $1`, [workspaceId]);
  return row?.allowed === "true";
}

/**
 * Why an access end date cannot be used, or null when it can: at least a minute ahead (to switch an account off
 * now, deactivate it) and at most three years. One rule for creating an account with an end date and for changing it.
 */
export function accessEndProblem(at: Date): string | null {
  const ahead = at.getTime() - Date.now();
  if (Number.isNaN(ahead) || ahead < 60_000) return "Choose a time in the future. To end access now, deactivate the account.";
  if (ahead > 3 * 366 * 86_400_000) return "Access can be set to end up to three years ahead.";
  return null;
}

/** Whether the role (by id) is a guest role. */
export async function isGuestRole(workspaceId: string, roleId: string): Promise<boolean> {
  const row = await queryOne<{ kind: string | null }>(`SELECT kind FROM roles WHERE id = $1 AND workspace_id = $2`, [roleId, workspaceId]);
  return row?.kind === "guest";
}

/**
 * Whether `viewerId` may know `targetId` exists. Everyone may see themselves; a member sees the whole
 * workspace; a guest sees only the people they share a channel (or direct message) with.
 */
export async function canSeePerson(viewerId: string, targetId: string): Promise<boolean> {
  if (viewerId === targetId || !(await isGuest(viewerId))) return true;
  return Boolean(
    await queryOne(
      `SELECT 1 FROM channel_members a JOIN channel_members b ON b.channel_id = a.channel_id
        WHERE a.user_id = $1 AND b.user_id = $2 LIMIT 1`,
      [viewerId, targetId],
    ),
  );
}

/**
 * SQL for "this person column is someone the viewer may see", for a list or a search. `viewer` is the
 * placeholder holding the viewer's id, or the placeholder is null for "no restriction" (a member). Pass
 * the viewer only when they are a guest (see `guestViewer`).
 */
export function visibleToGuest(viewer: string, column: string): string {
  return `(${viewer}::text IS NULL OR ${column} = ${viewer} OR EXISTS (
    SELECT 1 FROM channel_members gv_a JOIN channel_members gv_b ON gv_b.channel_id = gv_a.channel_id
     WHERE gv_a.user_id = ${viewer} AND gv_b.user_id = ${column}))`;
}

/** The viewer's id when they are a guest (so a list is narrowed), otherwise null (nothing to narrow). */
export async function guestViewer(userId: string): Promise<string | null> {
  return (await isGuest(userId)) ? userId : null;
}
