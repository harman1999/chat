import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { log } from "./log";

/**
 * Notifications to the native phone apps through Firebase Cloud Messaging (HTTP v1), for both Android and
 * iPhone (an iPhone's token is an FCM token too; Firebase hands the message to Apple with the APNs key
 * the operator uploaded to the Firebase project).
 *
 * Off unless FCM_SERVICE_ACCOUNT_FILE names the service-account JSON downloaded from the Firebase project
 * (Project settings → Service accounts → Generate new private key). The server signs a short-lived
 * assertion with that key, trades it for an access token, and caches the token until shortly before it ends.
 * FCM_API_BASE and FCM_TOKEN_URL exist only to point at a stand-in during tests.
 */
interface Account {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

let account: Account | null | undefined;
let token: { value: string; expiresAt: number } | undefined;

export function resetFcmForTests(): void {
  account = undefined;
  token = undefined;
}

function loadAccount(): Account | null {
  if (account !== undefined) return account;
  const file = process.env.FCM_SERVICE_ACCOUNT_FILE;
  if (!file) return (account = null);
  try {
    const json = JSON.parse(readFileSync(file, "utf8")) as { project_id?: string; client_email?: string; private_key?: string };
    if (!json.project_id || !json.client_email || !json.private_key) throw new Error("project_id, client_email or private_key is missing");
    account = { projectId: json.project_id, clientEmail: json.client_email, privateKey: json.private_key };
  } catch (error) {
    log.error("[fcm] could not read FCM_SERVICE_ACCOUNT_FILE", { err: String(error) });
    account = null;
  }
  return account;
}

/** Whether phone-app notifications are set up. */
export const fcmConfigured = (): boolean => loadAccount() !== null;

const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64url");

async function accessToken(acct: Account): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (token && token.expiresAt - 60 > now) return token.value;
  const header = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64(JSON.stringify({
    iss: acct.clientEmail,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: process.env.FCM_TOKEN_URL ?? "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3_600,
  }));
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(acct.privateKey).toString("base64url");
  const response = await fetch(process.env.FCM_TOKEN_URL ?? "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${signature}` }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`token request answered ${response.status}`);
  const body = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new Error("token request gave no access_token");
  token = { value: body.access_token, expiresAt: now + (body.expires_in ?? 3_600) };
  return token.value;
}

export type FcmResult = { ok: true } | { ok: false; gone: boolean; status: number | null };

/** Sends one notification to one phone. Never throws. `gone` means the token is dead and should be forgotten. */
export async function sendFcm(deviceToken: string, message: { title: string; body: string; url: string; tag: string }): Promise<FcmResult> {
  const acct = loadAccount();
  if (!acct) return { ok: false, gone: false, status: null };
  try {
    const bearer = await accessToken(acct);
    const base = process.env.FCM_API_BASE ?? "https://fcm.googleapis.com";
    const response = await fetch(`${base}/v1/projects/${encodeURIComponent(acct.projectId)}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({
        message: {
          token: deviceToken,
          notification: { title: message.title, body: message.body },
          data: { url: message.url, tag: message.tag },
          android: { collapse_key: message.tag, notification: { tag: message.tag } },
          apns: { headers: { "apns-collapse-id": message.tag.slice(0, 64) } },
        },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (response.ok) return { ok: true };
    if (response.status === 401) token = undefined; // the cached token was refused: ask for a new one next time
    const detail = await response.text().catch(() => "");
    // 404 UNREGISTERED: the app was removed or the token replaced. 400 INVALID_ARGUMENT naming the token: it was never valid.
    const gone = response.status === 404 || (response.status === 400 && /registration token|INVALID_ARGUMENT/i.test(detail) && /token/i.test(detail));
    return { ok: false, gone, status: response.status };
  } catch (error) {
    log.warn("[fcm] could not deliver", { err: String(error).slice(0, 120) });
    return { ok: false, gone: false, status: null };
  }
}
