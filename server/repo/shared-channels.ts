import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";

export type ShareStatus = "pending" | "active" | "declined" | "revoked";

export interface ChannelShare {
  id: string;
  channelId: string;
  channelName: string;
  hostWorkspaceId: string;
  hostWorkspaceName: string;
  partnerWorkspaceId: string;
  partnerWorkspaceName: string;
  status: ShareStatus;
  createdAt: string;
}

interface ShareRow {
  id: string; channel_id: string; channel_name: string;
  host_workspace_id: string; host_name: string; partner_workspace_id: string; partner_name: string;
  status: ShareStatus; created_at: Date;
}

const SELECT = `
  SELECT s.id, s.channel_id, c.name AS channel_name, s.host_workspace_id, hw.name AS host_name,
         s.partner_workspace_id, pw.name AS partner_name, s.status, s.created_at
    FROM channel_shares s
    JOIN channels c ON c.id = s.channel_id
    JOIN workspaces hw ON hw.id = s.host_workspace_id
    JOIN workspaces pw ON pw.id = s.partner_workspace_id`;

function map(row: ShareRow): ChannelShare {
  return {
    id: row.id, channelId: row.channel_id, channelName: row.channel_name,
    hostWorkspaceId: row.host_workspace_id, hostWorkspaceName: row.host_name,
    partnerWorkspaceId: row.partner_workspace_id, partnerWorkspaceName: row.partner_name,
    status: row.status, createdAt: row.created_at.toISOString(),
  };
}

export type InviteResult =
  | { ok: true; share: ChannelShare }
  | { ok: false; reason: "no_channel" | "not_shareable" | "no_workspace" | "same_workspace" | "exists" };

export const sharedChannelsRepo = {
  /** Every share this workspace is on either side of, newest first. Declined and ended ones are left out. */
  async listFor(workspaceId: string): Promise<ChannelShare[]> {
    const rows = await query<ShareRow>(
      `${SELECT} WHERE (s.host_workspace_id = $1 OR s.partner_workspace_id = $1) AND s.status IN ('pending','active')
        ORDER BY s.created_at DESC LIMIT 200`,
      [workspaceId],
    );
    return rows.map(map);
  },

  /** Whether the channel is open to this workspace through an accepted share. */
  async isOpenTo(channelId: string, workspaceId: string): Promise<boolean> {
    return Boolean(await queryOne(
      `SELECT 1 FROM channel_shares WHERE channel_id = $1 AND partner_workspace_id = $2 AND status = 'active'`,
      [channelId, workspaceId],
    ));
  },

  /** The few facts a non-member administrator placing people needs about the channel. */
  async summary(channelId: string): Promise<{ name: string; isArchived: boolean } | null> {
    const row = await queryOne<{ name: string; is_archived: boolean }>(`SELECT name, is_archived FROM channels WHERE id = $1`, [channelId]);
    return row ? { name: row.name, isArchived: row.is_archived } : null;
  },

  async get(id: string): Promise<ChannelShare | null> {
    const row = await queryOne<ShareRow>(`${SELECT} WHERE s.id = $1`, [id]);
    return row ? map(row) : null;
  },

  /** Offers a channel of `hostWorkspaceId` to the workspace with `partnerSlug`. A declined or ended offer can be made again. */
  async invite(input: { channelId: string; hostWorkspaceId: string; partnerSlug: string; invitedBy: string }): Promise<InviteResult> {
    const channel = await queryOne<{ kind: string }>(`SELECT kind FROM channels WHERE id = $1 AND workspace_id = $2`, [
      input.channelId, input.hostWorkspaceId,
    ]);
    if (!channel) return { ok: false, reason: "no_channel" };
    if (channel.kind !== "public" && channel.kind !== "private") return { ok: false, reason: "not_shareable" };
    const partner = await queryOne<{ id: string }>(`SELECT id FROM workspaces WHERE slug = $1`, [input.partnerSlug.toLowerCase()]);
    if (!partner) return { ok: false, reason: "no_workspace" };
    if (partner.id === input.hostWorkspaceId) return { ok: false, reason: "same_workspace" };

    const id = `shr_${randomUUID()}`;
    const row = await queryOne<{ id: string }>(
      `INSERT INTO channel_shares (id, channel_id, host_workspace_id, partner_workspace_id, invited_by)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (channel_id, partner_workspace_id) DO UPDATE
         SET status = 'pending', invited_by = EXCLUDED.invited_by, created_at = now(), responded_at = NULL, responded_by = NULL
         WHERE channel_shares.status IN ('declined','revoked')
       RETURNING id`,
      [id, input.channelId, input.hostWorkspaceId, partner.id, input.invitedBy],
    );
    if (!row) return { ok: false, reason: "exists" };
    return { ok: true, share: (await sharedChannelsRepo.get(row.id)) as ChannelShare };
  },

  /** The partner answers an offer. Only a pending one can be answered, and only by the partner. */
  async respond(id: string, partnerWorkspaceId: string, userId: string, accept: boolean): Promise<boolean> {
    const row = await queryOne<{ id: string }>(
      `UPDATE channel_shares SET status = $4, responded_by = $3, responded_at = now()
        WHERE id = $1 AND partner_workspace_id = $2 AND status = 'pending' RETURNING id`,
      [id, partnerWorkspaceId, userId, accept ? "active" : "declined"],
    );
    return Boolean(row);
  },

  /**
   * Ends a share from either side (or withdraws an unanswered offer). The partner's people are taken out
   * of the channel in the same step, and their ids returned so they can be told.
   */
  async end(id: string, workspaceId: string, userId: string): Promise<{ channelId: string; removed: string[] } | null> {
    return transaction(async (client) => {
      const { rows } = await client.query<{ channel_id: string; partner_workspace_id: string }>(
        `UPDATE channel_shares SET status = 'revoked', responded_by = $3, responded_at = now()
          WHERE id = $1 AND (host_workspace_id = $2 OR partner_workspace_id = $2) AND status IN ('pending','active')
          RETURNING channel_id, partner_workspace_id`,
        [id, workspaceId, userId],
      );
      if (!rows[0]) return null;
      const gone = await client.query<{ user_id: string }>(
        `DELETE FROM channel_members cm USING users u
          WHERE cm.channel_id = $1 AND u.id = cm.user_id AND u.workspace_id = $2
          RETURNING cm.user_id`,
        [rows[0].channel_id, rows[0].partner_workspace_id],
      );
      return { channelId: rows[0].channel_id, removed: gone.rows.map((r) => r.user_id) };
    });
  },
};
