import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@server/env";
import { handler } from "@server/lib/http";
import { safeRedirectPath } from "@server/lib/oidc";
import { SSO_RULE } from "@server/lib/rate-limit";
import { redis } from "@server/lib/redis";
import { authorizeUrl } from "@server/lib/saml";
import { SAML_COOKIE, SAML_STATE_TTL_SECONDS, samlStateKey } from "@server/lib/saml-state";
import { samlRepo } from "@server/repo/saml";
import { ssoRepo } from "@server/repo/sso";

const back = (code: string) => NextResponse.redirect(new URL(`/login?sso_error=${code}`, env.publicUrl));

/**
 * Sends the browser to the identity provider with a signed-in-here request.
 *
 * What the response must be matched to — the workspace and where to land — is kept in Redis
 * under a random RelayState for ten minutes, and the same value goes in a cookie, so the
 * response can only be accepted from the browser that started the sign-in. Without that,
 * someone could sign in at the provider as themselves and hand a victim's browser the result.
 */
export const GET = handler(async (request: Request) => {
  const params = new URL(request.url).searchParams;
  const workspace = await ssoRepo.loginWorkspace(params.get("workspace"));
  const settings = workspace ? await samlRepo.get(workspace.id) : null;
  if (!workspace || !settings?.enabled) return back("not_configured");

  const relayState = randomBytes(32).toString("base64url");
  let url: string;
  try {
    url = await authorizeUrl(settings, relayState);
  } catch (error) {
    console.error("[saml] could not start:", String(error));
    return back("failed");
  }
  await redis.set(samlStateKey(relayState), JSON.stringify({ workspaceId: workspace.id, next: safeRedirectPath(params.get("next")) }), "EX", SAML_STATE_TTL_SECONDS);

  const response = NextResponse.redirect(url);
  response.cookies.set(SAML_COOKIE, relayState, {
    httpOnly: true,
    // The provider sends the person back with a cross-site POST, which a Lax cookie does not
    // travel on. None + Secure is what makes the check above possible; the path keeps it to this flow.
    sameSite: "none",
    secure: true,
    path: "/api/v1/auth/saml",
    maxAge: SAML_STATE_TTL_SECONDS,
  });
  return response;
}, { rateLimit: SSO_RULE });
