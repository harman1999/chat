import { randomUUID } from "node:crypto";
import { query, queryOne } from "../db/client";

export interface SidebarCategory {
  id: string;
  name: string;
  position: number;
  channelIds: string[];
}

/** How many a person may have in one workspace. */
export const MAX_CATEGORIES = 20;
export const MAX_CATEGORY_NAME = 40;

export const sidebarRepo = {
  /**
   * A person's categories in this workspace, in order, each with the conversations filed in it —
   * only ones they are still in, so a channel they left is not left behind in their sidebar.
   */
  async list(userId: string, workspaceId: string): Promise<SidebarCategory[]> {
    const rows = await query<{ id: string; name: string; position: number; channel_ids: string[] }>(
      `SELECT c.id, c.name, c.position,
              COALESCE(array_agg(i.channel_id ORDER BY i.channel_id) FILTER (WHERE m.channel_id IS NOT NULL), '{}') AS channel_ids
         FROM sidebar_categories c
         LEFT JOIN sidebar_category_channels i ON i.category_id = c.id
         LEFT JOIN channel_members m ON m.channel_id = i.channel_id AND m.user_id = c.user_id
        WHERE c.user_id = $1 AND c.workspace_id = $2
        GROUP BY c.id ORDER BY c.position, c.id`,
      [userId, workspaceId],
    );
    return rows.map((row) => ({ id: row.id, name: row.name, position: row.position, channelIds: row.channel_ids }));
  },

  async create(userId: string, workspaceId: string, name: string): Promise<{ ok: true; category: SidebarCategory } | { ok: false; reason: "taken" | "full" }> {
    const id = `sc_${randomUUID()}`;
    const row = await queryOne<{ position: number }>(
      `INSERT INTO sidebar_categories (id, user_id, workspace_id, name, position)
       SELECT $1, $2, $3, $4, COALESCE((SELECT max(position) + 1 FROM sidebar_categories WHERE user_id = $2 AND workspace_id = $3), 0)
        WHERE (SELECT count(*) FROM sidebar_categories WHERE user_id = $2 AND workspace_id = $3) < $5
       ON CONFLICT DO NOTHING RETURNING position`,
      [id, userId, workspaceId, name, MAX_CATEGORIES],
    );
    if (!row) {
      const taken = await queryOne(`SELECT 1 FROM sidebar_categories WHERE user_id = $1 AND workspace_id = $2 AND lower(name) = lower($3)`, [userId, workspaceId, name]);
      return { ok: false, reason: taken ? "taken" : "full" };
    }
    return { ok: true, category: { id, name, position: row.position, channelIds: [] } };
  },

  /** `missing`: not theirs (or not there); `taken`: they already have one by that name. */
  async update(id: string, userId: string, change: { name?: string; position?: number }): Promise<"ok" | "missing" | "taken"> {
    const current = await queryOne<{ workspace_id: string }>(`SELECT workspace_id FROM sidebar_categories WHERE id = $1 AND user_id = $2`, [id, userId]);
    if (!current) return "missing";
    if (change.name !== undefined) {
      const clash = await queryOne(
        `SELECT 1 FROM sidebar_categories WHERE user_id = $1 AND workspace_id = $2 AND lower(name) = lower($3) AND id <> $4`,
        [userId, current.workspace_id, change.name, id],
      );
      if (clash) return "taken";
      await query(`UPDATE sidebar_categories SET name = $3 WHERE id = $1 AND user_id = $2`, [id, userId, change.name]);
    }
    if (change.position !== undefined) {
      // Re-numbered 0..n so positions never collide or drift.
      const ordered = (await query<{ id: string }>(
        `SELECT id FROM sidebar_categories WHERE user_id = $1 AND workspace_id = $2 AND id <> $3 ORDER BY position, id`,
        [userId, current.workspace_id, id],
      )).map((row) => row.id);
      ordered.splice(Math.min(Math.max(change.position, 0), ordered.length), 0, id);
      await query(
        `UPDATE sidebar_categories c SET position = v.pos - 1
           FROM unnest($1::text[]) WITH ORDINALITY AS v(id, pos) WHERE c.id = v.id AND c.user_id = $2`,
        [ordered, userId],
      );
    }
    return "ok";
  },

  async remove(id: string, userId: string): Promise<boolean> {
    return (await query(`DELETE FROM sidebar_categories WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId])).length > 0;
  },

  /**
   * Files a conversation in a category (or, with null, takes it out). Only for a conversation they are in
   * and a category that is theirs, in the same workspace; otherwise it changes nothing.
   */
  async assign(userId: string, workspaceId: string, channelId: string, categoryId: string | null): Promise<boolean> {
    const member = await queryOne(
      `SELECT 1 FROM channel_members m JOIN channels c ON c.id = m.channel_id WHERE m.channel_id = $1 AND m.user_id = $2 AND c.workspace_id = $3`,
      [channelId, userId, workspaceId],
    );
    if (!member) return false;
    if (categoryId === null) {
      await query(`DELETE FROM sidebar_category_channels WHERE user_id = $1 AND channel_id = $2`, [userId, channelId]);
      return true;
    }
    const category = await queryOne(`SELECT 1 FROM sidebar_categories WHERE id = $1 AND user_id = $2 AND workspace_id = $3`, [categoryId, userId, workspaceId]);
    if (!category) return false;
    await query(
      `INSERT INTO sidebar_category_channels (user_id, channel_id, category_id) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, channel_id) DO UPDATE SET category_id = EXCLUDED.category_id`,
      [userId, channelId, categoryId],
    );
    return true;
  },
};
