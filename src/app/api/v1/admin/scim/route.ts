import { audit } from "@server/lib/audit";
import { handler, json, noContent } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { scimBaseUrl } from "@server/lib/scim-http";
import { generateSecret } from "@server/lib/secrets";
import { requireUserSession } from "@server/lib/session";
import { scimRepo } from "@server/repo/scim";

/** Whether provisioning is on, and when its token was made and last used — never the token. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const status = await scimRepo.tokenStatus(workspaceId);
  return json({
    enabled: Boolean(status),
    baseUrl: scimBaseUrl(),
    tokenPrefix: status?.prefix ?? null,
    createdAt: status?.created_at.toISOString() ?? null,
    createdBy: status?.created_by_name ?? null,
    lastUsedAt: status?.last_used_at?.toISOString() ?? null,
  });
});

/**
 * Makes the provisioning token — turning provisioning on, or replacing the token if it
 * was already on (the old one stops working at once). The token is in this response and
 * nowhere else: only its hash is kept.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const secret = generateSecret("scim");
  await scimRepo.setToken(workspaceId, user.id, secret.hash, secret.prefix);
  await audit({ actorId: user.id, action: "scim.token_created", category: "auth", severity: "critical", target: `${secret.prefix}…`, request });
  return json({ token: secret.plaintext, baseUrl: scimBaseUrl() }, { status: 201, headers: { "Cache-Control": "no-store" } });
}, { rateLimit: PASSWORD_RULE });

/** Turns provisioning off: the token stops working at once. People already created stay. */
export const DELETE = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  if (await scimRepo.revokeToken(workspaceId)) {
    await audit({ actorId: user.id, action: "scim.token_revoked", category: "auth", severity: "critical", target: "provisioning turned off", request });
  }
  return noContent();
}, { rateLimit: PASSWORD_RULE });
