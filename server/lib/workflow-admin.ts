import { query, queryOne } from "../db/client";
import { channelsRepo } from "../repo/channels";
import type { Action, Condition, Trigger } from "./workflows";

/**
 * What is wrong with a workflow, in words for an administrator, or null. Every channel it names must be a
 * channel (not a direct message) of this workspace that the person saving it is in, because its actions
 * are done as that person; every column must be on that channel's board.
 */
export async function workflowProblem(workspaceId: string, userId: string, trigger: Trigger, actions: Action[], conditions: Condition[] = []): Promise<string | null> {
  const checked = new Map<string, string | null>();
  const channelProblem = async (channelId: string, label: string): Promise<string | null> => {
    if (!checked.has(channelId)) {
      const row = await queryOne<{ kind: string }>(`SELECT kind FROM channels WHERE id = $1 AND workspace_id = $2`, [channelId, workspaceId]);
      checked.set(
        channelId,
        !row || (row.kind !== "public" && row.kind !== "private") ? "that channel does not exist" : (await channelsRepo.isMember(channelId, userId)) ? null : "you are not in that channel",
      );
    }
    const problem = checked.get(channelId);
    return problem ? `${label}: ${problem}.` : null;
  };
  const columnProblem = async (channelId: string, columnId: string, label: string): Promise<string | null> =>
    (await queryOne(`SELECT 1 FROM board_columns WHERE id = $1 AND channel_id = $2`, [columnId, channelId])) ? null : `${label}: that column is not on the channel's board.`;

  const first = (await channelProblem(trigger.channelId, "When")) ?? (trigger.type === "card_moved" ? await columnProblem(trigger.channelId, trigger.columnId, "When") : null);
  if (first) return first;
  // A custom emoji named in a reaction trigger has to exist here; it is matched as typed, so a typo would silently never run.
  if (trigger.type === "reaction_added" && trigger.emoji) {
    const custom = /^:([a-z0-9_]{2,32}):$/.exec(trigger.emoji)?.[1];
    if (trigger.emoji.includes(":") ? !custom || !(await queryOne(`SELECT 1 FROM custom_emoji WHERE workspace_id = $1 AND name = $2`, [workspaceId, custom])) : trigger.emoji.length > 16) {
      return "When: that emoji does not exist.";
    }
  }
  for (const [index, condition] of conditions.entries()) {
    const label = `Condition ${index + 1}`;
    if (trigger.type === "member_joined" && (condition.type === "text_contains" || condition.type === "text_excludes")) return `${label}: someone joining has no text to look at; choose a person instead.`;
    if ((condition.type === "person_is" || condition.type === "person_is_not") && !(await queryOne(`SELECT 1 FROM users WHERE id = $1 AND workspace_id = $2`, [condition.userId, workspaceId]))) {
      return `${label}: that person is not in this workspace.`;
    }
  }
  for (const [index, action] of actions.entries()) {
    const label = `Step ${index + 1}`;
    const problem = (await channelProblem(action.channelId, label)) ?? (action.type === "create_card" ? await columnProblem(action.channelId, action.columnId, label) : null);
    if (problem) return problem;
  }
  return null;
}

export async function recentRuns(workflowId: string) {
  return query<{ id: string; status: string; detail: string; ranAt: Date }>(
    `SELECT id, status, detail, ran_at AS "ranAt" FROM workflow_runs WHERE workflow_id = $1 ORDER BY ran_at DESC, id LIMIT 20`,
    [workflowId],
  );
}
