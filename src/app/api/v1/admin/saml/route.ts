import { audit } from "@server/lib/audit";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { certificateProblem, acsUrl, spEntityId, ssoUrlProblem, type SamlSettings } from "@server/lib/saml";
import { samlSettingsSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { samlRepo } from "@server/repo/saml";
import { ssoRepo } from "@server/repo/sso";

const serviceProvider = () => ({ entityId: spEntityId(), acsUrl: acsUrl(), metadataUrl: spEntityId() });

const DEFAULTS: SamlSettings = {
  enabled: false, label: "Single sign-on", idpEntityId: "", ssoUrl: "", idpCerts: [], emailAttribute: "email",
  nameAttribute: null, allowedDomains: [], autoCreate: false, enforced: false,
};

/** The SAML settings, and what the identity provider's administrator needs from this server. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  return json({ settings: (await samlRepo.get(workspaceId)) ?? DEFAULTS, sp: serviceProvider() });
});

export const PUT = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  // Owner only (not every holder of the permission): see docs/security-scan.md.
  if (user.role !== "owner") return problem(403, "owner_only", "Only the Owner can change how people sign in through an outside provider: a provider can vouch for anyone's email address, so whoever sets it up could sign in as another administrator.");
  const body = await parseBody(request, samlSettingsSchema);

  const addressProblem = ssoUrlProblem(body.ssoUrl);
  if (addressProblem) return problem(422, "invalid_settings", addressProblem);
  for (const cert of body.idpCerts) {
    const bad = certificateProblem(cert);
    if (bad) return problem(422, "invalid_settings", bad);
  }
  // A new account from a provider's say-so, with no domain limit, would let anyone who can
  // sign in there into the workspace.
  if (body.autoCreate && body.allowedDomains.length === 0) {
    return problem(422, "domain_required", "Name at least one email domain before letting people create their own accounts.");
  }
  if (body.enforced && !body.enabled) return problem(422, "not_enabled", "Single sign-on has to be on before it can be required.");
  // Requiring it switches passwords off for everyone but the owner, so the person doing it
  // must have proved it works by signing in that way once. (The owner cannot be locked out and does not sign in
  // through a provider at all, so is not asked.)
  if (body.enforced && user.role !== "owner" && !(await ssoRepo.hasIdentityFor(user.id, body.idpEntityId))) {
    return problem(422, "try_first", "Sign in once with SAML yourself before requiring it, so you know it works. The owner can always use a password.");
  }

  await samlRepo.save(workspaceId, body);
  await audit({
    actorId: user.id,
    action: "saml.config_changed",
    category: "auth",
    severity: "critical",
    target: `${body.enabled ? "on" : "off"}${body.enforced ? ", required" : ""}${body.autoCreate ? ", creates accounts" : ""} · ${body.idpEntityId}`,
    request,
  });
  return json({ settings: await samlRepo.get(workspaceId), sp: serviceProvider() });
});
