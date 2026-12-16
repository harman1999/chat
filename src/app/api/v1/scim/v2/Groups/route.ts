import { extractGroup, parseFilter, parsePaging, SCHEMA, ScimError } from "@server/lib/scim";
import { readScimBody, scimJson, scimRoute } from "@server/lib/scim-http";
import { groupResource, scimGroupsRepo } from "@server/repo/scim-groups";

/** The groups the provider has pushed (and only those: teams made by hand are not shown to it). */
export const GET = scimRoute(async (scim, request) => {
  const url = new URL(request.url);
  const filter = parseFilter(url.searchParams.get("filter"));
  if (filter && (filter.attribute === "userName" || filter.attribute === "email")) {
    throw new ScimError(400, "invalidFilter", "Groups can be filtered by displayName, externalId or id");
  }
  const { startIndex, count } = parsePaging(url.searchParams.get("startIndex"), url.searchParams.get("count"));
  const { total, rows } = await scimGroupsRepo.list(scim.workspaceId, filter, startIndex, count);
  return scimJson({ schemas: [SCHEMA.list], totalResults: total, startIndex, itemsPerPage: rows.length, Resources: rows.map((row) => groupResource(row, scim.baseUrl)) });
});

/** Creates a group — a team of the same name, with the people named — that the provider then keeps up to date. */
export const POST = scimRoute(async (scim, request) => {
  const group = extractGroup(await readScimBody(request));
  if (!group.displayName) throw new ScimError(400, "invalidValue", "displayName is required");
  const result = await scimGroupsRepo.create(scim.workspaceId, scim.actorId, { name: group.displayName, externalId: group.externalId ?? null, members: group.members ?? [] });
  if (!result.ok) {
    if (result.reason === "unknown_member") throw new ScimError(400, "invalidValue", result.detail ?? "Unknown member");
    throw new ScimError(409, "uniqueness", result.reason === "external_id_taken" ? "externalId is already in use" : "A team with that name already exists");
  }
  return scimJson(groupResource(result.row, scim.baseUrl), { status: 201, headers: { Location: `${scim.baseUrl}/Groups/${result.row.id}` } });
});
