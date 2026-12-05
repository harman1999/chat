/** sha256 of the empty string: the `<style>` element sonner creates before it fills it in. */
export const EMPTY_STYLE_HASH = "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";
/**
 * The few style attributes the server's HTML still carries, all written by Radix UI on the
 * server and all fixed text, each named by its hash (`style-src-attr 'unsafe-hashes'`): a hash
 * lets exactly that string through and nothing else. `tests/integration/csp-styles.test.ts`
 * fetches every page and fails if any other style attribute appears, so a new component or a
 * library upgrade that adds one is caught there; add it here only if it is fixed text.
 */
export const ALLOWED_STYLE_ATTRIBUTES: Record<string, string> = {
  "hidden form input behind every switch": "position:absolute;pointer-events:none;opacity:0;margin:0;transform:translateX(-100%)",
  "roving-focus groups (tab lists, toolbars)": "outline:none",
  "tab panels, on first mount": "animation-duration:0s",
};
export const ALLOWED_STYLE_ATTRIBUTE_HASHES: string[] = [
  "sha256-2cnE1GtP/E924RqY1dke4GjgMTwo242VoJSnZn4Jdcw=",
  "sha256-MtxTLcyxVEJFNLEIqbVTaqR4WWr0+lYSZ78AzGmNsuA=",
  "sha256-PhrR5O1xWiklTp5YfH8xWeig83Y/rhbrdb5whLn1pSg=",
];

/** sha256 of sonner's stylesheet (sonner 2.0.8). Update with the library; the unit test says when. */
export const SONNER_STYLE_HASH = "sha256-StEaX+se6YS7pqjzrzMIA0KaX9zF/8zAhvQXZAe5epY=";

/**
 * The page Content-Security-Policy, built per request.
 *
 * Scripts may run only if they carry this request's random nonce (Next.js adds it
 * to its own scripts; `layout.tsx` adds it to ours) — or were loaded by one that
 * does (`'strict-dynamic'`). So a script injected into the page by an attacker,
 * even if some output were ever left unescaped, is refused: it cannot know the
 * nonce, which changes on every response.
 *
 * Styles are locked down too, in production: no `style="…"` attributes (computed styles are
 * set through the element's style object instead — see components/ui/inline-style.tsx — which
 * the policy allows), and `<style>` elements only with the nonce or a known hash. The two
 * hashes are for the toast library, which writes its own stylesheet when it loads (it offers
 * no way to give it a nonce): one for the empty element it creates, one for its CSS.
 * `tests/unit/csp.test.ts` checks the second against the installed library, so an upgrade
 * that changes its CSS fails a test instead of silently unstyling the toasts.
 *
 * `'unsafe-eval'` is development only (React's debugging tools); production never needs it.
 */
export function buildPageCsp(options: { nonce: string; isProduction: boolean; socketOrigin?: string }): string {
  const { nonce, isProduction, socketOrigin = "" } = options;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isProduction ? "" : " 'unsafe-eval'"}`,
    // Production: no inline styles at all. Development keeps them (the dev server injects its own).
    isProduction ? `style-src 'self' 'nonce-${nonce}' '${EMPTY_STYLE_HASH}' '${SONNER_STYLE_HASH}'` : "style-src 'self' 'unsafe-inline'",
    isProduction ? `style-src-attr 'unsafe-hashes' ${ALLOWED_STYLE_ATTRIBUTE_HASHES.map((hash) => `'${hash}'`).join(" ")}` : "style-src-attr 'unsafe-inline'",
    // The service worker (public/sw.js) is a same-origin script; `strict-dynamic` above would otherwise leave it with no rule.
    "worker-src 'self'",
    "manifest-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // The realtime gateway is a separate origin, so it is named; in development
    // the dev server's own socket needs allowing too.
    `connect-src 'self' ${socketOrigin}${isProduction ? "" : " ws://localhost:*"}`.trim(),
    "media-src 'self' blob:",
    // Nobody may frame the app (clickjacking), and nothing may be embedded in it.
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}
