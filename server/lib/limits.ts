import { queryOne } from "../db/client";

/**
 * Limits an owner or admin sets for the workspace (Admin → System). Stored with the other workspace settings, so only
 * people with the settings permission can change them; everyone is held to them.
 */

/** A request refused because a workspace limit is reached. `handler()` turns it into a plain answer with this status and code. */
export class LimitError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 409) {
    super(message);
    this.name = "LimitError";
  }
}

/** The longest a message can ever be (what the database and the request schemas have always allowed). */
export const MAX_MESSAGE_LENGTH_CEILING = 12_000;
export const DEFAULT_MAX_USERS_PER_TEAM = 1_000;

/** The limit from a stored setting; anything missing or not a sensible whole number means the ceiling / default. */
export function messageLimitFrom(stored: unknown): number {
  const n = Number(stored);
  return Number.isInteger(n) && n >= 50 && n <= MAX_MESSAGE_LENGTH_CEILING ? n : MAX_MESSAGE_LENGTH_CEILING;
}
export function teamLimitFrom(stored: unknown): number {
  const n = Number(stored);
  return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : DEFAULT_MAX_USERS_PER_TEAM;
}

export async function maxMessageLength(workspaceId: string): Promise<number> {
  const row = await queryOne<{ v: string | null }>(`SELECT settings->>'maxMessageLength' AS v FROM workspaces WHERE id = $1`, [workspaceId]);
  return messageLimitFrom(row?.v);
}

/** The refusal text for a message that is too long, or null when it fits. */
export function messageTooLong(text: string, limit: number): string | null {
  return text.length > limit ? `Messages here can be at most ${limit.toLocaleString("en")} characters; this one is ${text.length.toLocaleString("en")}.` : null;
}
