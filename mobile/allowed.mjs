// Which servers a multi-server phone app may open. The list is fixed when the app is built (HELIX_ALLOWED_HOSTS) and is also what
// Capacitor enforces as `allowNavigation`, so a server added inside the app can only ever be one the build already allows.
// Kept free of imports so the same file runs in Node (tests, the build) and in the app's own launcher page.

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const HOST = new RegExp(`^(?:\\*\\.)?${LABEL}(?:\\.${LABEL})+(?::\\d{1,5})?$|^localhost(?::\\d{1,5})?$`);

/** The list from text ("*.acme.com, chat.other.org"), or `{ error }` naming what is wrong. `*` alone means any server. */
export function parseAllowed(text) {
  const parts = String(text ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) return { error: "no hosts are listed" };
  const patterns = [];
  for (const part of parts) {
    if (part !== "*" && !HOST.test(part)) return { error: `"${part}" is not a host name or a *.domain pattern (no https://, no path)` };
    if (!patterns.includes(part)) patterns.push(part);
  }
  return { patterns };
}

/** Whether a server's host (with its port, if not the default) is covered: exactly, or as a subdomain of a `*.domain` pattern. */
export function hostAllowed(patterns, host) {
  const h = String(host ?? "").toLowerCase();
  if (!h) return false;
  return patterns.some((pattern) => {
    if (pattern === "*") return true;
    if (pattern.startsWith("*.")) return h.endsWith(pattern.slice(1)) && h.length > pattern.length - 1;
    return h === pattern;
  });
}

/** Whether `*` (any server) is in the list: the least safe setting, so it is named as such. */
export const allowsAnything = (patterns) => patterns.includes("*");
