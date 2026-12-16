import { randomUUID } from "node:crypto";
import { query, queryOne } from "../db/client";

export const MAX_ACTIVE_HOLDS = 50;

export interface LegalHold {
  id: string;
  name: string;
  reason: string;
  scope: "workspace" | "channels" | "users";
  channelIds: string[];
  userIds: string[];
  createdAt: string;
  createdByName: string | null;
  releasedAt: string | null;
  releasedByName: string | null;
  /** Messages the hold covers right now. */
  messages: number;
}

/**
 * SQL that is true when message `m` (an alias of `messages`) is under an active hold. It is the one
 * definition of "held": retention, edits, deletes and file deletes all use it, so they cannot disagree.
 */
export function heldMessage(alias = "m"): string {
  return `EXISTS (
    SELECT 1 FROM legal_holds h JOIN channels hc ON hc.id = ${alias}.channel_id
     WHERE h.released_at IS NULL
       AND ((h.workspace_id = hc.workspace_id
             AND (h.scope = 'workspace'
               OR (h.scope = 'channels' AND ${alias}.channel_id = ANY(h.channel_ids))
               OR (h.scope = 'users' AND ${alias}.author_id = ANY(h.user_ids))))
         -- A hold on a person is their own workspace's: it follows what they wrote into a channel another workspace hosts.
         OR (h.scope = 'users' AND ${alias}.author_id = ANY(h.user_ids)
             AND h.workspace_id = (SELECT au.workspace_id FROM users au WHERE au.id = ${alias}.author_id))))`;
}

interface Row {
  id: string; name: string; reason: string; scope: LegalHold["scope"];
  channel_ids: string[]; user_ids: string[]; created_at: Date; created_by_name: string | null;
  released_at: Date | null; released_by_name: string | null; messages: number;
}

export const legalHoldsRepo = {
  async list(workspaceId: string): Promise<LegalHold[]> {
    const rows = await query<Row>(
      `SELECT h.id, h.name, h.reason, h.scope, h.channel_ids, h.user_ids, h.created_at, h.released_at,
              cu.display_name AS created_by_name, ru.display_name AS released_by_name,
              (SELECT count(*)::int FROM messages m JOIN channels c ON c.id = m.channel_id
                WHERE c.workspace_id = h.workspace_id AND (h.scope = 'workspace'
                  OR (h.scope = 'channels' AND m.channel_id = ANY(h.channel_ids))
                  OR (h.scope = 'users' AND m.author_id = ANY(h.user_ids)))) AS messages
         FROM legal_holds h
         LEFT JOIN users cu ON cu.id = h.created_by
         LEFT JOIN users ru ON ru.id = h.released_by
        WHERE h.workspace_id = $1
        ORDER BY (h.released_at IS NULL) DESC, h.created_at DESC
        LIMIT 200`,
      [workspaceId],
    );
    return rows.map((r) => ({
      id: r.id, name: r.name, reason: r.reason, scope: r.scope, channelIds: r.channel_ids, userIds: r.user_ids,
      createdAt: r.created_at.toISOString(), createdByName: r.created_by_name,
      releasedAt: r.released_at?.toISOString() ?? null, releasedByName: r.released_by_name, messages: r.messages,
    }));
  },

  /** Null when the workspace already has the most active holds. Ids outside the workspace are dropped. */
  async create(
    workspaceId: string, actorId: string,
    input: { name: string; reason: string; scope: LegalHold["scope"]; channelIds: string[]; userIds: string[] },
  ): Promise<string | null> {
    const active = await queryOne<{ n: number }>(
      `SELECT count(*)::int AS n FROM legal_holds WHERE workspace_id = $1 AND released_at IS NULL`, [workspaceId]);
    if ((active?.n ?? 0) >= MAX_ACTIVE_HOLDS) return null;
    const id = `hold_${randomUUID()}`;
    const channels = input.scope === "channels"
      ? (await query<{ id: string }>(`SELECT id FROM channels WHERE workspace_id = $1 AND id = ANY($2::text[])`, [workspaceId, input.channelIds])).map((r) => r.id)
      : [];
    const users = input.scope === "users"
      ? (await query<{ id: string }>(`SELECT id FROM users WHERE workspace_id = $1 AND id = ANY($2::text[])`, [workspaceId, input.userIds])).map((r) => r.id)
      : [];
    await query(
      `INSERT INTO legal_holds (id, workspace_id, name, reason, scope, channel_ids, user_ids, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, workspaceId, input.name, input.reason, input.scope, channels, users, actorId],
    );
    return id;
  },

  /** The hold's name, or null if it is not an active hold of this workspace. */
  async release(workspaceId: string, id: string, actorId: string): Promise<string | null> {
    const row = await queryOne<{ name: string }>(
      `UPDATE legal_holds SET released_at = now(), released_by = $3
        WHERE id = $1 AND workspace_id = $2 AND released_at IS NULL RETURNING name`,
      [id, workspaceId, actorId],
    );
    return row?.name ?? null;
  },

  async isHeld(messageId: string): Promise<boolean> {
    const row = await queryOne<{ held: boolean }>(
      `SELECT ${heldMessage("m")} AS held FROM messages m WHERE m.id = $1`, [messageId]);
    return row?.held ?? false;
  },

  async saveVersion(messageId: string, body: string, reason: "edited" | "deleted"): Promise<void> {
    await query(`INSERT INTO held_message_versions (id, message_id, body, reason) VALUES ($1,$2,$3,$4)`,
      [`hv_${randomUUID()}`, messageId, body, reason]);
  },
};
