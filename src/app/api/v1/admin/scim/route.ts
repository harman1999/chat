import { z } from "zod";
import { audit } from "@server/lib/audit";
import { handler, json, noContent, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { PASSWORD_RULE } from "@server/lib/rate-limit";
import { scimBaseUrl } from "@server/lib/scim-http";
import { generateSecret } from "@server/lib/secrets";
import { requireUserSession } from "@server/lib/session";
import { MAX_SCIM_TOKENS, scimRepo } from "@server/repo/scim";

const labelSchema = z.string().trim().max(60).regex(/^[^\u0000-\u001f\u007f]*$/);

/**
 * Whether provisioning is on, and each token's label, when it was made and last used — never
 * a token. The top-level `tokenPrefix` and dates describe the newest token.
 */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const tokens = await scimRepo.tokens(workspaceId);
  const newest = tokens.at(-1);
  return json({
    enabled: tokens.length > 0,
    baseUrl: scimBaseUrl(),
    maxTokens: MAX_SCIM_TOKENS,
    tokens: tokens.map((token) => ({
      id: token.id,
      label: token.label,
      prefix: token.prefix,
      createdAt: token.created_at.toISOString(),
      createdBy: token.created_by_name,
      lastUsedAt: token.last_used_at?.toISOString() ?? null,
    })),
    tokenPrefix: newest?.prefix ?? null,
    createdAt: newest?.created_at.toISOString() ?? null,
    createdBy: newest?.created_by_name ?? null,
    lastUsedAt: newest?.last_used_at?.toISOString() ?? null,
  });
});

/**
 * Adds a provisioning token (one for each identity provider), turning provisioning on if it
 * was off. The token is in this response and nowhere else: only its hash is kept.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  // The body is optional: just { "label": "Okta" }, so the tokens can be told apart.
  const text = (await request.text()).slice(0, 2000);
  let given: unknown = "";
  if (text.trim()) {
    try {
      given = (JSON.parse(text) as { label?: unknown }).label ?? "";
    } catch {
      return problem(400, "invalid_body", "Body must be valid JSON");
    }
  }
  const parsed = labelSchema.safeParse(given);
  if (!parsed.success) return problem(422, "invalid_label", "The label can be up to 60 characters.");
  const label = parsed.data;
  const secret = generateSecret("scim");
  if (!(await scimRepo.addToken(workspaceId, user.id, secret.hash, secret.prefix, label))) {
    return problem(409, "too_many_tokens", `A workspace can have at most ${MAX_SCIM_TOKENS} provisioning tokens. Remove one you no longer use.`);
  }
  await audit({ actorId: user.id, action: "scim.token_created", category: "auth", severity: "critical", target: `${secret.prefix}…${label ? ` (${label})` : ""}`, request });
  return json({ token: secret.plaintext, baseUrl: scimBaseUrl() }, { status: 201, headers: { "Cache-Control": "no-store" } });
}, { rateLimit: PASSWORD_RULE });

/**
 * With `?id=`, removes that one token (its provider stops at once). Without it, removes every
 * token — provisioning is off. People already created stay.
 */
export const DELETE = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const id = new URL(request.url).searchParams.get("id") ?? undefined;
  const { revoked, label } = await scimRepo.revokeToken(workspaceId, id);
  if (id && revoked === 0) return problem(404, "not_found", "That token does not exist.");
  if (revoked > 0) {
    await audit({
      actorId: user.id, action: "scim.token_revoked", category: "auth", severity: "critical", request,
      target: id ? `token${label ? ` "${label}"` : ""} removed` : "provisioning turned off",
    });
  }
  return noContent();
}, { rateLimit: PASSWORD_RULE });
