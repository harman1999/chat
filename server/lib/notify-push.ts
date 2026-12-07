import { defaultPreferences } from "../../src/config";
import { notificationsRepo, type EmailTarget } from "../repo/notifications";
import { inQuietHours, type MessageNotificationKind } from "./notify-email";
import { log } from "./log";
import { sendPush } from "./push";

/**
 * Whether this person should get a notification on their devices for this kind of message now.
 * The same people and levels as email, with two differences: being "online" does not stop it (the
 * app itself stays quiet when a window is open, in the service worker), and there is no separate
 * on/off — having turned notifications on for a device is the choice.
 *  - not on Do not disturb, and not inside their quiet hours;
 *  - their level for this kind of conversation is not "Nothing" (for a direct message: "All messages").
 */
export function shouldPush(target: EmailTarget, kind: MessageNotificationKind, now: Date = new Date()): boolean {
  const prefs = target.notifications;
  if (target.presence === "dnd") return false;
  if (inQuietHours(prefs.doNotDisturb ?? defaultPreferences.notifications.doNotDisturb, target.timezone, now)) return false;
  if (kind === "direct") return (prefs.directMessages ?? defaultPreferences.notifications.directMessages) === "all";
  if (kind === "thread") return prefs.threadReplies ?? defaultPreferences.notifications.threadReplies;
  return (prefs.channelLevel ?? defaultPreferences.notifications.channelLevel) !== "none";
}

/**
 * Pushes a new message to the devices of the people it is for. Detached by callers and never
 * throws: a push service being slow or down must not fail a send.
 */
export async function pushAboutMessage(input: {
  kind: MessageNotificationKind;
  recipientIds: string[];
  actor: { id: string; displayName: string };
  channelId: string;
  /** "#general"; ignored for a direct message. */
  channelLabel: string;
  text: string;
  /** For a keyword: the word that matched. */
  detail?: string;
}): Promise<void> {
  try {
    const ids = input.recipientIds.filter((id) => id !== input.actor.id);
    const targets = (await notificationsRepo.emailTargets(ids, input.channelId)).filter((target) => shouldPush(target, input.kind));
    if (targets.length === 0) return;
    await sendPush(
      targets.map((target) => target.userId),
      {
        title:
          input.kind === "mention" ? `${input.actor.displayName} mentioned you in ${input.channelLabel}`
          : input.kind === "thread" ? `${input.actor.displayName} replied in a thread in ${input.channelLabel}`
          : input.kind === "keyword" ? `${input.actor.displayName} wrote "${input.detail ?? "a word you watch"}" in ${input.channelLabel}`
          : input.actor.displayName,
        body: input.text.replace(/\s+/g, " ").trim().slice(0, 140),
        url: "/workspace",
        // One notification per conversation: a new message replaces the one still showing.
        tag: `channel-${input.channelId}`,
      },
    );
  } catch (error) {
    log.error("[push] could not notify", { err: String(error) });
  }
}
