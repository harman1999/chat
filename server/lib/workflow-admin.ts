import { query, queryOne } from "../db/client";
import { channelsRepo } from "../repo/channels";
import { assertSafeUrl, OutboundError } from "./outbound";
import { hasChannel, hasStepChannel, headerNameProblem, HIDDEN_VALUE, isHiddenUrl, loginFieldNameProblem, TOKEN_PATH, usesReply, MAX_ACTIONS, MAX_BRANCHES, MAX_CONDITIONS, MINUTE_INTERVALS, validTime, validTimeZone, type Action, type Branch, type Condition, type Trigger } from "./workflows";

/**
 * What is wrong with a workflow, in words for an administrator, or null. Every channel it names must be a
 * channel (not a direct message) of this workspace that the person saving it is in, because its actions
 * are done as that person; every column must be on that channel's board.
 */
export async function workflowProblem(workspaceId: string, userId: string, trigger: Trigger, actions: Action[], conditions: Condition[] = [], elseActions: Action[] = [], branches: Branch[] = []): Promise<string | null> {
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

  if (hasChannel(trigger)) {
    const first = (await channelProblem(trigger.channelId, "When")) ?? (trigger.type === "card_moved" ? await columnProblem(trigger.channelId, trigger.columnId, "When") : null);
    if (first) return first;
  } else if (trigger.type === "schedule") {
    if (!validTime(trigger.time)) return "When: the time must be like 09:30.";
    if (!validTimeZone(trigger.timeZone)) return "When: that time zone is not known.";
    if (trigger.every === "minutes" ? !(MINUTE_INTERVALS as readonly number[]).includes(trigger.interval ?? 0) : trigger.interval !== undefined) {
      return trigger.every === "minutes" ? `When: choose every ${MINUTE_INTERVALS.join(", ")} minutes (not more often: that would flood a channel).` : "When: an interval only goes with “every N minutes”.";
    }
    if (trigger.every === "week" && (trigger.weekday === undefined || trigger.weekday < 0 || trigger.weekday > 6)) return "When: choose a day of the week.";
    if (trigger.every !== "week" && trigger.weekday !== undefined) return "When: a day of the week only goes with a weekly schedule.";
    // Nothing happens that a condition could look at, so there is nothing to choose between.
    if (conditions.length > 0 || branches.length > 0) return "A schedule has nothing to check: leave out “only if” and “otherwise if”.";
  }
  if (elseActions.length > MAX_ACTIONS) return `Otherwise: at most ${MAX_ACTIONS} steps.`;
  if (elseActions.length > 0 && conditions.length === 0) return "Otherwise: it only makes sense with an “only if” to fail.";
  if (branches.length > MAX_BRANCHES) return `At most ${MAX_BRANCHES} “otherwise if” branches.`;
  if (branches.length > 0 && conditions.length === 0) return "Otherwise if: it only makes sense with an “only if” to fail.";
  // A custom emoji named in a reaction trigger has to exist here; it is matched as typed, so a typo would silently never run.
  if (trigger.type === "reaction_added" && trigger.emoji) {
    const custom = /^:([a-z0-9_]{2,32}):$/.exec(trigger.emoji)?.[1];
    if (trigger.emoji.includes(":") ? !custom || !(await queryOne(`SELECT 1 FROM custom_emoji WHERE workspace_id = $1 AND name = $2`, [workspaceId, custom])) : trigger.emoji.length > 16) {
      return "When: that emoji does not exist.";
    }
  }
  // Every condition list — the main one and each branch's — is held to the same rules.
  const conditionLists: [Condition[], string][] = [[conditions, "Condition"], ...branches.map((branch, i): [Condition[], string] => [branch.conditions, `Otherwise if ${i + 1}, condition`])];
  for (const [list, name] of conditionLists) {
    if (list.length > MAX_CONDITIONS) return `${name}: at most ${MAX_CONDITIONS}.`;
  }
  for (const [i, branch] of branches.entries()) {
    if (branch.conditions.length === 0) return `Otherwise if ${i + 1}: it needs at least one condition (the final “otherwise” is for everything else).`;
    if (branch.actions.length === 0) return `Otherwise if ${i + 1}: it needs at least one step.`;
    if (branch.actions.length > MAX_ACTIONS) return `Otherwise if ${i + 1}: at most ${MAX_ACTIONS} steps.`;
  }
  for (const [conditionList, name] of conditionLists) for (const [index, condition] of conditionList.entries()) {
    const label = `${name} ${index + 1}`;
    if (trigger.type === "webhook" && (condition.type === "person_is" || condition.type === "person_is_not")) return `${label}: a webhook call is not from a person here; check its text instead.`;
    if (trigger.type === "member_joined" && (condition.type === "text_contains" || condition.type === "text_excludes")) return `${label}: someone joining has no text to look at; choose a person instead.`;
    if ((condition.type === "person_is" || condition.type === "person_is_not") && !(await queryOne(`SELECT 1 FROM users WHERE id = $1 AND workspace_id = $2`, [condition.userId, workspaceId]))) {
      return `${label}: that person is not in this workspace.`;
    }
  }
  const stepLists: [Action[], string][] = [[actions, "Step"], [elseActions, "Otherwise, step"], ...branches.map((branch, i): [Action[], string] => [branch.actions, `Otherwise if ${i + 1}, step`])];
  for (const [list, prefix] of stepLists) {
    let answered = false; // an earlier step in this list sent outside, so there is an answer to use
    for (const [index, action] of list.entries()) {
      const label = `${prefix} ${index + 1}`;
      if (usesReply(action.type === "create_card" ? action.title : action.text) && !answered) return `${label}: {{reply}} only works after an earlier step that sends to a web address outside (it is the answer of the latest one).`;
      if (action.type === "call_url") answered = true;
      if (!hasStepChannel(action)) {
        // An address outside. One still hidden here means it was not carried over: it has to be typed again.
        if (isHiddenUrl(action.url)) return `${label}: type the web address again (it is not shown once saved).`;
        const seen = new Set<string>();
        for (const header of action.headers ?? []) {
          const why = headerNameProblem(header.name);
          if (why) return `${label}: ${why}.`;
          if (seen.has(header.name.toLowerCase())) return `${label}: the header “${header.name}” is there twice.`;
          seen.add(header.name.toLowerCase());
          // Still hidden here: it was not carried over (a new address, a new place, or another name), so it has to be typed again.
          if (header.value === HIDDEN_VALUE) return `${label}: type the value of “${header.name}” again (it is not shown once saved, and it is not kept if the address changes host).`;
        }
        if (action.login) {
          const login = action.login;
          if (isHiddenUrl(login.url)) return `${label}: type the login address again (it is not shown once saved).`;
          try {
            await assertSafeUrl(login.url);
          } catch (error) {
            return `${label}: the login address: ${error instanceof OutboundError ? error.message : "that web address cannot be used"}.`;
          }
          const names = new Set<string>();
          for (const field of login.fields) {
            const why = loginFieldNameProblem(field.name);
            if (why) return `${label}: ${why}.`;
            if (names.has(field.name)) return `${label}: the login field “${field.name}” is there twice.`;
            names.add(field.name);
            if (field.value === HIDDEN_VALUE) return `${label}: type the value of the login field “${field.name}” again (it is not shown once saved, and it is not kept if the login address changes host).`;
          }
          if (login.format === "basic") {
            // The two fields are the user name and the password, called exactly that; a colon in a user name cannot be sent (RFC 7617).
            if (login.fields.length !== 2 || !names.has("username") || !names.has("password")) return `${label}: a Basic login has two fields, called username and password.`;
            if (login.fields.find((field) => field.name === "username")!.value.includes(":")) return `${label}: a Basic login's username cannot contain a colon.`;
          }
          if (!TOKEN_PATH.test(login.tokenField)) return `${label}: say where the token is in the login's answer, like access_token or data.token.`;
          const headerProblem = headerNameProblem(login.header);
          if (headerProblem) return `${label}: the header the token is sent in: ${headerProblem}.`;
          if ((action.headers ?? []).some((header) => header.name.toLowerCase() === login.header.toLowerCase())) return `${label}: “${login.header}” is already one of this step's headers; the login sends it.`;
        }
        try {
          const url = await assertSafeUrl(action.url);
          if (url.search.length > 0 && /\{\{/.test(url.search)) return `${label}: the web address cannot contain {{…}}.`;
        } catch (error) {
          return `${label}: ${error instanceof OutboundError ? error.message : "that web address cannot be used"}.`;
        }
        continue;
      }
      const problem = (await channelProblem(action.channelId, label)) ?? (action.type === "create_card" ? await columnProblem(action.channelId, action.columnId, label) : null);
      if (problem) return problem;
    }
  }
  return null;
}

/** For the audit log: which outside services a workflow sends to (the host only, never the whole address). */
export function callsOf(actions: Action[]): string {
  const hosts = actions.flatMap((action) => {
    if (action.type !== "call_url") return [];
    const host = (url: string) => {
      try {
        return new URL(url).host;
      } catch {
        return null;
      }
    };
    return [host(action.url), ...(action.login ? [host(action.login.url)] : [])].filter((one): one is string => one !== null);
  });
  return hosts.length ? ` (sends to ${[...new Set(hosts)].join(", ")})` : "";
}

export async function recentRuns(workflowId: string) {
  return query<{ id: string; status: string; detail: string; ranAt: Date }>(
    `SELECT id, status, detail, ran_at AS "ranAt" FROM workflow_runs WHERE workflow_id = $1 ORDER BY ran_at DESC, id LIMIT 20`,
    [workflowId],
  );
}
