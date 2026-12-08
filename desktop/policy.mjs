// The rules the desktop app lives by, kept apart from Electron so they can be tested without it.

/** The address the app shows, as an origin — or null when it is not usable. https only, except a local test server. */
export function appOrigin(address) {
  if (typeof address !== "string") return null;
  let url;
  try { url = new URL(address.trim()); } catch { return null; }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/** Whether a link stays inside the app window: only its own origin does. */
export function isInApp(address, origin) {
  try { return new URL(address).origin === origin; } catch { return false; }
}

/** Whether a link that leaves the app may be handed to the system browser. Nothing that runs code or opens a file. */
export function mayOpenExternally(address) {
  try { return ["https:", "http:", "mailto:"].includes(new URL(address).protocol); } catch { return false; }
}

/** What the page may ask the device for. Calls need the camera and microphone; screen sharing has its own handler. */
const PERMISSIONS = new Set(["media", "notifications", "clipboard-sanitized-write", "fullscreen"]);

/** Whether to grant a permission: only to the app's own origin, and only the few the app uses. */
export function mayGrant(permission, requestingUrl, origin) {
  return PERMISSIONS.has(permission) && isInApp(requestingUrl, origin);
}

/** The window's web preferences. Nothing from the page can reach Node, the file system or Electron. */
export const webPreferences = Object.freeze({
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: true,
});
