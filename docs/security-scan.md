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

**Open:** none known.

(Fixed since this review, confirmed 2026-12-30: a workflow kept running as its creator after the creator was demoted — it now also re-checks the creator still holds `p_admin_settings` before each run, with `tests/integration/workflows.test.ts` → "stops running as its maker once they have been demoted".)

**Noted as design, not a bug:** the default Member role may remove an equal-rank member from a channel. (A workspace-wide outgoing webhook used to receive direct messages and private channel text; fixed: it now hears public channels only.)

**Fixed since this review, confirmed by a later read of the code (2026-12-30):** OAuth read scopes are now enforced (`server/lib/oauth-scope.ts`'s `scopesAllowReading`, wired into `server/lib/http.ts`) — a token granted only `profile` can no longer read messages or files; compliance export now refuses anyone who is not the Owner, on top of the `p_admin_settings` permission check (`src/app/api/v1/admin/compliance-export/route.ts`); and `/calls/config` hands out a distinct, hour-limited, per-user TURN credential whenever `TURN_SECRET` is configured (the shared-credential behaviour only happens if an install configures a single static TURN username/password instead).

**Reviewed and found sound:** messages, channels, files, boards, threads, search, bootstrap, users, teams, invites and shared channels (membership, workspace and role checks); the gateway; OIDC (state, PKCE, nonce, issuer), SAML (signature, replay, audience), the OAuth provider (exact redirect, PKCE, single-use codes); outbound calls from workflows and link previews (resolved address pinned, private ranges refused); secrets are never returned by the admin APIs.

## Pre-production review (2026-12-14)

Run before merging `dev` into `main`. Scanners as above, re-run on the current tree; four independent read-only reviewers (API routes, browser side, sign-in and cryptography, desktop/mobile/deployment), each finding checked against the code by the author before any change. No reviewer found a critical or high problem.

| Check | Result |
|---|---|
| `npm audit --omit=dev` (web, desktop, mobile) | **0** in each |
| Trivy, built image (HIGH/CRITICAL, fresh database) | **0** |
| Trivy, repository files (lockfiles, Dockerfiles, compose, secrets) | 2 notes, both Dockerfiles for the Caddy proxy (runs as root, the image's default) and a test-only Samba image; no vulnerable package, no secret |
| Gitleaks, whole history | the same 8 test fixtures as before; no real secret |

**Fixed (each with a test that fails without it):**
1. **Rate limits could be lifted by a random cookie.** A limit counted a caller under whatever session cookie it sent, never checking it was real: a new random cookie per request gave a fresh allowance (every default, upload, search, link-preview and export limit), and a bot token sent with a junk cookie was counted under the junk. A cookie or bearer token now gives its own bucket only if it is a live session or token; otherwise the caller is counted by address. (Two reviewers found this independently.)
2. **A text could be built to make a blocking DLP rule time out and slip past it** (the timeout counted as "no match"), and each stalling rule cost 100 ms of the shared process. A timed-out pattern now counts as a match, and after one stall the rest are not run (blocking rules not checked count as tripped).
3. **An administrator could send a private channel they are not in to an address of their choosing** (an outgoing webhook bound to it). Binding to a private channel now needs membership.
4. **An administrator could send a stored connection's access token to an address of their choosing** (outgoing webhook or slash command with a connection). Binding a connection is now the Owner's.
5. **An app presenting another app's refresh token destroyed it** (the token was revoked before the app was compared). Only the issuing app can spend it.
6. **An incoming webhook skipped the DLP rules of a shared channel's host workspace.** It now uses the channel's rules, like slash commands.
7. Smaller: a push-notification tap now uses the same-site path check as every redirect (a backslash form passed the old one); a labelled link `<https://real|https://bank>` shows where it really goes when its label looks like another address; the URLs typed for webhooks, commands, OAuth apps and connections must be http(s); the desktop app refuses redirects and framed navigations to another site and requires the asking frame (not only the page) to be the server's before granting camera or microphone; the desktop installer's runtime is built with `RunAsNode`, `NODE_OPTIONS` and `--inspect` switched off and its code loaded only from the packed archive (checked on a packaged Linux build); CI installs the desktop and phone apps from their lock files (`npm ci`) and sets Android `allowBackup` off; CI warns when the phone app is built without a server list.

**Not changed, needs a decision or outside work:**
- **Signing secrets of outgoing webhooks and slash commands are stored readable** (other secrets are hashed or encrypted). Encrypting them needs a data migration on the live database.
- **Legal-hold release and message retention need only the settings permission** (one administrator can release a hold, set retention to 30 days, and let the hourly job delete held data). Each step is audited. Owner-only would be consistent with the sign-in provider rule.
- **Compliance export needs only the settings permission** (see above); **OAuth read scopes are not enforced**.
- **Lockout is checked before the password hash and counted after it**, so about 60 parallel guesses can be tried against one account before the 10-attempt limit applies, and ten wrong passwords lock an account for 15 minutes for anyone (a targeted lockout). Fixing it changes the sign-in rules.
- A refresh-token chain never expires (each rotation is a new row); reuse of a revoked token does not revoke what was issued from it.
- A restore from an old backup brings back revoked tokens, reset links and invitations (only sessions are cleared).
- `TRUSTED_PROXY_HOPS` defaults to 1: correct behind the shipped Caddy; wrong if the proxy is removed and the setting forgotten.
- Backup and user-creation scripts put the database password or a new password on the command line (visible to local users while they run).
- An email change takes effect at once, without confirmation from the new address and without ending other sessions.
- Docker images are pinned by tag, not digest; the backup container installs `rclone` and `age` when it starts.
- The CI Android build defaults to "any server" when no list is set (a debug build; CI now warns).
- SSRF block-list gaps (NAT64, 6to4 and the documentation ranges), a role's deletion not being rank-checked, and error messages that reveal an internal address to an administrator (all low).
- **Not tested at all here:** the apps on a real phone or desktop, and anything against a real identity provider. These need the people and accounts listed in `pendingtask.md`.

## Later review passes (second to fourth)

Each finding was checked in the code before any change, and each fix has a test that fails without it (`tests/integration/security-review.test.ts`, `security-batch.test.ts`, `gateway.test.ts`, and unit tests).

**Fixed**

- Rate limits: IPv6 callers counted by /64; a limit key only for a live session or token; wrong passwords are counted *before* they are tried, so parallel guesses cannot all be checked.
- Data-loss prevention: a pattern that stalls is time-limited and fails closed for blocking rules only; an unbounded repeated alternation such as `(a|a)*$` is refused when saved; the rules now cover board cards, comments and playbooks too.
- Anonymous endpoints: the workflow webhook reads at most 16 KiB; a reset link is checked before any password is hashed; a malformed cookie is not a server error; an invite link cannot bypass single sign-on or the allowed email domains.
- Reading: a message deleted under a legal hold is no longer served to its channel; a notification no longer keeps a message's words after you leave the channel; guest access ends on the next request; an archived channel is read-only (pin, react, edit, delete, delete file); a deleted message cannot be pinned.
- Integrations: an administrator needs to be in the private channels of a bot to issue it a token; an incoming webhook stops when its bot leaves the channel; directory (LDAP) tests are the Owner's; signing secrets for outgoing webhooks and slash commands are stored encrypted (existing rows are encrypted by `rotate-secrets --apply`); outgoing webhooks and OAuth apps are held to their scopes, for reading as well as writing.
- Owner-only: legal-hold placing and release, the compliance export, and changing how long messages or files are kept.
- Accounts: changing the email ends every other session; a name cannot be taken that someone else here goes by, or hidden in invisible or direction-changing characters; a custom role that holds more than the Administrator ranks with it (an Administrator cannot reset its password); adding people to a channel needs the member-management permission; guests cannot add emoji.
- Settings that were saved but not enforced now are: maximum upload size, "anyone can invite", the file-retention window, the allowed sign-up domains.
- Shared channels: the other workspace's people appear as a name and presence only (no address, title, role); a partner's hold on a person follows what they wrote into a channel another workspace hosts; share offers are rate limited.
- Gateway: a frame is read before its rate allowance is chosen (an escaped `"event"` key could borrow the call-signal allowance); removal from a channel cuts delivery at once, before the membership is re-read; an archive no longer makes every connection re-query.
- Outbound requests: the private-address check reads every spelling of an IPv6 address that wraps an IPv4 one (hex-mapped, NAT64, 6to4, Teredo, site-local), and more reserved IPv4 ranges.
- Calls: with `TURN_SECRET` each person gets their own relay credential that lasts an hour.
- Deployment: base images pinned to digests (Dependabot proposes updates); scripts take the owner password from `HELIX_PASSWORD`, not the command line; `restore.sh` clears reset links and app grants, and `--revoke-integration-tokens` revokes bot tokens.
- Desktop: single sign-on redirects work under the stricter navigation rules; the shipped Caddyfile limits request bodies to 64 MB.

**Left as they are, by design or because they cannot be removed**

- Sign-in lockout can be triggered against a named account by someone who knows the address (the usual trade-off of locking at all). It is softened by the proof-of-work puzzle after three wrong passwords, the per-address limit, an email to the account's owner, an alert to administrators when it looks like an attack, and unlock by an administrator or a password reset.
- Whether an address is already used in the workspace is visible when changing an email or joining (people here can see each other's addresses anyway); whether a workspace address exists is visible to someone offering a channel (now rate limited).
- Retention and the compliance export of a channel stay with the workspace that hosts it; a partner's hold now protects its own people's messages there, but its export does not include them.
- Each side of a shared channel manages its own people: the host cannot remove an individual partner user, only end the share.
- `TRUSTED_PROXY_HOPS` assumes one proxy in production (the bundled Caddy); `preflight.sh` fails on 0 and a wrong value shows as everyone sharing one address.
- A `request_body` size limit in the live `/etc/caddy/Caddyfile` is the operator's to add (`request_body { max_size 64MB }`).
