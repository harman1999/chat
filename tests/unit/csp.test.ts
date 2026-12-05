import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALLOWED_STYLE_ATTRIBUTE_HASHES, ALLOWED_STYLE_ATTRIBUTES, buildPageCsp, SONNER_STYLE_HASH } from "@/lib/csp";

const directive = (policy: string, name: string) =>
  policy.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name} `)) ?? "";

describe("page Content-Security-Policy", () => {
  const production = buildPageCsp({ nonce: "abc123", isProduction: true, socketOrigin: "wss://chat.example.com" });

  it("allows scripts only with this request's nonce — never 'unsafe-inline' or eval", () => {
    const scripts = directive(production, "script-src");
    expect(scripts).toContain("'nonce-abc123'");
    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts).not.toContain("unsafe-inline");
    expect(scripts).not.toContain("unsafe-eval");
  });

  it("allows eval in development only (React's debugging tools)", () => {
    expect(directive(buildPageCsp({ nonce: "n", isProduction: false }), "script-src")).toContain("'unsafe-eval'");
  });

  it("uses a different nonce when given one", () => {
    expect(buildPageCsp({ nonce: "other", isProduction: true })).toContain("'nonce-other'");
    expect(buildPageCsp({ nonce: "other", isProduction: true })).not.toContain("abc123");
  });

  it("lets the page register its own service worker and manifest, and nothing else", () => {
    expect(production).toContain("worker-src 'self'");
    expect(production).toContain("manifest-src 'self'");
  });

  it("refuses framing, plugins and foreign base/form targets", () => {
    for (const rule of ["frame-ancestors 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "default-src 'self'"]) {
      expect(production).toContain(rule);
    }
  });

  it("lets the browser reach only itself and the realtime gateway", () => {
    const connect = directive(production, "connect-src");
    expect(connect).toContain("'self'");
    expect(connect).toContain("wss://chat.example.com");
    expect(connect).not.toContain("*");
    expect(directive(buildPageCsp({ nonce: "n", isProduction: true }), "connect-src")).toBe("connect-src 'self'");
  });

  describe("styles", () => {
    it("allow no inline styles in production: not as elements without the nonce or a hash, and not as attributes at all", () => {
      const styles = directive(production, "style-src");
      expect(styles).toContain("'nonce-abc123'");
      expect(styles).not.toContain("unsafe-inline");
      // Attributes: only a few fixed strings Radix writes on the server, each by hash.
      const attributes = directive(production, "style-src-attr");
      expect(attributes.startsWith("style-src-attr 'unsafe-hashes' 'sha256-")).toBe(true);
      expect(attributes).not.toContain("unsafe-inline");
    });

    it("keep inline styles in development, where the dev server injects its own", () => {
      const dev = buildPageCsp({ nonce: "n", isProduction: false });
      expect(directive(dev, "style-src")).toContain("'unsafe-inline'");
    });

    it("name the toast library's stylesheet by the hash of what is installed (fails when sonner changes its CSS)", () => {
      const source = readFileSync("node_modules/sonner/dist/index.mjs", "utf8");
      const start = source.indexOf('__insertCSS("') + '__insertCSS("'.length;
      let end = start;
      while (source[end] !== '"') end += source[end] === "\\" ? 2 : 1;
      const css = JSON.parse(`"${source.slice(start, end)}"`) as string;
      expect(css.length).toBeGreaterThan(1000);
      expect(`sha256-${createHash("sha256").update(css).digest("base64")}`).toBe(SONNER_STYLE_HASH);
      expect(directive(production, "style-src")).toContain(`'${SONNER_STYLE_HASH}'`);
    });

    it("name each allowed style attribute by the hash of its text (and nothing else)", () => {
      const computed = Object.values(ALLOWED_STYLE_ATTRIBUTES).map((text) => `sha256-${createHash("sha256").update(text).digest("base64")}`);
      expect(ALLOWED_STYLE_ATTRIBUTE_HASHES).toEqual(computed);
      expect(directive(production, "style-src-attr").match(/'sha256-/g)).toHaveLength(computed.length);
    });
  });
});
