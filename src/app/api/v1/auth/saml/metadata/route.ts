import { handler } from "@server/lib/http";
import { serviceProviderMetadata } from "@server/lib/saml";

/**
 * This server's SAML metadata: its entity id and where responses are delivered. Public on
 * purpose — the provider's administrator imports it, usually before anything here is set up —
 * and it holds nothing secret.
 */
export const GET = handler(async () => {
  return new Response(serviceProviderMetadata(), {
    headers: { "Content-Type": "application/samlmetadata+xml; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
});
