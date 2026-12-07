import { audit } from "@server/lib/audit";
import { handler, json, noContent, parseBody } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { MAPPING_CHOICES } from "@server/lib/scim";
import { scimMappingSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { scimRepo } from "@server/repo/scim";

/** Which attribute from the provider fills each field, and the choices for each. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  return json({ mapping: await scimRepo.mapping(workspaceId), choices: MAPPING_CHOICES });
});

/** Saves the mapping. It applies to the provider's next request; nobody is changed retroactively. */
export const PUT = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const mapping = await parseBody(request, scimMappingSchema);
  await scimRepo.setMapping(workspaceId, mapping);
  await audit({ actorId: user.id, action: "scim.mapping_changed", category: "auth", severity: "warning", target: JSON.stringify(mapping), request });
  return noContent();
});
