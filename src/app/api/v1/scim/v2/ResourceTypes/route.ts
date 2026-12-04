import { SCHEMA } from "@server/lib/scim";
import { scimJson, scimRoute } from "@server/lib/scim-http";

export const GET = scimRoute(async (scim) => {
  const user = {
    schemas: [SCHEMA.resourceType],
    id: "User",
    name: "User",
    endpoint: "/Users",
    description: "A person in the workspace",
    schema: SCHEMA.user,
    schemaExtensions: [{ schema: SCHEMA.enterprise, required: false }],
    meta: { resourceType: "ResourceType", location: `${scim.baseUrl}/ResourceTypes/User` },
  };
  return scimJson({ schemas: [SCHEMA.list], totalResults: 1, startIndex: 1, itemsPerPage: 1, Resources: [user] });
});
