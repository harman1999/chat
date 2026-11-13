import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

/*
 * The page Content-Security-Policy is not here: it needs a fresh nonce per request, so
 * `src/proxy.ts` sets it (policy text in `src/lib/csp.ts`).
 */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Only meaningful over HTTPS, so only in production.
  ...(isProduction ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  // Hides the round "N" route indicator Next.js draws over the page in
  // development. It is not part of the app, and never appears in production.
  // Compile and runtime errors still show; only the indicator goes.
  devIndicators: false,
  // No "X-Powered-By: Next.js": it only tells an attacker what to look up.
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // API answers carry personal data and must not be stored by any cache.
      // They are data, never pages, so nothing in one may run or load: if a
      // response (an uploaded file, say) were ever rendered by a browser, this
      // policy leaves it inert. Listed after the rule above so it wins for /api.
      {
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'; sandbox" },
        ],
      },
    ];
  },
};

export default nextConfig;
