/**
 * Which server the phone app is showing, and the way back to its launcher (mobile/launcher.html). Only inside the native
 * app (the Capacitor shell). A phone app built for several servers marks its browser identity "HelixLauncher/1"
 * (mobile/config.mjs); a single-server app has no launcher, so there is nothing to switch to.
 */
interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}
interface Root {
  Capacitor?: CapacitorGlobal;
  navigator?: { userAgent?: string };
  location?: { origin?: string };
}

export interface NativeServer {
  /** The server this window is connected to, e.g. https://chat.acme.com */
  origin: string;
  /** Whether this app holds several servers and can go back to the list. */
  canSwitch: boolean;
  /** Where the launcher lives inside the app (its own address, not the server's). */
  switchUrl: string | null;
}

export function nativeServer(root: Root = globalThis as Root): NativeServer | null {
  const cap = root.Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  const origin = root.location?.origin;
  if (!origin) return null;
  const canSwitch = /\bHelixLauncher\/\d/.test(root.navigator?.userAgent ?? "");
  const platform = cap.getPlatform?.();
  // The app's own pages are served from https://localhost on Android and capacitor://localhost on iOS.
  const base = platform === "ios" ? "capacitor://localhost" : platform === "android" ? "https://localhost" : null;
  return { origin, canSwitch: canSwitch && base !== null, switchUrl: canSwitch && base ? `${base}/?choose=1` : null };
}
