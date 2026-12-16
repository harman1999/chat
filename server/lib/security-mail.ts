import { inBackground, query, queryOne } from "../db/client";
import { env } from "../env";
import { clientIpFromHeaders } from "./client-ip";
import { locate } from "./geoip";
import { recordDevice } from "./device";
import { sendMail } from "./mail";
import { securityNoticeEmail } from "./mail-templates";
import { redis } from "./redis";

/**
 * Emails to the person themselves when something security-relevant happens on
 * their account: a sign-in from a new device, repeated failed sign-ins, a password
 * or email change, two-factor turned on or off, a recovery code used.
 *
 * These are not preferences. Someone who has taken over an account could otherwise
 * switch the warnings off before doing anything else. Like every other mail, they
 * are skipped when no mail server is set up, and a send that fails never fails the
 * action it describes.
 */
export type SecurityEvent =
  | { kind: "new_device"; device: string }
  | { kind: "locked"; minutes: number }
  | { kind: "two_factor_locked"; minutes: number }
  | { kind: "passkey_added"; name: string }
  | { kind: "passkey_removed"; name: string }
  | { kind: "two_factor_enabled" }
  | { kind: "two_factor_disabled"; byAdmin?: boolean }
  | { kind: "recovery_used"; left: number }
  | { kind: "recovery_regenerated" }
  | { kind: "password_changed" }
  | { kind: "password_reset_by_admin" }
  | { kind: "email_changed"; newEmail: string };

/** One warning per account per window for the "someone is guessing" kinds; they can be triggered by anyone. */
const DEDUPE_SECONDS: Partial<Record<SecurityEvent["kind"], number>> = {
  locked: 900,
  two_factor_locked: 900,
};

const when = (date: Date) => `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** Told after the request is answered: on the background database pool, so a burst of notices cannot take connections people are waiting for. */
export function notifySecurity(...args: Parameters<typeof notifySecurityNow>): Promise<void> {
  return inBackground(() => notifySecurityNow(...args));
}

async function notifySecurityNow(
  userId: string,
  event: SecurityEvent,
  context: { request?: Request; /** Send here rather than to the account's current address (an email change goes to the old one). */ to?: string } = {},
): Promise<void> {
  try {
    const dedupe = DEDUPE_SECONDS[event.kind];
    if (dedupe && !(await redis.set(`secmail:${event.kind}:${userId}`, "1", "EX", dedupe, "NX"))) return;

    const who = await queryOne<{ email: string; display_name: string; workspace_name: string; is_bot: boolean }>(
      `SELECT u.email, u.display_name, w.name AS workspace_name, u.is_bot
         FROM users u JOIN workspaces w ON w.id = u.workspace_id WHERE u.id = $1`,
      [userId],
    );
    if (!who || who.is_bot) return;

    const ip = (context.request && clientIpFromHeaders(context.request.headers)) ?? null;
    const base = { to: context.to ?? who.email, name: who.display_name, workspaceName: who.workspace_name };
    const forgot = { label: "Reset your password", url: `${env.publicUrl}/forgot-password` };
    const notYou = "If this was not you, reset your password now and tell a workspace administrator.";
    const place = locate(ip);
    const here = [["Time", when(new Date())], ["Address", ip ?? "not available"], ...(place ? [["Near", `${place} (approximate, from the address)`]] : [])] as [string, string][];

    const mail = (() => {
      switch (event.kind) {
        case "new_device":
          return securityNoticeEmail({
            ...base,
            subject: `New sign-in to your ${who.workspace_name} account`,
            heading: "New sign-in",
            lines: ["Your account was just signed in to from a device we have not seen before."],
            details: [["Device", event.device], ...here],
            advice: `If this was you, there is nothing to do. ${notYou}`,
            action: forgot,
          });
        case "locked":
          return securityNoticeEmail({
            ...base,
            subject: `Your ${who.workspace_name} account is temporarily locked`,
            heading: "Too many failed sign-ins",
            lines: [`Someone entered the wrong password for your account many times, so it is locked for up to ${event.minutes} minutes. Nobody has been let in.`],
            details: here,
            advice: "If this was you, wait and try again, or reset your password to unlock it straight away. If not, you do not need to do anything — but a strong, unique password and two-factor sign-in help.",
            action: forgot,
          });
        case "two_factor_locked":
          return securityNoticeEmail({
            ...base,
            subject: `Someone knows your ${who.workspace_name} password`,
            heading: "Failed two-factor attempts",
            lines: [
              "Someone entered your correct password, then failed the two-factor code many times. Two-factor stopped them, and further attempts are paused for up to " + event.minutes + " minutes.",
              "That means your password is probably known to someone else.",
            ],
            details: here,
            advice: "Change your password now, and anywhere else you used it.",
            action: forgot,
          });
        case "passkey_added":
          return securityNoticeEmail({
            ...base,
            subject: `A passkey was added to your ${who.workspace_name} account`,
            heading: "Passkey added",
            lines: [`A passkey named "${event.name}" was just added. You can now sign in with it, and it is asked for as a second step after your password.`],
            details: here,
            advice: `If this was you, there is nothing to do. ${notYou}`,
            action: forgot,
          });
        case "passkey_removed":
          return securityNoticeEmail({
            ...base,
            subject: `A passkey was removed from your ${who.workspace_name} account`,
            heading: "Passkey removed",
            lines: [`The passkey named "${event.name}" was just removed from your account.`],
            details: here,
            advice: `If this was you, there is nothing to do. ${notYou}`,
            action: forgot,
          });
        case "two_factor_enabled":
          return securityNoticeEmail({
            ...base,
            subject: `Two-factor sign-in was turned on for your ${who.workspace_name} account`,
            heading: "Two-factor turned on",
            lines: ["Two-factor sign-in was just turned on for your account."],
            details: here,
            advice: `If this was you, there is nothing to do. ${notYou}`,
            action: forgot,
          });
        case "two_factor_disabled":
          return securityNoticeEmail({
            ...base,
            subject: `Two-factor sign-in was turned off for your ${who.workspace_name} account`,
            heading: "Two-factor turned off",
            lines: [event.byAdmin
              ? "A workspace administrator turned off two-factor sign-in for your account, and you were signed out everywhere."
              : "Two-factor sign-in was just turned off for your account."],
            details: here,
            advice: event.byAdmin
              ? "If you asked for this (a lost phone, for example), set it up again in Settings. If you did not, tell another administrator."
              : `If this was you, there is nothing to do. ${notYou}`,
            action: forgot,
          });
        case "recovery_used":
          return securityNoticeEmail({
            ...base,
            subject: `A recovery code was used to sign in to your ${who.workspace_name} account`,
            heading: "Recovery code used",
            lines: [`A recovery code was used instead of your authenticator app. ${event.left} ${event.left === 1 ? "code is" : "codes are"} left.`],
            details: here,
            advice: `If you lost your phone, this is expected — make a new set of codes in Settings once you are in. ${notYou}`,
            action: forgot,
          });
        case "recovery_regenerated":
          return securityNoticeEmail({
            ...base,
            subject: `New recovery codes for your ${who.workspace_name} account`,
            heading: "Recovery codes replaced",
            lines: ["A new set of recovery codes was made. The old ones no longer work."],
            details: here,
            advice: `If this was you, there is nothing to do. ${notYou}`,
            action: forgot,
          });
        case "password_changed":
          return securityNoticeEmail({
            ...base,
            subject: `Your ${who.workspace_name} password was changed`,
            heading: "Your password was changed",
            lines: ["The password for your account was just changed. Other devices were signed out."],
            details: here,
            advice: `If this was you, there is nothing to do. ${notYou}`,
            action: forgot,
          });
        case "password_reset_by_admin":
          return securityNoticeEmail({
            ...base,
            subject: `A workspace administrator reset your ${who.workspace_name} password`,
            heading: "Your password was reset",
            lines: ["A workspace administrator reset your password, and you were signed out everywhere. They will give you a temporary password."],
            details: here,
            advice: "Choose your own password as soon as you sign in. If you did not expect this, tell another administrator.",
          });
        case "email_changed":
          return securityNoticeEmail({
            ...base,
            subject: `The email address on your ${who.workspace_name} account was changed`,
            heading: "Your email address was changed",
            lines: [`The sign-in email for your account was changed to ${event.newEmail}. This notice is sent to the old address.`],
            details: here,
            advice: "If this was you, there is nothing to do. If not, someone has your password: contact a workspace administrator at once.",
          });
      }
    })();

    await sendMail(mail);
  } catch (error) {
    console.error("[security-mail] could not send:", String(error));
  }
}

/**
 * Called whenever a session is created: points out a device the account has not
 * signed in from before. The very first device is recorded quietly.
 */
export async function noteSignIn(userId: string, request: Request): Promise<void> {
  try {
    const { status, label } = await recordDevice(userId, request.headers.get("user-agent") ?? "");
    if (status === "new") await notifySecurity(userId, { kind: "new_device", device: label }, { request });
  } catch (error) {
    console.error("[security-mail] device check failed:", String(error));
  }
}

/* -------------------------------------------------------------------------- */
/*  Alerts to administrators                                                   */
/* -------------------------------------------------------------------------- */

export type AdminAlert =
  /** Several different accounts locked within the hour: someone is trying many accounts (credential stuffing). */
  | { kind: "lockouts_spread"; accounts: { name: string; email: string }[] }
  /** One account locked again and again: someone keeps coming back to it. */
  | { kind: "lockout_repeated"; account: { name: string; email: string }; times: number }
  /** Someone has an account's password and is failing its two-factor code: the password is known. */
  | { kind: "two_factor_attack"; account: { name: string; email: string } };

/**
 * Tells a workspace's owners and administrators that sign-in attacks look
 * deliberate. A single locked account is usually a typo and is only mailed to its
 * owner; these are the patterns that are not. Like the person's own notices, they
 * cannot be turned off, and a failure to send never fails the sign-in.
 */
export async function notifyAdmins(workspaceId: string, alert: AdminAlert): Promise<void> {
  try {
    const workspace = await queryOne<{ name: string }>(`SELECT name FROM workspaces WHERE id = $1`, [workspaceId]);
    if (!workspace) return;
    const admins = await query<{ email: string; display_name: string }>(
      `SELECT u.email, u.display_name
         FROM users u JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
        WHERE u.workspace_id = $1 AND r.kind IN ('owner','admin')
          AND u.account_status = 'active' AND NOT u.is_bot`,
      [workspaceId],
    );
    if (admins.length === 0) return;

    const who = (account: { name: string; email: string }) => `${account.name} (${account.email})`;
    const content = (() => {
      switch (alert.kind) {
        case "lockouts_spread":
          return {
            subject: `Several ${workspace.name} accounts were locked in the last hour`,
            heading: "Possible password-guessing attack",
            lines: [
              `${alert.accounts.length} different accounts were locked after repeated wrong passwords within an hour. One is a typo; this many looks like someone trying many accounts.`,
              ...alert.accounts.slice(0, 10).map((account) => `• ${who(account)}`),
            ],
            advice: "Look in the audit log for the addresses involved, and ask the people affected to choose a new password. Requiring two-factor (Administration → Authentication) stops a guessed password from being enough.",
          };
        case "lockout_repeated":
          return {
            subject: `${alert.account.name}'s ${workspace.name} account keeps being locked`,
            heading: "One account locked repeatedly",
            lines: [`${who(alert.account)} has been locked ${alert.times} times in 24 hours. Someone keeps trying to get into it.`],
            advice: "Check with them. If they are not the one mistyping, have them reset their password and turn on two-factor.",
          };
        case "two_factor_attack":
          return {
            subject: `Someone has the password for ${alert.account.name}'s ${workspace.name} account`,
            heading: "Password known, two-factor stopped them",
            lines: [`Someone entered the correct password for ${who(alert.account)} and then failed the two-factor code repeatedly. Two-factor kept them out — but their password is no longer secret.`],
            advice: "Ask them to change their password now (and anywhere else they used it). Use Users → Unlock account once they have.",
          };
      }
    })();

    for (const admin of admins) {
      await sendMail(
        securityNoticeEmail({
          to: admin.email,
          name: admin.display_name,
          workspaceName: workspace.name,
          ...content,
          action: { label: "Open the audit log", url: `${env.publicUrl}/admin/audit-log` },
        }),
      );
    }
  } catch (error) {
    console.error("[security-mail] could not alert administrators:", String(error));
  }
}
