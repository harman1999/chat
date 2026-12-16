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
  const group = {
    schemas: [SCHEMA.resourceType],
    id: "Group",
    name: "Group",
    endpoint: "/Groups",
    description: "A team of people, kept up to date by the provider",
    schema: SCHEMA.group,
    meta: { resourceType: "ResourceType", location: `${scim.baseUrl}/ResourceTypes/Group` },
  };
  return scimJson({ schemas: [SCHEMA.list], totalResults: 2, startIndex: 1, itemsPerPage: 2, Resources: [user, group] });
});
