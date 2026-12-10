import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";
import type { EmojiMime } from "../lib/images";
import { datedKey, storage } from "../lib/storage";

export interface CustomEmoji {
  id: string;
  name: string;
  url: string;
  createdBy: string | null;
}

/** The most one workspace may have. */
export const MAX_CUSTOM_EMOJI = 500;
export const MAX_EMOJI_BYTES = 256 * 1024;
/** Widest or tallest a PNG or GIF emoji may declare itself to be. */
export const MAX_EMOJI_PIXELS = 512;
export const EMOJI_NAME = /^[a-z0-9_]{2,32}$/;

const urlOf = (id: string, createdAt: Date) => `/api/v1/emoji/${id}/image?v=${createdAt.getTime()}`;

export const emojiRepo = {
  async list(workspaceId: string): Promise<CustomEmoji[]> {
    const rows = await query<{ id: string; name: string; created_by: string | null; created_at: Date }>(
      `SELECT id, name, created_by, created_at FROM custom_emoji WHERE workspace_id = $1 ORDER BY name`,
      [workspaceId],
    );
    return rows.map((row) => ({ id: row.id, name: row.name, url: urlOf(row.id, row.created_at), createdBy: row.created_by }));
  },

  async get(id: string, workspaceId: string) {
    return queryOne<{ id: string; name: string; storage_key: string; mime: EmojiMime; created_by: string | null }>(
      `SELECT id, name, storage_key, mime, created_by FROM custom_emoji WHERE id = $1 AND workspace_id = $2`,
      [id, workspaceId],
    );
  },

  async exists(workspaceId: string, name: string): Promise<boolean> {
    return Boolean(await queryOne(`SELECT 1 FROM custom_emoji WHERE workspace_id = $1 AND name = $2`, [workspaceId, name]));
  },

  /** `taken`: the name is in use; `full`: the workspace has the most allowed. */
  async create(input: { workspaceId: string; name: string; data: Buffer; mime: EmojiMime; createdBy: string }): Promise<{ ok: true; emoji: CustomEmoji } | { ok: false; reason: "taken" | "full" }> {
    const id = `em_${randomUUID()}`;
    const key = datedKey("emoji", input.workspaceId, id);
    await storage.put(key, input.data);
    const row = await queryOne<{ created_at: Date }>(
      `INSERT INTO custom_emoji (id, workspace_id, name, storage_key, mime, created_by)
       SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT count(*) FROM custom_emoji WHERE workspace_id = $2) < $7
       ON CONFLICT (workspace_id, name) DO NOTHING RETURNING created_at`,
      [id, input.workspaceId, input.name, key, input.mime, input.createdBy, MAX_CUSTOM_EMOJI],
    );
    if (!row) {
      await storage.remove(key);
      const taken = await emojiRepo.exists(input.workspaceId, input.name);
      return { ok: false, reason: taken ? "taken" : "full" };
    }
    return { ok: true, emoji: { id, name: input.name, url: urlOf(id, row.created_at), createdBy: input.createdBy } };
  },

  /**
   * Gives it another name — and every reaction made with the old one, so none is left under a message as a bare `:old:`.
   * (Message text that says `:old:` is text, and is not rewritten.) `taken`: the new name is in use.
   */
  async rename(id: string, workspaceId: string, name: string): Promise<{ ok: true; from: string } | { ok: false; reason: "missing" | "taken" }> {
    const emoji = await emojiRepo.get(id, workspaceId);
    if (!emoji) return { ok: false, reason: "missing" };
    if (emoji.name === name) return { ok: true, from: emoji.name };
    try {
      await transaction(async (client) => {
        await client.query(`UPDATE custom_emoji SET name = $3 WHERE id = $1 AND workspace_id = $2`, [id, workspaceId, name]);
        await client.query(
          `UPDATE reactions r SET emoji = $3, name = $4 FROM messages m, channels c
            WHERE r.message_id = m.id AND m.channel_id = c.id AND c.workspace_id = $1 AND r.emoji = $2`,
          [workspaceId, `:${emoji.name}:`, `:${name}:`, name],
        );
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") return { ok: false, reason: "taken" }; // the name is in use
      throw error;
    }
    return { ok: true, from: emoji.name };
  },

  /** Removes it and every reaction made with it, so no one is left with a bare `:name:` under a message. */
  async remove(id: string, workspaceId: string): Promise<{ name: string } | null> {
    const emoji = await emojiRepo.get(id, workspaceId);
    if (!emoji) return null;
    await query(`DELETE FROM custom_emoji WHERE id = $1`, [id]);
    await query(
      `DELETE FROM reactions r USING messages m, channels c
        WHERE r.message_id = m.id AND m.channel_id = c.id AND c.workspace_id = $1 AND r.emoji = $2`,
      [workspaceId, `:${emoji.name}:`],
    );
    await storage.remove(emoji.storage_key);
    return { name: emoji.name };
  },
};
