import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";

export const MAX_COLUMNS = 20;
export const MAX_CARDS = 500;
export const MAX_COMMENTS_PER_CARD = 200;
const DEFAULT_COLUMNS = ["To do", "In progress", "Done"];

export interface BoardCard {
  id: string;
  title: string;
  description: string;
  assigneeId: string | null;
  assigneeName: string | null;
  dueDate: string | null;
  position: number;
  commentCount: number;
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

export type BoardResult<T = void> = { ok: true; value: T } | { ok: false; reason: "not_found" | "forbidden" | "column_not_empty" | "limit" | "bad_assignee" | "bad_column" };
const ok = <T>(value: T): BoardResult<T> => ({ ok: true, value });
const fail = (reason: Extract<BoardResult, { ok: false }>["reason"]): BoardResult<never> => ({ ok: false, reason });

interface CardRow {
  id: string; column_id: string; title: string; description: string; assignee_id: string | null;
  assignee_name: string | null; due_date: string | null; position: number; comments: number;
}

export interface CardFields {
  title?: string;
  description?: string;
  assigneeId?: string | null;
  dueDate?: string | null;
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
      `SELECT k.id, k.column_id, k.title, k.description, k.assignee_id, u.display_name AS assignee_name, to_char(k.due_date, 'YYYY-MM-DD') AS due_date, k.position,
              (SELECT count(*)::int FROM board_card_comments c WHERE c.card_id = k.id) AS comments
         FROM board_cards k LEFT JOIN users u ON u.id = k.assignee_id
        WHERE k.channel_id = $1 ORDER BY k.position, k.created_at, k.id`,
      [channelId],
    );
    return columns.map((column) => ({
      ...column,
      cards: cards.filter((card) => card.column_id === column.id).map((card) => ({
        id: card.id, title: card.title, description: card.description, assigneeId: card.assignee_id,
        assigneeName: card.assignee_name, dueDate: card.due_date, position: card.position, commentCount: card.comments,
      })),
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
        `INSERT INTO board_cards (id, column_id, channel_id, title, description, assignee_id, due_date, position, created_by)
         SELECT $1,$2,$3,$4,$5,$6,$7, COALESCE(max(position) + 1, 0), $8 FROM board_cards WHERE column_id = $2`,
        [id, columnId, channelId, fields.title, fields.description ?? "", fields.assigneeId ?? null, fields.dueDate ?? null, createdBy],
      );
      return ok(id);
    });
  },

  /** Changes a card; with `columnId` (and optionally `position`) it is moved, and its neighbours are renumbered. */
  async updateCard(channelId: string, cardId: string, fields: CardFields, move?: { columnId: string; position?: number }): Promise<BoardResult<{ previousAssigneeId: string | null; previousColumnId: string; title: string }>> {
    return transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`board:${channelId}`]);
      const card = await client.query<{ column_id: string; assignee_id: string | null; title: string }>(`SELECT column_id, assignee_id, title FROM board_cards WHERE id = $2 AND channel_id = $1 FOR UPDATE`, [channelId, cardId]);
      if (!card.rowCount) return fail("not_found");
      if (move && !(await client.query(`SELECT 1 FROM board_columns WHERE id = $2 AND channel_id = $1`, [channelId, move.columnId])).rowCount) return fail("bad_column");
      const sets: string[] = [];
      const values: unknown[] = [cardId];
      const set = (column: string, value: unknown) => { values.push(value); sets.push(`${column} = $${values.length}`); };
      if (fields.title !== undefined) set("title", fields.title);
      if (fields.description !== undefined) set("description", fields.description);
      if (fields.assigneeId !== undefined) set("assignee_id", fields.assigneeId);
      if (fields.dueDate !== undefined) set("due_date", fields.dueDate);
      if (sets.length) await client.query(`UPDATE board_cards SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, values);

      if (move) {
        const others = await client.query<{ id: string }>(`SELECT id FROM board_cards WHERE column_id = $1 AND id <> $2 ORDER BY position, created_at, id`, [move.columnId, cardId]);
        const ids = others.rows.map((row) => row.id);
        ids.splice(Math.min(Math.max(move.position ?? ids.length, 0), ids.length), 0, cardId);
        await client.query(`UPDATE board_cards SET column_id = $2, updated_at = now() WHERE id = $1`, [cardId, move.columnId]);
        for (const [index, id] of ids.entries()) await client.query(`UPDATE board_cards SET position = $2 WHERE id = $1`, [id, index]);
      }
      return ok({ previousAssigneeId: card.rows[0].assignee_id, previousColumnId: card.rows[0].column_id, title: fields.title ?? card.rows[0].title });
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

  /** The card's title and assignee come back so the assignee can be told. */
  async addComment(channelId: string, cardId: string, authorId: string, body: string): Promise<BoardResult<{ id: string; cardTitle: string; assigneeId: string | null }>> {
    return transaction(async (client) => {
      const card = await client.query<{ title: string; assignee_id: string | null }>(`SELECT title, assignee_id FROM board_cards WHERE id = $2 AND channel_id = $1 FOR UPDATE`, [channelId, cardId]);
      if (!card.rowCount) return fail("not_found");
      const count = await client.query(`SELECT count(*)::int AS n FROM board_card_comments WHERE card_id = $1`, [cardId]);
      if (count.rows[0].n >= MAX_COMMENTS_PER_CARD) return fail("limit");
      const id = `bm_${randomUUID()}`;
      await client.query(`INSERT INTO board_card_comments (id, card_id, channel_id, author_id, body) VALUES ($1,$2,$3,$4,$5)`, [id, cardId, channelId, authorId, body]);
      return ok({ id, cardTitle: card.rows[0].title, assigneeId: card.rows[0].assignee_id });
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
};
