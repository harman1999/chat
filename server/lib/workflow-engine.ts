import { randomUUID } from "node:crypto";
import { inBackground, query, queryOne } from "../db/client";
import { announceBoardChange } from "./board-notify";
import { postMessage } from "./post-message";
import { mayDo } from "./permission-checks";
import { chooseSteps, dayIn, loginRequest, matches, MAX_RUNS_PER_MINUTE, openHeaders, pickPath, render, type Action, type Login, type Reply, type Branch, type Condition, type Trigger, type WorkflowEvent } from "./workflows";
import { decryptSecret, hashSecret, signPayload } from "./secrets";
import { safeFetch } from "./outbound";
import { boardsRepo } from "../repo/boards";
import { channelsRepo } from "../repo/channels";
import { usersRepo } from "../repo/users";

interface Row { id: string; name: string; trigger: Trigger; conditions: Condition[]; actions: Action[]; else_actions: Action[]; branches?: Branch[]; created_by: string | null; signing_secret_enc?: string | null }
type ChannelEvent = Exclude<WorkflowEvent, { kind: "schedule" | "webhook" }>;
const COLUMNS = "id, name, trigger, conditions, actions, else_actions, branches, created_by, signing_secret_enc";

const KEEP_RUNS = 50;

async function record(workflowId: string, status: "ok" | "failed" | "skipped", detail: string) {
  await query(`INSERT INTO workflow_runs (id, workflow_id, status, detail) VALUES ($1,$2,$3,$4)`, [`wr_${randomUUID()}`, workflowId, status, detail.slice(0, 300)]);
  await query(`DELETE FROM workflow_runs WHERE workflow_id = $1 AND id NOT IN (SELECT id FROM workflow_runs WHERE workflow_id = $1 ORDER BY ran_at DESC, id LIMIT $2)`, [workflowId, KEEP_RUNS]);
}

/**
 * Logs in to the service a step names and gives back the header to send with the call (`Authorization: Bearer …`). Done on every call (a token is
 * not kept). Only through `safeFetch`, with its own short wait; the address, the credentials, the answer and the token are never put in an error.
 */
async function logIn(login: Login, where: string): Promise<Record<string, string>> {
  const { body, contentType, authorization } = loginRequest(login);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await safeFetch(login.url, {
      method: "POST",
      headers: { "content-type": contentType, accept: "application/json", "user-agent": "Helix-Workflows/1.0", ...(authorization ? { authorization } : {}) },
      body,
      signal: controller.signal,
      maxBytes: 64 * 1024,
    });
    if (response.status < 200 || response.status >= 300) throw new Error(`${where}: logging in failed (the service answered ${response.status}).`);
    let json: unknown;
    try {
      json = JSON.parse(await response.text());
    } catch {
      json = undefined;
    }
    const token = pickPath(json, login.tokenField);
    if ((typeof token !== "string" && typeof token !== "number") || String(token) === "") throw new Error(`${where}: logging in worked but its answer has no “${login.tokenField}”.`);
    const value = String(token);
    if (!/^[\x21-\x7e]{1,2000}$/.test(value)) throw new Error(`${where}: the token in the login's answer cannot be sent in a header.`);
    return { [login.header]: `${login.prefix}${value}` };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(where)) throw error;
    const reason = error instanceof Error && error.name === "AbortError" ? "it did not answer in time" : error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, "the address") : "it failed";
    throw new Error(`${where}: could not log in (${reason}).`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends the step's text, as JSON, to an address outside. Only ever through `safeFetch` (public addresses only, checked at the moment
 * of connecting; no redirects; a short wait; a small answer), and the address itself is never put in a message or an error.
 */
async function callUrl(workflow: Row, action: Extract<Action, { type: "call_url" }>, event: WorkflowEvent, where: string, earlier?: Reply): Promise<Reply> {
  const text = render(action.text, event, earlier).trim();
  if (!text) throw new Error(`${where}: the message came out empty.`);
  const loggedIn = action.login ? await logIn(action.login, where) : {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  const body = JSON.stringify({ text, content: text, workflow: workflow.name });
  // Signed like an outgoing webhook, over the exact bytes sent: the timestamp is inside what is signed, so a captured call cannot be replayed later.
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = workflow.signing_secret_enc ? signPayload(decryptSecret(workflow.signing_secret_enc), timestamp, body) : null;
  try {
    const response = await safeFetch(action.url, {
      method: "POST",
      headers: {
        // The login headers come first so nothing they say can replace the ones below (their names are not allowed anyway).
        ...openHeaders(action),
        ...loggedIn,
        "content-type": "application/json",
        "user-agent": "Helix-Workflows/1.0",
        "x-helix-workflow": workflow.id,
        ...(signature ? { "x-helix-timestamp": timestamp, "x-helix-signature": `v0=${signature}` } : {}),
      },
      body,
      signal: controller.signal,
      maxBytes: 64 * 1024,
    });
    if (response.status < 200 || response.status >= 300) throw new Error(`${where}: the service answered ${response.status}.`);
    // What it answered, for the steps after this one ({{reply}}); read only as text, and as JSON when it parses.
    const answer = await response.text();
    let json: unknown;
    try {
      json = answer.trim() ? JSON.parse(answer) : undefined;
    } catch {
      json = undefined;
    }
    return { text: answer, json };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(where)) throw error;
    const reason = error instanceof Error && error.name === "AbortError" ? "it did not answer in time" : error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, "the address") : "it failed";
    throw new Error(`${where}: could not reach the service (${reason}).`);
  } finally {
    clearTimeout(timer);
  }
}

/** Does what the workflow's actions say, as the person who made it. Throws with a reason on the first one that cannot be done. */
async function perform(workflow: Row, event: WorkflowEvent, steps: Action[]): Promise<void> {
  const creatorId = workflow.created_by;
  if (!creatorId || (await usersRepo.accountStatus(creatorId)) !== "active") throw new Error("The person who made this workflow is no longer active.");
  const creator = await usersRepo.get(creatorId, event.workspaceId);
  if (!creator) throw new Error("The person who made this workflow is no longer in the workspace.");
  // Workflows are made by people who may change the workspace's settings; one who has since lost that (demoted) no longer has
  // work running in their name, relaying channels and posting as them, until they hold it again.
  if (!(await mayDo(creator, "p_admin_settings"))) throw new Error(`${creator.displayName} no longer has the permission to change settings, which a workflow needs from the person it runs as.`);

  // The channel the workflow listens to: its maker must still be in it, or what is said there would keep being relayed
  // for someone who can no longer read it (it was checked only when the workflow was made).
  // (A schedule or a webhook listens to no channel.)
  if (event.channelId && !(await channelsRepo.isMember(event.channelId, creatorId))) throw new Error(`${creator.displayName} is not in that channel: the one this workflow listens to.`);

  let reply: Reply | undefined; // what the latest outside step answered, for the steps after it
  for (const [index, action] of steps.entries()) {
    const where = `Step ${index + 1}`;
    if (action.type === "call_url") {
      reply = await callUrl(workflow, action, event, where, reply);
      continue;
    }
    if (!(await channelsRepo.isMember(action.channelId, creatorId))) throw new Error(`${where}: ${creator.displayName} is not in that channel.`);
    if (action.type === "post_message") {
      const text = render(action.text, event, reply).trim();
      if (!text) throw new Error(`${where}: the message came out empty.`);
      const posted = await postMessage({ user: creator, workspaceId: event.workspaceId, channelId: action.channelId, text, viaWorkflow: true });
      if (!posted.ok) throw new Error(`${where}: ${posted.message}`);
    } else {
      if (await channelsRepo.isArchived(action.channelId)) throw new Error(`${where}: that channel is archived.`);
      const title = render(action.title, event, reply).trim().slice(0, 200);
      if (!title) throw new Error(`${where}: the card title came out empty.`);
      await boardsRepo.get(action.channelId);
      const added = await boardsRepo.addCard(action.channelId, action.columnId, creatorId, { title, description: `Added by the workflow “${workflow.name}”` });
      if (!added.ok) throw new Error(`${where}: could not add the card (${added.reason}).`);
      await announceBoardChange(action.channelId);
    }
  }
}

/**
 * Does one run of a workflow for `event`: its steps if every "only if" holds, its "otherwise" steps if not (nothing, when it
 * has none). One workflow runs at most MAX_RUNS_PER_MINUTE times a minute; the rest are skipped, with one note saying so.
 */
async function runOne(workflow: Row, event: WorkflowEvent): Promise<void> {
  const chosen = chooseSteps(workflow, event);
  if (!chosen) return;
  const { steps, did, label } = chosen;
  const recent = await queryOne<{ n: number; skipped: number }>(
    `SELECT count(*) FILTER (WHERE status <> 'skipped')::int AS n, count(*) FILTER (WHERE status = 'skipped')::int AS skipped
       FROM workflow_runs WHERE workflow_id = $1 AND ran_at > now() - interval '1 minute'`,
    [workflow.id],
  );
  if ((recent?.n ?? 0) >= MAX_RUNS_PER_MINUTE) {
    if (!recent?.skipped) await record(workflow.id, "skipped", `More than ${MAX_RUNS_PER_MINUTE} runs in a minute; the rest were skipped.`);
    return;
  }
  try {
    await perform(workflow, event, steps);
    await record(workflow.id, "ok", did ? `Did ${did}.` : "");
  } catch (error) {
    await record(workflow.id, "failed", `${label ? `${label}: ` : ""}${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Runs every enabled workflow in the workspace that waits for `event`. Never throws and is not awaited by
 * the request: what a workflow does is not the concern of the person whose message or card started it.
 * What a workflow posts or adds does not start workflows (no loops).
 */
export async function runWorkflows(event: ChannelEvent): Promise<void> {
  try {
    const type = { message: "message_keyword", card_moved: "card_moved", member_joined: "member_joined", reaction: "reaction_added" }[event.kind];
    const rows = await query<Row>(
      `SELECT ${COLUMNS} FROM workflows
        WHERE workspace_id = $1 AND enabled AND trigger->>'type' = $2 AND trigger->>'channelId' = $3`,
      [event.workspaceId, type, event.channelId],
    );
    for (const workflow of rows.filter((row) => matches(row.trigger, event))) {
      try {
        await runOne(workflow, event);
      } catch (error) {
        console.error("[workflows] could not run", workflow.id, String(error));
      }
    }
  } catch (error) {
    console.error("[workflows] pass failed:", String(error));
  }
}

/** A schedule's time has come (the gateway's job calls this once per due workflow). */
export async function runScheduledWorkflow(workflow: Row & { workspace_id: string }): Promise<void> {
  try {
    if (workflow.trigger.type !== "schedule") return;
    await runOne(workflow, { kind: "schedule", workspaceId: workflow.workspace_id, channelId: "", channelName: "", userName: "", userId: "", date: dayIn(new Date(), workflow.trigger.timeZone) });
  } catch (error) {
    console.error("[workflows] schedule failed:", workflow.id, String(error));
  }
}

/**
 * Something called a workflow's secret address. Answers whether there was an enabled workflow behind it (the caller is
 * told nothing else); the run itself is not waited for.
 */
export async function runWebhookWorkflow(secret: string, text: string): Promise<boolean> {
  const workflow = await queryOne<Row & { workspace_id: string }>(
    `SELECT ${COLUMNS}, workspace_id FROM workflows WHERE webhook_hash = $1 AND enabled AND trigger->>'type' = 'webhook'`,
    [hashSecret(secret)],
  );
  if (!workflow) return false;
  void runOne(workflow, { kind: "webhook", workspaceId: workflow.workspace_id, channelId: "", channelName: "", userName: "", userId: "", text, date: dayIn(new Date(), "UTC") }).catch((error) =>
    console.error("[workflows] webhook failed:", workflow.id, String(error)),
  );
  return true;
}

/** For a card moved to a column: finds the names the templates may use, then runs the workflows. */
export function runCardMovedWorkflows(input: Parameters<typeof cardMovedWorkflows>[0]): Promise<void> {
  return inBackground(() => cardMovedWorkflows(input));
}
async function cardMovedWorkflows(input: { workspaceId: string; channelId: string; columnId: string; cardTitle: string; userName: string; userId: string }): Promise<void> {
  const column = await queryOne<{ name: string }>(`SELECT name FROM board_columns WHERE id = $1 AND channel_id = $2`, [input.columnId, input.channelId]);
  const channel = await queryOne<{ name: string }>(`SELECT name FROM channels WHERE id = $1`, [input.channelId]);
  if (!column) return;
  await runWorkflows({ kind: "card_moved", workspaceId: input.workspaceId, channelId: input.channelId, channelName: channel?.name ?? "", columnId: input.columnId, columnName: column.name, cardTitle: input.cardTitle, userName: input.userName, userId: input.userId });
}

/** For a reaction: the words of the message reacted to are what the text condition and {{text}} see. */
export function runReactionWorkflows(input: Parameters<typeof reactionWorkflows>[0]): Promise<void> {
  return inBackground(() => reactionWorkflows(input));
}
async function reactionWorkflows(input: { workspaceId: string; channelId: string; messageId: string; emoji: string; userName: string; userId: string }): Promise<void> {
  const message = await queryOne<{ body: string }>(`SELECT body FROM messages WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL`, [input.messageId, input.channelId]);
  const channel = await queryOne<{ name: string }>(`SELECT name FROM channels WHERE id = $1`, [input.channelId]);
  if (!message) return;
  await runWorkflows({ kind: "reaction", workspaceId: input.workspaceId, channelId: input.channelId, channelName: channel?.name ?? "", emoji: input.emoji, text: message.body, userName: input.userName, userId: input.userId });
}
