import { applyMapping, extractAttributes, parseFilter, parsePaging, SCHEMA, ScimError } from "@server/lib/scim";
import { readScimBody, scimJson, scimRoute } from "@server/lib/scim-http";
import { scimRepo, userResource } from "@server/repo/scim";

/** Finds people — most often one, by the filter a provider uses to check whether someone exists already. */
export const GET = scimRoute(async (scim, request) => {
  const url = new URL(request.url);
  const filter = parseFilter(url.searchParams.get("filter"));
  const { startIndex, count } = parsePaging(url.searchParams.get("startIndex"), url.searchParams.get("count"));
  const { total, rows } = await scimRepo.list(scim.workspaceId, filter, startIndex, count);
  return scimJson({
    schemas: [SCHEMA.list],
    totalResults: total,
    startIndex,
    itemsPerPage: rows.length,
    Resources: rows.map((row) => userResource(row, scim.baseUrl)),
  });
});

/** Creates a person: always a Member, with no usable password (they sign in through the provider). */
export const POST = scimRoute(async (scim, request) => {
  const attributes = applyMapping(extractAttributes(await readScimBody(request)), scim.mapping);
  if (!attributes.userName && !attributes.email) throw new ScimError(400, "invalidValue", "userName is required");

  const result = await scimRepo.create(scim.workspaceId, attributes, scim.actorId);
  if (!result.ok) {
    throw new ScimError(409, "uniqueness", result.reason === "external_id_taken" ? "externalId is already in use" : "userName is already in use");
  }
  return scimJson(userResource(result.row, scim.baseUrl), { status: 201, headers: { Location: `${scim.baseUrl}/Users/${result.row.id}` } });
});
