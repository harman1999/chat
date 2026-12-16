/*
 * The Helix service worker. Three jobs, nothing more:
 *   1. Show notifications pushed by the server (and open the app when one is tapped).
 *   2. Show a friendly "you're offline" page when the app can't be reached.
 *   3. Make the app installable.
 * It deliberately does NOT cache pages or API responses: messages are private and always live.
 */
const VERSION = "helix-sw-v1";
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/offline.css", "/icons/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== VERSION).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

// Only two things are answered here: a page load that cannot reach the server gets the offline page, and the
// handful of files that page itself needs come from the cache. Everything else goes straight through.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method === "GET" && PRECACHE.includes(new URL(request.url).pathname) && new URL(request.url).origin === self.location.origin) {
    event.respondWith(caches.match(request).then((cached) => cached ?? fetch(request)));
    return;
  }
  if (request.mode !== "navigate") return;
  event.respondWith(
    fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) ?? new Response("You are offline.", { status: 503, headers: { "Content-Type": "text/plain" } })),
  );
});

/** Only addresses on this site may be opened from a notification. */
function sameSiteUrl(value) {
  try {
    const url = new URL(typeof value === "string" ? value : "/workspace", self.location.origin);
    return url.origin === self.location.origin ? url.href : new URL("/workspace", self.location.origin).href;
  } catch {
    return new URL("/workspace", self.location.origin).href;
  }
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Helix";
  event.waitUntil(
    (async () => {
      // If the app is open and visible the person is already looking at it: no banner on top of it.
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (windows.some((client) => client.visibilityState === "visible")) return;
      await self.registration.showNotification(title, {
        body: typeof data.body === "string" ? data.body : "",
        icon: "/icons/icon-192.png",
        tag: typeof data.tag === "string" ? data.tag : undefined,
        renotify: Boolean(data.tag),
        data: { url: sameSiteUrl(data.url) },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = sameSiteUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        if ("navigate" in open && open.url !== target) await open.navigate(target).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

// The browser replaced this device's subscription (it rotates them now and then): tell the server the new one.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const config = await fetch("/api/v1/push/config", { credentials: "same-origin" }).then((response) => (response.ok ? response.json() : null));
      if (!config) return; // signed out: nothing to renew
      const toBytes = (text) => {
        const padded = (text + "=".repeat((4 - (text.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
        return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
      };
      const subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(config.publicKey) });
      await fetch("/api/v1/users/me/push", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
    })().catch(() => undefined),
  );
});
