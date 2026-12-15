import { NextResponse } from "next/server";
import { env } from "@server/env";
import { audit } from "@server/lib/audit";
import { handler } from "@server/lib/http";
import { readBytes } from "@server/lib/body";
import { safeRedirectPath } from "@server/lib/oidc";
import { SSO_RULE } from "@server/lib/rate-limit";
import { redis } from "@server/lib/redis";
import { SamlError, validateResponse } from "@server/lib/saml";
import { SAML_COOKIE, samlStateKey } from "@server/lib/saml-state";
import { resolveSamlUser } from "@server/lib/saml-user";
import { signInAs } from "@server/lib/session";
import { samlRepo } from "@server/repo/saml";
import { usersRepo } from "@server/repo/users";

type Failure = "denied" | "expired" | "failed" | "no_email" | "no_account" | "domain_not_allowed" | "deactivated" | "not_configured" | "owner_password" | "email_unverified";

const back = (code: Failure) => {
  const response = NextResponse.redirect(new URL(`/login?sso_error=${code}`, env.publicUrl), 303);
  response.cookies.delete({ name: SAML_COOKIE, path: "/api/v1/auth/saml" });
  return response;
};

/**
 * Where the identity provider sends the person back to (the "assertion consumer service"):
 * a browser form POST from the provider's site. Nothing arriving here is trusted until the
 * response has been checked — signature, audience, issuer, timing, that it answers a request
 * this server made, and that it is the first time it has been seen — and the browser delivering
 * it is the one that started the sign-in.
 */
export const POST = handler(async (request: Request) => {
  const raw = await readBytes(request, 1024 * 1024);
  if (!raw) return back("failed");
  const form = new URLSearchParams(raw.toString("utf8"));
  const samlResponse = form.get("SAMLResponse") ?? "";
  const relayState = form.get("RelayState") ?? "";

  const cookie = request.headers.get("cookie")?.match(new RegExp(`(?:^|; )${SAML_COOKIE}=([^;]+)`))?.[1];
  // The browser finishing the login must be the one that started it.
  if (!relayState || !cookie || safeDecode(cookie) !== relayState) return back("expired");
  // Read and removed in one step: a RelayState works once.
  const saved = await redis.getdel(samlStateKey(relayState));
  if (!saved) return back("expired");
  const attempt = JSON.parse(saved) as { workspaceId: string; next: string };

  const settings = await samlRepo.get(attempt.workspaceId);
  if (!settings?.enabled) return back("not_configured");

  let claims;
  try {
    claims = await validateResponse(settings, samlResponse);
  } catch (error) {
    const kind = error instanceof SamlError ? error.kind : "invalid";
    // The reason goes to the log for the administrator; the person is only told it did not work.
    console.error(`[saml] sign-in refused (${kind}): ${String((error as Error)?.message ?? error).split("\n")[0].slice(0, 200)}`);
    return back(kind === "denied" ? "denied" : kind === "no_email" ? "no_email" : "failed");
  }

  const resolved = await resolveSamlUser(attempt.workspaceId, settings, claims);
  if ("failure" in resolved) return back(resolved.failure);

  const user = await usersRepo.get(resolved.userId);
  if (!user) return back("failed");

  await signInAs(user.id, request);
  await audit({
    actorId: user.id,
    action: "auth.saml_login",
    category: "auth",
    severity: "info",
    target: `${user.email} via ${settings.label}`,
    request,
  });

  const response = NextResponse.redirect(new URL(safeRedirectPath(attempt.next), env.publicUrl), 303);
  response.cookies.delete({ name: SAML_COOKIE, path: "/api/v1/auth/saml" });
  return response;
  // The provider posts from its own site, so the same-origin rule cannot apply; the state cookie and RelayState do that job.
}, { rateLimit: SSO_RULE, allowCrossOrigin: true });

/** A cookie that is not valid percent-encoding is a bad cookie, not a server error. */
function safeDecode(value: string): string | null {
  try { return decodeURIComponent(value); } catch { return null; }
}
