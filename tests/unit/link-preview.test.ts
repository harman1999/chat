import { describe, expect, it } from "vitest";
import { extractUrls, mayPreview, parseMeta } from "@server/lib/link-preview";

describe("addresses in a message", () => {
  it("finds the first three, once each, without trailing punctuation or fragments", () => {
    expect(extractUrls("see https://example.com/a, and (https://example.com/b). Also https://example.com/a#x and <https://example.org/c|the c page>!")).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.org/c",
    ]);
    expect(extractUrls("1 https://a.example/1 2 https://a.example/2 3 https://a.example/3 4 https://a.example/4")).toHaveLength(3);
  });

  it("takes only web addresses, and nothing absurd", () => {
    expect(extractUrls("ftp://x.example/file javascript:alert(1) mailto:a@b.example plain words")).toEqual([]);
    expect(extractUrls(`https://example.com/${"a".repeat(2100)}`)).toEqual([]);
    expect(extractUrls("")).toEqual([]);
  });
});

describe("reading a page's description", () => {
  it("prefers Open Graph, in either attribute order and any quoting", () => {
    const html = `<html><head><title>Plain title</title>
      <meta content="Real &amp; Good" property="og:title">
      <meta property='og:description' content='A "quoted" line'>
      <meta property=og:site_name content=Example>
      <meta name="description" content="not this one"></head></html>`;
    expect(parseMeta(html)).toEqual({ title: "Real & Good", description: 'A "quoted" line', siteName: "Example", image: null });
  });

  it("names the picture a page gives for itself: Open Graph first (secure address before plain), then Twitter's, else none", () => {
    const base = '<title>T</title>';
    expect(parseMeta(`${base}<meta property="og:image" content="https://x.test/a.png">`)?.image).toBe("https://x.test/a.png");
    expect(parseMeta(`${base}<meta property="og:image" content="http://x.test/plain.png"><meta property="og:image:secure_url" content="https://x.test/secure.png">`)?.image).toBe("https://x.test/secure.png");
    expect(parseMeta(`${base}<meta name="twitter:image" content="/relative.jpg">`)?.image).toBe("/relative.jpg"); // resolved against the page later
    expect(parseMeta(`${base}<meta property="og:image" content="  ">`)?.image).toBeNull();
    expect(parseMeta(base)?.image).toBeNull();
    expect(parseMeta(`${base}<meta property="og:image" content="${"x".repeat(3000)}">`)?.image?.length).toBe(2000); // cut, never unbounded
    expect(parseMeta(`${base}<meta property="og:image" content="${"x".repeat(5000)}">`)?.image).toBeNull(); // a tag over 4000 characters is ignored whole
  });

  it("falls back to Twitter's tags, then the title and the description", () => {
    expect(parseMeta(`<meta name="twitter:title" content="T"><meta name="twitter:description" content="D">`)).toMatchObject({ title: "T", description: "D" });
    expect(parseMeta(`<title>
       Just   a title
    </title><meta name="description" content="About it">`)).toEqual({ title: "Just a title", description: "About it", siteName: "", image: null });
  });

  it("gives nothing when there is no title", () => {
    expect(parseMeta("<html><body>hello</body></html>")).toBeNull();
    expect(parseMeta(`<meta property="og:description" content="only a description">`)).toBeNull();
    expect(parseMeta(`<title>   </title>`)).toBeNull();
  });

  it("returns plain, bounded text — markup, control characters and direction tricks removed", () => {
    const result = parseMeta(`<meta property="og:title" content="&lt;script&gt;alert(1)&lt;/script&gt; hi&#8238;there&#0;&#x1b;!">
      <meta property="og:description" content="${"long ".repeat(200)}">`);
    expect(result?.title).toBe("<script>alert(1)</script> hi there!"); // plain text: React shows it as text, never as markup
    expect(result?.title).not.toMatch(/[‮\u0000\u001b]/);
    expect(result?.description.length).toBeLessThanOrEqual(300);
    const long = parseMeta(`<title>${"x".repeat(500)}</title>`);
    expect(long?.title.length).toBe(200);
  });

  it("leaves an entity it does not know, and refuses a code point that is not a character", () => {
    expect(parseMeta(`<title>a &unknownthing; b &#xD800; c</title>`)?.title).toBe("a &unknownthing; b c");
  });
});

describe("which links are tried at all", () => {
  it("allows ordinary web ports only, and never this app itself", () => {
    expect(mayPreview(new URL("https://example.com/x"))).toBe(true);
    expect(mayPreview(new URL("http://example.com:80/x"))).toBe(true);
    expect(mayPreview(new URL("https://example.com:443/x"))).toBe(true);
    for (const bad of ["http://example.com:8080/", "https://example.com:22/", "http://example.com:6379/", "https://example.com:3000/"]) {
      expect(mayPreview(new URL(bad)), bad).toBe(false);
    }
    expect(mayPreview(new URL(process.env.PUBLIC_URL ?? "http://localhost:3000"))).toBe(false);
  });
});

describe("pages written to make the parser slow", () => {
  const time = (fn: () => unknown) => { const t = Date.now(); fn(); return Date.now() - t; };
  it("are read in well under a second: unclosed tags, unclosed titles, endless attributes", () => {
    const pages = [
      "<meta ".repeat(43_000),
      "<title ".repeat(30_000),
      "<meta " + 'a="'.repeat(80_000),
      "<title>" + "x".repeat(200_000),
      "<META ".repeat(40_000) + "<title>fine</title>",
    ];
    for (const page of pages) expect(time(() => parseMeta(page)), page.slice(0, 12)).toBeLessThan(500);
  });
  it("still reads an ordinary page, mixed case and odd spacing included", () => {
    const html = `<HTML><head><TITLE >The  page</TITLE><META NAME="description" CONTENT="About it"><meta property='og:site_name' content=Acme></head>`;
    expect(parseMeta(html)).toEqual({ title: "The page", description: "About it", siteName: "Acme", image: null });
  });
});
