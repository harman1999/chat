import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

// The specs create and delete people; they are only safe against the throwaway stack the runner starts.
if (process.env.HELIX_TEST_RUN !== "1") {
  throw new Error("The browser tests must be started with `npm run test:e2e` (they create and delete accounts and are only safe against the throwaway stack).");
}
if (/:5434\//.test(process.env.DATABASE_URL ?? "")) throw new Error("DATABASE_URL points at the development database. Refusing to run.");

export const BASE = process.env.TEST_BASE_URL ?? "http://localhost:3300";
export const OWNER = { email: "owner@test.helix.invalid", password: "owner-test-password-1", name: "Test Owner" };

export const unique = (prefix: string) => `${prefix}-${randomBytes(4).toString("hex")}`;
/** Each browser context appears to come from its own address, so sign-in limits are not shared between specs. */
export const newIp = () => `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

/* ------------------------------------------------------------------ API (to set things up) */

async function api(method: string, path: string, options: { body?: unknown; cookie?: string } = {}) {
  const response = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": newIp(),
      origin: BASE,
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "manual",
  });
  const text = await response.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: response.status, data, cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] };
}

let ownerCookie: Promise<string> | undefined;
async function owner() {
  ownerCookie ??= api("POST", "/auth/login", { body: { email: OWNER.email, password: OWNER.password } }).then((reply) => {
    if (reply.status !== 200) throw new Error(`Could not sign in as the test owner: ${reply.status} ${JSON.stringify(reply.data)}`);
    return reply.cookie;
  });
  return ownerCookie;
}

export interface Person { id: string; email: string; password: string; name: string }
const made: string[] = [];
export async function makePerson(kind: "member" | "admin" | "guest" = "member", channels?: string[]): Promise<Person> {
  const cookie = await owner();
  const roles = (await api("GET", "/admin/roles", { cookie })).data as { id: string; kind: string | null }[];
  const label = unique(kind);
  const person = { email: `${label}@test.helix.invalid`, password: `quiet-harbour-${randomBytes(6).toString("hex")}`, name: `Person ${label}` };
  const reply = await api("POST", "/admin/users", { cookie, body: { email: person.email, fullName: person.name, password: person.password, roleId: roles.find((role) => role.kind === kind)!.id, ...(channels ? { channels } : {}) } });
  if (reply.status !== 201 && reply.status !== 200) throw new Error(`Could not create ${kind}: ${reply.status} ${JSON.stringify(reply.data)}`);
  made.push(reply.data.id);
  return { id: reply.data.id, ...person };
}
export async function removePeople() {
  if (!made.length) return;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try { await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [made.splice(0)]); } finally { await pool.end(); }
}

/* ------------------------------------------------------------------ the browser */

/** A fresh browser context with its own address, so nothing is shared with another person. */
const opened: BrowserContext[] = [];
/** Call once at the top of a spec: closes every browser context the test opened and removes the accounts it made. */
export function cleanUp() {
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close().catch(() => undefined)));
  });
  test.afterAll(removePeople);
}

export async function newPerson(browser: import("@playwright/test").Browser, options: Parameters<import("@playwright/test").Browser["newContext"]>[0] = {}) {
  const context = await browser.newContext({ ...options, extraHTTPHeaders: { "x-forwarded-for": newIp() } });
  opened.push(context);
  const page = await context.newPage();
  return { context, page, watch: watch(page) };
}

/**
 * Everything that should never happen on a healthy page: a script error, a console error, a request the app
 * made that failed or was refused, a Content-Security-Policy violation. `allow` lists URL fragments whose
 * failure is expected (a 401 for the session check on a signed-out page, say).
 */
export function watch(page: Page, allow: (string | RegExp)[] = []) {
  const problems: string[] = [];
  const allowed = (text: string) => allow.some((rule) => (typeof rule === "string" ? text.includes(rule) : rule.test(text)));
  const note = (text: string) => { if (!allowed(text)) problems.push(text); };
  page.on("pageerror", (error) => note(`script error: ${error.message}`));
  page.on("console", (message) => {
    // A failed request is reported below with its address; the console line for it carries none.
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) note(`console error: ${message.text()}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) note(`${response.status()} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
  page.on("requestfailed", (request) => {
    // Navigating away aborts requests in flight; that is not a failure.
    if (request.failure()?.errorText !== "net::ERR_ABORTED") note(`request failed: ${request.method()} ${new URL(request.url()).pathname} (${request.failure()?.errorText})`);
  });
  void page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error(`CSP violation: ${event.violatedDirective} blocked ${event.blockedURI}`);
    });
  });
  return { problems: () => [...problems], expectNone: () => expect(problems, "problems seen by the browser").toEqual([]) };
}

export async function signInUi(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/workspace/);
  await expect(composer(page)).toBeVisible();
}

/** The page's own error message (Next also keeps an empty alert region for screen readers; it is not this). */
export const alertOf = (page: Page) => page.getByRole("alert").filter({ hasText: /\S/ });

export const composer = (page: Page) => page.getByPlaceholder("Type a message...");
export const messageWith = (page: Page, text: string) => page.locator("article[data-message-id]").filter({ hasText: text });
export async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}
export async function signOutUi(page: Page) {
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
}
export async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(1);
}
export type { BrowserContext };

/** A call to the API as the test owner, to set things up or put them back. */
export async function asOwner(method: string, path: string, body?: unknown) {
  return api(method, path, { cookie: await owner(), body });
}
