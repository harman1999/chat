import { handler, json } from "@server/lib/http";
import { TWO_FACTOR_IP_RULE } from "@server/lib/rate-limit";
import { beginPasswordlessLogin } from "@server/lib/webauthn";

/**
 * First step of signing in with a passkey and nothing typed: a fresh challenge for the
 * browser to have a passkey sign. Nobody is named — the passkey itself says who it is
 * — so this answers the same to everyone and reveals nothing about any account.
 */
export const POST = handler(async () => {
  const { options, token } = await beginPasswordlessLogin();
  return json({ options, token });
}, { rateLimit: TWO_FACTOR_IP_RULE });
