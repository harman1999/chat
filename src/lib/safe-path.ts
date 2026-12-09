/**
 * A same-site path from caller-supplied text (`next`, a redirect target), or the fallback. The text is resolved the way a
 * browser resolves it and accepted only if that stays on this site: a check that only looked for "//" and "\\" let
 * "/<tab>/evil.example" through, which a browser reads as "//evil.example".
 */
export function safeSitePath(value: string | null | undefined, fallback = "/workspace"): string {
  if (!value || !value.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(value)) return fallback;
  try {
    const base = "http://site.invalid";
    const url = new URL(value, base);
    if (url.origin !== base) return fallback;
    const path = `${url.pathname}${url.search}${url.hash}`;
    return path.startsWith("//") ? fallback : path;
  } catch {
    return fallback;
  }
}
