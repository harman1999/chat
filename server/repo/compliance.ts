import { query } from "../db/client";

export const EXPORT_PAGE = 500;

export interface ExportFilter {
  from: Date | null;
  to: Date | null;
  channelId: string | null;
  userId: string | null;
}

export interface ExportRecord {
  id: string;
  channelId: string;
  channelName: string;
  channelKind: string;
  authorId: string;
  authorName: string;
  authorEmail: string;
  kind: string;
  body: string;
  threadRootId: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  attachments: { id: string; name: string; mimeType: string; sizeBytes: number }[];
  /** Earlier words, kept only while a legal hold covered the message. */
  versions: { reason: string; body: string; savedAt: string }[];
}

interface Row {
  id: string; channel_id: string; channel_name: string; channel_kind: string; author_id: string;
  author_name: string; author_email: string; kind: string; body: string; thread_root_id: string | null;
  created_at: Date; edited_at: Date | null; deleted_at: Date | null;
  attachments: ExportRecord["attachments"]; versions: ExportRecord["versions"]; cursor: string;
}

/**
 * One page of messages in time order, resuming after `after` (the last record's `createdAt` and `id`).
 * Every channel of the workspace is covered — direct messages too — and deleted messages are included
 * (a hold keeps their words; otherwise the record shows that something was deleted, and when).
 */
export async function exportPage(
  workspaceId: string, filter: ExportFilter, after: { createdAt: string; id: string } | null, limit = EXPORT_PAGE,
): Promise<{ records: ExportRecord[]; last: { createdAt: string; id: string } | null }> {
  const rows = await query<Row & { created_iso: string }>(
    `SELECT m.id, m.channel_id, c.name AS channel_name, c.kind AS channel_kind, m.author_id,
            u.display_name AS author_name, u.email AS author_email, m.kind, m.body, m.thread_root_id,
            m.created_at, to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_iso,
            m.edited_at, m.deleted_at,
            coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'mimeType', a.mime_type, 'sizeBytes', a.size_bytes) ORDER BY a.uploaded_at)
                        FROM attachments a WHERE a.message_id = m.id), '[]'::jsonb) AS attachments,
            coalesce((SELECT jsonb_agg(jsonb_build_object('reason', v.reason, 'body', v.body, 'savedAt', v.saved_at) ORDER BY v.saved_at)
                        FROM held_message_versions v WHERE v.message_id = m.id), '[]'::jsonb) AS versions
       FROM messages m
       JOIN channels c ON c.id = m.channel_id
       JOIN users u ON u.id = m.author_id
      WHERE c.workspace_id = $1
        AND ($2::timestamptz IS NULL OR m.created_at >= $2)
        AND ($3::timestamptz IS NULL OR m.created_at < $3)
        AND ($4::text IS NULL OR m.channel_id = $4)
        AND ($5::text IS NULL OR m.author_id = $5)
        AND ($6::text IS NULL OR (m.created_at, m.id) > ($6::timestamptz, $7::text))
      ORDER BY m.created_at, m.id
      LIMIT $8`,
    [workspaceId, filter.from, filter.to, filter.channelId, filter.userId, after?.createdAt ?? null, after?.id ?? null, limit],
  );
  const records = rows.map((r) => ({
    id: r.id, channelId: r.channel_id, channelName: r.channel_name, channelKind: r.channel_kind,
    authorId: r.author_id, authorName: r.author_name, authorEmail: r.author_email, kind: r.kind, body: r.body,
    threadRootId: r.thread_root_id, createdAt: r.created_iso, editedAt: r.edited_at?.toISOString() ?? null,
    deletedAt: r.deleted_at?.toISOString() ?? null, attachments: r.attachments, versions: r.versions,
  }));
  const last = records.at(-1);
  return { records, last: last ? { createdAt: last.createdAt, id: last.id } : null };
}
