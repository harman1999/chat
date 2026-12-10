import { query } from "../db/client";
import { audit } from "../lib/audit";
import { revokeAllSessions } from "../lib/session-store";

/**
 * Ends access that was given for a limited time (a guest who joined through a guest invite link).
 * Runs in the gateway every minute. An account whose `access_expires_at` has passed is deactivated and
 * every session it has is ended, exactly as when an administrator deactivates it: its messages stay,
 * it can no longer sign in or be messaged, and an administrator may reinstate it (which clears the end
 * date). Sessions are also issued no longer than what is left, so this is the tidy-up and the audit
 * record rather than the only thing keeping an expired guest out.
 */
const INTERVAL_MS = Math.max(1, Number(process.env.GUEST_EXPIRY_SECONDS) || 60) * 1000;

export async function endExpiredAccess(): Promise<number> {
  // Claimed by the UPDATE itself, so two gateways never both handle the same account.
  const ended = await query<{ id: string }>(
    `UPDATE users SET account_status = 'deactivated'
      WHERE access_expires_at IS NOT NULL AND access_expires_at <= now() AND account_status <> 'deactivated'
      RETURNING id`,
  );
  for (const { id } of ended) {
    await revokeAllSessions(id);
    // The account is its own actor: nobody did this, the clock did; the entry is filed under its workspace.
    await audit({ actorId: id, action: "user.access_expired", category: "user", severity: "warning", target: id });
  }
  return ended.length;
}

export function startGuestExpiryJob(): () => void {
  if (process.env.GUEST_EXPIRY === "off") return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    endExpiredAccess()
      .catch((error) => console.error("[guest-expiry] pass failed:", String(error)))
      .finally(() => {
        running = false;
      });
  };
  tick(); // once at start-up, so a gateway that was down over the deadline catches up at once
  const timer = setInterval(tick, INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
