import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

/**
 * Runs public/sw.js in a sandbox with a stand-in for the service-worker environment, so what it does
 * with a push, a tap and a failed page load is tested without a browser.
 */
interface Win {
  url: string;
  visibilityState: "visible" | "hidden";
  focused: boolean;
  navigatedTo?: string;
}
function load(options: { windows?: Win[]; network?: "up" | "down"; cached?: boolean } = {}) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const windows = options.windows ?? [];
  const self = {
    location: { origin: "https://chat.example.com" },
    addEventListener: (type: string, handler: (event: unknown) => void) => (handlers[type] = handler),
    skipWaiting: () => Promise.resolve(),
    clients: {
      claim: () => Promise.resolve(),
      matchAll: async () =>
        windows.map((w) => ({
          url: w.url,
          visibilityState: w.visibilityState,
          focus: async () => void (w.focused = true),
          navigate: async (target: string) => void (w.navigatedTo = target),
        })),
      openWindow: async (url: string) => void opened.push(url),
    },
    registration: { showNotification: async (title: string, opts: Record<string, unknown>) => void shown.push({ title, options: opts }) },
  };
  const caches = {
    open: async () => ({ addAll: async () => undefined }),
    keys: async () => ["old-cache", "helix-sw-v1"],
    delete: async () => true,
    match: async () => (options.cached === false ? undefined : new Response("OFFLINE PAGE", { status: 200 })),
  };
  const fetchStub = async () => {
    if (options.network === "down") throw new TypeError("network down");
    return new Response("live", { status: 200 });
  };
  vm.runInNewContext(readFileSync("public/sw.js", "utf8"), { self, caches, fetch: fetchStub, URL, Response, Promise, atob, Uint8Array, console });
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (r: Promise<Response>) => (response = r) });
    await Promise.all(waits);
    return response ? await response : undefined;
  };
  return { dispatch, shown, opened, windows };
}
const pushEvent = (data: unknown) => ({ data: { json: () => data, text: () => String(data) } });

describe("the service worker: push", () => {
  it("shows a notification with the title, text, tag and a same-site link", async () => {
    const sw = load();
    await sw.dispatch("push", pushEvent({ title: "Ada mentioned you in #general", body: "hello there", url: "/workspace", tag: "channel-1" }));
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0].title).toBe("Ada mentioned you in #general");
    expect(sw.shown[0].options).toMatchObject({ body: "hello there", tag: "channel-1", renotify: true, icon: "/icons/icon-192.png", data: { url: "https://chat.example.com/workspace" } });
  });

  it("stays quiet when the app is open and visible (the person is already looking at it)", async () => {
    const sw = load({ windows: [{ url: "https://chat.example.com/workspace", visibilityState: "visible", focused: false }] });
    await sw.dispatch("push", pushEvent({ title: "x", body: "y" }));
    expect(sw.shown).toHaveLength(0);
  });

  it("still shows one when the app is open but hidden (another tab, or the phone locked)", async () => {
    const sw = load({ windows: [{ url: "https://chat.example.com/workspace", visibilityState: "hidden", focused: false }] });
    await sw.dispatch("push", pushEvent({ title: "x", body: "y" }));
    expect(sw.shown).toHaveLength(1);
  });

  it("copes with a payload that is not JSON, or missing", async () => {
    const sw = load();
    await sw.dispatch("push", { data: { json: () => { throw new SyntaxError("bad"); }, text: () => "plain words" } });
    await sw.dispatch("push", { data: null });
    expect(sw.shown.map((n) => n.title)).toEqual(["Helix", "Helix"]);
    expect(sw.shown[0].options.body).toBe("plain words");
  });

  it("never links off-site, whatever the payload says", async () => {
    const sw = load();
    for (const url of ["https://evil.example/phish", "//evil.example/x", "javascript:alert(1)", 42, null]) {
      await sw.dispatch("push", pushEvent({ title: "t", body: "b", url }));
    }
    for (const note of sw.shown) expect((note.options.data as { url: string }).url).toMatch(/^https:\/\/chat\.example\.com\//);
  });
});

describe("the service worker: tapping a notification", () => {
  const tap = (url: string) => ({ notification: { close: () => undefined, data: { url } } });

  it("focuses the open app and goes to the link", async () => {
    const w: Win = { url: "https://chat.example.com/settings", visibilityState: "hidden", focused: false };
    const sw = load({ windows: [w] });
    await sw.dispatch("notificationclick", tap("https://chat.example.com/workspace"));
    expect(w.focused).toBe(true);
    expect(w.navigatedTo).toBe("https://chat.example.com/workspace");
    expect(sw.opened).toEqual([]);
  });

  it("opens the app when it is not open", async () => {
    const sw = load();
    await sw.dispatch("notificationclick", tap("https://chat.example.com/workspace"));
    expect(sw.opened).toEqual(["https://chat.example.com/workspace"]);
  });

  it("will not open an off-site address even if one were in the notification", async () => {
    const sw = load();
    await sw.dispatch("notificationclick", tap("https://evil.example/phish"));
    expect(sw.opened).toEqual(["https://chat.example.com/workspace"]);
  });
});

describe("the service worker: offline", () => {
  it("shows the offline page when a page load cannot reach the server", async () => {
    const sw = load({ network: "down" });
    const response = await sw.dispatch("fetch", { request: { mode: "navigate", method: "GET", url: "https://chat.example.com/workspace" } });
    expect(await response!.text()).toBe("OFFLINE PAGE");
  });

  it("falls back to a plain message if even the offline page is missing", async () => {
    const sw = load({ network: "down", cached: false });
    const response = await sw.dispatch("fetch", { request: { mode: "navigate" } });
    expect(response!.status).toBe(503);
  });

  it("does not touch anything but page loads — API calls, messages and files go straight through", async () => {
    const sw = load({ network: "down" });
    for (const mode of ["cors", "same-origin", "no-cors"]) {
      const response = await sw.dispatch("fetch", { request: { mode, url: "https://chat.example.com/api/v1/channels/1/messages" } });
      expect(response, mode).toBeUndefined();
    }
  });

  it("serves the offline page's own stylesheet and icon from the cache, so it is not shown unstyled", async () => {
    const sw = load({ network: "down" });
    for (const path of ["/offline.css", "/icons/icon-192.png"]) {
      const response = await sw.dispatch("fetch", { request: { mode: "no-cors", method: "GET", url: `https://chat.example.com${path}` } });
      expect(await response!.text(), path).toBe("OFFLINE PAGE"); // the stand-in cache answers every match with this
    }
    // Only exactly those files, and only on this site.
    expect(await sw.dispatch("fetch", { request: { mode: "no-cors", method: "GET", url: "https://chat.example.com/offline.css.map" } })).toBeUndefined();
    expect(await sw.dispatch("fetch", { request: { mode: "no-cors", method: "GET", url: "https://evil.example/offline.css" } })).toBeUndefined();
  });

  it("serves the live page when the network works", async () => {
    const sw = load();
    const response = await sw.dispatch("fetch", { request: { mode: "navigate" } });
    expect(await response!.text()).toBe("live");
  });
});
