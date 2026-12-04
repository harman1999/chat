/**
 * Load test: N simulated people sign in, connect to the live gateway, load the app, and chat.
 *
 *   node tests/load/load.mjs            (see tests/load/README.md for the setup it expects)
 *
 * Settings come from environment variables (defaults in CONFIG below). Prints a report and
 * writes it as JSON to $OUT. It talks to the web app and gateway directly, giving each
 * simulated person their own address in X-Forwarded-For (the app trusts one proxy).
 */
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import WebSocket from "ws";

const env = (k, d) => process.env[k] ?? d;
const CONFIG = {
  base: env("BASE", "http://127.0.0.1:13000"),
  wsUrl: env("WS_URL", "ws://127.0.0.1:13101"),
  origin: env("ORIGIN", "https://localhost:8443"),
  users: Number(env("USERS", 500)),
  channels: Number(env("CHANNELS", 10)),
  project: env("PROJECT", "helixload"),
  ownerEmail: env("OWNER_EMAIL", "owner@load.test"),
  ownerPassword: env("OWNER_PASSWORD", ""),
  loginSpreadSec: Number(env("LOGIN_SPREAD", 120)),
  steadySec: Number(env("STEADY_SEC", 180)),
  steadyMeanSec: Number(env("STEADY_MEAN", 30)),
  peakSec: Number(env("PEAK_SEC", 120)),
  peakMeanSec: Number(env("PEAK_MEAN", 8)),
  out: env("OUT", "/tmp/load-result.json"),
  password: "load-test-password-1",
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ip = (i) => `10.${50 + Math.floor(i / 60000)}.${Math.floor(i / 250) % 240}.${(i % 250) + 1}`;

/* ------------------------------ measurement ------------------------------ */
const stats = {}; // label -> { ms: [], status: {} }
function record(label, ms, status) {
  const s = (stats[label] ??= { ms: [], status: {} });
  s.ms.push(ms);
  s.status[status] = (s.status[status] ?? 0) + 1;
}
const pct = (arr, p) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))]); };
const summary = (arr) => ({ n: arr.length, p50: pct(arr, 50), p95: pct(arr, 95), p99: pct(arr, 99), max: arr.length ? Math.round(arr.reduce((m, x) => (x > m ? x : m), -Infinity)) : null });

async function http(method, path, { cookie, who = 0, body, label, headers = {} } = {}) {
  const t = performance.now();
  let status = 0, data = null, setCookie = "";
  try {
    const res = await fetch(CONFIG.base + "/api/v1" + path, {
      method,
      headers: { "x-forwarded-for": ip(who), origin: CONFIG.origin, "content-type": "application/json", "user-agent": "Mozilla/5.0 load-test", ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    status = res.status;
    setCookie = res.headers.get("set-cookie") ?? "";
    const text = await res.text();
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  } catch (e) { status = e.name === "TimeoutError" ? "timeout" : "error"; }
  if (label) record(label, performance.now() - t, status);
  return { status, data, setCookie, ms: performance.now() - t };
}

/* ------------------------------ server sampling ------------------------------ */
let phase = "setup";
const samples = []; // { phase, name, cpu, memMb }
const pgConns = [];
let samplerStop = false;
function startStatsStream() {
  const ids = execFileSync("docker", ["ps", "-q", "--filter", `label=com.docker.compose.project=${CONFIG.project}`]).toString().trim().split("\n").filter(Boolean);
  const child = spawn("docker", ["stats", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}", ...ids], { stdio: ["ignore", "pipe", "ignore"] });
  let carry = "";
  child.stdout.on("data", (chunk) => {
    carry += chunk.toString().replace(/\x1b\[[0-9;]*[A-Za-z]/g, "\n");
    const lines = carry.split("\n"); carry = lines.pop() ?? "";
    for (const line of lines) {
      const [name, cpu, mem] = line.trim().split("|");
      const m = /([\d.]+)(MiB|GiB|KiB)/.exec(mem ?? "");
      if (!name || !m || !cpu) continue;
      samples.push({ phase, name: name.replace(/^.*?-(\w+)-1$/, "$1"), cpu: parseFloat(cpu), memMb: parseFloat(m[1]) * (m[2] === "GiB" ? 1024 : m[2] === "KiB" ? 1 / 1024 : 1) });
    }
  });
  return child;
}
async function pgSampler() {
  while (!samplerStop) {
    try {
      const pg = execFileSync("docker", ["exec", `${CONFIG.project}-postgres-1`, "psql", "-U", "helix", "-d", "helix", "-Atc", "SELECT count(*) FROM pg_stat_activity WHERE datname='helix'"], { timeout: 10000 }).toString().trim();
      pgConns.push({ phase, n: Number(pg) });
    } catch { /* a missed sample is fine */ }
    await sleep(2000);
  }
}

/* ------------------------------ setup ------------------------------ */
const people = []; // { i, email, cookie, channelIds, ws, ... }
async function setup() {
  console.log("▸ setup: owner sign-in");
  const login = await http("POST", "/auth/login", { body: { email: CONFIG.ownerEmail, password: CONFIG.ownerPassword }, who: 9999 });
  if (login.status !== 200) throw new Error(`owner sign-in failed: ${login.status} ${JSON.stringify(login.data)}`);
  const ownerCookie = login.setCookie.split(";")[0];
  // Safety: this tool creates hundreds of accounts. Only ever run it against the throwaway load-test workspace.
  const spaces = (await http("GET", "/workspaces", { cookie: ownerCookie, who: 9999 })).data;
  if (!Array.isArray(spaces) || spaces.length !== 1 || spaces[0].name !== "Load Test") {
    throw new Error(`refusing to run: the target is not the throwaway "Load Test" workspace (found ${JSON.stringify((spaces ?? []).map?.((w) => w.name))})`);
  }
  const roles = (await http("GET", "/admin/roles", { cookie: ownerCookie, who: 9999 })).data;
  const memberRole = roles.find((r) => r.kind === "member").id;

  const have = (await http("GET", "/users", { cookie: ownerCookie, who: 9999 })).data;
  const existing = new Map(have.map((u) => [u.email, u]));
  console.log(`▸ setup: creating ${CONFIG.users} people (${existing.size} accounts already exist)`);
  let made = 0;
  const queue = Array.from({ length: CONFIG.users }, (_, i) => i);
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const i = queue.shift();
      const email = `load${String(i).padStart(4, "0")}@load.test`;
      let user = existing.get(email);
      if (!user) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const r = await http("POST", "/admin/users", { cookie: ownerCookie, who: 9999, body: { email, fullName: `Load User ${i}`, password: CONFIG.password, roleId: memberRole } });
          if (r.status === 429) { await sleep(5000); continue; }
          if (r.status >= 300) throw new Error(`could not create ${email}: ${r.status} ${JSON.stringify(r.data)}`);
          user = r.data; break;
        }
        made++;
      }
      people.push({ i, email, id: user.id, channelIds: [] });
    }
  }));
  people.sort((a, b) => a.i - b.i);
  console.log(`  created ${made}`);

  // Channels: each has an equal share of people.
  const names = Array.from({ length: CONFIG.channels }, (_, c) => `load-ch-${c}`);
  const chans = [];
  const existingCh = (await http("GET", "/workspaces", { cookie: ownerCookie, who: 9999 })).data;
  const ws = existingCh[0];
  const list = (await http("GET", `/workspaces/${ws.id}/channels`, { cookie: ownerCookie, who: 9999 })).data;
  const general = list.find((c) => c.name === "general");
  for (const name of names) {
    let ch = list.find((c) => c.name === name);
    if (!ch) {
      const r = await http("POST", "/channels", { cookie: ownerCookie, who: 9999, body: { name, kind: "public" } });
      if (r.status >= 300) throw new Error(`channel ${name}: ${r.status} ${JSON.stringify(r.data)}`);
      ch = r.data;
    }
    chans.push(ch);
  }
  // Put people in: everyone in #general, and 1/CHANNELS of them in each other channel.
  for (const [c, ch] of [[-1, general], ...chans.map((ch, c) => [c, ch])]) {
    const ids = people.filter((p) => c === -1 || p.i % CONFIG.channels === c).map((p) => p.id);
    for (let k = 0; k < ids.length; k += 200) await http("POST", `/channels/${ch.id}/members`, { cookie: ownerCookie, who: 9999, body: { userIds: ids.slice(k, k + 200) } });
  }
  for (const p of people) p.channelIds = [general.id, chans[p.i % CONFIG.channels].id];
  p0 = ws.id;
  console.log(`▸ setup done: ${people.length} people, ${chans.length + 1} channels (general has everyone)`);
}
let p0 = "";

/* ------------------------------ phases ------------------------------ */
async function loginStorm() {
  phase = "login-spread";
  console.log(`▸ phase: ${CONFIG.users} people sign in, spread over ${CONFIG.loginSpreadSec}s, each from their own address`);
  await Promise.all(people.map(async (p) => {
    await sleep(Math.random() * CONFIG.loginSpreadSec * 1000);
    const r = await http("POST", "/auth/login", { body: { email: p.email, password: CONFIG.password }, who: p.i, label: "login (own address)" });
    if (r.status === 200) p.cookie = r.setCookie.split(";")[0];
  }));
  console.log(`  signed in: ${people.filter((p) => p.cookie).length}/${people.length}`);
}

async function natLogin() {
  phase = "login-office-nat";
  const n = Math.min(300, people.length);
  console.log(`▸ phase: ${n} people sign in from ONE shared address (an office behind a NAT), as fast as they can`);
  const res = await Promise.all(people.slice(0, n).map((p) => http("POST", "/auth/login", { body: { email: p.email, password: CONFIG.password }, who: 777777, label: "login (one shared address)" })));
  const ok = res.filter((r) => r.status === 200).length;
  const limited = res.filter((r) => r.status === 429).length;
  console.log(`  succeeded ${ok}, refused as rate-limited ${limited}, other ${n - ok - limited}`);
  return { n, ok, limited };
}

async function connectAll() {
  phase = "websockets";
  console.log(`▸ phase: ${people.length} live connections`);
  let opened = 0, failed = 0;
  await Promise.all(people.map((p, k) => (async () => {
    await sleep((k / people.length) * 20_000); // arrive over 20 s
    await openSocket(p, "ws connect");
    p.ws?.readyState === WebSocket.OPEN ? opened++ : failed++;
  })()));
  console.log(`  open: ${opened}, failed: ${failed}`);
}

const delivery = []; // ms from send to a receiver getting it
const sentMsgs = new Map(); // message id -> { phase, expected }
const got = new Map(); // message id -> Set of receivers
let events = 0, dupEvents = 0;
const latencyByPhase = {};
function openSocket(p, label) {
  return new Promise((resolve) => {
    const t = performance.now();
    const ws = new WebSocket(CONFIG.wsUrl, { headers: { cookie: p.cookie, origin: CONFIG.origin } });
    let done = false;
    const finish = (ok) => { if (done) return; done = true; if (label) record(label, performance.now() - t, ok ? "open" : "failed"); resolve(ok); };
    ws.on("open", () => { p.ws = ws; p.connectedAt = Date.now(); finish(true); });
    ws.on("error", () => finish(false));
    ws.on("close", () => { if (p.ws === ws) p.ws = null; p.onClose?.(); finish(false); });
    ws.on("message", (raw) => {
      events++;
      const text = raw.toString();
      if (!text.includes('"message.created"')) return;
      const m = /LT:(\d+):(\d+)/.exec(text);
      if (!m) return;
      let id;
      try { id = JSON.parse(text).payload?.id; } catch { return; }
      const set = got.get(id) ?? got.set(id, new Set()).get(id);
      if (set.has(p.i)) { dupEvents++; return; }
      set.add(p.i);
      (latencyByPhase[phase] ??= []).push(Date.now() - Number(m[1]));
    });
  });
}

async function pageLoads() {
  phase = "page-load-burst";
  console.log(`▸ phase: all ${people.length} people open the app at once (the 9 am rush)`);
  await Promise.all(people.map(async (p) => {
    const get = (path, label) => http("GET", path, { cookie: p.cookie, who: p.i, label });
    await get("/auth/me", "GET /auth/me");
    await Promise.all([
      get("/workspaces", "GET /workspaces"),
      get(`/workspaces/${p0}/channels`, "GET channels"),
      get("/users", "GET /users (everyone)"),
      get("/teams", "GET /teams"),
      get("/notifications", "GET /notifications"),
      get("/threads/inbox", "GET /threads/inbox"),
      get("/users/me/preferences", "GET preferences"),
    ]);
    await get(`/channels/${p.channelIds[0]}/messages`, "GET channel messages");
  }));
}

async function chat(name, seconds, meanSec) {
  phase = name;
  console.log(`▸ phase: ${name}: each person posts about every ${meanSec}s for ${seconds}s (${(people.length / meanSec).toFixed(0)} messages/s overall)`);
  const end = Date.now() + seconds * 1000;
  let sent = 0;
  await Promise.all(people.map(async (p) => {
    await sleep(Math.random() * meanSec * 1000);
    while (Date.now() < end) {
      const chId = p.channelIds[Math.random() < 0.5 ? 0 : 1];
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ event: "typing.started", payload: { channelId: chId } }));
      await sleep(600);
      const t = Date.now();
      const r = await http("POST", `/channels/${chId}/messages`, { cookie: p.cookie, who: p.i, label: "POST message", body: { body: `hello from load test LT:${t}:${p.i}` } });
      if ((r.status === 201 || r.status === 200) && r.data?.id) {
        sent++;
        sentMsgs.set(r.data.id, { phase: name, expected: chId === p.channelIds[0] ? people.length - 1 : people.filter((q) => q.i % CONFIG.channels === p.i % CONFIG.channels).length - 1 });
      }
      await sleep(-Math.log(1 - Math.random()) * meanSec * 1000);
    }
  }));
  await sleep(3000);
  console.log(`  posted ${sent}`);
  return sent;
}

async function gatewayRestart() {
  phase = "gateway-restart";
  console.log("▸ phase: the gateway restarts (a deploy): every connection drops and reconnects");
  const before = people.filter((p) => p.ws?.readyState === WebSocket.OPEN).length;
  const t = Date.now();
  let reconnected = 0, lastAt = 0;
  for (const p of people) {
    p.onClose = async () => {
      p.onClose = null;
      await sleep(500 + Math.random() * 2500); // a browser retries after a short, jittered wait
      for (let attempt = 0; attempt < 20; attempt++) {
        if (await openSocket(p, "ws reconnect after restart")) { reconnected++; lastAt = Date.now() - t; return; }
        await sleep(1000 + Math.random() * 2000);
      }
    };
  }
  execFileSync("docker", ["restart", `${CONFIG.project}-ws-1`], { timeout: 120000, stdio: "ignore" });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && reconnected < before) await sleep(500);
  console.log(`  ${reconnected}/${before} reconnected; the last one after ${(lastAt / 1000).toFixed(1)}s`);
  return { before, reconnected, lastSec: lastAt / 1000 };
}

/* ------------------------------ run ------------------------------ */
const result = { config: { ...CONFIG, ownerPassword: undefined, password: undefined }, startedAt: new Date().toISOString() };
const statsProc = startStatsStream();
const sampling = pgSampler();
try {
  await setup();
  await loginStorm();
  result.nat = await natLogin();
  if (env("ONLY", "") === "login") throw new Error("ONLY=login: stopping after the sign-in phases (not an error)");
  await sleep(2000);
  await connectAll();
  await pageLoads();
  result.steadySent = await chat("steady-chat", CONFIG.steadySec, CONFIG.steadyMeanSec);
  const steadyHeld = people.filter((p) => p.ws?.readyState === WebSocket.OPEN).length;
  result.peakSent = await chat("peak-chat", CONFIG.peakSec, CONFIG.peakMeanSec);
  result.socketsHeldAfterSteady = steadyHeld;
  result.socketsHeldAfterPeak = people.filter((p) => p.ws?.readyState === WebSocket.OPEN).length;
  result.restart = await gatewayRestart();
} catch (e) {
  console.error("\nLOAD TEST ABORTED:", e.message);
  result.error = e.message;
}
for (const ph of ["steady-chat", "peak-chat"]) {
  let expected = 0, received = 0;
  for (const [id, m] of sentMsgs) if (m.phase === ph) { expected += m.expected; received += Math.min(m.expected, got.get(id)?.size ?? 0); }
  result[ph === "steady-chat" ? "steadyDelivery" : "peakDelivery"] = { expected, received, duplicates: undefined, latency: summary(latencyByPhase[ph] ?? []) };
}
result.duplicateEvents = dupEvents;
samplerStop = true; await sampling; statsProc.kill();
for (const p of people) p.ws?.terminate();

/* ------------------------------ report ------------------------------ */
result.latency = Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, { ...summary(v.ms), status: v.status }]));
const byPhase = {};
for (const s of samples) { const k = `${s.phase}|${s.name}`; (byPhase[k] ??= []).push(s); }
result.server = Object.entries(byPhase).map(([k, arr]) => { const [ph, name] = k.split("|"); return { phase: ph, name, cpuAvg: +(arr.reduce((a, s) => a + s.cpu, 0) / arr.length).toFixed(0), cpuMax: arr.reduce((m, s) => Math.max(m, s.cpu), 0), memMaxMb: Math.round(arr.reduce((m, s) => Math.max(m, s.memMb), 0)) }; });
result.postgresConnections = Object.fromEntries([...new Set(pgConns.map((c) => c.phase))].map((ph) => [ph, Math.max(...pgConns.filter((c) => c.phase === ph).map((c) => c.n))]));
writeFileSync(CONFIG.out, JSON.stringify(result, null, 2));

console.log("\n================ RESULTS ================");
console.log("Latency (ms)                                  n     p50    p95    p99    max   status");
for (const [k, v] of Object.entries(result.latency)) console.log(`${k.padEnd(40)} ${String(v.n).padStart(6)} ${String(v.p50).padStart(6)} ${String(v.p95).padStart(6)} ${String(v.p99).padStart(6)} ${String(v.max).padStart(6)}   ${JSON.stringify(v.status)}`);
console.log("\nMessage delivery (every other member of the channel should receive each message live):");
for (const k of ["steadyDelivery", "peakDelivery"]) if (result[k]) console.log(`  ${k.replace("Delivery", "")}: ${result[k].received}/${result[k].expected} delivered (${((100 * result[k].received) / Math.max(1, result[k].expected)).toFixed(2)}%); latency ms ${JSON.stringify(result[k].latency)}`);
console.log("\nServer (docker stats; CPU % is of one core, so 200 = two cores):");
for (const s of result.server) console.log(`  ${s.phase.padEnd(18)} ${s.name.padEnd(10)} cpu avg ${String(s.cpuAvg).padStart(4)}%  max ${String(s.cpuMax).padStart(5)}%  mem max ${s.memMaxMb} MB`);
console.log("\nPostgres connections (max, pool is 10 per process):", JSON.stringify(result.postgresConnections));
console.log(`\nJSON: ${CONFIG.out}`);
process.exit(result.error ? 1 : 0);
