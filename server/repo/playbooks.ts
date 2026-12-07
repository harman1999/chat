import { randomUUID } from "node:crypto";
import { query, queryOne, transaction } from "../db/client";
import { MAX_CARDS } from "./boards";

export const MAX_PLAYBOOKS = 50;
export const MAX_STEPS = 30;

export interface Playbook {
  id: string;
  name: string;
  steps: string[];
  createdBy: string | null;
  createdAt: string;
}

interface Row { id: string; name: string; steps: unknown; created_by: string | null; created_at: Date }
const toPlaybook = (row: Row): Playbook => ({
  id: row.id, name: row.name, steps: Array.isArray(row.steps) ? row.steps.map(String) : [], createdBy: row.created_by, createdAt: row.created_at.toISOString(),
});

export type PlaybookResult<T = void> = { ok: true; value: T } | { ok: false; reason: "not_found" | "forbidden" | "limit" | "name_taken" | "bad_column" };

export const playbooksRepo = {
  async list(workspaceId: string): Promise<Playbook[]> {
    const rows = await query<Row>(`SELECT id, name, steps, created_by, created_at FROM playbooks WHERE workspace_id = $1 ORDER BY lower(name)`, [workspaceId]);
    return rows.map(toPlaybook);
  },

  async create(workspaceId: string, userId: string, input: { name: string; steps: string[] }): Promise<PlaybookResult<string>> {
    return transaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`playbooks:${workspaceId}`]);
      const count = await client.query(`SELECT count(*)::int AS n FROM playbooks WHERE workspace_id = $1`, [workspaceId]);
      if (count.rows[0].n >= MAX_PLAYBOOKS) return { ok: false, reason: "limit" } as const;
      const taken = await client.query(`SELECT 1 FROM playbooks WHERE workspace_id = $1 AND lower(name) = lower($2)`, [workspaceId, input.name]);
      if (taken.rowCount) return { ok: false, reason: "name_taken" } as const;
      const id = `pb_${randomUUID()}`;
      await client.query(`INSERT INTO playbooks (id, workspace_id, name, steps, created_by) VALUES ($1,$2,$3,$4::jsonb,$5)`, [id, workspaceId, input.name, JSON.stringify(input.steps), userId]);
      return { ok: true, value: id } as const;
    });
  },

  /** Who may change one: the person who made it, or someone allowed to (`isAdmin`). */
  async update(workspaceId: string, id: string, userId: string, isAdmin: boolean, input: { name?: string; steps?: string[] }): Promise<PlaybookResult> {
    const row = await queryOne<{ created_by: string | null }>(`SELECT created_by FROM playbooks WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
    if (!row) return { ok: false, reason: "not_found" };
    if (row.created_by !== userId && !isAdmin) return { ok: false, reason: "forbidden" };
    if (input.name !== undefined) {
      const taken = await queryOne(`SELECT 1 FROM playbooks WHERE workspace_id = $1 AND lower(name) = lower($2) AND id <> $3`, [workspaceId, input.name, id]);
      if (taken) return { ok: false, reason: "name_taken" };
    }
    await query(`UPDATE playbooks SET name = COALESCE($3, name), steps = COALESCE($4::jsonb, steps) WHERE id = $1 AND workspace_id = $2`, [id, workspaceId, input.name ?? null, input.steps ? JSON.stringify(input.steps) : null]);
    return { ok: true, value: undefined };
  },

  async remove(workspaceId: string, id: string, userId: string, isAdmin: boolean): Promise<PlaybookResult> {
    const row = await queryOne<{ created_by: string | null }>(`SELECT created_by FROM playbooks WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
    if (!row) return { ok: false, reason: "not_found" };
    if (row.created_by !== userId && !isAdmin) return { ok: false, reason: "forbidden" };
    await query(`DELETE FROM playbooks WHERE id = $1`, [id]);
    return { ok: true, value: undefined };
  },

  /**
   * Runs a playbook on a channel's board: one card per step, in order, at the end of `columnId`
   * (the first column if none is given). All of it or none: a board without room for every step gets none.
   */
  async run(workspaceId: string, playbookId: string, channelId: string, userId: string, columnId?: string): Promise<PlaybookResult<{ created: number; name: string; steps: string[] }>> {
    return transaction(async (client) => {
      const pb = await client.query<Row>(`SELECT id, name, steps, created_by, created_at FROM playbooks WHERE id = $1 AND workspace_id = $2`, [playbookId, workspaceId]);
      if (!pb.rowCount) return { ok: false, reason: "not_found" } as const;
      const playbook = toPlaybook(pb.rows[0]);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`board:${channelId}`]);
      const column = columnId
        ? await client.query<{ id: string }>(`SELECT id FROM board_columns WHERE id = $2 AND channel_id = $1`, [channelId, columnId])
        : await client.query<{ id: string }>(`SELECT id FROM board_columns WHERE channel_id = $1 ORDER BY position, id LIMIT 1`, [channelId]);
      if (!column.rowCount) return { ok: false, reason: "bad_column" } as const;
      const target = column.rows[0].id;
      const total = await client.query(`SELECT count(*)::int AS n FROM board_cards WHERE channel_id = $1`, [channelId]);
      if (total.rows[0].n + playbook.steps.length > MAX_CARDS) return { ok: false, reason: "limit" } as const;
      const last = await client.query(`SELECT COALESCE(max(position), -1) AS p FROM board_cards WHERE column_id = $1`, [target]);
      let position = Number(last.rows[0].p) + 1;
      for (const step of playbook.steps) {
        await client.query(
          `INSERT INTO board_cards (id, column_id, channel_id, title, description, position, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [`bk_${randomUUID()}`, target, channelId, step, `From the playbook “${playbook.name}”`, position, userId],
        );
        position += 1;
      }
      return { ok: true, value: { created: playbook.steps.length, name: playbook.name, steps: playbook.steps } } as const;
    });
  },
};
