import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { query, queryOne, transaction } from "../db/client";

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
  /** The files that will go with it. */
  attachments: { id: string; name: string; kind: string; sizeBytes: number }[];
}

const MIN_LEAD_MS = 20_000;
const MAX_LEAD_MS = 366 * 24 * 60 * 60 * 1000;

/** Why a send time cannot be used, or null: one rule for scheduling a message and for changing the time. */
export function sendAtProblem(sendAt: Date): string | null {
  const lead = sendAt.getTime() - Date.now();
  if (Number.isNaN(lead) || lead < MIN_LEAD_MS) return "Choose a time in the future.";
  if (lead > MAX_LEAD_MS) return "A message can be scheduled up to a year ahead.";
  return null;
}

/** How many a person may have waiting at once. */
export const MAX_SCHEDULED_PER_PERSON = 50;

interface Row {
  id: string; channel_id: string; channel_name: string; channel_kind: string; body: string;
  thread_root_id: string | null; send_at: Date; status: ScheduledMessage["status"]; failure: string | null;
  attachments: ScheduledMessage["attachments"] | null;
}

const toMessage = (row: Row): ScheduledMessage => ({
  id: row.id, channelId: row.channel_id, channelName: row.channel_name, channelKind: row.channel_kind, body: row.body,
  threadRootId: row.thread_root_id, sendAt: row.send_at.toISOString(), status: row.status, failure: row.failure,
  attachments: row.attachments ?? [],
});

const SELECT = `SELECT s.id, s.channel_id, c.name AS channel_name, c.kind AS channel_kind, s.body, s.thread_root_id,
                       s.send_at, s.status, s.failure,
                       (SELECT json_agg(json_build_object('id', a.id, 'name', a.name, 'kind', a.kind, 'sizeBytes', a.size_bytes) ORDER BY a.uploaded_at, a.id)
                          FROM attachments a WHERE a.scheduled_message_id = s.id) AS attachments
                  FROM scheduled_messages s JOIN channels c ON c.id = s.channel_id`;

export interface Due {
  id: string;
  workspaceId: string;
  channelId: string;
  authorId: string;
  body: string;
  threadRootId: string | null;
  attachmentIds: string[];
}

/** Most files one scheduled message can carry (the same as a message sent now). */
export const MAX_FILES_PER_SCHEDULED = 10;

/** Thrown inside a transaction so that all of it is undone. */
class FilesNotUsable extends Error {}
class NothingLeft extends Error {}

/**
 * Marks the files as waiting on this scheduled message. False unless every one is the author's own upload that is not on a
 * message and is either free or already on this scheduled message (the caller then undoes the whole change).
 */
async function claimFiles(client: PoolClient, scheduledId: string, authorId: string, ids: string[]): Promise<boolean> {
  if (ids.length > MAX_FILES_PER_SCHEDULED) return false;
  const done = await client.query(
    `UPDATE attachments SET scheduled_message_id = $1
      WHERE id = ANY($2::text[]) AND uploaded_by = $3 AND message_id IS NULL AND (scheduled_message_id IS NULL OR scheduled_message_id = $1)`,
    [scheduledId, ids, authorId],
  );
  return done.rowCount === ids.length;
}

export const scheduledRepo = {
  /** A person's own, soonest first. */
  async forAuthor(authorId: string): Promise<ScheduledMessage[]> {
    return (await query<Row>(`${SELECT} WHERE s.author_id = $1 ORDER BY s.send_at, s.id`, [authorId])).map(toMessage);
  },

  /**
   * Null when they already have the most allowed, or "files" when a file named is not theirs to use: it has to be
   * their own upload that is not on a message or on another scheduled one. All or nothing.
   */
  async create(input: { workspaceId: string; channelId: string; authorId: string; body: string; threadRootId: string | null; sendAt: Date; attachmentIds?: string[] }): Promise<string | null | "files"> {
    const files = [...new Set(input.attachmentIds ?? [])];
    try {
      return await transaction(async (client) => {
        const made = await client.query<{ id: string }>(
          `INSERT INTO scheduled_messages (id, workspace_id, channel_id, author_id, body, thread_root_id, send_at)
           SELECT $1, $2, $3, $4, $5, $6, $7
            WHERE (SELECT count(*) FROM scheduled_messages WHERE author_id = $4) < $8
           RETURNING id`,
          [`sm_${randomUUID()}`, input.workspaceId, input.channelId, input.authorId, input.body, input.threadRootId, input.sendAt, MAX_SCHEDULED_PER_PERSON],
        );
        const id = made.rows[0]?.id;
        if (!id) return null;
        if (files.length > 0 && !(await claimFiles(client, id, input.authorId, files))) throw new FilesNotUsable();
        return id;
      });
    } catch (error) {
      if (error instanceof FilesNotUsable) return "files";
      throw error;
    }
  },

  /**
   * Changes the text and/or the time of the author's own. Waiting ones, and ones that failed (a rule blocked
   * it, the channel was archived): a failed one that is changed goes back in the queue, which needs a time
   * that is ahead. Never one that is being sent this very moment: the update and the job's claim both
   * test the status in the same statement, so exactly one of them wins.
   */
  async update(id: string, authorId: string, change: { body?: string; sendAt?: Date; attachmentIds?: string[] }): Promise<"ok" | "missing" | "busy" | "needs_time" | "files" | "empty"> {
    const current = await queryOne<{ status: ScheduledMessage["status"]; send_at: Date }>(
      `SELECT status, send_at FROM scheduled_messages WHERE id = $1 AND author_id = $2`,
      [id, authorId],
    );
    if (!current) return "missing";
    if (current.status === "sending") return "busy";
    if (current.status === "failed" && !change.sendAt) return "needs_time"; // a time that passed would send it at once
    try {
      return await transaction(async (client) => {
        const rows = await client.query(
          `UPDATE scheduled_messages
              SET body = COALESCE($3, body), send_at = COALESCE($4, send_at), status = 'pending', failure = NULL, claimed_at = NULL
            WHERE id = $1 AND author_id = $2 AND status IN ('pending', 'failed') RETURNING id`,
          [id, authorId, change.body ?? null, change.sendAt ?? null],
        );
        if (rows.rowCount === 0) return "busy" as const;
        if (change.attachmentIds) {
          const wanted = [...new Set(change.attachmentIds)];
          // Files taken off are let go (abandoned again, and swept); files put on must be the author's own and free.
          await client.query(`UPDATE attachments SET scheduled_message_id = NULL WHERE scheduled_message_id = $1 AND NOT (id = ANY($2::text[]))`, [id, wanted]);
          if (!(await claimFiles(client, id, authorId, wanted))) throw new FilesNotUsable();
        }
        // Whatever was changed, it still has to say or carry something.
        const left = await client.query(
          `SELECT 1 FROM scheduled_messages s WHERE s.id = $1 AND (s.body <> '' OR EXISTS (SELECT 1 FROM attachments a WHERE a.scheduled_message_id = s.id))`,
          [id],
        );
        if (left.rowCount === 0) throw new NothingLeft();
        return "ok" as const;
      });
    } catch (error) {
      if (error instanceof FilesNotUsable) return "files";
      if (error instanceof NothingLeft) return "empty";
      throw error;
    }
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
    const rows = await query<{ id: string; workspace_id: string; channel_id: string; author_id: string; body: string; thread_root_id: string | null; attachment_ids: string[] }>(
      `UPDATE scheduled_messages SET status = 'sending', claimed_at = now()
        WHERE id IN (SELECT id FROM scheduled_messages WHERE status = 'pending' AND send_at <= now()
                      ORDER BY send_at LIMIT $1 FOR UPDATE SKIP LOCKED)
        RETURNING id, workspace_id, channel_id, author_id, body, thread_root_id,
                  ARRAY(SELECT a.id FROM attachments a WHERE a.scheduled_message_id = scheduled_messages.id ORDER BY a.uploaded_at, a.id) AS attachment_ids`,
      [limit],
    );
    return rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id, channelId: row.channel_id, authorId: row.author_id, body: row.body, threadRootId: row.thread_root_id, attachmentIds: row.attachment_ids }));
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
