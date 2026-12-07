import { handler, json, problem, parseBody } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { applyMapping, extractAttributes, previewFields, ScimError } from "@server/lib/scim";
import { scimPreviewSchema } from "@server/lib/schemas";
import { requireUserSession } from "@server/lib/session";
import { scimRepo } from "@server/repo/scim";

/**
 * What a sample SCIM user (as the provider sends it) would become, under the saved mapping or one
 * being tried. Writes nothing.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_auth");
  const body = await parseBody(request, scimPreviewSchema);
  try {
    const mapping = body.mapping ?? (await scimRepo.mapping(workspaceId));
    return json({ fields: previewFields(applyMapping(extractAttributes(body.user), mapping)) });
  } catch (error) {
    if (error instanceof ScimError) return problem(422, "invalid_sample", error.message);
    throw error;
  }
});
