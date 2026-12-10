import { NextResponse, type NextRequest } from "next/server";
import { buildPageCsp } from "@/lib/csp";

/**
 * Gives every page response its own Content-Security-Policy with a fresh nonce.
 *
 * The nonce travels two ways: in the policy header (so the browser enforces it) and
 * in the request's `x-nonce` header (so the root layout can put it on our inline
 * script). Next.js reads it from the request's policy to nonce its own scripts.
 * API routes are skipped: they are data, and `next.config.ts` gives them a policy
 * that lets nothing run.
 */
export function proxy(request: NextRequest) {
  // The front door sends everyone on to the app. A bare redirect: the page-level redirect it
  // replaces carried a 10 KB document along. Done here (not in next.config) so the security
  // headers of the config still apply to it.
  if (request.nextUrl.pathname === "/") {
    const target = request.nextUrl.clone();
    target.pathname = "/workspace";
    return NextResponse.redirect(target, 307);
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = buildPageCsp({
    nonce,
    isProduction: process.env.NODE_ENV === "production",
    socketOrigin: process.env.NEXT_PUBLIC_WS_URL ?? "",
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
