import { env } from "../env";
import { safeFetch } from "./outbound";

/**
 * Link previews: a title and a line about the page a message links to.
 *
 * The SERVER fetches the page, never the viewer's browser — so the site never learns who is reading, and the
 * address the page is fetched from is checked like every other outbound call (`safeFetch`: public addresses
 * only, judged at the moment of connecting, no automatic redirects). On top of that:
 *  - only ports 80 and 443, never this app's own address, and at most three redirects, each one re-checked;
 *  - HTML only, the first 256 KB, a few seconds;
 *  - what comes back is plain text, cut to length, and is only ever shown as text. The link itself is the one in
 *    the message — never an address the page claims for itself — so a page cannot dress up a different link.
 */

export interface LinkPreview {
  url: string;
  title: string;
  description: string;
  siteName: string;
}

export const MAX_PREVIEWS_PER_MESSAGE = 3;
const MAX_URL_LENGTH = 2_000;
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 4_000;
const MAX_REDIRECTS = 3;

const URL_PATTERN = /<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>|(https?:\/\/[^\s<>]+)/gi;

/** The addresses a message links to — the first few, once each, tidied of trailing punctuation. */
export function extractUrls(body: string): string[] {
  const found: string[] = [];
  for (const match of body.matchAll(URL_PATTERN)) {
    const raw = (match[1] ?? match[2] ?? "").replace(/[.,;:!?)\]}'"]+$/, "");
    if (!raw || raw.length > MAX_URL_LENGTH) continue;
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      url.hash = "";
      const clean = url.toString();
      if (!found.includes(clean)) found.push(clean);
    } catch {
      continue;
    }
    if (found.length >= MAX_PREVIEWS_PER_MESSAGE) break;
  }
  return found;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 31 && code < 0x110000 && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const tidy = (text: string, max: number) => decode(text).replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** The value of an attribute in one tag: `name="x"`, `name='x'` or `name=x`. */
function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

/**
 * The `<meta …>` tags of a page, found by scanning once (not with a pattern that restarts at every "<meta" and runs to the
 * end of the page when no ">" follows: a page of 40,000 unclosed "<meta " froze the whole server for 20 seconds). At most
 * 300 tags, each at most 4,000 characters.
 */
export function metaTags(html: string): string[] {
  const found: string[] = [];
  const lower = html.toLowerCase();
  let at = lower.indexOf("<meta");
  while (at !== -1 && found.length < 300) {
    const next = lower[at + 5];
    if (next === undefined || /[\s/>]/.test(next)) {
      const end = lower.indexOf(">", at);
      if (end === -1) break; // an unclosed tag: nothing after it can be trusted
      if (end - at <= 4000) found.push(html.slice(at, end + 1));
      at = lower.indexOf("<meta", end);
    } else {
      at = lower.indexOf("<meta", at + 5);
    }
  }
  return found;
}

/** The text of the first `<title>`, scanning once. */
export function titleText(html: string): string {
  const lower = html.toLowerCase();
  let at = lower.indexOf("<title");
  while (at !== -1 && !/[\s/>]/.test(lower[at + 6] ?? ">")) at = lower.indexOf("<title", at + 6);
  if (at === -1) return "";
  const open = lower.indexOf(">", at);
  if (open === -1) return "";
  const close = lower.indexOf("</title>", open);
  return close === -1 ? "" : html.slice(open + 1, close).slice(0, 2000);
}

/** What a page says about itself: Open Graph first, then Twitter's, then the plain title and description. */
export function parseMeta(html: string): { title: string; description: string; siteName: string } | null {
  const head = html.slice(0, MAX_BYTES);
  const meta = new Map<string, string>();
  for (const tag of metaTags(head)) {
    const key = (attribute(tag, "property") ?? attribute(tag, "name") ?? "").toLowerCase();
    const content = attribute(tag, "content");
    if (key && content !== null && !meta.has(key)) meta.set(key, content);
  }
  const titleTag = titleText(head);
  const title = tidy(meta.get("og:title") ?? meta.get("twitter:title") ?? titleTag, 200);
  if (!title) return null;
  return {
    title,
    description: tidy(meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description") ?? "", 300),
    siteName: tidy(meta.get("og:site_name") ?? "", 80),
  };
}

/** Whether a link should even be tried: a normal web port, and not this app itself. */
export function mayPreview(url: URL): boolean {
  // (Not enforced where private addresses are allowed on purpose — a local trial or the test stack — whose pages are on odd ports.)
  if (!env.allowPrivateOutbound && url.port && url.port !== "80" && url.port !== "443") return false;
  try {
    if (url.host.toLowerCase() === new URL(env.publicUrl).host.toLowerCase()) return false;
  } catch {
    /* an odd PUBLIC_URL: nothing to compare with */
  }
  return true;
}

/** Fetches one page and reads its description. Null when there is nothing to show — never throws. */
export async function fetchPreview(rawUrl: string): Promise<LinkPreview | null> {
  try {
    let url = new URL(rawUrl);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!mayPreview(url)) return null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      let response: Response;
      try {
        response = await safeFetch(url, {
          headers: { "User-Agent": "Helix-LinkPreview/1.0", Accept: "text/html,application/xhtml+xml", "Accept-Language": "en" },
          signal: controller.signal,
          maxBytes: MAX_BYTES,
        });
      } finally {
        clearTimeout(timer);
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) return null;
        url = new URL(location, url); // checked again at the top of the loop, and by safeFetch when it connects
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        continue;
      }
      if (response.status !== 200) return null;
      if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get("content-type") ?? "")) return null;
      const meta = parseMeta(new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(await response.arrayBuffer())));
      return meta ? { url: rawUrl, ...meta } : null;
    }
    return null;
  } catch {
    return null;
  }
}
