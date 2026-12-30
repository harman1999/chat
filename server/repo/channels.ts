import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";
import type { Channel, ChannelKind, User } from "../../src/types";
import { mapUser, USER_COLUMNS, type UserRow } from "./users";

interface ChannelRow {
  id: string;
  kind: ChannelKind;
  name: string;
  purpose: string;
  description: string;
  topic: string | null;
  member_count: number;
  is_archived: boolean;
  last_message_at: Date | null;
  created_by: string | null;
  created_at: Date;
  team_id: string | null;
  is_muted: boolean | null;
  is_favorite: boolean | null;
  unread_count: string | null;
  mention_count: string | null;
  member_ids: string[] | null;
  participant_ids: string[] | null;
  dm_name: string | null;
  host_workspace_id: string;
  shared_workspaces: { id: string; name: string }[] | null;
}

/**
 * Per-member state (unread, mentions, mute) is computed against the caller's
 * `last_read_at`, so the same channel row is different for every viewer. Doing
 * it in one query avoids an N+1 per channel in the sidebar.
 */
const CHANNEL_SELECT = `
  SELECT c.id, c.workspace_id AS host_workspace_id, c.kind, c.name, c.purpose, c.description, c.topic,
         c.member_count, c.is_archived, c.last_message_at, c.created_by, c.created_at, c.team_id,
         cm.is_muted, cm.is_favorite,
         (SELECT count(*) FROM messages m
            WHERE m.channel_id = c.id AND m.thread_root_id IS NULL
              AND m.deleted_at IS NULL AND m.created_at > cm.last_read_at
              AND m.author_id <> $2) AS unread_count,
         (SELECT count(*) FROM messages m
            JOIN message_mentions mm ON mm.message_id = m.id AND mm.user_id = $2
            WHERE m.channel_id = c.id AND m.deleted_at IS NULL
              AND m.created_at > cm.last_read_at) AS mention_count,
         (SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name)) FROM workspaces w
            WHERE w.id = c.workspace_id OR w.id IN (
              SELECT s.partner_workspace_id FROM channel_shares s WHERE s.channel_id = c.id AND s.status = 'active')
         ) AS shared_workspaces,
         (SELECT array_agg(cm2.user_id ORDER BY cm2.joined_at) FROM channel_members cm2
            WHERE cm2.channel_id = c.id) AS member_ids,
         -- A conversation with yourself has nobody "else" in it, so both of
         -- these would be null. They fall back to the caller, which gives a
         -- note-to-self your own name and avatar instead of a blank row.
         COALESCE(
           (SELECT array_agg(cm3.user_id) FROM channel_members cm3
              WHERE cm3.channel_id = c.id AND cm3.user_id <> $2),
           ARRAY[$2::text]) AS participant_ids,
         COALESCE(
           (SELECT string_agg(u2.display_name, ', ' ORDER BY u2.display_name)
              FROM channel_members cm4 JOIN users u2 ON u2.id = cm4.user_id
              WHERE cm4.channel_id = c.id AND cm4.user_id <> $2),
           (SELECT u5.display_name FROM users u5 WHERE u5.id = $2)) AS dm_name
  FROM channels c
  JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $2
`;

/**
 * Whether the channel belongs to another workspace and is open to this one, and who else is in on it.
 * A channel that was never shared carries no extra fields.
 */
function externalOf(row: ChannelRow, viewerWorkspaceId: string): { external?: boolean; sharedWith?: string[] } {
  const others = (row.shared_workspaces ?? []).filter((w) => w.id !== viewerWorkspaceId);
  if (others.length === 0) return {};
  return { external: row.host_workspace_id !== viewerWorkspaceId, sharedWith: others.map((w) => w.name) };
}

function mapChannel(row: ChannelRow, workspaceId: string): Channel {
  const isDm = row.kind === "dm" || row.kind === "group_dm";
  return {
    id: row.id,
    workspaceId,
    kind: row.kind,
    // A DM has no name of its own — it is named after the other participants.
    name: isDm ? row.dm_name ?? row.name : row.name,
    purpose: row.purpose,
    description: row.description,
    topic: row.topic,
    memberIds: row.member_ids ?? [],
    participantIds: isDm ? row.participant_ids ?? [] : undefined,
    memberCount: row.member_count,
    unreadCount: Number(row.unread_count ?? 0),
    mentionCount: Number(row.mention_count ?? 0),
    isMuted: row.is_muted ?? false,
    isFavorite: row.is_favorite ?? false,
    isArchived: row.is_archived,
    lastMessageAt: row.last_message_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    createdBy: row.created_by ?? "",
    teamId: row.team_id,
    ...externalOf(row, workspaceId),
  };
}

/** Read receipts are shown only where "seen by everyone" stays meaningful: a DM/group DM, or a channel small enough to read at a glance. */
export const MAX_RECEIPTS_MEMBERS = 12;

export const channelsRepo = {
  async listChannels(workspaceId: string, userId: string): Promise<Channel[]> {
    const rows = await query<ChannelRow>(
      `${CHANNEL_SELECT}
       WHERE (c.workspace_id = $1 OR EXISTS (SELECT 1 FROM channel_shares sx WHERE sx.channel_id = c.id AND sx.partner_workspace_id = $1 AND sx.status = 'active')) AND c.kind IN ('public','private') AND NOT c.is_archived
       ORDER BY c.name
       LIMIT 500`,
      [workspaceId, userId],
    );
    return rows.map((row) => mapChannel(row, workspaceId));
  },

  async listDirectMessages(workspaceId: string, userId: string): Promise<Channel[]> {
    const rows = await query<ChannelRow>(
      `${CHANNEL_SELECT}
       WHERE c.workspace_id = $1 AND c.kind IN ('dm','group_dm')
       ORDER BY c.last_message_at DESC NULLS LAST
       LIMIT 200`,
      [workspaceId, userId],
    );
    return rows.map((row) => mapChannel(row, workspaceId));
  },

  /**
   * Opens the direct message between two people, creating it only if it does
   * not exist.
   *
   * Idempotent by necessity: two people clicking each other at the same moment
   * must land in one conversation, not two halves of a split history. The
   * lookup matches on *exactly* these two members rather than "contains both",
   * so a group DM that happens to include them is never mistaken for their
   * private one.
   */
  async openDirect(
    workspaceId: string,
    userId: string,
    otherUserId: string,
  ): Promise<Channel | null> {
    // One member when it is a note to yourself, two otherwise.
    const memberIds = [...new Set([userId, otherUserId])];

    // Matches on *exactly* these members: every member is one of them, and
    // there are exactly as many as expected. So a group DM that includes both
    // is never mistaken for their private one, and your note-to-self is never
    // mistaken for a conversation you merely belong to.
    // Looked up and created under one lock keyed by the pair, so two people opening a conversation with each
    // other at the same moment end up in the same channel instead of two (a split history).
    const lockKey = [...memberIds].sort().join("|");
    const id = await transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`dm:${workspaceId}:${lockKey}`]);
      const found = await client.query<{ id: string }>(
        `SELECT c.id
           FROM channels c
           JOIN channel_members m ON m.channel_id = c.id
          WHERE c.workspace_id = $1 AND c.kind = 'dm'
          GROUP BY c.id
         HAVING count(*) = $3
            AND bool_and(m.user_id = ANY($2::text[]))
          LIMIT 1`,
        [workspaceId, memberIds, memberIds.length],
      );
      if (found.rows[0]) return { id: found.rows[0].id, isNew: false };

      const newId = `ch_${randomUUID()}`;
      await client.query(
        `INSERT INTO channels (id, workspace_id, kind, name, purpose, description, member_count, created_by)
         VALUES ($1,$2,'dm','','','',0,$3)`,
        [newId, workspaceId, userId],
      );
      // member_count follows from the trigger in migration 0003.
      await client.query(
        // Matches the directory the picker is built from (`usersRepo.list`),
        // which excludes only deactivated accounts. Requiring 'active' here
        // meant the dialog offered people — anyone still `invited` — that it
        // then refused with "not available in this workspace".
        `INSERT INTO channel_members (channel_id, user_id, last_read_at)
         SELECT $1, u.id, now() FROM users u
          WHERE u.id = ANY($2::text[]) AND u.workspace_id = $3
            AND u.account_status <> 'deactivated'`,
        [newId, memberIds, workspaceId],
      );
      return { id: newId, isNew: true };
    });
    if (!id.isNew) return channelsRepo.get(id.id, userId, workspaceId);

    // A deactivated or absent counterpart inserts fewer members than asked for
    // — a conversation with nobody on the other end.
    const created = await channelsRepo.get(id.id, userId, workspaceId);
    if (created && created.memberCount < memberIds.length) {
      await query(`DELETE FROM channels WHERE id = $1`, [id.id]);
      return null;
    }
    return created;
  },

  async get(channelId: string, userId: string, workspaceId: string): Promise<Channel | null> {
    const row = await queryOne<ChannelRow>(`${CHANNEL_SELECT} WHERE c.id = $1 AND (c.workspace_id = $3 OR EXISTS (SELECT 1 FROM channel_shares sx WHERE sx.channel_id = c.id AND sx.partner_workspace_id = $3 AND sx.status = 'active'))`, [
      channelId,
      userId,
      workspaceId,
    ]);
    return row ? mapChannel(row, workspaceId) : null;
  },

  /** Batched `get`, for callers resolving several conversations at once. */
  async getMany(
    channelIds: string[],
    userId: string,
    workspaceId: string,
  ): Promise<Map<string, Channel>> {
    if (channelIds.length === 0) return new Map();
    const rows = await query<ChannelRow>(
      `${CHANNEL_SELECT} WHERE c.id = ANY($1::text[]) AND (c.workspace_id = $3 OR EXISTS (SELECT 1 FROM channel_shares sx WHERE sx.channel_id = c.id AND sx.partner_workspace_id = $3 AND sx.status = 'active'))`,
      [channelIds, userId, workspaceId],
    );
    return new Map(rows.map((row) => [row.id, mapChannel(row, workspaceId)]));
  },

  async isArchived(channelId: string): Promise<boolean> {
    const row = await queryOne<{ is_archived: boolean }>(`SELECT is_archived FROM channels WHERE id = $1`, [channelId]);
    return Boolean(row?.is_archived);
  },

  /** The workspace a channel belongs to (for a shared channel: the host's, not the viewer's). */
  async hostWorkspaceOf(channelId: string): Promise<string | null> {
    const row = await queryOne<{ workspace_id: string }>(`SELECT workspace_id FROM channels WHERE id = $1`, [channelId]);
    return row?.workspace_id ?? null;
  },

  async isMember(channelId: string, userId: string): Promise<boolean> {
    const row = await queryOne<{ ok: boolean }>(
      `SELECT true AS ok FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
      [channelId, userId],
    );
    return Boolean(row);
  },

  /**
   * Channel members, capped. The details panel shows the first handful and
   * links to a full list, so a 400-member channel must not ship 400 rows to
   * render five avatars.
   */
  /**
   * Who is in a channel. For a viewer from another workspace (a shared channel) the people of the other side show as a name and a
   * presence only: no address, title, department, role or last-seen time.
   */
  async members(channelId: string, limit = 100, viewerWorkspaceId?: string): Promise<User[]> {
    const rows = await query<UserRow & { member_workspace_id: string }>(
      `SELECT ${USER_COLUMNS}, u.workspace_id AS member_workspace_id FROM users u
       JOIN channel_members cm ON cm.user_id = u.id
       WHERE cm.channel_id = $1
       ORDER BY u.display_name
       LIMIT $2`,
      [channelId, limit],
    );
    return rows.map((row) => {
      const user = mapUser(row);
      if (!viewerWorkspaceId || row.member_workspace_id === viewerWorkspaceId) return user;
      return { ...user, email: "", title: "", department: "", timezone: "", role: "member", lastActiveAt: new Date(0).toISOString() };
    });
  },

  /**
   * Creates a channel and adds its creator. `member_count` is denormalised on
   * the row and kept true by a trigger (migration 0003), so the seed value
   * below is corrected the moment the creator's membership lands.
   */
  async create(input: {
    workspaceId: string;
    kind: "public" | "private";
    name: string;
    purpose: string;
    createdBy: string;
    /** A team of this workspace, whose members are all added (see teamsRepo). */
    teamId?: string | null;
  }): Promise<Channel | null> {
    const id = `ch_${randomUUID()}`;

    await transaction(async (client) => {
      await client.query(
        `INSERT INTO channels (id, workspace_id, kind, name, purpose, description, member_count, created_by, team_id)
         VALUES ($1,$2,$3,$4,$5,$5,1,$6,$7)`,
        [id, input.workspaceId, input.kind, input.name, input.purpose, input.createdBy, input.teamId ?? null],
      );
      await client.query(
        `INSERT INTO channel_members (channel_id, user_id, last_read_at) VALUES ($1,$2,now())`,
        [id, input.createdBy],
      );
    });

    return channelsRepo.get(id, input.createdBy, input.workspaceId);
  },

  async nameTaken(workspaceId: string, name: string): Promise<boolean> {
    const row = await queryOne<{ id: string }>(
      `SELECT id FROM channels WHERE workspace_id = $1 AND lower(name) = lower($2)`,
      [workspaceId, name],
    );
    return Boolean(row);
  },

  /**
   * Returns the ids actually added, skipping people already in the channel.
   *
   * Only people from the channel's own workspace, and only into a real
   * channel: membership is what every read check trusts, so adding someone
   * from elsewhere would hand them this channel. A DM's members are fixed when
   * it is opened, so it is never added to here.
   */
  async addMembers(channelId: string, userIds: string[], byWorkspaceId?: string): Promise<string[]> {
    if (userIds.length === 0) return [];

    return transaction(async (client) => {
      const { rows } = await client.query<{ user_id: string }>(
        `INSERT INTO channel_members (channel_id, user_id, last_read_at)
         SELECT $1, u.id, now() FROM users u
         WHERE u.id = ANY($2::text[]) AND u.account_status = 'active'
           AND u.workspace_id = COALESCE($3::text, (SELECT c.workspace_id FROM channels c WHERE c.id = $1))
           AND EXISTS (
             SELECT 1 FROM channels c
              WHERE c.id = $1 AND c.kind IN ('public', 'private')
                AND (c.workspace_id = u.workspace_id OR EXISTS (
                  SELECT 1 FROM channel_shares s WHERE s.channel_id = c.id
                     AND s.partner_workspace_id = u.workspace_id AND s.status = 'active')))
         ON CONFLICT (channel_id, user_id) DO NOTHING
         RETURNING user_id`,
        [channelId, userIds, byWorkspaceId ?? null],
      );
      // member_count is maintained by a trigger (0003). Two mechanisms for one
      // invariant is how it drifted in the first place.
      return rows.map((row) => row.user_id);
    });
  },

  async removeMember(channelId: string, userId: string): Promise<boolean> {
    return transaction(async (client) => {
      const { rowCount } = await client.query(
        `DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
        [channelId, userId],
      );
      return Boolean(rowCount);
    });
  },

  async setArchived(channelId: string, isArchived: boolean): Promise<void> {
    await query(`UPDATE channels SET is_archived = $2 WHERE id = $1`, [channelId, isArchived]);
  },

  /**
   * Marks a conversation read for one person: everything up to now, and the
   * notifications it produced. Both are the caller's own rows only, so it
   * cannot be used on someone else's read state.
   *
   * Notifications go with it because a mention is shown twice — as a badge on
   * the channel and as an entry in the bell — and reading the channel and
   * still being told about it would be the same unread message counted twice.
   */
  async markRead(channelId: string, userId: string): Promise<{ lastReadAt: string } | null> {
    const rows = await query<{ last_read_at: Date }>(
      `UPDATE channel_members SET last_read_at = now() WHERE channel_id = $1 AND user_id = $2 RETURNING last_read_at`,
      [channelId, userId],
    );
    await query(
      `UPDATE notifications SET is_read = true WHERE channel_id = $1 AND user_id = $2 AND NOT is_read`,
      [channelId, userId],
    );
    return rows[0] ? { lastReadAt: rows[0].last_read_at.toISOString() } : null;
  },

  async qualifiesForReceipts(channelId: string): Promise<boolean> {
    const row = await queryOne<{ kind: ChannelKind; member_count: number }>(
      `SELECT kind, member_count FROM channels WHERE id = $1`,
      [channelId],
    );
    if (!row) return false;
    return row.kind === "dm" || row.kind === "group_dm" || row.member_count <= MAX_RECEIPTS_MEMBERS;
  },

  /** Everyone else's read cursor in the channel, for "seen by" — the caller's own is not interesting to themself. Names are resolved client-side from the member list already loaded there. */
  async readReceipts(channelId: string, excludeUserId: string): Promise<{ userId: string; lastReadAt: string }[]> {
    const rows = await query<{ user_id: string; last_read_at: Date }>(
      `SELECT user_id, last_read_at FROM channel_members WHERE channel_id = $1 AND user_id <> $2`,
      [channelId, excludeUserId],
    );
    return rows.map((row) => ({ userId: row.user_id, lastReadAt: row.last_read_at.toISOString() }));
  },

  async setFavorite(channelId: string, userId: string, isFavorite: boolean): Promise<void> {
    await query(
      `UPDATE channel_members SET is_favorite = $3 WHERE channel_id = $1 AND user_id = $2`,
      [channelId, userId, isFavorite],
    );
  },
};
