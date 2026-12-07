import { MAX_BULK_OPERATIONS, MAX_BULK_PAYLOAD, SCHEMA } from "@server/lib/scim";
import { scimJson, scimRoute } from "@server/lib/scim-http";

/** What this server can do, so a provider knows what to send. Needs the token like everything else. */
export const GET = scimRoute(async (scim) =>
  scimJson({
    schemas: [SCHEMA.config],
    documentationUri: `${scim.baseUrl.replace(/\/api\/v1\/scim\/v2$/, "")}/admin/authentication`,
    patch: { supported: true },
    bulk: { supported: true, maxOperations: MAX_BULK_OPERATIONS, maxPayloadSize: MAX_BULK_PAYLOAD },
    filter: { supported: true, maxResults: 100 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      { type: "oauthbearertoken", name: "Bearer token", description: "A long-lived token created in Administration → Authentication.", specUri: "https://www.rfc-editor.org/rfc/rfc6750", primary: true },
    ],
    meta: { resourceType: "ServiceProviderConfig", location: `${scim.baseUrl}/ServiceProviderConfig` },
  }),
);
