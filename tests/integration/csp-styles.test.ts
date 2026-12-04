import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { owner, request } from "./helpers";

/** Every page of the app that has a fixed address (no [token] segments). */
function pageRoutes(dir = "src/app", out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "api" || name.startsWith("[")) continue;
      pageRoutes(path, out);
    } else if (name === "page.tsx") {
      out.push(("/" + dir.slice("src/app".length + 1).split(sep).join("/")).replace(/\/$/, "") || "/");
    }
  }
  return out;
}

const hashOf = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

/**
 * The page policy forbids inline styles. A `style="…"` that sneaks into the server's HTML
 * (a library's, or ours) would be silently dropped by the browser — and since React does not
 * repair attributes when it hydrates, the element would stay unstyled. So: every style
 * attribute and style element in the HTML of every page must be one the policy names.
 */
describe("styles in the HTML the server sends", () => {
  const pages = pageRoutes();

  it("finds the pages (a guard against checking nothing)", () => {
    expect(pages.length).toBeGreaterThan(15);
    expect(pages).toContain("/admin/storage");
  });

  it("the policy has no inline-style allowance", async () => {
    const reply = await request("GET", "/login");
    const policy = reply.headers.get("content-security-policy") ?? "";
    expect(policy).toMatch(/style-src 'self' 'nonce-[^']+'/);
    expect(policy).not.toMatch(/style-src[^;]*unsafe-inline/);
    expect(policy).toContain("style-src-attr 'unsafe-hashes'");
    expect(policy).not.toMatch(/style-src-attr[^;]*unsafe-inline/);
  });

  it.each(pages)("%s carries no style the policy would refuse", async (path) => {
    const boss = await owner();
    const reply = await request("GET", path, { cookie: boss.cookie });
    expect([200, 307, 308]).toContain(reply.status);
    if (reply.status !== 200) return;
    const html = String(reply.data);
    const policy = reply.headers.get("content-security-policy") ?? "";
    const nonce = policy.match(/style-src 'self' 'nonce-([^']+)'/)?.[1] ?? "";
    expect(nonce).not.toBe("");

    for (const [, value] of html.matchAll(/\sstyle="([^"]*)"/g)) {
      const decoded = value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
      const attrDirective = policy.split(";").find((part) => part.trim().startsWith("style-src-attr")) ?? "";
      expect(attrDirective, `${path}: style="${decoded}"`).toContain(hashOf(decoded));
    }
    for (const [tag] of html.matchAll(/<style\b[^>]*>/g)) {
      expect(tag, `${path}: ${tag}`).toContain("nonce=");
    }
  });
});
