import { randomUUID } from "node:crypto";
import { query } from "../db/client";

/** Most phones one person can have notifications on for; the oldest is dropped past this. */
export const MAX_NATIVE_DEVICES = 10;

export interface NativeDevice {
  id: string;
  platform: "android" | "ios";
  label: string;
  createdAt: string;
  lastSentAt: string | null;
}

export const deviceTokensRepo = {
  async list(userId: string): Promise<NativeDevice[]> {
    const rows = await query<{ id: string; platform: "android" | "ios"; label: string; created_at: Date; last_sent_at: Date | null }>(
      `SELECT id, platform, label, created_at, last_sent_at FROM device_tokens WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((row) => ({ id: row.id, platform: row.platform, label: row.label, createdAt: row.created_at.toISOString(), lastSentAt: row.last_sent_at?.toISOString() ?? null }));
  },

  /** A phone has one token, and it belongs to whoever signed in on it last. */
  async save(userId: string, input: { platform: "android" | "ios"; token: string; label: string }): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO device_tokens (id, user_id, platform, token, label) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, label = EXCLUDED.label, failures = 0
       RETURNING id`,
      [`dt_${randomUUID()}`, userId, input.platform, input.token, input.label],
    );
    await query(
      `DELETE FROM device_tokens WHERE user_id = $1 AND id NOT IN (SELECT id FROM device_tokens WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2)`,
      [userId, MAX_NATIVE_DEVICES],
    );
    return rows[0].id;
  },

  async remove(userId: string, id: string): Promise<boolean> {
    return (await query(`DELETE FROM device_tokens WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId])).length > 0;
  },

  /** For signing out of the app: it knows its token, not our id. */
  async removeToken(userId: string, token: string): Promise<boolean> {
    return (await query(`DELETE FROM device_tokens WHERE token = $1 AND user_id = $2 RETURNING id`, [token, userId])).length > 0;
  },
};
