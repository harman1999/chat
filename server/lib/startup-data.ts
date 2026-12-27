import { query } from "../db/client";
import { messageLimitFrom } from "./limits";
import { isGuest, guestViewer } from "./guests";
import { logoUrlOf } from "../repo/workspaces";
import { channelsRepo } from "../repo/channels";
import { notificationsRepo } from "../repo/notifications";
import { teamsRepo } from "../repo/teams";
import { threadsRepo } from "../repo/threads";
import { usersRepo } from "../repo/users";
import { withDefaults } from "@/config";
import type { UserPreferences, Workspace } from "@/types";

// What the app asks for when it opens, one function each. The routes (/workspaces, /teams, /users, /users/me/preferences)
// and the single /bootstrap request both call these, so the two can never answer differently.

type Who = { id: string };

/** The workspace the caller is in (a list, because the menu and top bar read a list), with their unread counts. */
export async function workspacesFor(user: Who, workspaceId: string): Promise<Workspace[]> {
  const rows = await query<{
    id: string; name: string; slug: string; initials: string;
    plan: Workspace["plan"]; logo_updated_at: Date | null; member_count: string;
    unread_count: string; mention_count: string; max_message_length: string | null;
  }>(
    `SELECT w.id, w.name, w.slug, w.initials, w.plan, w.logo_updated_at, w.settings->>'maxMessageLength' AS max_message_length,
            (SELECT count(*) FROM users u WHERE u.workspace_id = w.id
               AND u.account_status = 'active' AND NOT u.is_bot) AS member_count,
            -- Per channel the person is in, using the channel's own index. Written as one join over all messages, Postgres read every message
            -- in the database to count one person's unread (143 ms with 340 000 messages, and growing with the history, on every opening).
            (SELECT coalesce(sum(x.n), 0) FROM channel_members cm
               CROSS JOIN LATERAL (SELECT count(*) AS n FROM messages m
                 WHERE m.channel_id = cm.channel_id AND m.created_at > cm.last_read_at AND m.author_id <> $2
                   AND m.thread_root_id IS NULL AND m.deleted_at IS NULL) x
               WHERE cm.user_id = $2) AS unread_count,
            (SELECT count(*) FROM message_mentions mm
               JOIN messages m ON m.id = mm.message_id
               JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = $2
               WHERE mm.user_id = $2 AND m.created_at > cm.last_read_at) AS mention_count
       FROM workspaces w WHERE w.id = $1`,
    [workspaceId, user.id],
  );
  return rows.map<Workspace>((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    initials: row.initials,
    logoUrl: logoUrlOf(row.id, row.logo_updated_at),
    plan: row.plan,
    isCurrent: true,
    memberCount: Number(row.member_count),
    unreadCount: Number(row.unread_count),
    mentionCount: Number(row.mention_count),
    maxMessageLength: messageLimitFrom(row.max_message_length),
  }));
}

/** Every team, marking the ones the caller is in. Teams are the company's own structure: a guest sees none. */
export async function teamsFor(user: Who, workspaceId: string) {
  if (await isGuest(user.id)) return [];
  return teamsRepo.list(workspaceId, user.id);
}

/** The people the caller may see: a guest is shown only those they share a channel with, never the whole company. */
export async function usersFor(user: Who, workspaceId: string) {
  return usersRepo.list(workspaceId, 1_000, await guestViewer(user.id));
}

/**
 * Stored preferences merged over the defaults, so a preference added after the row was written is never missing from the
 * response, including inside a section saved earlier.
 */
export async function preferencesFor(user: Who): Promise<UserPreferences> {
  return withDefaults(await usersRepo.getPreferences(user.id)) as UserPreferences;
}

export const channelsFor = (user: Who, workspaceId: string) => channelsRepo.listChannels(workspaceId, user.id);
export const notificationsFor = (user: Who) => notificationsRepo.list(user.id);
export const inboxFor = (user: Who, workspaceId: string) => threadsRepo.inbox(user.id, workspaceId);
