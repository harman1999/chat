import { generateVAPIDKeys, sendNotification } from "web-push";
import { randomUUID } from "node:crypto";
import { env } from "../env";
import { query, queryOne } from "../db/client";
import { log } from "./log";
import { fcmConfigured, sendFcm } from "./fcm";
import { increment } from "./metrics";
import { decryptSecret, encryptSecret } from "./secrets";

/**
 * Web Push: notifications to a person's phone or browser, even with the app closed.
 *
 * The browser's push service (Google's, Mozilla's, Apple's, Microsoft's) carries an encrypted
 * message from here to the device; this server signs it with its own VAPID key (made on first use
 * and kept encrypted in the database), so the service knows who sent it and only this server can
 * push to its subscribers. Nothing needs setting up and no third party sees message text: the
 * payload is encrypted for the device (RFC 8291).
 *
 * SAFETY. A subscription holds a web address this server will POST to, chosen by the person who
 * made it. To keep that from being a way to make the server call internal addresses, an endpoint is
 * accepted only for the known push services (or hosts the operator lists in PUSH_EXTRA_HOSTS), over https.
 */
const KNOWN_PUSH_HOSTS = [
  "fcm.googleapis.com", // Chrome, Edge, Brave, Android
  "updates.push.services.mozilla.com", // Firefox
  "push.services.mozilla.com",
  "web.push.apple.com", // Safari, iPhone home-screen apps
  "push.apple.com",
  "notify.windows.com", // legacy Edge (wns2-xxx.notify.windows.com)
];

export function allowedPushHost(host: string, extra = (process.env.PUSH_EXTRA_HOSTS ?? "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean)): boolean {
  const lower = host.toLowerCase();
  return [...KNOWN_PUSH_HOSTS, ...extra].some((allowed) => lower === allowed || lower.endsWith(`.${allowed}`));
}

/** Whether `endpoint` may be stored and sent to. */
export function validPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 1_000) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.username && !url.password && allowedPushHost(url.hostname);
  } catch {
    return false;
  }
}

/** The bits of a subscription that must look like what a browser makes: base64url, of the right size. */
export function validSubscriptionKeys(p256dh: string, auth: string): boolean {
  return /^[A-Za-z0-9_-]{80,100}$/.test(p256dh) && /^[A-Za-z0-9_-]{20,30}$/.test(auth);
}

/* ------------------------------- the key pair ------------------------------ */

interface Vapid {
  publicKey: string;
  privateKey: string;
}
let cached: Promise<Vapid> | undefined;

async function loadVapid(): Promise<Vapid> {
  const read = () => queryOne<{ public_key: string; private_key_enc: string }>(`SELECT public_key, private_key_enc FROM push_keys WHERE id = 1`);
  let row = await read();
  if (!row) {
    const made = generateVAPIDKeys();
    // Two processes starting together both try; one wins, both then read the winner's.
    await query(`INSERT INTO push_keys (id, public_key, private_key_enc) VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING`, [made.publicKey, encryptSecret(made.privateKey)]);
    row = await read();
  }
  return { publicKey: row!.public_key, privateKey: decryptSecret(row!.private_key_enc) };
}

/** This server's VAPID key pair (made on first use). */
export function vapidKeys(): Promise<Vapid> {
  cached ??= loadVapid().catch((error) => {
    cached = undefined; // try again next time rather than remembering a failure
    throw error;
  });
  return cached;
}

/** The contact the push services may use: must be https or mailto. */
function vapidSubject(): string {
  if (env.publicUrl.startsWith("https://")) return env.publicUrl;
  const from = /<([^>]+)>/.exec(process.env.MAIL_FROM ?? "")?.[1] ?? process.env.MAIL_FROM ?? "";
  return `mailto:${/^[^@\s]+@[^@\s]+$/.test(from) ? from : "admin@example.invalid"}`;
}

/* --------------------------------- sending --------------------------------- */

export interface PushPayload {
  title: string;
  body: string;
  /** Where tapping it goes (same site only). */
  url: string;
  /** A newer notification with the same tag replaces the older one. */
  tag: string;
}

interface Row {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  failures: number;
}

/** A device that has failed this many times in a row is forgotten. */
const MAX_FAILURES = 5;

/**
 * Sends to every device of these people. Never throws, and takes a few seconds at most per device:
 * callers detach it, since a push service being slow must not hold up the person sending a message.
 * A device whose subscription has ended (404/410) is removed at once.
 */
export async function sendPush(userIds: string[], payload: PushPayload): Promise<{ sent: number; removed: number }> {
  const result = { sent: 0, removed: 0 };
  try {
    if (userIds.length === 0) return result;
    await sendToPhoneApps(userIds, payload, result);
    const rows = await query<Row>(`SELECT id, endpoint, p256dh, auth, failures FROM push_subscriptions WHERE user_id = ANY($1::text[])`, [userIds]);
    if (rows.length === 0) return result;
    const keys = await vapidKeys();
    const body = JSON.stringify({ ...payload, title: payload.title.slice(0, 120), body: payload.body.slice(0, 300) });

    await Promise.all(rows.map(async (row) => {
      // Checked again at send time: what is stored must still be a push service.
      if (!validPushEndpoint(row.endpoint)) {
        await query(`DELETE FROM push_subscriptions WHERE id = $1`, [row.id]);
        result.removed++;
        return;
      }
      try {
        await sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, body, {
          vapidDetails: { subject: vapidSubject(), publicKey: keys.publicKey, privateKey: keys.privateKey },
          TTL: 3_600,
          urgency: "normal",
          timeout: 8_000,
        });
        result.sent++;
        increment("push.sent");
        await query(`UPDATE push_subscriptions SET failures = 0, last_sent_at = now() WHERE id = $1`, [row.id]);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          await query(`DELETE FROM push_subscriptions WHERE id = $1`, [row.id]);
          result.removed++;
          return;
        }
        increment("push.failed", String(status ?? "network"));
        if (row.failures + 1 >= MAX_FAILURES) {
          await query(`DELETE FROM push_subscriptions WHERE id = $1`, [row.id]);
          result.removed++;
        } else {
          await query(`UPDATE push_subscriptions SET failures = failures + 1 WHERE id = $1`, [row.id]);
        }
        log.warn(`[push] could not deliver (${status ?? "no answer"})`, { host: safeHost(row.endpoint) });
      }
    }));
  } catch (error) {
    log.error("[push] sending failed", { err: String(error) });
  }
  return result;
}

/** The native phone apps' devices (through Firebase), when that is set up. */
async function sendToPhoneApps(userIds: string[], payload: PushPayload, result: { sent: number; removed: number }): Promise<void> {
  if (!fcmConfigured()) return;
  const devices = await query<{ id: string; token: string; failures: number }>(`SELECT id, token, failures FROM device_tokens WHERE user_id = ANY($1::text[])`, [userIds]);
  const message = { title: payload.title.slice(0, 120), body: payload.body.slice(0, 300), url: payload.url, tag: payload.tag };
  await Promise.all(devices.map(async (device) => {
    const sent = await sendFcm(device.token, message);
    if (sent.ok) {
      result.sent++;
      increment("push.sent");
      await query(`UPDATE device_tokens SET failures = 0, last_sent_at = now() WHERE id = $1`, [device.id]);
    } else if (sent.gone || device.failures + 1 >= MAX_FAILURES) {
      await query(`DELETE FROM device_tokens WHERE id = $1`, [device.id]);
      result.removed++;
    } else {
      increment("push.failed", String(sent.status ?? "network"));
      await query(`UPDATE device_tokens SET failures = failures + 1 WHERE id = $1`, [device.id]);
    }
  }));
}

const safeHost = (endpoint: string) => {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "?";
  }
};

export const newSubscriptionId = () => `ps_${randomUUID()}`;
