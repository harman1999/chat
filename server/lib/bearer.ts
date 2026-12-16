/**
 * The token in an `Authorization: Bearer …` header, or null. One parser for everything that reads the header, so the
 * check that decides what a token may do and the sign-in that accepts it can never disagree about which token it is
 * (a scope check that looked for an exact "Bearer hlx_oat_" prefix was skipped by "Bearer  hlx_oat_…", which sign-in
 * still accepted).
 */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token || null;
}
