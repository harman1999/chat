import { SCHEMA } from "@server/lib/scim";
import { scimJson, scimRoute } from "@server/lib/scim-http";

const attribute = (name: string, extra: Record<string, unknown> = {}) => ({
  name, type: "string", multiValued: false, required: false, caseExact: false, mutability: "readWrite", returned: "default", uniqueness: "none", ...extra,
});

/** The attributes this server reads and writes. Anything else in a user is ignored. */
export const GET = scimRoute(async (scim) => {
  const user = {
    schemas: [SCHEMA.schema],
    id: SCHEMA.user,
    name: "User",
    description: "A person in the workspace",
    attributes: [
      attribute("userName", { required: true, uniqueness: "server", description: "The person's email address" }),
      attribute("externalId", { description: "The provider's own id", caseExact: true }),
      attribute("displayName"),
      attribute("title"),
      attribute("active", { type: "boolean" }),
      attribute("name", { type: "complex", subAttributes: [attribute("givenName"), attribute("familyName"), attribute("formatted")] }),
      attribute("emails", { type: "complex", multiValued: true, subAttributes: [attribute("value"), attribute("type"), attribute("primary", { type: "boolean" })] }),
    ],
    meta: { resourceType: "Schema", location: `${scim.baseUrl}/Schemas/${SCHEMA.user}` },
  };
  return scimJson({ schemas: [SCHEMA.list], totalResults: 1, startIndex: 1, itemsPerPage: 1, Resources: [user] });
});
