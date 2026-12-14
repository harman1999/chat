// Builds the Capacitor configuration for a server address, so the rules live in one tested place.
import { appOrigin } from "../desktop/policy.mjs";

/** The Capacitor config for `address`, or null when the address is not acceptable (https only, or localhost for testing). */
export function capacitorConfig(address) {
  const origin = appOrigin(address);
  if (!origin) return null;
  const host = new URL(origin).host;
  const local = origin.startsWith("http://");
  return {
    // Your own identifier (reverse-domain, e.g. com.yourcompany.helix), from HELIX_APP_ID in .env; it must match what you register with Apple, Google and Firebase.
    appId: process.env.HELIX_APP_ID || "app.helix.chat",
    appName: "Helix",
    webDir: "www",
    server: {
      url: origin,
      // The app may show only its own server; anything else opens in the system browser.
      allowNavigation: [host],
      cleartext: local,
    },
    ios: { contentInset: "automatic", limitsNavigationsToAppBoundDomains: true },
    android: { allowMixedContent: false, webContentsDebuggingEnabled: false },
  };
}

/**
 * The Capacitor config for an app that holds several servers. No server is fixed at build time: the app opens its own small
 * launcher page (www/), which keeps the person's list and opens one of them. What the app may navigate to is the allowed list
 * given here, and nothing else: that is the lock the single-server app has, widened only as far as the list says.
 */
export function multiServerConfig(patterns) {
  const local = patterns.some((pattern) => pattern === "localhost" || pattern.startsWith("localhost:"));
  return {
    appId: process.env.HELIX_APP_ID || "app.helix.chat",
    appName: "Helix",
    webDir: "www",
    // Tells the web app it can offer "Switch server" (it opens the launcher).
    appendUserAgent: "HelixLauncher/1",
    server: { allowNavigation: patterns, cleartext: local },
    // Apple's app-bound domains hold at most 10 names and cannot take patterns; the navigation list above is what applies.
    ios: { contentInset: "automatic", limitsNavigationsToAppBoundDomains: false },
    android: { allowMixedContent: false, webContentsDebuggingEnabled: false },
  };
}
