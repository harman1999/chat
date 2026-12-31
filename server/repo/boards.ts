import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";

export const MAX_COLUMNS = 20;
export const MAX_CARDS = 500;
export const MAX_COMMENTS_PER_CARD = 200;
export const MAX_LABELS_PER_CHANNEL = 20;
export const MAX_CHECKLIST_ITEMS_PER_CARD = 100;
const DEFAULT_COLUMNS = ["To do", "In progress", "Done"];

export interface BoardLabel {
  id: string;
  name: string;
  color: string;
  position: number;
}

export interface ChecklistItem {
  id: string;
  text: string;
  isDone: boolean;
  position: number;
}

export interface Assignee {
  id: string;
  displayName: string;
}

export interface BoardCard {
  id: string;
  title: string;
  description: string;
  assignees: Assignee[];
  dueDate: string | null;
  position: number;
  commentCount: number;
  labels: Pick<BoardLabel, "id" | "name" | "color">[];
  checklistDone: number;
  checklistTotal: number;
}

export interface MyCard {
  id: string;
  channelId: string;
  channelName: string;
  columnName: string;
  title: string;
  dueDate: string | null;
  assignees: Assignee[];
  createdBy: string | null;
  createdByName: string | null;
  labels: Pick<BoardLabel, "id" | "name" | "color">[];
  checklistDone: number;
  checklistTotal: number;
}

export interface CardComment {
  id: string;
  authorId: string | null;
  authorName: string | null;
  body: string;
  createdAt: string;
}
export interface BoardColumn {
  id: string;
  name: string;
  position: number;
  cards: BoardCard[];
}

export type BoardResult<T = void> = { ok: true; value: T } | { ok: false; reason: "not_found" | "forbidden" | "column_not_empty" | "limit" | "bad_assignee" | "bad_column" | "bad_label" };
const ok = <T>(value: T): BoardResult<T> => ({ ok: true, value });
const fail = (reason: Extract<BoardResult, { ok: false }>["reason"]): BoardResult<never> => ({ ok: false, reason });

interface CardRow {
  id: string; column_id: string; title: string; description: string;
  due_date: string | null; position: number; comments: number;
  labels: Pick<BoardLabel, "id" | "name" | "color">[] | null; assignees: Assignee[] | null;
  checklist_done: number; checklist_total: number;
}

const ASSIGNEES_SUBQUERY = `(SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.user_id, 'displayName', au.display_name) ORDER BY au.display_name, au.id), '[]')
                                FROM board_card_assignees a JOIN users au ON au.id = a.user_id WHERE a.card_id = k.id)`;

export interface CardFields {
  title?: string;
  description?: string;
  /** Replaces the whole set when given; leave out to not touch it. */
  assigneeIds?: string[];
  dueDate?: string | null;
}

/** Replaces a card's full set of assignees within an existing transaction. */
async function setAssignees(client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, cardId: string, assigneeIds: string[]): Promise<void> {
  await client.query(`DELETE FROM board_card_assignees WHERE card_id = $1`, [cardId]);
  for (const userId of assigneeIds) {
    await client.query(`INSERT INTO board_card_assignees (card_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [cardId, userId]);
  }
}

export const boardsRepo = {
  /** The board, made with the usual three columns the first time it is asked for. */
  async get(channelId: string): Promise<BoardColumn[]> {
    const existing = await queryOne(`SELECT 1 FROM board_columns WHERE channel_id = $1 LIMIT 1`, [channelId]);
    if (!existing) {
      await transaction(async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`board:${channelId}`]);
        const again = await client.query(`SELECT 1 FROM board_columns WHERE channel_id = $1 LIMIT 1`, [channelId]);
        if (again.rowCount) return;
        for (const [index, name] of DEFAULT_COLUMNS.entries()) {
          await client.query(`INSERT INTO board_columns (id, channel_id, name, position) VALUES ($1,$2,$3,$4)`, [`bc_${randomUUID()}`, channelId, name, index]);
        }
      });
    }
    const columns = await query<{ id: string; name: string; position: number }>(`SELECT id, name, position FROM board_columns WHERE channel_id = $1 ORDER BY position, id`, [channelId]);
    const cards = await query<CardRow>(
      `SELECT k.id, k.column_id, k.title, k.description, to_char(k.due_date, 'YYYY-MM-DD') AS due_date, k.position,
              (SELECT count(*)::int FROM board_card_comments c WHERE c.card_id = k.id) AS comments,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'color', l.color) ORDER BY l.position, l.id), '[]')
                 FROM board_card_labels cl JOIN board_labels l ON l.id = cl.label_id WHERE cl.card_id = k.id) AS labels,
              ${ASSIGNEES_SUBQUERY} AS assignees,
              (SELECT count(*)::int FROM board_checklist_items ci WHERE ci.card_id = k.id AND ci.is_done) AS checklist_done,
              (SELECT count(*)::int FROM board_checklist_items ci WHERE ci.card_id = k.id) AS checklist_total
         FROM board_cards k
        WHERE k.channel_id = $1 ORDER BY k.position, k.created_at, k.id`,
      [channelId],
    );
    return columns.map((column) => ({
      ...column,
      cards: cards.filter((card) => card.column_id === column.id).map((card) => ({
        id: card.id, title: card.title, description: card.description, assignees: card.assignees ?? [],
        dueDate: card.due_date, position: card.position, commentCount: card.comments,
        labels: card.labels ?? [], checklistDone: card.checklist_done, checklistTotal: card.checklist_total,
      })),
    }));
  },

  /**
   * Every card, across every board, where this person is the assignee or the one who added it —
   * so a task doesn't disappear into whichever channel's board it happens to live on. Scoped to
   * channels they actually belong to via the same membership join every other cross-channel list
   * (mentions, saved) uses, so there is nothing extra to check here.
   */
  async myCards(userId: string, limit = 200): Promise<MyCard[]> {
    const rows = await query<{
      id: string; channel_id: string; channel_name: string; column_name: string; title: string;
      due_date: string | null; assignees: Assignee[] | null;
      created_by: string | null; created_by_name: string | null;
      labels: Pick<BoardLabel, "id" | "name" | "color">[] | null; checklist_done: number; checklist_total: number;
    }>(
      `SELECT k.id, k.channel_id, c.name AS channel_name, col.name AS column_name, k.title,
              to_char(k.due_date, 'YYYY-MM-DD') AS due_date,
              k.created_by, cu.display_name AS created_by_name,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'color', l.color) ORDER BY l.position, l.id), '[]')
                 FROM board_card_labels cl JOIN board_labels l ON l.id = cl.label_id WHERE cl.card_id = k.id) AS labels,
              ${ASSIGNEES_SUBQUERY} AS assignees,
              (SELECT count(*)::int FROM board_checklist_items ci WHERE ci.card_id = k.id AND ci.is_done) AS checklist_done,
              (SELECT count(*)::int FROM board_checklist_items ci WHERE ci.card_id = k.id) AS checklist_total
         FROM board_cards k
         JOIN board_columns col ON col.id = k.column_id
         JOIN channels c ON c.id = k.channel_id
         JOIN channel_members cm ON cm.channel_id = k.channel_id AND cm.user_id = $1
         LEFT JOIN users cu ON cu.id = k.created_by
        WHERE EXISTS (SELECT 1 FROM board_card_assignees a WHERE a.card_id = k.id AND a.user_id = $1) OR k.created_by = $1
        ORDER BY k.due_date ASC NULLS LAST, k.created_at DESC
        LIMIT $2`,
      [userId, limit],
    );
    return rows.map((row) => ({
      id: row.id, channelId: row.channel_id, channelName: row.channel_name, columnName: row.column_name, title: row.title,
      dueDate: row.due_date, assignees: row.assignees ?? [],
      createdBy: row.created_by, createdByName: row.created_by_name,
      labels: row.labels ?? [], checklistDone: row.checklist_done, checklistTotal: row.checklist_total,
    }));
  },

  async addColumn(channelId: string, name: string): Promise<BoardResult<string>> {
    await boardsRepo.get(channelId);
    const count = await queryOne<{ n: number }>(`SELECT count(*)::int AS n FROM board_columns WHERE channel_id = $1`, [channelId]);
    if ((count?.n ?? 0) >= MAX_COLUMNS) return fail("limit");
    const id = `bc_${randomUUID()}`;
    await query(`INSERT INTO board_columns (id, channel_id, name, position) SELECT $1, $2, $3, COALESCE(max(position) + 1, 0) FROM board_columns WHERE channel_id = $2`, [id, channelId, name]);
    return ok(id);
  },

  async renameColumn(channelId: string, columnId: string, name: string): Promise<BoardResult> {
    const rows = await query(`UPDATE board_columns SET name = $3 WHERE id = $2 AND channel_id = $1 RETURNING id`, [channelId, columnId, name]);
    return rows.length ? ok(undefined) : fail("not_found");
  },

  /** A column is only removed when it has no cards, so nothing is lost by a mis-click. */
  async removeColumn(channelId: string, columnId: string): Promise<BoardResult> {
    return transaction(async (client) => {
      const column = await client.query(`SELECT id FROM board_columns WHERE id = $2 AND channel_id = $1 FOR UPDATE`, [channelId, columnId]);
      if (!column.rowCount) return fail("not_found");
      const cards = await client.query(`SELECT 1 FROM board_cards WHERE column_id = $1 LIMIT 1`, [columnId]);
      if (cards.rowCount) return fail("column_not_empty");
      await client.query(`DELETE FROM board_columns WHERE id = $1`, [columnId]);
      return ok(undefined);
    });
  },

  async addCard(channelId: string, columnId: string, createdBy: string, fields: Required<Pick<CardFields, "title">> & CardFields): Promise<BoardResult<string>> {
    return transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`board:${channelId}`]);
      const column = await client.query(`SELECT id FROM board_columns WHERE id = $2 AND channel_id = $1`, [channelId, columnId]);
      if (!column.rowCount) return fail("bad_column");
      const total = await client.query(`SELECT count(*)::int AS n FROM board_cards WHERE channel_id = $1`, [channelId]);
      if (total.rows[0].n >= MAX_CARDS) return fail("limit");
      const id = `bk_${randomUUID()}`;
      await client.query(
        `INSERT INTO board_cards (id, column_id, channel_id, title, description, due_date, position, created_by)
         SELECT $1,$2,$3,$4,$5,$6, COALESCE(max(position) + 1, 0), $7 FROM board_cards WHERE column_id = $2`,
        [id, columnId, channelId, fields.title, fields.description ?? "", fields.dueDate ?? null, createdBy],
      );
      if (fields.assigneeIds?.length) await setAssignees(client, id, fields.assigneeIds);
      return ok(id);
    });
  },

  /** Changes a card; with `columnId` (and optionally `position`) it is moved, and its neighbours are renumbered. */
  async updateCard(channelId: string, cardId: string, fields: CardFields, move?: { columnId: string; position?: number }): Promise<BoardResult<{ previousAssigneeIds: string[]; previousColumnId: string; title: string }>> {
    return transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`board:${channelId}`]);
      const card = await client.query<{ column_id: string; title: string }>(`SELECT column_id, title FROM board_cards WHERE id = $2 AND channel_id = $1 FOR UPDATE`, [channelId, cardId]);
      if (!card.rowCount) return fail("not_found");
      if (move && !(await client.query(`SELECT 1 FROM board_columns WHERE id = $2 AND channel_id = $1`, [channelId, move.columnId])).rowCount) return fail("bad_column");
      const previousAssignees = await client.query<{ user_id: string }>(`SELECT user_id FROM board_card_assignees WHERE card_id = $1`, [cardId]);
      const sets: string[] = [];
      const values: unknown[] = [cardId];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (fields.title !== undefined) set("title", fields.title);
      if (fields.description !== undefined) set("description", fields.description);
      if (fields.dueDate !== undefined) set("due_date", fields.dueDate);
      if (sets.length) await client.query(`UPDATE board_cards SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, values);
      else if (fields.assigneeIds !== undefined) await client.query(`UPDATE board_cards SET updated_at = now() WHERE id = $1`, [cardId]);
      if (fields.assigneeIds !== undefined) await setAssignees(client, cardId, fields.assigneeIds);

      if (move) {
        const others = await client.query<{ id: string }>(`SELECT id FROM board_cards WHERE column_id = $1 AND id <> $2 ORDER BY position, created_at, id`, [move.columnId, cardId]);
        const ids = others.rows.map((row) => row.id);
        ids.splice(Math.min(Math.max(move.position ?? ids.length, 0), ids.length), 0, cardId);
        await client.query(`UPDATE board_cards SET column_id = $2, updated_at = now() WHERE id = $1`, [cardId, move.columnId]);
        for (const [index, id] of ids.entries()) await client.query(`UPDATE board_cards SET position = $2 WHERE id = $1`, [id, index]);
      }
      return ok({ previousAssigneeIds: previousAssignees.rows.map((row) => row.user_id), previousColumnId: card.rows[0].column_id, title: fields.title ?? card.rows[0].title });
    });
  },

  async removeCard(channelId: string, cardId: string): Promise<BoardResult> {
    const rows = await query(`DELETE FROM board_cards WHERE id = $2 AND channel_id = $1 RETURNING id`, [channelId, cardId]);
    return rows.length ? ok(undefined) : fail("not_found");
  },

  async comments(channelId: string, cardId: string): Promise<BoardResult<CardComment[]>> {
    if (!(await queryOne(`SELECT 1 FROM board_cards WHERE id = $2 AND channel_id = $1`, [channelId, cardId]))) return fail("not_found");
    const rows = await query<{ id: string; author_id: string | null; author_name: string | null; body: string; created_at: Date }>(
      `SELECT c.id, c.author_id, u.display_name AS author_name, c.body, c.created_at
         FROM board_card_comments c LEFT JOIN users u ON u.id = c.author_id
        WHERE c.card_id = $1 ORDER BY c.created_at, c.id`,
      [cardId],
    );
    return ok(rows.map((row) => ({ id: row.id, authorId: row.author_id, authorName: row.author_name, body: row.body, createdAt: row.created_at.toISOString() })));
  },

  /** The card's title and assignees come back so they can be told. */
  async addComment(channelId: string, cardId: string, authorId: string, body: string): Promise<BoardResult<{ id: string; cardTitle: string; assigneeIds: string[] }>> {
    return transaction(async (client) => {
      const card = await client.query<{ title: string }>(`SELECT title FROM board_cards WHERE id = $2 AND channel_id = $1 FOR UPDATE`, [channelId, cardId]);
      if (!card.rowCount) return fail("not_found");
      const count = await client.query(`SELECT count(*)::int AS n FROM board_card_comments WHERE card_id = $1`, [cardId]);
      if (count.rows[0].n >= MAX_COMMENTS_PER_CARD) return fail("limit");
      const id = `bm_${randomUUID()}`;
      await client.query(`INSERT INTO board_card_comments (id, card_id, channel_id, author_id, body) VALUES ($1,$2,$3,$4,$5)`, [id, cardId, channelId, authorId, body]);
      const assignees = await client.query<{ user_id: string }>(`SELECT user_id FROM board_card_assignees WHERE card_id = $1`, [cardId]);
      return ok({ id, cardTitle: card.rows[0].title, assigneeIds: assignees.rows.map((row) => row.user_id) });
    });
  },

  /** Only the author can delete a comment. */
  async removeComment(channelId: string, cardId: string, commentId: string, userId: string): Promise<BoardResult> {
    const row = await queryOne<{ author_id: string | null }>(`SELECT author_id FROM board_card_comments WHERE id = $3 AND card_id = $2 AND channel_id = $1`, [channelId, cardId, commentId]);
    if (!row) return fail("not_found");
    if (row.author_id !== userId) return fail("forbidden");
    await query(`DELETE FROM board_card_comments WHERE id = $1`, [commentId]);
    return ok(undefined);
  },

  /** The labels defined for a board — shared across its cards, not per-card. */
  async labels(channelId: string): Promise<BoardLabel[]> {
    const rows = await query<{ id: string; name: string; color: string; position: number }>(
      `SELECT id, name, color, position FROM board_labels WHERE channel_id = $1 ORDER BY position, id`,
      [channelId],
    );
    return rows;
  },

  async addLabel(channelId: string, name: string, color: string): Promise<BoardResult<string>> {
    const count = await queryOne<{ n: number }>(`SELECT count(*)::int AS n FROM board_labels WHERE channel_id = $1`, [channelId]);
    if ((count?.n ?? 0) >= MAX_LABELS_PER_CHANNEL) return fail("limit");
    const id = `bl_${randomUUID()}`;
    await query(
      `INSERT INTO board_labels (id, channel_id, name, color, position) SELECT $1, $2, $3, $4, COALESCE(max(position) + 1, 0) FROM board_labels WHERE channel_id = $2`,
      [id, channelId, name, color],
    );
    return ok(id);
  },

  /** Removing a label takes it off every card that had it (the join table cascades). */
  async removeLabel(channelId: string, labelId: string): Promise<BoardResult> {
    const rows = await query(`DELETE FROM board_labels WHERE id = $2 AND channel_id = $1 RETURNING id`, [channelId, labelId]);
    return rows.length ? ok(undefined) : fail("not_found");
  },

  /** Attaches or removes one label on one card; attaching twice is a no-op, not an error. */
  async setCardLabel(channelId: string, cardId: string, labelId: string, attached: boolean): Promise<BoardResult> {
    return transaction(async (client) => {
      const card = await client.query(`SELECT 1 FROM board_cards WHERE id = $2 AND channel_id = $1`, [channelId, cardId]);
      if (!card.rowCount) return fail("not_found");
      const label = await client.query(`SELECT 1 FROM board_labels WHERE id = $2 AND channel_id = $1`, [channelId, labelId]);
      if (!label.rowCount) return fail("bad_label");
      if (attached) {
        await client.query(`INSERT INTO board_card_labels (card_id, label_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [cardId, labelId]);
      } else {
        await client.query(`DELETE FROM board_card_labels WHERE card_id = $1 AND label_id = $2`, [cardId, labelId]);
      }
      return ok(undefined);
    });
  },

  async checklist(channelId: string, cardId: string): Promise<BoardResult<ChecklistItem[]>> {
    if (!(await queryOne(`SELECT 1 FROM board_cards WHERE id = $2 AND channel_id = $1`, [channelId, cardId]))) return fail("not_found");
    const rows = await query<{ id: string; text: string; is_done: boolean; position: number }>(
      `SELECT id, text, is_done, position FROM board_checklist_items WHERE card_id = $1 ORDER BY position, created_at, id`,
      [cardId],
    );
    return ok(rows.map((row) => ({ id: row.id, text: row.text, isDone: row.is_done, position: row.position })));
  },

  async addChecklistItem(channelId: string, cardId: string, text: string): Promise<BoardResult<string>> {
    return transaction(async (client) => {
      const card = await client.query(`SELECT 1 FROM board_cards WHERE id = $2 AND channel_id = $1 FOR UPDATE`, [channelId, cardId]);
      if (!card.rowCount) return fail("not_found");
      const count = await client.query(`SELECT count(*)::int AS n FROM board_checklist_items WHERE card_id = $1`, [cardId]);
      if (count.rows[0].n >= MAX_CHECKLIST_ITEMS_PER_CARD) return fail("limit");
      const id = `bi_${randomUUID()}`;
      await client.query(
        `INSERT INTO board_checklist_items (id, card_id, channel_id, text, position) SELECT $1, $2, $3, $4, COALESCE(max(position) + 1, 0) FROM board_checklist_items WHERE card_id = $2`,
        [id, cardId, channelId, text],
      );
      return ok(id);
    });
  },

  async setChecklistItemDone(channelId: string, cardId: string, itemId: string, isDone: boolean): Promise<BoardResult> {
    const rows = await query(
      `UPDATE board_checklist_items SET is_done = $4 WHERE id = $3 AND card_id = $2 AND channel_id = $1 RETURNING id`,
      [channelId, cardId, itemId, isDone],
    );
    return rows.length ? ok(undefined) : fail("not_found");
  },

  async removeChecklistItem(channelId: string, cardId: string, itemId: string): Promise<BoardResult> {
    const rows = await query(`DELETE FROM board_checklist_items WHERE id = $3 AND card_id = $2 AND channel_id = $1 RETURNING id`, [channelId, cardId, itemId]);
    return rows.length ? ok(undefined) : fail("not_found");
  },
};
