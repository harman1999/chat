import { randomBytes } from "node:crypto";
import Redis from "ioredis";
import { Pool } from "pg";
import { afterAll } from "vitest";
import { solve } from "@server/lib/pow-solve";

export const BASE_URL = process.env.TEST_BASE_URL ?? "http://localhost:3300";
export const MAILPIT_URL = process.env.TEST_MAILPIT_URL ?? "http://localhost:8027";

export const OWNER = { email: "owner@test.helix.invalid", password: "owner-test-password-1" };

/**
 * The address this test file appears to come from. Sign-ins are limited per address,
 * and the app trusts one proxy (X-Forwarded-For), so each file gets its own and
 * cannot spend another's allowance.
 */
const FILE_IP = `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
export const newIp = () => `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

export const unique = (prefix: string) => `${prefix}-${randomBytes(4).toString("hex")}`;

export interface Reply<T = any> {
  status: number;
  data: T;
  headers: Headers;
  /** `name=value` of a session cookie this reply set, if any. */
  cookie: string;
  /** The whole Set-Cookie line. */
  setCookie: string;
}

interface Options {
  body?: unknown;
  /** A raw body (bytes or a stream) instead of JSON. */
  raw?: BodyInit;
  cookie?: string;
  ip?: string;
  origin?: string | null;
  headers?: Record<string, string>;
  /** Sign-in asks for a small puzzle after repeated wrong passwords; by default this answers it, like a browser. Pass false to see the 428. */
  solvePow?: boolean;
}

export async function request(method: string, path: string, options: Options = {}): Promise<Reply> {
  const headers: Record<string, string> = {
    "x-forwarded-for": options.ip ?? FILE_IP,
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
    ...(options.headers ?? {}),
  };
  if (options.cookie) headers.cookie = options.cookie;
  // A browser sends Origin on every change; the app compares it with its own host.
  if (options.origin !== null && method !== "GET" && method !== "HEAD") headers.origin = options.origin ?? BASE_URL;
  let body: BodyInit | undefined;
  if (options.raw !== undefined) body = options.raw;
  else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  let response = await fetch(`${BASE_URL}${path}`, { method, headers, body, redirect: "manual", duplex: "half" } as RequestInit);
  if (response.status === 428 && path === "/api/v1/auth/login" && options.solvePow !== false && options.body) {
    const asked = (await response.json()) as { challenge: { id: string; prefix: string; bits: number } };
    const answered = { ...(options.body as object), pow: { id: asked.challenge.id, nonce: solve(asked.challenge) } };
    response = await fetch(`${BASE_URL}${path}`, { method, headers, body: JSON.stringify(answered), redirect: "manual", duplex: "half" } as RequestInit);
  }
  const text = await response.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON (a page, a file) */
  }
  const setCookie = response.headers.get("set-cookie") ?? "";
  const pair = setCookie.split(";")[0];
  return { status: response.status, data, headers: response.headers, cookie: pair.endsWith("=") ? "" : pair, setCookie };
}

/** A signed-in caller. Every call carries its own session cookie and address. */
export class Client {
  constructor(
    public cookie: string,
    public userId: string,
    public ip: string = FILE_IP,
  ) {}
  call(method: string, path: string, body?: unknown, options: Options = {}) {
    return request(method, `/api/v1${path}`, { body, cookie: this.cookie, ip: this.ip, ...options });
  }
  get = (path: string, options?: Options) => this.call("GET", path, undefined, options);
  post = (path: string, body?: unknown, options?: Options) => this.call("POST", path, body, options);
  put = (path: string, body?: unknown, options?: Options) => this.call("PUT", path, body, options);
  patch = (path: string, body?: unknown, options?: Options) => this.call("PATCH", path, body, options);
  delete = (path: string, options?: Options) => this.call("DELETE", path, undefined, options);
}

export const api = (method: string, path: string, options?: Options) => request(method, `/api/v1${path}`, options);

/** Signs in, or throws with the server's answer. */
export async function signIn(email: string, password: string, extra: Record<string, unknown> = {}, ip = FILE_IP): Promise<Client> {
  const reply = await api("POST", "/auth/login", { body: { email, password, ...extra }, ip });
  if (reply.status !== 200) throw new Error(`Sign-in as ${email} failed: ${reply.status} ${JSON.stringify(reply.data)}`);
  return new Client(reply.cookie, reply.data.user.id, ip);
}

let ownerClient: Promise<Client> | undefined;
/** The workspace owner, signed in once per file. */
export function owner(): Promise<Client> {
  ownerClient ??= signIn(OWNER.email, OWNER.password);
  return ownerClient;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  name: string;
  ip: string;
  signIn: (extra?: Record<string, unknown>) => Promise<Client>;
}

const created: string[] = [];
let roleIds: Promise<Record<string, string>> | undefined;

async function roleId(kind: "owner" | "admin" | "member" | "guest"): Promise<string> {
  roleIds ??= (async () => {
    const boss = await owner();
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    return Object.fromEntries(roles.filter((role) => role.kind).map((role) => [role.kind as string, role.id]));
  })();
  return (await roleIds)[kind];
}

/** Makes a real account through the admin API, and removes it when the file is done. */
export async function createUser(kind: "admin" | "member" | "guest" = "member", name?: string): Promise<TestUser> {
  const boss = await owner();
  const label = unique(kind);
  const email = `${label}@test.helix.invalid`;
  const password = `quiet-harbour-${randomBytes(6).toString("hex")}`;
  const fullName = name ?? `Test ${label}`;
  const made = await boss.post("/admin/users", { email, fullName, password, roleId: await roleId(kind) });
  if (made.status !== 201 && made.status !== 200) throw new Error(`Could not create ${kind}: ${made.status} ${JSON.stringify(made.data)}`);
  created.push(made.data.id);
  const ip = newIp();
  return { id: made.data.id, email, password, name: fullName, ip, signIn: (extra) => signIn(email, password, extra, ip) };
}

/** Removes every account `createUser` made in this file (their sessions, devices, two-factor rows go with them). */
export async function removeCreatedUsers() {
  if (created.length) await db().query(`DELETE FROM users WHERE id = ANY($1)`, [created.splice(0)]);
}
afterAll(removeCreatedUsers);

let pool: Pool | undefined;
export function db(): Pool {
  pool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  return pool;
}
let redis: Redis | undefined;
export function cache(): Redis {
  redis ??= new Redis(process.env.REDIS_URL as string);
  return redis;
}
afterAll(async () => {
  await pool?.end();
  await redis?.quit();
  pool = undefined;
  redis = undefined;
});

/** Clears per-address counters, for a file that signs in a great deal. */
export async function clearAddressLimits() {
  const keys = await cache().keys("ratelimit:*:ip:*");
  if (keys.length) await cache().del(...keys);
}
/** Clears the per-session limits on password-sensitive admin routes (5 per 5 minutes), for files that use them a lot. */
export async function clearPasswordLimits() {
  for (const pattern of ["ratelimit:password:*", "ratelimit:ldap-test:*"]) {
    const keys = await cache().keys(pattern);
    if (keys.length) await cache().del(...keys);
  }
}
/** Clears the failed-attempt and second-factor counters and the alert markers. */
export async function clearSecurityCounters() {
  for (const pattern of ["ratelimit:login:account:*", "ratelimit:login:pow-ip:*", "pow:*", "ratelimit:login:ldap:*", "ratelimit:mfa:*", "secmail:*", "lockalert:*", "lockouts:*"]) {
    const keys = await cache().keys(pattern);
    if (keys.length) await cache().del(...keys);
  }
}

/** Ten wrong passwords for an address: locks the account. */
export async function lockAccount(email: string) {
  for (let i = 0; i < 10; i++) {
    await api("POST", "/auth/login", { body: { email, password: "definitely-wrong-password" }, ip: newIp() });
  }
}

/* ------------------------------ mail catcher ------------------------------ */

export interface Mail {
  id: string;
  to: string[];
  subject: string;
}
export async function mailAvailable(): Promise<boolean> {
  try {
    return (await fetch(`${MAILPIT_URL}/api/v1/messages?limit=1`)).ok;
  } catch {
    return false;
  }
}
export const mailbox = {
  async clear() {
    await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: "DELETE" });
  },
  /** Everything caught so far, after giving the app a moment to send (mail is sent after the response). */
  async all(settleMs = 1500): Promise<Mail[]> {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    const body = (await (await fetch(`${MAILPIT_URL}/api/v1/messages?limit=200`)).json()) as {
      messages: { ID: string; To: { Address: string }[]; Subject: string }[];
    };
    return body.messages.map((message) => ({ id: message.ID, to: message.To.map((to) => to.Address), subject: message.Subject }));
  },
  async text(id: string): Promise<string> {
    return ((await (await fetch(`${MAILPIT_URL}/api/v1/message/${id}`)).json()) as { Text: string }).Text;
  },
  has(mails: Mail[], subject: string | RegExp, to?: string) {
    return mails.some((mail) => (typeof subject === "string" ? mail.subject.includes(subject) : subject.test(mail.subject)) && (!to || mail.to.includes(to)));
  },
};
