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

/** A scope that stands for everything (it is read-and-write by name). */
const isBroad = (scope: string) => /^(\*|read|write|admin)$/i.test(scope);

/**
 * Which parts of the API a scope lets an app READ. A narrow scope names an area (`messages:read`, `files`, `profile`) and opens only
 * that area; one that is not recognised opens nothing; a broad one (`*`, `read`, `write`, `admin`) opens everything the person can see.
 * Without this an app granted only "profile" could read every message of the person who approved it.
 */
const READ_AREAS: { prefixes: RegExp; paths: RegExp }[] = [
  { prefixes: /^(messages|channels|chat|conversations)([:.]|$)/i, paths: /^(channels|dms|messages|threads|search)(\/|$)/ },
  { prefixes: /^(files|messages|channels)([:.]|$)/i, paths: /^files(\/|$)/ },
  { prefixes: /^(profile|users|openid|email|identity)([:.]|$)/i, paths: /^(auth\/me|users\/me|users(\/|$))/ },
];

export function scopesAllowReading(scopes: string[], pathname: string): boolean {
  if (scopes.some(isBroad)) return true;
  const area = pathname.replace(/^\/api\/v1\//, "");
  return READ_AREAS.some((entry) => entry.paths.test(area) && scopes.some((scope) => entry.prefixes.test(scope)));
}

/** The scopes of the live OAuth token in an `Authorization` header, or null when it carries none (not an OAuth token, or not a live one). */
export async function oauthScopesOf(authorization: string | null): Promise<string[] | null> {
  const token = bearerToken(authorization);
  if (!token?.startsWith("hlx_oat_")) return null;
  const row = await queryOne<{ scopes: string[] }>(
    `SELECT scopes FROM oauth_access_tokens WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [hashSecret(token)],
  );
  return row?.scopes ?? null; // unknown or expired: authentication refuses it on its own
}
