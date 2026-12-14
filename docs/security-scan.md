# Automated security scans (2026-12-13)

Not a penetration test (`docs/pentest-brief.md` is the brief for that: a person trying to get in, which no scanner replaces). These are the
free automated checks, run on a copy, never on the live site. Tools were used by their image digest so the run can be repeated.

| Check | Tool | Result |
|---|---|---|
| Known-vulnerable packages in the shipped dependencies | `npm audit --omit=dev` | **0** |
| Known-vulnerable packages in the built image (HIGH/CRITICAL) | Trivy (`aquasec/trivy@sha256:6c905f47…`) | 35 findings, **all inside npm, which the base Node image ships and the app never runs** (`/usr/local/lib/node_modules/npm`: tar, brace-expansion, cross-spawn, picomatch, pacote, ip-address, sigstore). Fixed by removing npm/npx/corepack from the runtime image (`Dockerfile`); re-scan: **0** (Alpine and Node packages). |
| Secrets in the whole git history (223 commits) | Gitleaks (`zricethezav/gitleaks@sha256:c00b6bd0…`) | 8 hits, **all test fixtures or false positives**: a fake key header in a DLP test, made-up passwords and secrets in `tests/preflight.sh`, `tests/unit/push.test.ts`, `tests/unit/production-check.test.ts`, and a date calculation in `scripts/preflight.sh`. No real credential. |
| Web application, passive scan of the production build (63 rules) | OWASP ZAP baseline (`zaproxy/zap-stable@sha256:d0fa70b1…`) | **0 failures**, 63 passed, 5 informational notes (no content type on a redirect, "non-storable content" on pages meant not to be cached, a modern-web-app note, a missing optional `Cross-Origin-Embedder-Policy` header). |

## What this does not cover

- ZAP saw only what an **unauthenticated** visitor can reach (the sign-in page and redirects). It did not sign in, so the API behind the sign-in, access control between people and workspaces, and injection into those endpoints were **not** scanned; the integration tests (`tests/integration/security*.test.ts` and others) cover many of those by hand-written cases.
- No active attack scan (ZAP's full scan) and no business-logic testing.
- The mobile and desktop apps, the Caddy host configuration and the real network were not scanned.

The independent human test is still the item that finds what these cannot.

## Code review of access control and sign-in (2026-12-14)

Two read-only reviews by separate reviewers (not the author), every finding checked against the code by the author before any change, each fix with a test that fails without it.

**Fixed (with tests):**
1. A person removed from channels by an administrator (a guest's channel limit) or by a directory group change (SCIM) kept receiving those channels live on their open connection until it reconnected. Both now announce the change.
2. A slash command could post as a person whose role may not send messages. Now they see the answer, the channel does not.
3. A file of a deleted message (kept for a legal hold) stayed downloadable, listed and searchable for the channel's members. Now it is served to nobody.
4. A cookie session of a deactivated account was refused only because every deactivation path ends the sessions; the check is now also made on every request.
5. The saved LDAP service-account password was sent to whatever directory address was typed next to a blank password field (the connection test, the user test and the save). It is now used only for the directory it was saved with (same address, account and STARTTLS).
6. The saved single-sign-on client secret stayed when the provider address or client id was changed, so it could be sent to a provider of the editor's choosing. It is now dropped, and must be typed again.

**Fixed after a decision (Option A, 2026-12-14): only the Owner may change how people sign in through an outside provider.** Anyone holding the "authentication" permission (`p_admin_auth`, which an Administrator has by default) could take over a peer Administrator's account: they pointed single sign-on, SAML or LDAP at a provider they run, which then said it was the other administrator's email address, and the first sign-in linked that provider identity to the existing account (only the Owner was protected). Saving the OpenID Connect, SAML and LDAP settings now needs the Owner (`403 owner_only`); Administrators can still read them and test the directory connection. Tests: `oidc`, `saml`, `ldap-roles` (they fail without the rule). Consequences: the rule "sign in once with the provider before requiring it" now only matters for the Owner, who cannot be locked out, so it never fires; an Administrator who needs a change asks the Owner. Not chosen: letting Administrators configure but never linking a provider identity to an account of equal or higher rank (needs the configuring person's rank remembered, a migration).

**Open:**
- A workflow keeps running as its creator after the creator is demoted (it only checks they are still active and in the channel). Low.

**Noted as design, not bugs:** OAuth read scopes are not enforced (a token with only `profile` can read what the person can read); `/calls/config` gives every signed-in session, including a guest, the same TURN credential; compliance export (all DMs and private channels) needs only `p_admin_settings`; the default Member role may remove an equal-rank member from a channel. (A workspace-wide outgoing webhook used to receive direct messages and private channel text; fixed: it now hears public channels only.)

**Reviewed and found sound:** messages, channels, files, boards, threads, search, bootstrap, users, teams, invites and shared channels (membership, workspace and role checks); the gateway; OIDC (state, PKCE, nonce, issuer), SAML (signature, replay, audience), the OAuth provider (exact redirect, PKCE, single-use codes); outbound calls from workflows and link previews (resolved address pinned, private ranges refused); secrets are never returned by the admin APIs.
