/**
 * Notifications in the native phone app (the Capacitor shell, see mobile/). Inside the shell the page can reach the
 * native push plugin through `window.Capacitor`; it asks the person's permission, gets this phone's Firebase token, and
 * the server then sends to it (server/lib/fcm.ts). In an ordinary browser none of this exists and nothing happens.
 */
import { safeSitePath } from "./safe-path";

export interface NativePushPlugin {
  checkPermissions(): Promise<{ receive: string }>;
  requestPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
  addListener(event: "registration", listener: (token: { value: string }) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "registrationError", listener: (error: unknown) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: "pushNotificationActionPerformed", listener: (action: { notification: { data?: Record<string, string> } }) => void): Promise<{ remove(): Promise<void> }>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: { PushNotifications?: NativePushPlugin };
}

const TOKEN_KEY = "helix-native-push-token";
/** The token this phone registered, so signing out can take it off the server. */
export function rememberedNativeToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function forgetNativeToken(): void {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* nothing to forget */ }
}

/** The plugin and platform when running inside the native app, otherwise null. */
export function nativePush(root: { Capacitor?: CapacitorGlobal } = globalThis as { Capacitor?: CapacitorGlobal }): { plugin: NativePushPlugin; platform: "android" | "ios" } | null {
  const cap = root.Capacitor;
  const platform = cap?.getPlatform?.();
  if (!cap?.isNativePlatform?.() || (platform !== "android" && platform !== "ios")) return null;
  const plugin = cap.Plugins?.PushNotifications;
  return plugin ? { plugin, platform } : null;
}

/**
 * Asks permission (once; a refusal is respected and not nagged), registers with Firebase, and hands the token to
 * `save`. Returns the token, or null when the person said no or the app has no push support.
 */
export async function enableNativePush(
  plugin: NativePushPlugin,
  platform: "android" | "ios",
  save: (device: { platform: "android" | "ios"; token: string }) => Promise<void>,
  open: (url: string) => void = () => undefined,
): Promise<string | null> {
  let state = (await plugin.checkPermissions()).receive;
  if (state === "prompt" || state === "prompt-with-rationale") state = (await plugin.requestPermissions()).receive;
  if (state !== "granted") return null;
  const token = await new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), 15_000);
    void plugin.addListener("registration", (value) => { clearTimeout(timer); resolve(value.value); });
    void plugin.addListener("registrationError", () => { clearTimeout(timer); resolve(null); });
    void plugin.register().catch(() => { clearTimeout(timer); resolve(null); });
  });
  if (!token) return null;
  await save({ platform, token });
  try { localStorage.setItem(TOKEN_KEY, token); } catch { /* storage may be off: signing out then leaves the token to expire on its own */ }
  // Tapping a notification opens the conversation it came from: a path on this site, never another address.
  void plugin.addListener("pushNotificationActionPerformed", (action) => {
    const url = action.notification.data?.url;
    // The same check as every other redirect: "/\\evil.example" and "/<tab>/evil.example" are read by a browser as another site.
    const path = typeof url === "string" ? safeSitePath(url, "") : "";
    if (path) open(path);
  });
  return token;
}
