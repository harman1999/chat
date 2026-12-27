// The launcher page of a multi-server phone app: the person's list of servers, which one is open, and a way to add or remove one.
// Runs inside the app (www/index.html loads it); servers.mjs, policy.mjs and allowed.mjs sit next to it there. It shows nothing from
// any server and holds no secrets: its list is only addresses, kept in this page's own storage.
import { addServer, parseServers, removeServer, serverLabel } from "./servers.mjs";
import { hostAllowed } from "./allowed.mjs";

const config = JSON.parse(document.getElementById("helix-config").textContent);
const KEY = "helix.servers";
const allowedOrigin = (origin) => hostAllowed(config.allowed, new URL(origin).host);

function load() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch { /* storage unavailable: start empty */ }
  const stored = parseServers(raw);
  let servers = stored.servers.filter(allowedOrigin); // a newer build may allow fewer servers than an older one
  // The server this build was made for is in the list from the start.
  const seeded = config.default ? addServer(servers, config.default) : { ok: false };
  if (seeded.ok && allowedOrigin(seeded.origin)) servers = seeded.servers;
  const last = stored.last && servers.includes(stored.last) ? stored.last : null;
  return { servers, last };
}
let state = load();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* not remembered */ } };
const open = (origin) => { state.last = origin; save(); location.assign(origin); };

const el = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// Normally the app just opens the server used last (or its only one); "Switch server" in the app comes here with ?choose=1.
// The list stays hidden behind a logo screen until it is clear there is a choice to make: no server to open, "Switch server", or a
// server that does not answer.
const reveal = (message) => {
  if (message) { el("notice").textContent = message; el("notice").hidden = false; }
  el("splash").hidden = true;
  el("picker").hidden = false;
};
// Does the server answer at all? (Any answer will do; the page itself is not read.) A phone with no signal, or a server that is
// down, is told apart from "open it" here, so the person is offered the list instead of the system's error page.
async function reachable(origin) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try { await fetch(origin, { method: "HEAD", mode: "no-cors", cache: "no-store", signal: controller.signal }); return true; }
  catch { return false; }
  finally { clearTimeout(timer); }
}
async function autoOpen() {
  const target = state.last ?? (state.servers.length === 1 ? state.servers[0] : null);
  if (!target) return reveal();
  if (await reachable(target)) { state.last = target; save(); location.replace(target); return; }
  reveal(`Could not reach ${serverLabel(target)}. Check your connection, then tap it to try again, or choose another server.`);
}

function render() {
  const list = el("servers");
  list.textContent = "";
  for (const origin of state.servers) {
    const row = document.createElement("div");
    row.className = "row";
    const openBtn = document.createElement("button");
    openBtn.className = "server";
    openBtn.textContent = serverLabel(origin);
    const sub = document.createElement("small");
    sub.textContent = origin === state.last ? "last used" : origin;
    openBtn.append(sub);
    openBtn.addEventListener("click", () => open(origin));
    const remove = document.createElement("button");
    remove.className = "remove";
    remove.setAttribute("aria-label", `Remove ${serverLabel(origin)}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      if (!confirm(`Remove ${serverLabel(origin)} from this app? Your account and messages on that server are not touched.`)) return;
      state = { servers: removeServer(state.servers, origin), last: state.last === origin ? null : state.last };
      save();
      render();
    });
    row.append(openBtn, remove);
    list.append(row);
  }
  el("empty").hidden = state.servers.length > 0;
  el("allowed").textContent = config.allowed.includes("*") ? "any server" : config.allowed.join(", ");
}

el("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const error = el("error");
  error.textContent = "";
  const typed = el("address").value.trim();
  if (!typed) { error.textContent = "Type the server's address."; return; }
  // People often leave off the scheme: "chat.acme.com" means https://chat.acme.com
  const address = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  const added = addServer(state.servers, address);
  if (!added.ok && added.reason === "invalid") { error.textContent = "That is not an address this app can open. It must start with https:// (no username or password in it)."; return; }
  if (!added.ok && added.reason === "full") { error.textContent = "This app already holds as many servers as it can. Remove one first."; return; }
  const origin = added.origin;
  if (!allowedOrigin(origin)) { error.textContent = `This app was built to open servers on: ${config.allowed.join(", ")}. Ask whoever set it up for a build that includes this one.`; return; }
  if (added.ok) state.servers = added.servers;
  open(origin);
});

render();
if (params.has("choose")) reveal(); else autoOpen();
