import { query } from "../db/client";
import { runWorkflows } from "../lib/workflow-engine";

/**
 * Runs the "someone joins a channel" workflows. A trigger on `channel_members` notes each join while an enabled
 * workflow waits on that channel (migration 0047), so every way of becoming a member is covered, and this job drains
 * those notes in the gateway: the web request that added the person never waits for, or fails because of, a workflow.
 *
 * Each note is taken exactly once (`SKIP LOCKED`, so two gateways never share one) and is not retried: a workflow that
 * fails records why in its own history. A note older than an hour (the gateway was down) is dropped rather than
 * welcoming someone long after they arrived.
 */
const INTERVAL_MS = Math.max(1, Number(process.env.WORKFLOW_JOINS_SECONDS) || 5) * 1000;
const BATCH = 50;
const STALE_MINUTES = 60;

export async function runDueJoins(): Promise<number> {
  const taken = await query<{ channel_id: string; user_id: string; fresh: boolean }>(
    `DELETE FROM workflow_joins WHERE id IN (SELECT id FROM workflow_joins ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING channel_id, user_id, (joined_at > now() - make_interval(mins => $2::int)) AS fresh`,
    [BATCH, STALE_MINUTES],
  );
  let ran = 0;
  for (const join of taken.filter((row) => row.fresh)) {
    // The person must still be a member, and active: a join that was undone straight away welcomes nobody.
    const who = await query<{ display_name: string; workspace_id: string; channel_name: string }>(
      `SELECT u.display_name, u.workspace_id, c.name AS channel_name
         FROM users u JOIN channel_members m ON m.user_id = u.id AND m.channel_id = $2 JOIN channels c ON c.id = m.channel_id
        WHERE u.id = $1 AND u.account_status = 'active'`,
      [join.user_id, join.channel_id],
    );
    if (who.length === 0) continue;
    await runWorkflows({ kind: "member_joined", workspaceId: who[0].workspace_id, channelId: join.channel_id, channelName: who[0].channel_name, userName: who[0].display_name, userId: join.user_id });
    ran++;
  }
  return ran;
}

export function startWorkflowJoinsJob(): () => void {
  if (process.env.WORKFLOW_JOINS === "off") return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runDueJoins()
      .catch((error) => console.error("[workflow-joins] pass failed:", String(error)))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
