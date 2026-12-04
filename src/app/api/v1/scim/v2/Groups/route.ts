import { SCHEMA, ScimError } from "@server/lib/scim";
import { scimJson, scimRoute } from "@server/lib/scim-http";

/**
 * Groups are not supported: people are provisioned, and what they may do is decided in
 * Administration → Roles. An empty list (rather than a 404) keeps providers that ask
 * from treating the whole integration as broken.
 */
export const GET = scimRoute(async () => scimJson({ schemas: [SCHEMA.list], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] }));

export const POST = scimRoute(async () => {
  throw new ScimError(501, undefined, "Groups are not supported. Roles are managed in Helix.");
});
