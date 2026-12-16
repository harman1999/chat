import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { api, clearAddressLimits, clearPasswordLimits, createUser, type Client } from "./helpers";

/**
 * Every API route, found by walking the source tree rather than from a list — so a
 * route added tomorrow is checked without anyone having to remember. Two rules:
 *
 *   1. With no session, a route answers 401 — unless it is listed in PUBLIC below,
 *      with the reason it may be reached without one.
 *   2. Every /admin route refuses an ordinary member with 403.
 */
const ROOT = join(process.cwd(), "src/app/api/v1");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

interface Route {
  method: (typeof METHODS)[number];
  /** The template, e.g. /admin/users/[id]/status */
  template: string;
  /** A callable path, with every [param] filled in. */
  path: string;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : name === "route.ts" ? [full] : [];
  });
}

function discover(): Route[] {
  const routes: Route[] = [];
  for (const file of walk(ROOT)) {
    const template = "/" + relative(ROOT, file).split(sep).slice(0, -1).join("/");
    const source = readFileSync(file, "utf8");
    for (const method of METHODS) {
      if (new RegExp(`export const ${method}\\b`).test(source)) {
        routes.push({ method, template, path: template.replace(/\[[^\]]+\]/g, "x") });
      }
    }
  }
  return routes.sort((a, b) => (a.template + a.method).localeCompare(b.template + b.method));
}

/**
 * Reachable without a session — each for a stated reason. Adding a route here is a
 * decision to make it public; it should be a short, defensible reason.
 */
const PUBLIC: Record<string, string> = {
  "/health": "liveness/readiness probe; reports only whether dependencies answer",
  "/auth/login": "how a session starts; answers the same for every address",
  "/auth/logout": "ending a session that may already have lapsed must not fail",
  "/auth/forgot-password": "starts a reset by email; same answer for every address",
  "/auth/reset-password": "authenticated by the single-use emailed token",
  "/auth/sso/options": "the sign-in page asks whether single sign-on is offered",
  "/auth/sso/start": "begins the provider redirect; a browser navigation",
  "/auth/sso/callback": "the provider's redirect back; authenticated by one-time state",
  "/auth/saml/start": "begins the provider redirect; a browser navigation",
  "/auth/saml/acs": "the provider's POST back; authenticated by the signed response, the state cookie and one-time RelayState",
  "/auth/saml/metadata": "this server's SAML metadata, for the provider's administrator; holds nothing secret",
  "/auth/passkey/options": "starts a passkey sign-in; names nobody, so reveals nothing",
  "/auth/passkey/verify": "finishes a passkey sign-in; authenticated by the signed challenge",
  "/auth/two-factor/passkey-enrol/options": "registering a passkey during a required setup; authenticated by the sign-in challenge",
  "/auth/two-factor/passkey-enrol/finish": "registering a passkey during a required setup; authenticated by the sign-in challenge",
  "/auth/two-factor/passkey/options": "second step of sign-in with a passkey; authenticated by the sign-in challenge",
  "/auth/two-factor/passkey/verify": "second step of sign-in with a passkey; authenticated by the sign-in challenge",
  "/auth/two-factor/verify": "second step of sign-in; authenticated by the sign-in challenge",
  "/auth/two-factor/setup": "forced setup during sign-in; authenticated by the sign-in challenge",
  "/auth/two-factor/enrol": "forced setup during sign-in; authenticated by the sign-in challenge",
  "/join/[token]": "invitation link; authenticated by the token in the address",
  "/hooks/[secret]": "incoming webhook; authenticated by the secret in the address",
  "/hooks/workflow/[secret]": "starts a workflow; authenticated by the secret in the address (a wrong one gets the same 404 as a switched-off one)",
  "/oauth/token": "OAuth token endpoint; authenticated by the client credentials / code",
};

const routes = discover();

describe("route discovery", () => {
  it("finds the API (a guard against this test silently checking nothing)", () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.some((route) => route.template === "/admin/users")).toBe(true);
    expect(routes.some((route) => route.template === "/auth/login")).toBe(true);
  });

  it("lists only public routes that still exist", () => {
    const templates = new Set(routes.map((route) => route.template));
    for (const template of Object.keys(PUBLIC)) expect(templates.has(template), `${template} is listed as public but is gone`).toBe(true);
  });
});

describe("with no session", () => {
  beforeAll(clearAddressLimits);

  const protectedRoutes = routes.filter((route) => !(route.template in PUBLIC));
  it.each(protectedRoutes.map((route) => [`${route.method} ${route.template}`, route] as const))("refuses %s with 401", async (_name, route) => {
    const hasBody = route.method !== "GET" && route.method !== "DELETE";
    const reply = await api(route.method, route.path, { body: hasBody ? {} : undefined, ip: `10.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}.9` });
    expect(reply.status).toBe(401);
  });
});

describe("as an ordinary member", () => {
  let member: Client;
  beforeAll(async () => {
    await clearAddressLimits();
    member = await (await createUser("member")).signIn();
  });

  const adminRoutes = routes.filter((route) => route.template.startsWith("/admin/"));
  it.each(adminRoutes.map((route) => [`${route.method} ${route.template}`, route] as const))("is refused %s with 403", async (_name, route) => {
    const hasBody = route.method !== "GET" && route.method !== "DELETE";
    await clearPasswordLimits(); // one session asks about every route; the per-session limit is not what is being tested
    const reply = await member.call(route.method, route.path, hasBody ? {} : undefined);
    expect(reply.status).toBe(403);
  });
});
