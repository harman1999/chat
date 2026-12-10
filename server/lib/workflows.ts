/** The parts of workflows that need no database: what a trigger matches, and how a template is filled in. */

export type Trigger =
  | { type: "message_keyword"; channelId: string; keyword: string }
  | { type: "card_moved"; channelId: string; columnId: string }
  /** Someone becomes a member of the channel (however they were added). */
  | { type: "member_joined"; channelId: string }
  /** Someone reacts to a message in the channel; `emoji` (an emoji, or `:custom_name:`) limits it to that one. */
  | { type: "reaction_added"; channelId: string; emoji?: string };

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
  | { type: "create_card"; channelId: string; columnId: string; title: string };

export type WorkflowEvent =
  | { kind: "message"; workspaceId: string; channelId: string; channelName: string; text: string; userName: string; userId: string }
  | { kind: "card_moved"; workspaceId: string; channelId: string; channelName: string; columnId: string; columnName: string; cardTitle: string; userName: string; userId: string }
  | { kind: "member_joined"; workspaceId: string; channelId: string; channelName: string; userName: string; userId: string }
  | { kind: "reaction"; workspaceId: string; channelId: string; channelName: string; emoji: string; text: string; userName: string; userId: string };

export const MAX_WORKFLOWS = 50;
export const MAX_ACTIONS = 5;
export const MAX_CONDITIONS = 3;
/** Most times one workflow runs in a minute; more are skipped, so a busy channel cannot make a flood. */
export const MAX_RUNS_PER_MINUTE = 30;

/** Whether `event` is what `trigger` waits for. */
export function matches(trigger: Trigger, event: WorkflowEvent): boolean {
  if (trigger.channelId !== event.channelId) return false;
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
  if (event.kind === "message" || event.kind === "reaction") return event.text;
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
 * Fills {{user}}, {{channel}}, {{text}}, {{card}}, {{column}} and {{emoji}} in `template`. Values are taken as plain
 * text (never filled in again), so what someone typed in a message cannot add more placeholders.
 */
export function render(template: string, event: WorkflowEvent): string {
  const values: Record<string, string> = {
    user: event.userName,
    channel: event.channelName,
    text: event.kind === "message" || event.kind === "reaction" ? clip(event.text.replace(/\s+/g, " ").trim(), 300) : "",
    card: event.kind === "card_moved" ? event.cardTitle : "",
    column: event.kind === "card_moved" ? event.columnName : "",
    emoji: event.kind === "reaction" ? event.emoji : "",
  };
  return template.replace(/\{\{\s*(user|channel|text|card|column|emoji)\s*\}\}/g, (_whole, name: string) => values[name]);
}
