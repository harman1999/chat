import { randomUUID } from "node:crypto";
import { query, queryOne } from "../db/client";

export interface ScheduledMessage {
  id: string;
  channelId: string;
  channelName: string;
  channelKind: string;
  body: string;
  threadRootId: string | null;
  sendAt: string;
  status: "pending" | "sending" | "failed";
  failure: string | null;
}

/** How many a person may have waiting at once. */
export const MAX_SCHEDULED_PER_PERSON = 50;

interface Row {
  id: string; channel_id: string; channel_name: string; channel_kind: string; body: string;
  thread_root_id: string | null; send_at: Date; status: ScheduledMessage["status"]; failure: string | null;
}

const toMessage = (row: Row): ScheduledMessage => ({
  id: row.id, channelId: row.channel_id, channelName: row.channel_name, channelKind: row.channel_kind, body: row.body,
  threadRootId: row.thread_root_id, sendAt: row.send_at.toISOString(), status: row.status, failure: row.failure,
});

const SELECT = `SELECT s.id, s.channel_id, c.name AS channel_name, c.kind AS channel_kind, s.body, s.thread_root_id,
                       s.send_at, s.status, s.failure
                  FROM scheduled_messages s JOIN channels c ON c.id = s.channel_id`;

export interface Due {
  id: string;
  workspaceId: string;
  channelId: string;
  authorId: string;
  body: string;
  threadRootId: string | null;
}

export const scheduledRepo = {
  /** A person's own, soonest first. */
  async forAuthor(authorId: string): Promise<ScheduledMessage[]> {
    return (await query<Row>(`${SELECT} WHERE s.author_id = $1 ORDER BY s.send_at, s.id`, [authorId])).map(toMessage);
  },

  /** Null when they already have the most allowed. */
  async create(input: { workspaceId: string; channelId: string; authorId: string; body: string; threadRootId: string | null; sendAt: Date }): Promise<string | null> {
    const row = await queryOne<{ id: string }>(
      `INSERT INTO scheduled_messages (id, workspace_id, channel_id, author_id, body, thread_root_id, send_at)
       SELECT $1, $2, $3, $4, $5, $6, $7
        WHERE (SELECT count(*) FROM scheduled_messages WHERE author_id = $4) < $8
       RETURNING id`,
      [`sm_${randomUUID()}`, input.workspaceId, input.channelId, input.authorId, input.body, input.threadRootId, input.sendAt, MAX_SCHEDULED_PER_PERSON],
    );
    return row?.id ?? null;
  },

  /** Only the author's own, and not one that is being sent this very moment. */
  async cancel(id: string, authorId: string): Promise<boolean> {
    const rows = await query(`DELETE FROM scheduled_messages WHERE id = $1 AND author_id = $2 AND status <> 'sending' RETURNING id`, [id, authorId]);
    return rows.length > 0;
  },

  /**
   * Takes what is due, so that two gateways (or two passes) never send the same one: a claimed row
   * is marked `sending`, and `FOR UPDATE SKIP LOCKED` leaves the others alone.
   */
  async claimDue(limit: number): Promise<Due[]> {
    const rows = await query<{ id: string; workspace_id: string; channel_id: string; author_id: string; body: string; thread_root_id: string | null }>(
      `UPDATE scheduled_messages SET status = 'sending', claimed_at = now()
        WHERE id IN (SELECT id FROM scheduled_messages WHERE status = 'pending' AND send_at <= now()
                      ORDER BY send_at LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING id, workspace_id, channel_id, author_id, body, thread_root_id`,
      [limit],
    );
    return rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id, channelId: row.channel_id, authorId: row.author_id, body: row.body, threadRootId: row.thread_root_id }));
  },

  async sent(id: string): Promise<void> {
    await query(`DELETE FROM scheduled_messages WHERE id = $1`, [id]);
  },

  async failed(id: string, reason: string): Promise<void> {
    await query(`UPDATE scheduled_messages SET status = 'failed', failure = $2 WHERE id = $1`, [id, reason.slice(0, 300)]);
  },

  /**
   * One that was being sent when the process stopped is not sent again (it may already have
   * gone out): it is marked failed so its author sees it and decides.
   */
  async failInterrupted(): Promise<number> {
    const rows = await query(
      `UPDATE scheduled_messages SET status = 'failed', failure = 'It was interrupted while sending. Check the channel before sending it again.'
        WHERE status = 'sending' AND claimed_at < now() - interval '10 minutes' RETURNING id`,
    );
    return rows.length;
  },
};
