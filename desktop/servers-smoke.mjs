// Smoke test of the "Servers" feature in the real desktop app, driven through Electron's debugging port. Run by servers-smoke.sh.
// Phase "first": the app has no server at all, so it asks (the "Add server" window); a refused address is refused, a good one opens a window.
// Phase "second": the same app started again opens the server used last, with no question.
import WebSocket from "../node_modules/ws/wrapper.mjs";
import { readFileSync } from "node:fs";

const [port, phase, store, serverUrl] = process.argv.slice(2);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === "page");
async function until(check, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { const v = await check(); if (v) return v; await pause(250); } return null; }
async function attach(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.on("open", r));
  let n = 0; const waiting = new Map();
  ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } });
  const call = (method, params = {}) => new Promise((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  return {
    ev: async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value,
    // runs it and does not wait for an answer: the window it runs in may close as a result
    fire: (expression) => { ws.send(JSON.stringify({ id: ++n, method: "Runtime.evaluate", params: { expression } })); },
    close: () => ws.close(),
  };
}
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed += 1; };
const saved = () => { try { return JSON.parse(readFileSync(store, "utf8")); } catch { return null; } };

if (phase === "first") {
  const pickerTarget = await until(async () => (await targets()).find((t) => t.url.endsWith("add-server.html")));
  check("with no server set, the app asks for one instead of refusing to start", Boolean(pickerTarget));
  if (!pickerTarget) process.exit(1);
  const picker = await attach(pickerTarget);
  const submit = async (value) => picker.ev(`(async () => { document.getElementById('address').value = ${JSON.stringify(value)}; document.getElementById('form').requestSubmit(); await new Promise(r => setTimeout(r, 800)); return document.getElementById('error').textContent; })()`);
  check("the page can reach only the add/cancel bridge", (await picker.ev("Object.keys(window.helixServers).sort().join()")) === "add,cancel" && (await picker.ev("[typeof require, typeof process].join()")) === "undefined,undefined");
  for (const bad of ["http://evil.example.com", "javascript:alert(1)", "https://user:pw@chat.example.com", "file:///etc/passwd"]) {
    const message = await submit(bad);
    check(`refuses ${bad}`, /https:\/\//.test(message));
  }
  check("nothing was opened or saved by the refused ones", (await targets()).length === 1 && !(saved()?.servers?.length));
  picker.fire(`document.getElementById('address').value = ${JSON.stringify(serverUrl)}; document.getElementById('form').requestSubmit();`);
  const main = await until(async () => (await targets()).find((t) => t.url.startsWith(serverUrl)));
  check("a good address opens a window on that server", Boolean(main));
  check("the picker closed", !(await targets()).some((t) => t.url.endsWith("add-server.html")));
  check("the server is saved and remembered as the last used", saved()?.servers?.includes(serverUrl) && saved()?.last === serverUrl);
  if (main) {
    const page = await attach(main);
    check("the server's own page gets no server-list bridge (or Node, or Electron)", (await page.ev("[typeof window.helixServers, typeof require, typeof process, typeof window.electron].join()")) === "undefined,undefined,undefined,undefined");
    page.close();
  }
  picker.close();
} else {
  const main = await until(async () => (await targets()).find((t) => t.url.startsWith(serverUrl)));
  check("started again, it opens the server used last without asking", Boolean(main));
  check("no 'add a server' window", !(await targets()).some((t) => t.url.endsWith("add-server.html")));
}
console.log(failed ? `servers smoke (${phase}): ${failed} FAILED` : `servers smoke (${phase}): ALL PASSED`);
process.exit(failed ? 1 : 0);
