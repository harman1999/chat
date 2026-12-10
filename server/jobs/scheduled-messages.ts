import { query } from "../db/client";
import { publish } from "../lib/events";
import { sendPush } from "../lib/push";
import { channelsRepo } from "../repo/channels";
import { notificationsRepo } from "../repo/notifications";
import { remindersRepo } from "../repo/reminders";
import { postMessage } from "../lib/post-message";
import { scheduledRepo } from "../repo/scheduled";
import { usersRepo } from "../repo/users";

/**
 * Sends scheduled messages when their time comes. Runs in the gateway, every 15 seconds, so one is
 * sent within about that of the minute chosen.
 *
 * Each is sent exactly as if its author had typed it just now — and so with the same checks: if they
 * have since left the channel, it was archived, or their account was deactivated, it is not sent, and
 * stays in their list marked failed, with the reason. A message is claimed before it is sent
 * (see `claimDue`), so two gateways never send it twice, and one interrupted mid-send is not repeated.
 */
const INTERVAL_MS = Math.max(1, Number(process.env.SCHEDULED_MESSAGES_SECONDS) || 15) * 1000;
const BATCH = 50;

export async function sendDueMessages(): Promise<{ sent: number; failed: number }> {
  await scheduledRepo.failInterrupted();
  let sent = 0;
  let failed = 0;
  for (const due of await scheduledRepo.claimDue(BATCH)) {
    try {
      const active = await query<{ account_status: string }>(`SELECT account_status FROM users WHERE id = $1`, [due.authorId]);
      const user = active[0]?.account_status === "active" ? await usersRepo.get(due.authorId, due.workspaceId) : null;
      if (!user) {
        await scheduledRepo.failed(due.id, "Your account is not active.");
        failed++;
        continue;
      }
      const result = await postMessage({ user, workspaceId: due.workspaceId, channelId: due.channelId, text: due.body, threadRootId: due.threadRootId, attachmentIds: due.attachmentIds });
      if (result.ok) {
        await scheduledRepo.sent(due.id);
        sent++;
      } else {
        await scheduledRepo.failed(due.id, result.message);
        failed++;
      }
    } catch (error) {
      console.error("[scheduled] could not send", due.id, String(error));
      await scheduledRepo.failed(due.id, "It could not be sent because of an error. Try again.").catch(() => undefined);
      failed++;
    }
  }
  return { sent, failed };
}

/**
 * Delivers reminders that have come due: a notice in the person's notifications (live, if they are
 * here) and a push to their devices, pointing back at the message. Nothing is delivered — and it is
 * quietly dropped — if the message was deleted, they have left the conversation, or their account
 * is not active: a reminder must never show what they could no longer open.
 */
export async function deliverDueReminders(): Promise<{ delivered: number; dropped: number }> {
  await remindersRepo.retryInterrupted();
  let delivered = 0;
  let dropped = 0;
  for (const due of await remindersRepo.claimDue(BATCH)) {
    try {
      // A note to oneself (`/remind …`) has no message to check: only that the person is still active. It points
      // back at the conversation it was typed in only while they are still in it.
      if (!due.messageId) {
        const status = (await query<{ account_status: string }>(`SELECT account_status FROM users WHERE id = $1`, [due.userId]))[0]?.account_status;
        if (status !== "active" || !due.note) {
          await remindersRepo.done(due.id);
          dropped++;
          continue;
        }
        const channelId = due.channelId && (await channelsRepo.isMember(due.channelId, due.userId)) ? due.channelId : null;
        const notification = await notificationsRepo.createSystem({ userId: due.userId, channelId, messageId: null, title: "Reminder", preview: due.note });
        await publish("notification.created", notification, { userIds: [due.userId] });
        await sendPush([due.userId], { title: "Reminder", body: due.note.slice(0, 140), url: "/workspace", tag: `reminder-${due.id}` });
        await remindersRepo.done(due.id);
        delivered++;
        continue;
      }
      const rows = await query<{ body: string; author_name: string | null; channel_name: string; channel_kind: string; status: string }>(
        `SELECT m.body, a.display_name AS author_name, c.name AS channel_name, c.kind AS channel_kind, u.account_status AS status
           FROM messages m JOIN channels c ON c.id = m.channel_id JOIN users u ON u.id = $2
           LEFT JOIN users a ON a.id = m.author_id
          WHERE m.id = $1 AND m.deleted_at IS NULL`,
        [due.messageId, due.userId],
      );
      const message = rows[0];
      if (!message || message.status !== "active" || !due.channelId || !(await channelsRepo.isMember(due.channelId, due.userId))) {
        await remindersRepo.done(due.id);
        dropped++;
        continue;
      }
      const where = message.channel_kind === "dm" || message.channel_kind === "group_dm" ? "a direct message" : `#${message.channel_name}`;
      const preview = `${message.author_name ?? "Someone"}: ${message.body.replace(/\s+/g, " ").trim().slice(0, 140)}`;
      const notification = await notificationsRepo.createSystem({
        userId: due.userId, channelId: due.channelId, messageId: due.messageId, title: `Reminder · ${where}`, preview,
      });
      await publish("notification.created", notification, { userIds: [due.userId] });
      await sendPush([due.userId], { title: `Reminder · ${where}`, body: preview, url: "/workspace", tag: `reminder-${due.messageId}` });
      await remindersRepo.done(due.id);
      delivered++;
    } catch (error) {
      // left claimed: it is tried again after ten minutes
      console.error("[reminders] could not deliver", due.id, String(error));
    }
  }
  return { delivered, dropped };
}

export function startScheduledMessagesJob(): () => void {
  if (process.env.SCHEDULED_MESSAGES === "off") return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    Promise.all([
      sendDueMessages().catch((error) => console.error("[scheduled] pass failed:", String(error))),
      deliverDueReminders().catch((error) => console.error("[reminders] pass failed:", String(error))),
    ])
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
