import { describe, expect, it } from "vitest";
import { api, BASE_URL } from "./helpers";

async function page(path: string) {
  const response = await fetch(`${BASE_URL}${path}`, { headers: { "x-forwarded-for": "10.9.9.9" } });
  return { response, html: await response.text() };
}
const policy = (response: Response) => response.headers.get("content-security-policy") ?? "";
const directive = (value: string, name: string) => value.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name} `)) ?? "";
const nonceOf = (value: string) => /'nonce-([^']+)'/.exec(value)?.[1] ?? "";

describe("page security headers", () => {
  it("scripts need this response's nonce — no 'unsafe-inline', no eval", async () => {
    const { response } = await page("/login");
    const scripts = directive(policy(response), "script-src");
    expect(nonceOf(scripts)).not.toBe("");
    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts).not.toContain("unsafe-inline");
    expect(scripts).not.toContain("unsafe-eval");
  });

  it("uses a different nonce on every response", async () => {
    const nonces = new Set<string>();
    for (let i = 0; i < 5; i++) nonces.add(nonceOf(policy((await page("/login")).response)));
    expect(nonces.size).toBe(5);
  });

  it("puts that nonce on EVERY inline script and external script in the page", async () => {
    for (const path of ["/login", "/forgot-password", "/reset-password?token=x", "/design-system"]) {
      const { response, html } = await page(path);
      const nonce = nonceOf(policy(response));
      const tags = [...html.matchAll(/<script\b([^>]*)>/g)].map((match) => match[1]);
      expect(tags.length, path).toBeGreaterThan(0);
      for (const attributes of tags) expect(attributes, `${path}: <script ${attributes.slice(0, 60)}>`).toContain(`nonce="${nonce}"`);
    }
  });

  it("refuses framing, plugins, foreign form targets and a foreign <base>", async () => {
    const value = policy((await page("/login")).response);
    for (const rule of ["frame-ancestors 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "default-src 'self'"]) {
      expect(value).toContain(rule);
    }
  });

  it("sends the standard protections and no server banner", async () => {
    const { response } = await page("/login");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("permissions-policy")).toMatch(/camera=\(self\)/);
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response.headers.get("strict-transport-security")).toMatch(/max-age=\d{7,}/);
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("is rendered per request, never built ahead of time (a built page could not carry a nonce)", async () => {
    const { response } = await page("/forgot-password");
    expect(response.headers.get("x-nextjs-prerender")).toBeNull();
    expect(response.headers.get("x-nextjs-cache")).not.toBe("HIT");
  });
});

describe("the front door", () => {
  it("sends people on to the app with a bare redirect, not a page that carries a document along", async () => {
    const response = await fetch(`${BASE_URL}/`, { redirect: "manual" });
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "", BASE_URL).pathname).toBe("/workspace");
    expect((await response.text()).length).toBeLessThan(400);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("API response headers", () => {
  it("are never cached and cannot run anything if a browser ever rendered one", async () => {
    const reply = await api("GET", "/health");
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(reply.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
    expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
    expect(reply.headers.get("x-powered-by")).toBeNull();
  });

  it("do not carry a page policy, which would let scripts run", async () => {
    const reply = await api("GET", "/auth/me");
    expect(reply.headers.get("content-security-policy")).not.toMatch(/script-src/);
  });
});
