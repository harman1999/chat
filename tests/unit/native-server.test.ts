import { describe, expect, it } from "vitest";
import { nativeServer } from "@/lib/native-server";

const root = (over: Record<string, unknown> = {}) => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
  navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14) HelixLauncher/1" },
  location: { origin: "https://chat.acme.com" },
  ...over,
});

describe("native server info", () => {
  it("is nothing in a browser", () => {
    expect(nativeServer({ navigator: { userAgent: "Mozilla/5.0" }, location: { origin: "https://chat.acme.com" } })).toBeNull();
    expect(nativeServer(root({ Capacitor: { isNativePlatform: () => false } }))).toBeNull();
    expect(nativeServer({})).toBeNull();
  });

  it("names the server, and offers the launcher only in a multi-server app, at the app's own address", () => {
    expect(nativeServer(root())).toEqual({ origin: "https://chat.acme.com", canSwitch: true, switchUrl: "https://localhost/?choose=1" });
    expect(nativeServer(root({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" } }))).toEqual({ origin: "https://chat.acme.com", canSwitch: true, switchUrl: "capacitor://localhost/?choose=1" });
    // a single-server app has no launcher
    expect(nativeServer(root({ navigator: { userAgent: "Mozilla/5.0 Android" } }))).toEqual({ origin: "https://chat.acme.com", canSwitch: false, switchUrl: null });
    // an unknown platform cannot be sent anywhere
    expect(nativeServer(root({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "web" } }))).toMatchObject({ canSwitch: false, switchUrl: null });
  });
});
