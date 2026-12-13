/** The parts of workflows that need no database: what a trigger matches, and how a template is filled in. */
import { decryptSecret, encryptSecret } from "./secrets";

export type Trigger =
  | { type: "message_keyword"; channelId: string; keyword: string }
  | { type: "card_moved"; channelId: string; columnId: string }
  /** Someone becomes a member of the channel (however they were added). */
  | { type: "member_joined"; channelId: string }
  /** Someone reacts to a message in the channel; `emoji` (an emoji, or `:custom_name:`) limits it to that one. */
  | { type: "reaction_added"; channelId: string; emoji?: string }
  /** At a set time: every 5, 10, 15 or 30 minutes (`interval`, on the clock: :00, :05, …), every hour (at `time`'s minutes), every day, Monday to Friday, or one `weekday` (0 = Sunday), in `timeZone`. */
  | { type: "schedule"; every: ScheduleEvery; time: string; weekday?: number; timeZone: string; interval?: number }
  /** When something outside calls the workflow's own secret address; the call may carry some `text`. */
  | { type: "webhook" };

export type ScheduleEvery = "minutes" | "hour" | "day" | "weekday" | "week";
/** For "every N minutes": the choices. Not every minute: a post that often is a flood. */
export const MINUTE_INTERVALS = [5, 10, 15, 30] as const;
/** Triggers with no channel of their own: they do not wait for anything that happens in one. */
export const hasChannel = (trigger: Trigger): trigger is Extract<Trigger, { channelId: string }> => trigger.type !== "schedule" && trigger.type !== "webhook";

/** "Only if": every condition has to hold for the workflow to run. */
export type Condition =
  /** The text — the message, the message reacted to, or the card's title — contains this (any case). */
  | { type: "text_contains"; value: string }
  | { type: "text_excludes"; value: string }
  /** Who did it — wrote the message, reacted, moved the card, joined. */
  | { type: "person_is"; userId: string }
  | { type: "person_is_not"; userId: string };

export type Action =
  | { type: "post_message"; channelId: string; text: string }
  | { type: "create_card"; channelId: string; columnId: string; title: string }
  /** Sends `text` (filled in) as JSON to a web address outside: `{"text": …, "content": …}`, which Slack, Discord and Teams accept. */
  | { type: "call_url"; url: string; text: string; headers?: Header[]; login?: Login };

/**
 * A header sent with an outside call, for a service that wants a login (`Authorization: Bearer …`, `X-Api-Key: …`). The value is a
 * secret: as typed it is plain text, kept sealed (encrypted) in the database, and never given back (the list shows HIDDEN_VALUE).
 */
export interface Header { name: string; value: string }

/**
 * "Log in first": before the call, send these `fields` (as JSON or as a form) to the service's login address, take the token out of
 * its JSON answer (`tokenField`, a dotted path such as `access_token`), and send it with the call as `header: prefix + token`
 * (`Authorization: Bearer …`). The field values are secrets like header values: sealed in the database, never given back, kept only
 * while the login address stays on the same host. The login's own answer is never shown, kept or put in a message.
 */
export interface Login { url: string; format: "json" | "form" | "basic"; fields: Header[]; tokenField: string; header: string; prefix: string }
export const MAX_LOGIN_FIELDS = 5;
export const loginFieldNameProblem = (name: string): string | null => (/^[A-Za-z0-9_.-]{1,40}$/.test(name) ? null : "a login field name is letters, digits, dots, dashes and underscores only");
export const TOKEN_PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
export const MAX_HEADERS = 3;
export const HIDDEN_VALUE = "(hidden)";
const RESERVED_HEADERS = new Set(["host", "content-type", "content-length", "content-encoding", "transfer-encoding", "connection", "keep-alive", "upgrade", "te", "trailer", "expect", "user-agent", "accept-encoding", "cookie", "set-cookie", "forwarded", "via", "origin", "referer"]);
/** Why a header name cannot be used (words for the form), or null. Ours (`X-Helix-…`) and the ones that shape the request are not allowed. */
export function headerNameProblem(name: string): string | null {
  if (!/^[A-Za-z0-9-]{1,40}$/.test(name)) return "a header name is letters, digits and dashes only";
  const lower = name.toLowerCase();
  if (RESERVED_HEADERS.has(lower) || lower.startsWith("x-helix-") || lower.startsWith("proxy-") || lower.startsWith("sec-") || lower.startsWith("x-forwarded-")) return `the header “${name}” is set by the system and cannot be chosen`;
  return null;
}

/** The steps that reach a channel of this workspace (a web call does not). */
export const hasStepChannel = (action: Action): action is Exclude<Action, { type: "call_url" }> => action.type !== "call_url";

/** What the list shows in place of a step's address: the address is the credential for most services, so it is not given back. */
const HIDDEN = "/(hidden)";
export function hideUrl(url: string): string {
  try {
    return `${new URL(url).origin}${HIDDEN}`;
  } catch {
    return `https://invalid${HIDDEN}`;
  }
}
export const isHiddenUrl = (url: string) => url.endsWith(HIDDEN);

/**
 * Puts back the real address of a step the form sent back still hidden (a change that did not touch its address): the same
 * place in the list, still a web call, and the hidden form matches. Anything else hidden is left as it is, and refused later.
 */
export function restoreUrls(existing: Action[], incoming: Action[]): Action[] {
  return incoming.map((action, index) => {
    const before = existing[index];
    if (action.type !== "call_url") return action;
    const same = before?.type === "call_url" && isHiddenUrl(action.url) && hideUrl(before.url) === action.url;
    const url = same ? before.url : action.url;
    const old = before?.type === "call_url" ? before : undefined;
    return { ...action, url, ...(action.headers ? { headers: restoreHeaders(old, action.headers, url) } : {}), ...(action.login ? { login: restoreLogin(old, action.login) } : {}) };
  });
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return null; } };
/**
 * A header value that came back hidden gets its secret back (opened from the sealed one): the same place, the same name, and the
 * address still goes to the same host. A secret is never carried to a new host: whoever points the step elsewhere has to type it again.
 */
function restoreHeaders(before: Extract<Action, { type: "call_url" }> | undefined, incoming: Header[], url: string): Header[] {
  return incoming.map((header, index) => {
    const old = before?.headers?.[index];
    if (header.value !== HIDDEN_VALUE || !old || old.name.toLowerCase() !== header.name.toLowerCase() || !before || hostOf(before.url) !== hostOf(url)) return header;
    try {
      return { name: header.name, value: decryptSecret(old.value) };
    } catch {
      return header;
    }
  });
}

/** The login part of a step as it came back from the form: a hidden address gets its real one, and a hidden field its secret (same place, same name, same host). */
function restoreLogin(before: Extract<Action, { type: "call_url" }> | undefined, incoming: Login): Login {
  const old = before?.login;
  const url = old && isHiddenUrl(incoming.url) && hideUrl(old.url) === incoming.url ? old.url : incoming.url;
  const fields = incoming.fields.map((field, index) => {
    const was = old?.fields[index];
    if (field.value !== HIDDEN_VALUE || !old || !was || was.name !== field.name || hostOf(old.url) !== hostOf(url)) return field;
    try {
      return { name: field.name, value: decryptSecret(was.value) };
    } catch {
      return field;
    }
  });
  return { ...incoming, url, fields };
}

/** Seals every header value and login field value (before saving); the other steps are left as they are. */
const sealList = (list: Header[]): Header[] => list.map((entry) => ({ name: entry.name, value: encryptSecret(entry.value) }));
export const sealSecrets = (actions: Action[]): Action[] =>
  actions.map((action) =>
    action.type === "call_url" && (action.headers?.length || action.login)
      ? { ...action, ...(action.headers?.length ? { headers: sealList(action.headers) } : {}), ...(action.login ? { login: { ...action.login, fields: sealList(action.login.fields) } } : {}) }
      : action,
  );
/** A step's headers, opened, to send. */
export const openHeaders = (action: Extract<Action, { type: "call_url" }>): Record<string, string> => Object.fromEntries((action.headers ?? []).map((header) => [header.name, decryptSecret(header.value)]));

/** Whether any step sends to an outside address (which is then signed). */
export const callsOutside = (...lists: Action[][]): boolean => lists.some((list) => list.some((action) => action.type === "call_url"));
/** Every step of a workflow's "otherwise if" branches, as one list. */
export const branchSteps = (branches: Branch[] | undefined): Action[] => (branches ?? []).flatMap((branch) => branch.actions);

/** Seals the header values of every step of the branches. */
export const sealBranchSecrets = (branches: Branch[]): Branch[] => branches.map((branch) => ({ ...branch, actions: sealSecrets(branch.actions) }));
/** The branches with web addresses hidden, for listing. */
export const hideBranchUrls = (branches: Branch[] | undefined): Branch[] => (branches ?? []).map((branch) => ({ ...branch, actions: hideUrls(branch.actions) }));
/** Puts back hidden addresses in branches, matched by the same place in the same branch. */
export const restoreBranchUrls = (existing: Branch[] | undefined, incoming: Branch[]): Branch[] =>
  incoming.map((branch, index) => ({ ...branch, actions: restoreUrls(existing?.[index]?.actions ?? [], branch.actions) }));

/** Which steps a workflow does for `event`, and how to say so in its history; null when none (no condition held and no "otherwise"). */
export function chooseSteps(workflow: { conditions: Condition[]; actions: Action[]; branches?: Branch[]; else_actions?: Action[] }, event: WorkflowEvent): { steps: Action[]; did: string; label: string } | null {
  if (conditionsHold(workflow.conditions ?? [], event)) return workflow.actions.length > 0 ? { steps: workflow.actions, did: "", label: "" } : null;
  for (const [index, branch] of (workflow.branches ?? []).entries()) {
    if (conditionsHold(branch.conditions, event)) return branch.actions.length > 0 ? { steps: branch.actions, did: `“otherwise if” branch ${index + 1}`, label: `Otherwise if ${index + 1}` } : null;
  }
  const otherwise = workflow.else_actions ?? [];
  return otherwise.length > 0 ? { steps: otherwise, did: "the “otherwise” steps", label: "Otherwise" } : null;
}

/** The same steps with web addresses hidden, for listing. */
export const hideUrls = (actions: Action[]): Action[] =>
  actions.map((action) =>
    action.type === "call_url"
      ? {
          ...action,
          url: hideUrl(action.url),
          ...(action.headers?.length ? { headers: action.headers.map((header) => ({ name: header.name, value: HIDDEN_VALUE })) } : {}),
          ...(action.login ? { login: { ...action.login, url: hideUrl(action.login.url), fields: action.login.fields.map((field) => ({ name: field.name, value: HIDDEN_VALUE })) } } : {}),
        }
      : action,
  );

/** "Otherwise if": tried in order after the main conditions fail; the first whose conditions all hold has its steps done. */
export interface Branch { conditions: Condition[]; actions: Action[] }
export const MAX_BRANCHES = 5;

export type WorkflowEvent =
  | { kind: "message"; workspaceId: string; channelId: string; channelName: string; text: string; userName: string; userId: string }
  | { kind: "card_moved"; workspaceId: string; channelId: string; channelName: string; columnId: string; columnName: string; cardTitle: string; userName: string; userId: string }
  | { kind: "member_joined"; workspaceId: string; channelId: string; channelName: string; userName: string; userId: string }
  | { kind: "reaction"; workspaceId: string; channelId: string; channelName: string; emoji: string; text: string; userName: string; userId: string }
  /** The time came (no channel, no person). `date` is the day it is in the schedule's time zone. */
  | { kind: "schedule"; workspaceId: string; channelId: ""; channelName: ""; userName: ""; userId: ""; date: string }
  /** Something called the webhook, with `text` (maybe empty). */
  | { kind: "webhook"; workspaceId: string; channelId: ""; channelName: ""; userName: ""; userId: ""; text: string; date: string };

export const MAX_WORKFLOWS = 50;
export const MAX_ACTIONS = 5;
export const MAX_CONDITIONS = 3;
/** Most times one workflow runs in a minute; more are skipped, so a busy channel cannot make a flood. */
export const MAX_RUNS_PER_MINUTE = 30;

/** Whether `event` is what `trigger` waits for. */
export function matches(trigger: Trigger, event: WorkflowEvent): boolean {
  // A schedule and a webhook are started on their own, never by something said or done in a channel.
  if (!hasChannel(trigger) || trigger.channelId !== event.channelId) return false;
  switch (trigger.type) {
    case "message_keyword":
      return event.kind === "message" && event.text.toLowerCase().includes(trigger.keyword.toLowerCase());
    case "card_moved":
      return event.kind === "card_moved" && event.columnId === trigger.columnId;
    case "member_joined":
      return event.kind === "member_joined";
    case "reaction_added":
      return event.kind === "reaction" && (!trigger.emoji || event.emoji === trigger.emoji);
  }
}

/** The words an event carries, for the text conditions: a message, the message reacted to, a card's title; nothing for a join. */
export function eventText(event: WorkflowEvent): string {
  if (event.kind === "message" || event.kind === "reaction" || event.kind === "webhook") return event.text;
  if (event.kind === "card_moved") return event.cardTitle;
  return "";
}

/** Whether every condition holds for the event (no conditions: yes). */
export function conditionsHold(conditions: Condition[], event: WorkflowEvent): boolean {
  const text = eventText(event).toLowerCase();
  return conditions.every((condition) => {
    switch (condition.type) {
      case "text_contains":
        return text.includes(condition.value.toLowerCase());
      case "text_excludes":
        return !text.includes(condition.value.toLowerCase());
      case "person_is":
        return event.userId === condition.userId;
      case "person_is_not":
        return event.userId !== condition.userId;
    }
  });
}

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/**
 * Fills {{user}}, {{channel}}, {{text}}, {{card}}, {{column}}, {{emoji}} and {{date}} in `template`, and, after a step that sent to a web
 * address outside, {{reply}} (what the service answered) and {{reply.some.field}} (a field of a JSON answer; numbers pick from lists:
 * {{reply.items.0.name}}). Values are taken as plain text (never filled in again), so what someone typed in a message, or what a
 * service answered, cannot add more placeholders.
 */
export function render(template: string, event: WorkflowEvent, reply?: Reply): string {
  const values: Record<string, string> = {
    user: event.userName,
    channel: event.channelName,
    text: event.kind === "message" || event.kind === "reaction" || event.kind === "webhook" ? clip(event.text.replace(/\s+/g, " ").trim(), 300) : "",
    card: event.kind === "card_moved" ? event.cardTitle : "",
    column: event.kind === "card_moved" ? event.columnName : "",
    emoji: event.kind === "reaction" ? event.emoji : "",
    date: event.kind === "schedule" || event.kind === "webhook" ? event.date : "",
  };
  // One pass over the template, so no value (a message's text, an answer) is ever looked at for placeholders again.
  return template.replace(PLACEHOLDER, (_whole, name: string, dotted: string | undefined) => (name.startsWith("reply") ? replyValue(reply, dotted) : values[name]));
}

/** What a step that sent outside got back: the text, and the JSON when it was JSON. */
export interface Reply { text: string; json?: unknown }
const PLACEHOLDER = /\{\{\s*(user|channel|text|card|column|emoji|date|reply((?:\.[A-Za-z0-9_-]+)*))\s*\}\}/g;
export const usesReply = (template: string) => /\{\{\s*reply[\s.}]/.test(template);
const REPLY_MAX = 500;
/** An answer's text as a value: one line, short, and with @ made inert (an outside service must not be able to ping people as the workflow's maker). */
const replyText = (value: string) => clip(value.replace(/\s+/g, " ").trim(), REPLY_MAX).replace(/@/g, "@\u200b");
/** A value inside parsed JSON by a dotted path (`a.b.0.c`): only the data's own fields, so `__proto__` or `constructor` find nothing. */
export function pickPath(json: unknown, path: string): unknown {
  let at = json;
  for (const key of path.split(".")) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}
function replyValue(reply: Reply | undefined, dotted: string | undefined): string {
  if (!reply) return "";
  if (!dotted) return replyText(reply.text);
  const at = pickPath(reply.json, dotted.slice(1));
  if (at === null || at === undefined) return "";
  return replyText(typeof at === "string" ? at : JSON.stringify(at));
}
/** What to send for a login: the fields as JSON or as a form, opened. */
export function loginRequest(login: Login): { body: string; contentType: string; authorization?: string } {
  const values = Object.fromEntries(login.fields.map((field) => [field.name, decryptSecret(field.value)]));
  // Basic: no body; the two fields called username and password go in the Authorization header (RFC 7617), the way most older APIs want them.
  if (login.format === "basic") {
    return { body: "", contentType: "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${values.username ?? ""}:${values.password ?? ""}`, "utf8").toString("base64")}` };
  }
  return login.format === "json"
    ? { body: JSON.stringify(values), contentType: "application/json" }
    : { body: new URLSearchParams(values).toString(), contentType: "application/x-www-form-urlencoded" };
}

/* ------------------------------------------------------------------ schedules */

export const MAX_ELSE_ACTIONS = MAX_ACTIONS;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Whether `timeZone` is a time zone this server knows (for example "Europe/London"). */
export function validTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function validTime(time: string): boolean {
  return TIME.test(time);
}

interface Zoned { year: number; month: number; day: number; hour: number; minute: number }

function zoned(at: Date, timeZone: string): Zoned {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute") };
}

/** The moment that is `hour:minute` on that calendar day, by the clocks in `timeZone` (the first one, if the clocks repeat it). */
function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const offset = (at: number) => {
    const z = zoned(new Date(at), timeZone);
    return Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute) - Math.floor(at / 60_000) * 60_000;
  };
  let guess = wall - offset(wall);
  guess = wall - offset(guess); // once more: the offset at the answer, not at the guess
  return new Date(guess);
}

/** The day, as `YYYY-MM-DD`, it is in `timeZone` at `at`. */
export function dayIn(at: Date, timeZone: string): string {
  const z = zoned(at, timeZone);
  return `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
}

/** The first time after `after` that a schedule trigger is due. */
export function nextRun(trigger: Extract<Trigger, { type: "schedule" }>, after: Date): Date {
  const [hours, minutes] = trigger.time.split(":").map(Number);
  if (trigger.every === "minutes") {
    // On the clock, not counted from when it was saved: every 15 minutes is :00, :15, :30, :45 (by UTC, which every zone's whole
    // quarter-hours line up with).
    const step = (trigger.interval ?? 15) * 60_000;
    return new Date((Math.floor(after.getTime() / step) + 1) * step);
  }
  if (trigger.every === "hour") {
    const next = new Date(Math.floor(after.getTime() / 3_600_000) * 3_600_000 + minutes * 60_000);
    return next.getTime() > after.getTime() ? next : new Date(next.getTime() + 3_600_000);
  }
  const today = zoned(after, trigger.timeZone);
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead));
    const weekday = day.getUTCDay();
    if (trigger.every === "weekday" && (weekday === 0 || weekday === 6)) continue;
    if (trigger.every === "week" && weekday !== trigger.weekday) continue;
    const at = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hours, minutes, trigger.timeZone);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error("No next time for this schedule.");
}
