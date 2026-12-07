import { query } from "../db/client";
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
      const result = await postMessage({ user, workspaceId: due.workspaceId, channelId: due.channelId, text: due.body, threadRootId: due.threadRootId });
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

export function startScheduledMessagesJob(): () => void {
  if (process.env.SCHEDULED_MESSAGES === "off") return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    sendDueMessages()
      .catch((error) => console.error("[scheduled] pass failed:", String(error)))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
