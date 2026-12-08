// Smoke test of the real desktop window, driven through Electron's debugging port. Run by smoke.sh.
// Checks what the security rules promise: the page gets no Node or Electron objects, and cannot leave its server.
import WebSocket from "../node_modules/ws/wrapper.mjs";

const port = process.argv[2];
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page");
if (!page) { console.error("FAIL  no window opened"); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let n = 0; const waiting = new Map();
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } });
const call = (method, params = {}) => new Promise((r) => { const id = ++n; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed += 1; };
const origin = await ev("location.origin");
check("the window shows the server's page", Boolean(page.title) && origin.startsWith("http"));
check("the page has no require, process or electron object", (await ev("[typeof require, typeof process, typeof window.electron].join()")) === "undefined,undefined,undefined");
check("window.open to another site opens nothing", (await ev("String(window.open('https://example.com/'))")) === "null");
await ev("location.href = 'https://example.com/'"); await pause(2000);
check("navigating to another site is blocked", (await ev("location.origin")) === origin);
await ev("location.href = 'file:///etc/passwd'"); await pause(1500);
check("navigating to a file is blocked", (await ev("location.origin")) === origin);
ws.close();
console.log(failed ? `desktop smoke: ${failed} FAILED` : "desktop smoke: ALL PASSED");
process.exit(failed ? 1 : 0);
