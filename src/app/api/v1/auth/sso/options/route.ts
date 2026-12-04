import { handler, json } from "@server/lib/http";
import { samlRepo } from "@server/repo/saml";
import { ssoRepo } from "@server/repo/sso";

/**
 * What the sign-in page needs to know: whether to show a single sign-on button,
 * what to call each, and whether passwords are switched off. Public, so it says
 * nothing about the provider beyond its label.
 */
export const GET = handler(async (request: Request) => {
  const slug = new URL(request.url).searchParams.get("workspace");
  const workspace = await ssoRepo.loginWorkspace(slug);
  const [oidc, saml] = workspace ? await Promise.all([ssoRepo.get(workspace.id), samlRepo.get(workspace.id)]) : [null, null];
  // One entry for each way of signing in that is on, so the page can show a button for each.
  const providers = [
    ...(oidc?.enabled ? [{ kind: "oidc" as const, label: oidc.label }] : []),
    ...(saml?.enabled ? [{ kind: "saml" as const, label: saml.label }] : []),
  ];
  const enforced = Boolean((oidc?.enabled && oidc.enforced) || (saml?.enabled && saml.enforced));
  // `enabled`, `label` and `enforced` are the original single-provider fields, kept for older pages.
  return json({ enabled: providers.length > 0, label: providers[0]?.label ?? "", enforced, providers });
});
