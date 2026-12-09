import { queryOne } from "../db/client";
import { bearerToken } from "./bearer";
import { hashSecret } from "./secrets";

/**
 * What an OAuth access token was granted, enforced for changes.
 *
 * A token acts as the person who granted it, so without this an app that was only allowed to read ("messages:read")
 * could post, edit and upload as them. A scope grants writing when it is `write`, `*`, `admin`, or ends in
 * `:write`, `:manage`, `:admin` or `:*`. Anything else (`messages:read`, `profile`, none at all) is read-only.
 * Reading is never restricted here: the app only ever sees what that person can see.
 */
export function scopeAllowsWriting(scope: string): boolean {
  return /^(\*|write|admin)$/i.test(scope) || /:(write|manage|admin|\*)$/i.test(scope);
}

/** For an `Authorization` header: false only when it carries a live OAuth token that has no write scope. */
export async function oauthTokenMayWrite(authorization: string | null): Promise<boolean> {
  const token = bearerToken(authorization);
  if (!token?.startsWith("hlx_oat_")) return true; // not an OAuth token: nothing to restrict
  
  const row = await queryOne<{ scopes: string[] }>(
    `SELECT scopes FROM oauth_access_tokens WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [hashSecret(token)],
  );
  if (!row) return true; // unknown or expired: authentication refuses it on its own
  return row.scopes.some(scopeAllowsWriting);
}
