import { randomUUID } from "node:crypto";
import { query, queryOne } from "../db/client";

export interface Reminder {
  id: string;
  /** Null for a free-text reminder (`/remind …`): there is no message, only the person's own note. */
  messageId: string | null;
  channelId: string | null;
  channelName: string | null;
  channelKind: string | null;
  authorName: string | null;
  /** The message's text, or the note itself. */
  preview: string;
  isNote: boolean;
  remindAt: string;
}

const MIN_LEAD_MS = 20_000;
const MAX_LEAD_MS = 366 * 24 * 60 * 60 * 1000;

/** Why a time cannot be used for a reminder, or null when it can. One rule for both ways of making one. */
export function reminderTimeProblem(remindAt: Date): string | null {
  const lead = remindAt.getTime() - Date.now();
  if (lead < MIN_LEAD_MS) return "Choose a time in the future.";
  if (lead > MAX_LEAD_MS) return "A reminder can be set up to a year ahead.";
  return null;
}

/** How many a person may have waiting at once. */
export const MAX_REMINDERS_PER_PERSON = 100;

export interface DueReminder {
  id: string;
  workspaceId: string;
  userId: string;
  channelId: string | null;
  messageId: string | null;
  note: string | null;
}

export const remindersRepo = {
  async forUser(userId: string): Promise<Reminder[]> {
    // Only for conversations they are still in: what they could no longer open is not shown either.
    const rows = await query<{
      id: string; message_id: string | null; channel_id: string | null; channel_name: string | null; channel_kind: string | null;
      author_name: string | null; body: string; remind_at: Date;
    }>(
      `SELECT r.id, r.message_id, r.channel_id, c.name AS channel_name, c.kind AS channel_kind,
              a.display_name AS author_name, COALESCE(r.note, left(m.body, 200)) AS body, r.remind_at
         FROM reminders r
         LEFT JOIN messages m ON m.id = r.message_id
         LEFT JOIN channels c ON c.id = r.channel_id
         LEFT JOIN channel_members cm ON cm.channel_id = r.channel_id AND cm.user_id = r.user_id
         LEFT JOIN users a ON a.id = m.author_id
        WHERE r.user_id = $1 AND (r.message_id IS NULL OR cm.user_id IS NOT NULL)
        ORDER BY r.remind_at, r.id`,
      [userId],
    );
    return rows.map((row) => ({
      id: row.id, messageId: row.message_id, channelId: row.channel_id, channelName: row.channel_name, channelKind: row.channel_kind,
      authorName: row.message_id ? (row.author_name ?? "Someone") : null, preview: row.body, isNote: row.message_id === null,
      remindAt: row.remind_at.toISOString(),
    }));
  },

  /** Null when they already have the most allowed. */
  async create(input: {
    workspaceId: string; userId: string; remindAt: Date;
    /** About a message... */
    channelId?: string | null; messageId?: string | null;
    /** ...or a note of their own (then the channel, if any, is only where it was typed). */
    note?: string | null;
  }): Promise<string | null> {
    const row = await queryOne<{ id: string }>(
      `INSERT INTO reminders (id, workspace_id, user_id, channel_id, message_id, remind_at, note)
       SELECT $1, $2, $3, $4, $5, $6, $8 WHERE (SELECT count(*) FROM reminders WHERE user_id = $3) < $7
       RETURNING id`,
      [`rm_${randomUUID()}`, input.workspaceId, input.userId, input.channelId ?? null, input.messageId ?? null, input.remindAt, MAX_REMINDERS_PER_PERSON, input.note ?? null],
    );
    return row?.id ?? null;
  },

  async cancel(id: string, userId: string): Promise<boolean> {
    return (await query(`DELETE FROM reminders WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId])).length > 0;
  },

  /** Takes what is due, so two gateways never deliver the same one. */
  async claimDue(limit: number): Promise<DueReminder[]> {
    const rows = await query<{ id: string; workspace_id: string; user_id: string; channel_id: string | null; message_id: string | null; note: string | null }>(
      `UPDATE reminders SET status = 'sending', claimed_at = now()
        WHERE id IN (SELECT id FROM reminders WHERE status = 'pending' AND remind_at <= now() ORDER BY remind_at LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING id, workspace_id, user_id, channel_id, message_id, note`,
      [limit],
    );
    return rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id, userId: row.user_id, channelId: row.channel_id, messageId: row.message_id, note: row.note }));
  },

  async done(id: string): Promise<void> {
    await query(`DELETE FROM reminders WHERE id = $1`, [id]);
  },

  /** One interrupted mid-delivery is simply tried again: a reminder twice is better than none. */
  async retryInterrupted(): Promise<void> {
    await query(`UPDATE reminders SET status = 'pending', claimed_at = NULL WHERE status = 'sending' AND claimed_at < now() - interval '10 minutes'`);
  },
};
