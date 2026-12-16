import { applyMapping, applyPatch, extractAttributes, ScimError } from "@server/lib/scim";
import { readScimBody, scimJson, scimRoute, type ScimContext } from "@server/lib/scim-http";
import { isProtected, scimRepo, userResource, type ScimRow } from "@server/repo/scim";
import { noContent } from "@server/lib/http";

type Params = { params: Promise<{ id: string }> };

/** The person, or a SCIM 404 — the same for someone who does not exist and someone in another workspace. */
async function load(scim: ScimContext, params: Params["params"]): Promise<ScimRow> {
  const { id } = await params;
  const row = await scimRepo.get(scim.workspaceId, id);
  if (!row) throw new ScimError(404, undefined, "User not found");
  return row;
}

/** Owners and administrators are read, never changed, through SCIM. */
function assertManageable(row: ScimRow): void {
  if (isProtected(row)) {
    throw new ScimError(403, "mutability", "Owners and administrators are not managed through SCIM. Change them in Helix.");
  }
}

export const GET = scimRoute(async (scim, _request, { params }: Params) => scimJson(userResource(await load(scim, params), scim.baseUrl)));

async function write(scim: ScimContext, row: ScimRow, attributes: ReturnType<typeof extractAttributes>, replace: boolean) {
  assertManageable(row);
  const result = await scimRepo.update(scim.workspaceId, row, attributes, replace, scim.actorId, scim.mapping);
  if (!result.ok) throw new ScimError(409, "uniqueness", result.reason === "external_id_taken" ? "externalId is already in use" : "userName is already in use");
  return scimJson(userResource(result.row, scim.baseUrl));
}

/** Replaces the person's attributes. */
export const PUT = scimRoute(async (scim, request, { params }: Params) => {
  const row = await load(scim, params);
  const attributes = applyMapping(extractAttributes(await readScimBody(request)), scim.mapping);
  if (!attributes.userName && !attributes.email) throw new ScimError(400, "invalidValue", "userName is required");
  return write(scim, row, attributes, true);
});

/** Changes some attributes — most often `active`, which is how a provider deactivates someone. */
export const PATCH = scimRoute(async (scim, request, { params }: Params) => {
  const row = await load(scim, params);
  return write(scim, row, applyMapping(applyPatch(await readScimBody(request)), scim.mapping), false);
});

/**
 * "Deleting" a person deactivates them: they are signed out everywhere and cannot sign in,
 * but their messages and history stay. Nothing a provider does can destroy data here.
 */
export const DELETE = scimRoute(async (scim, _request, { params }: Params) => {
  const row = await load(scim, params);
  assertManageable(row);
  await scimRepo.setActive(scim.workspaceId, row.id, false, scim.actorId);
  return noContent();
});
