/** The parts of workflows that need no database: what a trigger matches, and how a template is filled in. */

export type Trigger =
  | { type: "message_keyword"; channelId: string; keyword: string }
  | { type: "card_moved"; channelId: string; columnId: string };

export type Action =
  | { type: "post_message"; channelId: string; text: string }
  | { type: "create_card"; channelId: string; columnId: string; title: string };

export type WorkflowEvent =
  | { kind: "message"; workspaceId: string; channelId: string; channelName: string; text: string; userName: string }
  | { kind: "card_moved"; workspaceId: string; channelId: string; channelName: string; columnId: string; columnName: string; cardTitle: string; userName: string };

export const MAX_WORKFLOWS = 50;
export const MAX_ACTIONS = 5;
/** Most times one workflow runs in a minute; more are skipped, so a busy channel cannot make a flood. */
export const MAX_RUNS_PER_MINUTE = 30;

/** Whether `event` is what `trigger` waits for. */
export function matches(trigger: Trigger, event: WorkflowEvent): boolean {
  if (trigger.channelId !== event.channelId) return false;
  if (trigger.type === "message_keyword") return event.kind === "message" && event.text.toLowerCase().includes(trigger.keyword.toLowerCase());
  return event.kind === "card_moved" && event.columnId === trigger.columnId;
}

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/**
 * Fills {{user}}, {{channel}}, {{text}}, {{card}} and {{column}} in `template`. Values are taken as plain
 * text (never filled in again), so what someone typed in a message cannot add more placeholders.
 */
export function render(template: string, event: WorkflowEvent): string {
  const values: Record<string, string> = {
    user: event.userName,
    channel: event.channelName,
    text: event.kind === "message" ? clip(event.text.replace(/\s+/g, " ").trim(), 300) : "",
    card: event.kind === "card_moved" ? event.cardTitle : "",
    column: event.kind === "card_moved" ? event.columnName : "",
  };
  return template.replace(/\{\{\s*(user|channel|text|card|column)\s*\}\}/g, (_whole, name: string) => values[name]);
}
