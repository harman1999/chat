import { query, transaction } from "../db/client";
import { runScheduledWorkflow } from "../lib/workflow-engine";
import { nextRun, type Action, type Branch, type Condition, type Trigger } from "../lib/workflows";
import { randomUUID } from "node:crypto";

/**
 * Runs the workflows whose trigger is a schedule. Each has `next_run_at`: NULL means "work it out" (saving, switching on or
 * changing a workflow sets it so; nothing runs then, so switching one on at 09:05 does not run the 09:00 one). When it is due
 * it is taken exactly once (`SKIP LOCKED`, so two gateways never run the same one), moved on to its next time in the same
 * transaction, and only then run. A run that is more than an hour late (the gateway was down) is not made up: it is recorded
 * as skipped, and the schedule carries on from now.
 */
const INTERVAL_MS = Math.max(1, Number(process.env.WORKFLOW_SCHEDULE_SECONDS) || 30) * 1000;
const BATCH = 20;
const LATE_MINUTES = 60;

type Due = { id: string; workspace_id: string; name: string; trigger: Trigger; conditions: Condition[]; actions: Action[]; else_actions: Action[]; branches: Branch[]; created_by: string | null; signing_secret_enc: string | null; due: Date };

export async function runDueSchedules(now = new Date()): Promise<number> {
  const fresh = await query<{ id: string; trigger: Trigger }>(
    `SELECT id, trigger FROM workflows WHERE enabled AND trigger->>'type' = 'schedule' AND next_run_at IS NULL LIMIT 200`,
  );
  for (const row of fresh) {
    if (row.trigger.type !== "schedule") continue;
    await query(`UPDATE workflows SET next_run_at = $2 WHERE id = $1 AND next_run_at IS NULL`, [row.id, nextRun(row.trigger, now)]);
  }

  const due = await transaction(async (client) => {
    const found = await client.query<Due>(
      `SELECT id, workspace_id, name, trigger, conditions, actions, else_actions, branches, created_by, signing_secret_enc, next_run_at AS due
         FROM workflows WHERE enabled AND trigger->>'type' = 'schedule' AND next_run_at <= $1
        ORDER BY next_run_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [now, BATCH],
    );
    for (const row of found.rows) {
      if (row.trigger.type !== "schedule") continue;
      await client.query(`UPDATE workflows SET next_run_at = $2 WHERE id = $1`, [row.id, nextRun(row.trigger, now)]);
    }
    return found.rows;
  });

  let ran = 0;
  for (const row of due) {
    if (now.getTime() - new Date(row.due).getTime() > LATE_MINUTES * 60_000) {
      await query(`INSERT INTO workflow_runs (id, workflow_id, status, detail) VALUES ($1,$2,'skipped',$3)`, [`wr_${randomUUID()}`, row.id, "It was more than an hour past its time (the gateway was not running); that run was skipped."]);
      continue;
    }
    await runScheduledWorkflow(row);
    ran++;
  }
  return ran;
}

export function startWorkflowScheduleJob(): () => void {
  if (process.env.WORKFLOW_SCHEDULE === "off") return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runDueSchedules()
      .catch((error) => console.error("[workflow-schedule] pass failed:", String(error)))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
