import { publish } from "./events";
import { sendPush } from "./push";
import { channelsRepo } from "../repo/channels";
import { notificationsRepo } from "../repo/notifications";

/** Tells the channel's members who have its board open that it changed (they re-read it). */
export async function announceBoardChange(channelId: string): Promise<void> {
  await publish("board.updated", { channelId }, { channelId });
}

/**
 * Tells each newly-given person a card was given to them. Not for someone assigning themselves,
 * and never for a person outside the channel. A failure here must not fail the change that was
 * already made.
 */
export async function notifyCardAssigned(input: { assigneeIds: string[]; actor: { id: string; displayName: string }; channelId: string; cardTitle: string }): Promise<void> {
  const { assigneeIds, actor, channelId, cardTitle } = input;
  const candidates = assigneeIds.filter((id) => id !== actor.id);
  if (candidates.length === 0) return;
  try {
    const inChannel: string[] = [];
    for (const userId of candidates) if (await channelsRepo.isMember(channelId, userId)) inChannel.push(userId);
    if (inChannel.length === 0) return;
    const title = `${actor.displayName} gave you a card`;
    for (const userId of inChannel) {
      const notification = await notificationsRepo.createCardAssigned({ userId, actorId: actor.id, channelId, title, preview: cardTitle.slice(0, 160) });
      await publish("notification.created", notification, { userIds: [userId] });
    }
    await sendPush(inChannel, { title, body: cardTitle.slice(0, 140), url: "/workspace", tag: `card-${channelId}` });
  } catch (error) {
    console.error("[board] could not notify the assignees:", String(error));
  }
}

/** Tells each person a card is assigned to that someone commented on it. Not for their own comment. */
export async function notifyCardComment(input: { assigneeIds: string[]; actor: { id: string; displayName: string }; channelId: string; cardTitle: string; comment: string }): Promise<void> {
  const { assigneeIds, actor, channelId } = input;
  const candidates = assigneeIds.filter((id) => id !== actor.id);
  if (candidates.length === 0) return;
  try {
    const inChannel: string[] = [];
    for (const userId of candidates) if (await channelsRepo.isMember(channelId, userId)) inChannel.push(userId);
    if (inChannel.length === 0) return;
    const title = `${actor.displayName} commented on a card`;
    const preview = `${input.cardTitle.slice(0, 60)}: ${input.comment.replace(/\s+/g, " ").slice(0, 100)}`;
    for (const userId of inChannel) {
      const notification = await notificationsRepo.createCardAssigned({ userId, actorId: actor.id, channelId, title, preview });
      await publish("notification.created", notification, { userIds: [userId] });
    }
    await sendPush(inChannel, { title, body: preview, url: "/workspace", tag: `card-${channelId}` });
  } catch (error) {
    console.error("[board] could not notify about a comment:", String(error));
  }
}
