// Builds the Capacitor configuration for a server address, so the rules live in one tested place.
import { appOrigin } from "../desktop/policy.mjs";

/** The Capacitor config for `address`, or null when the address is not acceptable (https only, or localhost for testing). */
export function capacitorConfig(address) {
  const origin = appOrigin(address);
  if (!origin) return null;
  const host = new URL(origin).host;
  const local = origin.startsWith("http://");
  return {
    appId: "com.example.helix",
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
