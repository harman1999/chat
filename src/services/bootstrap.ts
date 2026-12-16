import type { AppNotification, Channel, Team, User, UserPreferences, Workspace } from "@/types";
import type { ThreadInboxEntry } from "./threadService";
import { request, USE_MOCK_TRANSPORT } from "./http";

/**
 * The start of the app in one request.
 *
 * Opening the app asks for eight things at once (who you are, the workspace, channels, people, teams, notifications, the
 * thread inbox, preferences). Each separate request costs the server a fixed amount whatever it returns, so a whole company
 * opening the app together was the heaviest moment there is. The first of those questions sends ONE request for all of them
 * (`GET /bootstrap`); the others wait for it and take their part.
 *
 * Careful by design, because stale data is worse than a slow start:
 *  - each part is handed over once, and only to a question asked within a few seconds of the start; every later question
 *    (a refresh, a refetch after a change) goes to the server as before;
 *  - if the combined request fails for any reason, every question falls back to its own request, exactly as before;
 *  - a part is only used for the question it answers (the channels for the person's own workspace, and nothing for another).
 */
export interface Startup {
  workspaceId: string;
  me: User;
  workspaces: Workspace[];
  channels: Channel[];
  users: User[];
  teams: Team[];
  notifications: AppNotification[];
  inbox: ThreadInboxEntry[];
  preferences: UserPreferences;
}

/** How long after the first question a part may still be taken from the combined answer. */
const WINDOW_MS = 8_000;

type Part = Exclude<keyof Startup, "workspaceId">;

let pending: Promise<Startup | null> | null = null;
let startedAt = 0;
const taken = new Set<Part>();

function begin(): Promise<Startup | null> {
  const now = Date.now();
  // A new start (a long time after the last one, such as after signing in as someone else without a reload) begins afresh.
  if (!pending || now - startedAt > WINDOW_MS * 4) {
    startedAt = now;
    taken.clear();
    pending = request<Startup>("/bootstrap").catch(() => null);
  }
  return pending;
}

/** Forgets everything: for signing out or in as someone else. */
export function resetStartup(): void {
  pending = null;
  taken.clear();
}

/**
 * The answer to one of the opening questions: from the combined request when it is still fresh and unused, else `ask()`.
 * `applies` can refuse the part (the channels of a workspace other than the person's own).
 */
export async function startupPart<K extends Part>(part: K, ask: () => Promise<Startup[K]>, applies?: (all: Startup) => boolean): Promise<Startup[K]> {
  if (USE_MOCK_TRANSPORT || typeof window === "undefined") return ask();
  if (Date.now() - startedAt > WINDOW_MS && pending) return ask();
  const all = await begin();
  if (!all || taken.has(part) || (applies && !applies(all))) return ask();
  taken.add(part);
  return all[part];
}
