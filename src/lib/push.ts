/**
 * Notifications on a phone or computer, through the browser's own Web Push (no library): the
 * browser asks the person's permission, makes a subscription with this server's public key, and
 * the server pushes to it. The service worker (public/sw.js) shows what arrives.
 */

/** The person said no, or the prompt was closed. */
export class PushDenied extends Error {
  constructor() {
    super("Notifications were not allowed in the browser.");
    this.name = "PushDenied";
  }
}

export function pushSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** iPhone and iPad (including iPads that call themselves Macs). Push works there only from the Home Screen. */
export function isIos(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/** Running as an installed app (from the home screen or an app window), not in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export const notificationPermission = (): NotificationPermission | "unsupported" => (typeof Notification === "undefined" ? "unsupported" : Notification.permission);

function toBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  return (await navigator.serviceWorker.getRegistration("/")) ?? null;
}

/** This device's subscription, if notifications are on here. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  return (await (await registration())?.pushManager.getSubscription()) ?? null;
}

/**
 * Asks permission and subscribes this device. Returns the subscription to send to the server.
 * Throws PushDenied if the person says no. Must be called from a click (browsers require it).
 */
export async function subscribeThisDevice(publicKey: string): Promise<PushSubscriptionJSON> {
  if (!pushSupported()) throw new Error("This browser cannot receive notifications.");
  if ((await Notification.requestPermission()) !== "granted") throw new PushDenied();
  const ready = await navigator.serviceWorker.ready;
  const key = toBytes(publicKey);
  let subscription = await ready.pushManager.getSubscription();
  try {
    subscription ??= await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch {
    // A subscription made with another server key (after a reinstall) blocks a new one: drop it and retry.
    await (await ready.pushManager.getSubscription())?.unsubscribe();
    subscription = await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  return subscription.toJSON();
}

/** Turns notifications off on this device. Returns the address it had, so the server can forget it too. */
export async function unsubscribeThisDevice(): Promise<string | null> {
  const subscription = await currentSubscription();
  if (!subscription) return null;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe();
  return endpoint;
}
