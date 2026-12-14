// The list of servers the desktop app can show, kept apart from Electron so the rules can be tested without it.
// Each entry is a company's Helix server; the app shows one at a time and remembers which. Every address passes the same
// rule as the single-server app did (https only, or localhost for testing), so adding a server never widens what the window may reach.
import { appOrigin } from "./policy.mjs";

/** Most servers one person can have in the list. */
export const MAX_SERVERS = 100;

/** A name for the menu from an address: its host, with the port when there is one ("chat.acme.com", "localhost:3000"). */
export function serverLabel(origin) {
  try { return new URL(origin).host; } catch { return String(origin); }
}

/** The list as stored, tolerant of anything a damaged or hand-edited file might hold: only usable, distinct addresses survive. */
export function parseServers(raw) {
  let data = raw;
  if (typeof raw === "string") { try { data = JSON.parse(raw); } catch { return { servers: [], last: null }; } }
  const seen = new Set();
  const servers = [];
  for (const item of Array.isArray(data?.servers) ? data.servers : []) {
    const origin = appOrigin(typeof item === "string" ? item : item?.url);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    servers.push(origin);
    if (servers.length >= MAX_SERVERS) break;
  }
  const last = appOrigin(data?.last);
  return { servers, last: last && seen.has(last) ? last : null };
}

/** Adds an address typed by the person. Reports why not when it is unusable, already there, or the list is full. */
export function addServer(servers, address) {
  const origin = appOrigin(typeof address === "string" ? address.trim() : address);
  if (!origin) return { ok: false, reason: "invalid" };
  if (servers.includes(origin)) return { ok: false, reason: "duplicate", origin };
  if (servers.length >= MAX_SERVERS) return { ok: false, reason: "full" };
  return { ok: true, origin, servers: [...servers, origin] };
}

/** Takes a server out of the list. */
export function removeServer(servers, origin) {
  return servers.filter((s) => s !== origin);
}

/**
 * Which server to open at start. An address given on purpose (HELIX_URL or --url) wins; then the one used last; then the
 * one the app was built for; then the first in the list. Null when there is nothing: the person is asked to add one.
 */
export function startingServer({ servers, last, explicit, built }) {
  const given = appOrigin(explicit);
  if (given) return given;
  if (last && servers.includes(last)) return last;
  const baked = appOrigin(built);
  if (baked) return baked;
  return servers[0] ?? null;
}

/** The window title: the page's own title (which carries the unread count) and always which server it is, so many windows are told apart. */
export function windowTitle(pageTitle, origin) {
  const title = typeof pageTitle === "string" && pageTitle.trim() ? pageTitle.trim() : "Helix";
  return `${title} — ${serverLabel(origin)}`;
}
