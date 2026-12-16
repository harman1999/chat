import { beforeEach, describe, expect, it, vi } from "vitest";
import { enableNativePush, forgetNativeToken, nativePush, rememberedNativeToken, type NativePushPlugin } from "../../src/lib/native-push";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
});

/** A fake native plugin: `state` is what the phone's permission is, `token` what Firebase hands back. */
function fakePlugin(opts: { state?: string; afterAsk?: string; token?: string | null; error?: boolean } = {}) {
  const listeners: Record<string, (value: any) => void> = {};
  const calls: string[] = [];
  const plugin: NativePushPlugin = {
    checkPermissions: async () => (calls.push("check"), { receive: opts.state ?? "prompt" }),
    requestPermissions: async () => (calls.push("ask"), { receive: opts.afterAsk ?? "granted" }),
    register: async () => {
      calls.push("register");
      queueMicrotask(() => (opts.error ? listeners.registrationError?.({}) : opts.token !== null && listeners.registration?.({ value: opts.token ?? "fcm-token-123456789012345" })));
    },
    addListener: (async (event: string, fn: (value: any) => void) => { listeners[event] = fn; return { remove: async () => undefined }; }) as NativePushPlugin["addListener"],
  };
  return { plugin, listeners, calls };
}

describe("nativePush", () => {
  it("is only there inside the native app, on a known platform, with the plugin", () => {
    const plugin = fakePlugin().plugin;
    const cap = (native: boolean, platform: string, withPlugin = true) => ({ Capacitor: { isNativePlatform: () => native, getPlatform: () => platform, Plugins: withPlugin ? { PushNotifications: plugin } : {} } });
    expect(nativePush({})).toBeNull();
    expect(nativePush(cap(false, "web"))).toBeNull();
    expect(nativePush(cap(true, "electron"))).toBeNull();
    expect(nativePush(cap(true, "ios", false))).toBeNull();
    expect(nativePush(cap(true, "android"))).toEqual({ plugin, platform: "android" });
    expect(nativePush(cap(true, "ios"))?.platform).toBe("ios");
  });
});

describe("enableNativePush", () => {
  it("asks permission when it has not been decided, registers, hands the token to the server and remembers it", async () => {
    const { plugin, calls } = fakePlugin();
    const save = vi.fn(async () => undefined);
    expect(await enableNativePush(plugin, "ios", save)).toBe("fcm-token-123456789012345");
    expect(calls).toEqual(["check", "ask", "register"]);
    expect(save).toHaveBeenCalledWith({ platform: "ios", token: "fcm-token-123456789012345" });
    expect(rememberedNativeToken()).toBe("fcm-token-123456789012345");
    forgetNativeToken();
    expect(rememberedNativeToken()).toBeNull();
  });

  it("does not ask again once granted, and respects a refusal without registering", async () => {
    const granted = fakePlugin({ state: "granted" });
    await enableNativePush(granted.plugin, "android", async () => undefined);
    expect(granted.calls).toEqual(["check", "register"]);
    for (const [state, afterAsk] of [["denied", "granted"], ["prompt", "denied"]]) {
      const refused = fakePlugin({ state, afterAsk });
      const save = vi.fn(async () => undefined);
      expect(await enableNativePush(refused.plugin, "android", save)).toBeNull();
      expect(refused.calls).not.toContain("register");
      expect(save).not.toHaveBeenCalled();
    }
  });

  it("gives up quietly when registration fails", async () => {
    const save = vi.fn(async () => undefined);
    expect(await enableNativePush(fakePlugin({ error: true }).plugin, "android", save)).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(rememberedNativeToken()).toBeNull();
  });

  it("opens a tapped notification's page only when it is a path on this site", async () => {
    const { plugin, listeners } = fakePlugin({ state: "granted" });
    const open = vi.fn();
    await enableNativePush(plugin, "android", async () => undefined, open);
    const tap = (url: unknown) => listeners.pushNotificationActionPerformed({ notification: { data: { url } } });
    tap("/workspace/channels/c1");
    tap("https://evil.example/");
    tap("//evil.example/x");
    tap(5);
    expect(open.mock.calls).toEqual([["/workspace/channels/c1"]]);
  });
});
