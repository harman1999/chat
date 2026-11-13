/**
 * The page Content-Security-Policy, built per request.
 *
 * Scripts may run only if they carry this request's random nonce (Next.js adds it
 * to its own scripts; `layout.tsx` adds it to ours) — or were loaded by one that
 * does (`'strict-dynamic'`). So a script injected into the page by an attacker,
 * even if some output were ever left unescaped, is refused: it cannot know the
 * nonce, which changes on every response.
 *
 * Styles still allow inline: React writes `style="…"` attributes (colours chosen
 * by users, avatar tints), which a nonce cannot cover. A style cannot run code,
 * and the rest of this policy stops it sending anything anywhere.
 *
 * `'unsafe-eval'` is development only (React's debugging tools); production never needs it.
 */
export function buildPageCsp(options: { nonce: string; isProduction: boolean; socketOrigin?: string }): string {
  const { nonce, isProduction, socketOrigin = "" } = options;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isProduction ? "" : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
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
