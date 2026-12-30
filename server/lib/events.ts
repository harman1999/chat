import { increment, logThrottled } from "./metrics";
import { redis, REALTIME_CHANNEL } from "./redis";
import type { RealtimeEnvelope, RealtimeEventName } from "../../src/types";

/**
 * Publishes a realtime event.
 *
 * Every event goes through Redis pub/sub rather than straight to a socket, so
 * any number of WebSocket processes can serve clients and all of them see the
 * event — the API process never needs to know where a user is connected.
 */
export async function publish<T>(
  event: RealtimeEventName,
  payload: T,
  /**
   * Who receives it: named people, a channel's members, or everyone in one
   * workspace. There is no "everyone everywhere" — an empty audience reaches
   * nobody, so forgetting to address an event cannot leak it across tenants.
   */
  audience: { userIds?: string[]; channelId?: string; workspaceId?: string },
): Promise<void> {
  // The change is already saved by the time it is announced. With Redis unreachable the live
  // update is lost (people see it on their next load) but the request itself must still succeed.
  // A message is read for one person, and "saved" is theirs alone: the author's value must not reach (or overwrite) anyone else's.
  if ((event === "message.created" || event === "message.updated") && payload && typeof payload === "object" && "isSaved" in payload) {
    const copy = { ...(payload as Record<string, unknown>) };
    if (event === "message.created") copy.isSaved = false;
    else delete copy.isSaved;
    payload = copy as T;
  }
  // Likewise "my own choice" in a poll: sent to everyone in the channel, so it must not say which
  // option the person who just voted (and only they) picked.
  if (event === "poll.voted" && payload && typeof payload === "object" && "poll" in payload) {
    const poll = (payload as Record<string, unknown>).poll;
    if (poll && typeof poll === "object") {
      payload = { ...(payload as Record<string, unknown>), poll: { ...poll, myOptionId: null } } as T;
    }
  }
  try {
    const envelope: RealtimeEnvelope<T> & { audience: typeof audience } = {
      event,
      seq: await redis.incr("helix:seq"),
      emittedAt: new Date().toISOString(),
      payload,
      audience,
    };
    await redis.publish(REALTIME_CHANNEL, JSON.stringify(envelope));
  } catch (error) {
    increment("realtime.dropped", event);
    logThrottled("realtime-dropped", 60_000, () => `[realtime] Redis unreachable — live updates are being DROPPED (data is saved; people see it on reload): ${String(error)}`);
  }
}
