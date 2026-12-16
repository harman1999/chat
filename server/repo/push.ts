import { query } from "../db/client";
import { newSubscriptionId } from "../lib/push";

/** Most devices one person can have notifications on for; the oldest is dropped past this. */
export const MAX_DEVICES = 10;

export interface PushDevice {
  id: string;
  label: string;
  createdAt: string;
  lastSentAt: string | null;
}

export const pushRepo = {
  async list(userId: string): Promise<PushDevice[]> {
    const rows = await query<{ id: string; label: string; created_at: Date; last_sent_at: Date | null }>(
      `SELECT id, label, created_at, last_sent_at FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((row) => ({ id: row.id, label: row.label, createdAt: row.created_at.toISOString(), lastSentAt: row.last_sent_at?.toISOString() ?? null }));
  },

  /**
   * Saves a device. A browser has one subscription, and it belongs to whoever signed in on it
   * last — so someone else subscribing from the same browser takes it over, rather than the
   * previous person carrying on receiving this one's notifications.
   */
  async save(userId: string, input: { endpoint: string; p256dh: string; auth: string; label: string }): Promise<string> {
    const rows = await query<{ id: string }>(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, label)
            VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (endpoint) DO UPDATE
               SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
                   label = EXCLUDED.label, failures = 0
         RETURNING id`,
      [newSubscriptionId(), userId, input.endpoint, input.p256dh, input.auth, input.label],
    );
    // Keep to the cap: the newest MAX_DEVICES stay.
    await query(
      `DELETE FROM push_subscriptions WHERE user_id = $1 AND id NOT IN (
         SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2)`,
      [userId, MAX_DEVICES],
    );
    return rows[0].id;
  },

  async remove(userId: string, id: string): Promise<boolean> {
    const rows = await query<{ id: string }>(`DELETE FROM push_subscriptions WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId]);
    return rows.length > 0;
  },

  /** By the browser's own address, for "turn off on this device" (which only knows the endpoint). */
  async removeEndpoint(userId: string, endpoint: string): Promise<boolean> {
    const rows = await query<{ id: string }>(`DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2 RETURNING id`, [endpoint, userId]);
    return rows.length > 0;
  },

  async removeAll(userId: string): Promise<number> {
    return (await query<{ id: string }>(`DELETE FROM push_subscriptions WHERE user_id = $1 RETURNING id`, [userId])).length;
  },
};
