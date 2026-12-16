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
  // BASE may list several web processes, comma separated; each person is given one of them for good (like a balancer would).
  bases: env("BASE", "http://127.0.0.1:13000").split(",").map((b) => b.trim()).filter(Boolean),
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
  // Phases: "core" is the original run (sign-in, live connections, chat, gateway restart). The rest need
  // PHASES=search,upload,soak (any mix); they sign people in themselves and skip the core run.
  phases: new Set(env("PHASES", "core").split(",").map((s) => s.trim()).filter(Boolean)),
  corpus: Number(env("CORPUS", 300000)),      // messages of history to put in before searching
  searchThink: Number(process.env.SEARCH_THINK_MS ?? 10_000),
  searchesPerUser: Number(env("SEARCHES", 5)),
  uploadUsers: Number(env("UPLOAD_USERS", 100)),
  bigUploads: Number(env("BIG_UPLOADS", 10)),   // simultaneous large files
  bigMb: Number(env("BIG_MB", 20)),
  soakSec: Number(env("SOAK_SEC", 600)),
  searchEvery: Number(env("SOAK_SEARCH_EVERY", 180)),
  soakMean: Number(env("SOAK_MEAN", 45)),
  openSpreadSec: Number(env("OPEN_SPREAD", 300)),
  soakGeneral: Number(env("SOAK_GENERAL", 0.5)),   // share of soak messages posted in #general (everyone's channel); real life: rare
  calls: Number(env("CALLS", 0)),                  // soak: this many small calls going on at once (CALL_SIZE people each)
  callSize: Number(env("CALL_SIZE", 4)),
  callSec: Number(env("CALL_SEC", 90)),
  photos: Number(env("SOAK_PHOTOS", 50)),          // soak: this many people send a picture now and then
  photoKb: Number(env("SOAK_PHOTO_KB", 100)),
  photoEvery: Number(env("SOAK_PHOTO_EVERY", 240)),
  password: "load-test-password-1",
};
// STEADY_ONLY=1: a normal working day instead of stress: no sign-in rush from one address, no busy
// minute, no gateway restart, and people open the app spread over OPEN_SPREAD seconds.
const STEADY_ONLY = env("STEADY_ONLY", "") === "1";
const baseOf = (who) => CONFIG.bases[who % CONFIG.bases.length];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ip = (i) => `10.${50 + Math.floor(i / 60000)}.${Math.floor(i / 250) % 240}.${(i % 250) + 1}`;

/* ------------------------------ measurement ------------------------------ */
const stats = {}; // label -> { ms: [], status: {} }
function record(label, ms, status) {
  const s = (stats[label] ??= { ms: [], at: [], status: {} });
  s.ms.push(ms);
  s.at.push(Date.now());
  s.status[status] = (s.status[status] ?? 0) + 1;
}
const pct = (arr, p) => { if (!arr.length) return null; const a = [...arr].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))]); };
const summary = (arr) => ({ n: arr.length, p50: pct(arr, 50), p95: pct(arr, 95), p99: pct(arr, 99), max: arr.length ? Math.round(arr.reduce((m, x) => (x > m ? x : m), -Infinity)) : null });

async function http(method, path, { cookie, who = 0, body, label, headers = {} } = {}) {
  const t = performance.now();
  let status = 0, data = null, setCookie = "";
  try {
    const res = await fetch(baseOf(who) + "/api/v1" + path, {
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
      samples.push({ t: Date.now(), phase, name: name.replace(/^.*?-(\w+)-1$/, "$1"), cpu: parseFloat(cpu), memMb: parseFloat(m[1]) * (m[2] === "GiB" ? 1024 : m[2] === "KiB" ? 1 / 1024 : 1) });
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
  // /users stops short of a thousand people, so ask the throwaway database for the rest of the load accounts.
  if (CONFIG.users > 500) {
    for (const row of psql(`SELECT id || ',' || email FROM users WHERE email LIKE 'load%@load.test'`).split("\n").filter(Boolean)) {
      const [id, email] = row.split(",");
      if (!existing.has(email)) existing.set(email, { id, email });
    }
  }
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
    let r = await http("POST", "/auth/login", { body: { email: p.email, password: CONFIG.password }, who: p.i, label: "login (own address)" });
    // Busy (503): a person tries again a few seconds later, so the test does too (LOGIN_RETRY=0 to ask once).
    for (let again = 0; r.status === 503 && again < (env("LOGIN_RETRY", "1") === "0" ? 0 : 6); again++) {
      await sleep((Number(r.retryAfter) || 2) * 1000 * (1 + again) + Math.random() * 2000);
      r = await http("POST", "/auth/login", { body: { email: p.email, password: CONFIG.password }, who: p.i, label: "login (own address, asked again)" });
    }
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
    if (p.ws?.readyState === WebSocket.OPEN) opened++;
    else failed++;
  })()));
  console.log(`  open: ${opened}, failed: ${failed}`);
}

const sentMsgs = new Map(); // message id -> { phase, expected }
const got = new Map(); // message id -> Set of receivers
let dupEvents = 0;
const latencyByPhase = {};
function openSocket(p, label) {
  if (!p.cookie) return Promise.resolve(false); // never signed in (counted in the sign-in numbers)
  return new Promise((resolve) => {
    const t = performance.now();
    const ws = new WebSocket(CONFIG.wsUrl, { headers: { cookie: p.cookie, origin: CONFIG.origin } });
    let done = false;
    const finish = (ok) => { if (done) return; done = true; if (label) record(label, performance.now() - t, ok ? "open" : "failed"); resolve(ok); };
    ws.on("open", () => { p.ws = ws; p.connectedAt = Date.now(); finish(true); });
    ws.on("error", () => finish(false));
    ws.on("close", () => { if (p.ws === ws) p.ws = null; p.onClose?.(); finish(false); });
    ws.on("message", (raw) => {
      const text = raw.toString();
      if (p.onCall && text.includes('"call.')) p.onCall(text);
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
    // STEADY_ONLY: people arrive over OPEN_SPREAD seconds instead of all in the same second.
    if (STEADY_ONLY) await sleep(Math.random() * CONFIG.openSpreadSec * 1000);
    const opened = performance.now();
    // Like the app: a read that is told "busy" (503) asks again after the wait it was given (2 s), a little longer each time, with some chance added (see
    // src/services/http.ts). RUSH_RETRY=0 asks once, as the app used to.
    const tries = env("RUSH_RETRY", "1") === "0" ? 0 : 4;
    const get = async (path, label) => {
      let r = await http("GET", path, { cookie: p.cookie, who: p.i, label });
      for (let attempt = 1; r.status === 503 && attempt <= tries; attempt++) {
        await sleep(2000 * attempt + Math.random() * 3000);
        r = await http("GET", path, { cookie: p.cookie, who: p.i, label: `${label} (asked again)` });
      }
      return r;
    };
    // The app now opens with one request (OPENING=separate makes the eight it used to, to compare).
    if (process.env.OPENING !== "separate") {
      const first = await get("/bootstrap", "GET /bootstrap (everything the app opens with)");
      const second = await get(`/channels/${p.channelIds[0]}/messages`, "GET channel messages");
      record("OPENING: person has the app open", performance.now() - opened, first.status === 200 && second.status === 200 ? "ok" : `failed ${first.status}/${second.status}`);
      return;
    }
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

async function chat(name, seconds, meanSec, generalShare = CONFIG.soakGeneral) {
  phase = name;
  console.log(`▸ phase: ${name}: each person posts about every ${meanSec}s for ${seconds}s (${(people.length / meanSec).toFixed(0)} messages/s overall)`);
  const end = Date.now() + seconds * 1000;
  let sent = 0;
  await Promise.all(people.map(async (p) => {
    await sleep(Math.random() * meanSec * 1000);
    while (Date.now() < end) {
      // channelIds[0] is #general (everyone), [1] is the person's own channel. generalShare is how often they post in #general.
      const chId = p.channelIds[Math.random() < generalShare ? 0 : 1];
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ event: "typing.started", payload: { channelId: chId } }));
      await sleep(600);
      const t = Date.now();
      const r = await http("POST", `/channels/${chId}/messages`, { cookie: p.cookie, who: p.i, label: "POST message", body: { body: `hello from load test LT:${t}:${p.i}` } });
      if ((r.status === 201 || r.status === 200) && r.data?.id) {
        sent++;
        sentMsgs.set(r.data.id, { phase: name, expected: chId === p.channelIds[0] ? people.length - 1 : people.filter((q) => q.i % CONFIG.channels === p.i % CONFIG.channels).length - 1 });
      }
      // The wait to the next message is random (some are very long); never wait past the end of the phase.
      await sleep(Math.min(-Math.log(1 - Math.random()) * meanSec * 1000, Math.max(0, end - Date.now()) + 1));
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

/* ------------------------------ search ------------------------------ */
const psql = (sql) => execFileSync("docker", ["exec", "-i", `${CONFIG.project}-postgres-1`, "psql", "-U", "helix", "-d", "helix", "-Atq", "-v", "ON_ERROR_STOP=1"], { input: sql, timeout: 600_000, maxBuffer: 1 << 26 }).toString().trim();

/**
 * A realistic history to search: CORPUS messages over a year, spread over the load channels, in which a
 * "common" word is in ~30 % of them, a "middling" one in ~3 % and a rare one in ~0.02 % — so the same
 * query shape is tried at three very different result sizes.
 */
async function seedCorpus() {
  if (!CONFIG.corpus) return;
  phase = "seed-corpus";
  const have = Number(psql(`SELECT count(*) FROM messages WHERE id LIKE 'seed_%'`));
  if (have >= CONFIG.corpus) { console.log(`▸ search history already has ${have} messages`); return; }
  console.log(`▸ seeding ${CONFIG.corpus - have} messages of history (direct SQL)`);
  psql(`
    WITH ch AS (SELECT array_agg(id) a FROM channels WHERE name LIKE 'load-ch-%' OR name = 'general'),
         us AS (SELECT array_agg(id) a FROM users WHERE email LIKE 'load%@load.test'),
         ph AS (SELECT ARRAY['standup notes for the week','can someone review my pull request','lunch is at noon','the build is green again','customer asked about invoices','please update the ticket','new design looks great','reminder about the offsite','thanks for the quick fix','I will look at it after the call','sharing the slides from yesterday','who owns this service','rolling back the change','tests are flaky on main','happy friday everyone','quarterly planning starts monday'] p)
    INSERT INTO messages (id, channel_id, author_id, body, created_at)
    SELECT 'seed_' || g,
           ch.a[1 + (g % cardinality(ch.a))],
           us.a[1 + (g % cardinality(us.a))],
           ph.p[1 + floor(random() * 16)::int]
             || CASE WHEN random() < 0.30 THEN ' deploy' ELSE '' END
             || CASE WHEN random() < 0.03 THEN ' postmortem' ELSE '' END
             || CASE WHEN random() < 0.0002 THEN ' zebrafish' ELSE '' END,
           now() - random() * interval '365 days'
    FROM generate_series(${have + 1}, ${CONFIG.corpus}) g, ch, us, ph
    ON CONFLICT DO NOTHING;
    ANALYZE messages;`);
  console.log(`  history now ${psql(`SELECT count(*) FROM messages`)} messages`);
}

const SEARCHES = [
  ["search: a word in ~30% of messages", "deploy"],
  ["search: a word in ~3% of messages", "postmortem"],
  ["search: a rare word", "zebrafish"],
  ["search: a phrase", '"pull request"'],
  ["search: two words", "build green"],
  ["search: a person's name", "Load User 4"],
  ["search: nothing matches", "qwertyuiop"],
];
async function searchPhase() {
  phase = "search";
  const per = CONFIG.searchesPerUser;
  console.log(`▸ phase: search — all ${people.length} people at once, ${per} searches each, over ${psql(`SELECT count(*) FROM messages WHERE deleted_at IS NULL`)} messages`);
  await Promise.all(people.map(async (p) => {
    await sleep(Math.random() * CONFIG.searchThink); // not everyone starts in the same instant
    for (let k = 0; k < per; k++) {
      const [label, q] = SEARCHES[(p.i + k) % SEARCHES.length];
      await http("GET", `/search?q=${encodeURIComponent(q)}`, { cookie: p.cookie, who: p.i, label });
      await sleep(CONFIG.searchThink * (0.5 + Math.random())); // people read the results before searching again
    }
  }));
}

/* ------------------------------ uploads ------------------------------ */
import { randomBytes } from "node:crypto";
async function uploadOne(p, bytes, label) {
  const name = `load-${p.i}-${Date.now()}.bin`;
  const ticket = await http("POST", "/files/upload-ticket", { cookie: p.cookie, who: p.i, label: `${label}: ticket`, body: { fileName: name, mimeType: "application/octet-stream", sizeBytes: bytes.length } });
  if (ticket.status !== 200 && ticket.status !== 201) return { ok: false, step: "ticket", status: ticket.status };
  const t = performance.now();
  let status = 0;
  try {
    const res = await fetch(baseOf(p.i) + ticket.data.uploadUrl, { method: "PUT", headers: { "x-forwarded-for": ip(p.i), origin: CONFIG.origin, cookie: p.cookie, "content-type": "application/octet-stream" }, body: bytes, signal: AbortSignal.timeout(120_000) });
    status = res.status; await res.text();
  } catch (e) { status = e.name === "TimeoutError" ? "timeout" : "error"; }
  record(`${label}: upload`, performance.now() - t, status);
  if (status !== 204 && status !== 200) return { ok: false, step: "put", status };
  const d = performance.now();
  let got = 0, dstatus = 0;
  try {
    const res = await fetch(baseOf(p.i) + ticket.data.uploadUrl, { headers: { "x-forwarded-for": ip(p.i), origin: CONFIG.origin, cookie: p.cookie }, signal: AbortSignal.timeout(120_000) });
    dstatus = res.status; got = (await res.arrayBuffer()).byteLength;
  } catch (e) { dstatus = e.name === "TimeoutError" ? "timeout" : "error"; }
  record(`${label}: download`, performance.now() - d, dstatus);
  return { ok: got === bytes.length, step: "get", status: dstatus, got, want: bytes.length };
}
const uploadFailures = [];
async function uploadPhase() {
  phase = "upload-burst";
  const n = Math.min(CONFIG.uploadUsers, people.length);
  console.log(`▸ phase: uploads — ${n} people each send a file at once (about 70% small screenshots, 25% 1 MB, 5% 8 MB), then fetch it back`);
  const results = await Promise.all(people.slice(0, n).map(async (p) => {
    const roll = Math.random();
    const [label, size] = roll < 0.7 ? ["upload 50 KB", 50_000] : roll < 0.95 ? ["upload 1 MB", 1_000_000] : ["upload 8 MB", 8_000_000];
    const r = await uploadOne(p, randomBytes(size), label);
    if (!r.ok) uploadFailures.push({ label, ...r });
    return r;
  }));
  console.log(`  ${results.filter((r) => r.ok).length}/${n} uploaded and fetched back intact`);

  phase = "upload-big";
  const big = Math.min(CONFIG.bigUploads, people.length);
  console.log(`▸ phase: ${big} people upload a ${CONFIG.bigMb} MB file at the same moment (watch the web server's memory)`);
  const body = randomBytes(CONFIG.bigMb * 1024 * 1024);
  const bigResults = await Promise.all(people.slice(100, 100 + big).map(async (p) => {
    const r = await uploadOne(p, body, `upload ${CONFIG.bigMb} MB`);
    if (!r.ok) uploadFailures.push({ label: `${CONFIG.bigMb} MB`, ...r });
    return r;
  }));
  console.log(`  ${bigResults.filter((r) => r.ok).length}/${big} ok`);
}

/* ------------------------------ soak ------------------------------ */
const soakLat = []; // { t, label, ms, status } for the requests made during the soak
let soakStart = 0;
/** One call per channel (up to CALLS of them), CALL_SIZE people each (at most 8: the product's limit). */
function callGroups() {
  const groups = [];
  // A channel has one call (at most 8 people), so at most one group per channel.
  if (CONFIG.calls > CONFIG.channels) console.log(`  note: CALLS=${CONFIG.calls} but a channel has one call, so only ${CONFIG.channels} calls (one per channel) will run`);
  for (let k = 0; k < Math.min(CONFIG.calls, CONFIG.channels); k++) {
    const c = k;
    const members = [];
    for (let j = 0; j < Math.min(CONFIG.callSize, 8); j++) { const p = people[c + CONFIG.channels * j]; if (p) members.push(p); }
    if (members.length >= 2) groups.push(members);
  }
  return groups;
}

/** One group, over and over: everyone joins, swaps an offer, an answer and a burst of connection candidates, stays a while, leaves. */
async function callLoop(members, end) {
  const chId = members[0].channelIds[1];
  const send = (p, event, payload) => { if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ event, payload })); };
  while (Date.now() < end) {
    await sleep(Math.random() * 20_000);
    if (Date.now() >= end) break;
    const joinSent = new Map();
    for (const p of members) {
      p.onCall = (text) => {
        let f; try { f = JSON.parse(text); } catch { return; }
        if (f.event === "call.state" && joinSent.has(p.i)) { record("call: join to first state", Date.now() - joinSent.get(p.i), "ok"); joinSent.delete(p.i); }
        else if (f.event === "call.error") record("call: join", 0, `error:${f.payload?.code}`);
        else if (f.event === "call.signal") {
          const d = f.payload?.data ?? {};
          const t = d.type ? Number(String(d.sdp).split(":")[0]) : d.candidate?.t;
          if (t) record("call: signal delivery", Date.now() - t, "ok");
        }
      };
      joinSent.set(p.i, Date.now());
      send(p, "call.join", { channelId: chId });
    }
    await sleep(1500);
    // offer + answer (about 3 KB of session description each way), then 15 connection candidates per pair over ~8 s
    for (const a of members) for (const b of members) if (a !== b) send(a, "call.signal", { channelId: chId, to: b.id, data: { type: a.i < b.i ? "offer" : "answer", sdp: `${Date.now()}:${"v=0 ".repeat(750)}` } });
    for (let r = 0; r < 15; r++) {
      await sleep(500);
      for (const a of members) for (const b of members) if (a !== b) send(a, "call.signal", { channelId: chId, to: b.id, data: { candidate: { c: "candidate:1 1 udp 2113937151 192.0.2.1 54321 typ host", t: Date.now() } } });
    }
    const stop = Date.now() + CONFIG.callSec * 1000;
    while (Date.now() < stop && Date.now() < end) await sleep(1000);
    for (const p of members) { send(p, "call.leave", { channelId: chId }); p.onCall = null; }
    await sleep(10_000 + Math.random() * 40_000);
  }
}

async function soak() {
  soakStart = Date.now();
  console.log(`▸ phase: soak — ${CONFIG.soakSec}s of ordinary use by ${people.length} people (messages every ~${CONFIG.soakMean}s, searches, the odd upload, connections dropping and returning)`);
  const startSockets = people.filter((p) => p.ws?.readyState === WebSocket.OPEN).length;
  const end = Date.now() + CONFIG.soakSec * 1000;
  const extras = Promise.all([
    // searches
    // (SOAK_SEARCH_EVERY: mean seconds between one person's searches, 180 by default; 0 = nobody searches)
    ...people.map(async (p) => {
      while (CONFIG.searchEvery > 0 && Date.now() < end) {
        await sleep(CONFIG.searchEvery * 1000 * (0.33 + Math.random() * 1.33));
        if (Date.now() >= end) break;
        const [label, q] = SEARCHES[Math.floor(Math.random() * SEARCHES.length)];
        const r = await http("GET", `/search?q=${encodeURIComponent(q)}`, { cookie: p.cookie, who: p.i, label: "soak " + label });
        soakLat.push({ t: Date.now(), label: "search", ms: r.ms, status: r.status });
      }
    }),
    // a small upload now and then
    ...people.slice(0, Math.min(CONFIG.photos, people.length)).map(async (p) => {
      while (Date.now() < end) {
        await sleep(CONFIG.photoEvery * 1000 * (0.5 + Math.random()));
        if (Date.now() >= end) break;
        await uploadOne(p, randomBytes(CONFIG.photoKb * 1000), `soak upload ${CONFIG.photoKb} KB`);
      }
    }),
    // small calls (signalling only: the picture and sound go between the people's browsers, not through the server)
    ...callGroups().map((members) => callLoop(members, end)),
    // connections dropping and coming back (a laptop lid, a tunnel)
    (async () => {
      while (Date.now() < end) {
        await sleep(30_000);
        for (const p of people.filter(() => Math.random() < 0.05)) { try { p.ws?.terminate(); } catch { /* gone */ } await sleep(500 + Math.random() * 2000); await openSocket(p, "soak ws reconnect"); }
      }
    })(),
  ]);
  const sent = await chat("soak", CONFIG.soakSec, CONFIG.soakMean, CONFIG.soakGeneral);
  await extras;
  return { sent, socketsAtStart: startSockets, socketsAtEnd: people.filter((p) => p.ws?.readyState === WebSocket.OPEN).length };
}

/** Memory of each container through a phase: the average of its first and last fifth, and what that is per hour. */
function memoryTrend(ph) {
  const out = {};
  for (const name of [...new Set(samples.filter((s) => s.phase === ph).map((s) => s.name))]) {
    const own = samples.filter((s) => s.phase === ph && s.name === name).sort((a, b) => a.t - b.t);
    if (own.length < 10) continue;
    const k = Math.max(1, Math.floor(own.length / 5));
    const avg = (arr) => arr.reduce((a, s) => a + s.memMb, 0) / arr.length;
    const first = avg(own.slice(0, k)), last = avg(own.slice(-k));
    const hours = (own[own.length - 1].t - own[0].t) / 3_600_000;
    out[name] = { firstFifthMb: Math.round(first), lastFifthMb: Math.round(last), growthMbPerHour: hours > 0 ? Math.round((last - first) / hours) : null, peakMb: Math.round(Math.max(...own.map((s) => s.memMb))) };
  }
  return out;
}

/* ------------------------------ run ------------------------------ */
const result = { config: { ...CONFIG, ownerPassword: undefined, password: undefined }, startedAt: new Date().toISOString() };
const statsProc = startStatsStream();
const sampling = pgSampler();
try {
  await setup();
  await loginStorm();
  if (CONFIG.phases.has("core")) {
    if (!STEADY_ONLY) result.nat = await natLogin();
    if (env("ONLY", "") === "login") throw new Error("ONLY=login: stopping after the sign-in phases (not an error)");
    await sleep(2000);
    await connectAll();
    await pageLoads();
    result.steadySent = await chat("steady-chat", CONFIG.steadySec, CONFIG.steadyMeanSec);
    const steadyHeld = people.filter((p) => p.ws?.readyState === WebSocket.OPEN).length;
    result.socketsHeldAfterSteady = steadyHeld;
    if (!STEADY_ONLY) {
      result.peakSent = await chat("peak-chat", CONFIG.peakSec, CONFIG.peakMeanSec);
      result.socketsHeldAfterPeak = people.filter((p) => p.ws?.readyState === WebSocket.OPEN).length;
      result.restart = await gatewayRestart();
    }
  }
  if (CONFIG.phases.has("search")) {
    await seedCorpus();
    await searchPhase();
  }
  if (CONFIG.phases.has("upload")) {
    await uploadPhase();
    result.uploadFailures = uploadFailures.slice(0, 20);
    result.uploadMemory = { burst: memoryTrend("upload-burst"), big: memoryTrend("upload-big") };
  }
  if (CONFIG.phases.has("soak")) {
    if (!CONFIG.phases.has("core")) { await sleep(1000); await connectAll(); }
    result.soak = await soak();
    result.soak.memory = memoryTrend("soak");
  }
} catch (e) {
  console.error("\nLOAD TEST ABORTED:", e.message);
  result.error = e.message;
}
for (const ph of ["steady-chat", "peak-chat", "soak"]) {
  let expected = 0, received = 0;
  for (const [id, m] of sentMsgs) if (m.phase === ph) { expected += m.expected; received += Math.min(m.expected, got.get(id)?.size ?? 0); }
  result[ph === "steady-chat" ? "steadyDelivery" : ph === "peak-chat" ? "peakDelivery" : "soakDelivery"] = { expected, received, duplicates: undefined, latency: summary(latencyByPhase[ph] ?? []) };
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
for (const k of ["steadyDelivery", "peakDelivery", "soakDelivery"]) if (result[k] && result[k].expected) console.log(`  ${k.replace("Delivery", "")}: ${result[k].received}/${result[k].expected} delivered (${((100 * result[k].received) / Math.max(1, result[k].expected)).toFixed(2)}%); latency ms ${JSON.stringify(result[k].latency)}`);
console.log("\nServer (docker stats; CPU % is of one core, so 200 = two cores):");
for (const s of result.server) console.log(`  ${s.phase.padEnd(18)} ${s.name.padEnd(10)} cpu avg ${String(s.cpuAvg).padStart(4)}%  max ${String(s.cpuMax).padStart(5)}%  mem max ${s.memMaxMb} MB`);
if (result.soak) {
  console.log(`\nSoak (${CONFIG.soakSec}s): ${result.soak.sent} messages; live connections ${result.soak.socketsAtStart} at the start, ${result.soak.socketsAtEnd} at the end`);
  // Does it get slower the longer it runs? The same request, first third of the soak against the last third.
  const s = stats["POST message"];
  if (s && soakStart) {
    const inSoak = s.at.map((t, k) => ({ t, ms: s.ms[k] })).filter((x) => x.t >= soakStart);
    const n = Math.floor(inSoak.length / 3);
    if (n >= 10) {
      const first = inSoak.slice(0, n).map((x) => x.ms), last = inSoak.slice(-n).map((x) => x.ms);
      result.soak.postDrift = { firstThird: summary(first), lastThird: summary(last) };
      console.log(`  POST message latency  first third p50 ${pct(first, 50)} ms, p95 ${pct(first, 95)} ms   ->   last third p50 ${pct(last, 50)} ms, p95 ${pct(last, 95)} ms`);
    }
  }
  console.log("  memory (average of the first and last fifth of the soak; growth per hour):");
  for (const [name, m] of Object.entries(result.soak.memory)) console.log(`    ${name.padEnd(10)} ${String(m.firstFifthMb).padStart(5)} MB -> ${String(m.lastFifthMb).padStart(5)} MB   ${m.growthMbPerHour >= 0 ? "+" : ""}${m.growthMbPerHour} MB/h   peak ${m.peakMb} MB`);
}
if (result.uploadMemory) {
  console.log("\nUpload memory (MB, peak per container):");
  for (const [ph, m] of Object.entries(result.uploadMemory)) console.log(`  ${ph.padEnd(6)} ${Object.entries(m).map(([n, v]) => `${n} ${v.peakMb}`).join("   ")}`);
  if (uploadFailures.length) console.log(`  FAILED uploads (${uploadFailures.length}):`, JSON.stringify(uploadFailures.slice(0, 5)));
}
console.log("\nPostgres connections (max, pool is 10 per process):", JSON.stringify(result.postgresConnections));
console.log(`\nJSON: ${CONFIG.out}`);
writeFileSync(CONFIG.out, JSON.stringify(result, null, 2)); // again, now with the figures worked out in the report
process.exit(result.error ? 1 : 0);
