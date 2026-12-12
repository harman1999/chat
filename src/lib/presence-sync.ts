import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { PresenceStatus, User } from "@/types";

/**
 * Keeps the people shown in the app (the directory, each channel's members, the signed-in person) up to date when
 * someone comes online, goes away or leaves, without asking the server for the whole list again.
 *
 * It used to refetch the full people list after every burst of these events. Every person in the workspace gets every
 * event, so with N people online that was about N refetches of an N-row list each: the cost grew with the square of the
 * headcount, and a rush of people opening the app kept cancelling each other's loads. The event already says who and what
 * (`{ userId, status }`), so the entry is changed in place.
 *
 * The catch is timing: an event can arrive while the list is still loading (the answer was read before the person came
 * online), and patching nothing would leave them shown offline. So recent events are remembered for a while and applied again
 * whenever one of these lists finishes loading.
 */

/** Long enough to cover a slow first load; short enough that a stale entry cannot be applied to much later data. */
const REMEMBER_MS = 30_000;
/** When someone the list does not know about shows up (a new account), ask once, folding a burst into one request. */
const UNKNOWN_REFETCH_MS = 400;

export interface PresenceEvent {
  userId: string;
  status: PresenceStatus;
}

const DIRECTORY: QueryKey = ["users"];
const CHANNEL_MEMBERS: QueryKey = ["channel-members"];
const CURRENT_USER: QueryKey = ["current-user"];

/** The same list when nothing changed (so nothing re-renders), else a copy with that one person changed. */
function withPresence(people: User[] | undefined, event: PresenceEvent, now: string): User[] | undefined {
  if (!people) return people;
  const at = people.findIndex((person) => person.id === event.userId);
  if (at === -1 || people[at].presence === event.status) return people;
  const copy = people.slice();
  copy[at] = { ...people[at], presence: event.status, lastActiveAt: event.status === "offline" ? people[at].lastActiveAt : now };
  return copy;
}

function isOneOf(key: QueryKey, root: QueryKey): boolean {
  return key[0] === root[0];
}

export function createPresenceSync(queryClient: QueryClient, clock: () => number = Date.now) {
  const recent = new Map<string, { status: PresenceStatus; at: number }>();
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  let applying = false; // our own changes to the cache are updates too, and must not start another round

  const prune = () => {
    const cutoff = clock() - REMEMBER_MS;
    for (const [id, entry] of recent) if (entry.at < cutoff) recent.delete(id);
  };

  const apply = (event: PresenceEvent) => {
    const now = new Date(clock()).toISOString();
    applying = true;
    try {
      queryClient.setQueryData<User[]>(DIRECTORY, (people) => withPresence(people, event, now));
      queryClient.setQueriesData<User[]>({ queryKey: CHANNEL_MEMBERS }, (people) => withPresence(people, event, now));
      queryClient.setQueryData<User>(CURRENT_USER, (me) => {
        if (!me || me.id !== event.userId || me.presence === event.status) return me;
        return { ...me, presence: event.status };
      });
    } finally {
      applying = false;
    }
  };

  const onEvent = (event: PresenceEvent) => {
    recent.set(event.userId, { status: event.status, at: clock() });
    prune();
    apply(event);
    const directory = queryClient.getQueryData<User[]>(DIRECTORY);
    if (directory && !directory.some((person) => person.id === event.userId) && queryClient.isFetching({ queryKey: DIRECTORY }) === 0) {
      clearTimeout(refetchTimer);
      refetchTimer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: DIRECTORY }), UNKNOWN_REFETCH_MS);
    }
  };

  // A list that has just finished loading may have been read before some of these events: put them on again.
  const stop = queryClient.getQueryCache().subscribe((cacheEvent) => {
    if (applying || cacheEvent.type !== "updated" || cacheEvent.action.type !== "success") return;
    const key = cacheEvent.query.queryKey;
    if (!isOneOf(key, DIRECTORY) && !isOneOf(key, CHANNEL_MEMBERS) && !isOneOf(key, CURRENT_USER)) return;
    prune();
    for (const [userId, entry] of recent) apply({ userId, status: entry.status });
  });

  return {
    onEvent,
    stop: () => {
      stop();
      clearTimeout(refetchTimer);
      recent.clear();
    },
  };
}
