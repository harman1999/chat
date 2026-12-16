# Security audit — 2026-11-13

Scope: the whole application (Next.js API and pages, WebSocket gateway, Postgres,
Redis, configuration, dependencies, git history). Method: code review, a sweep of
every API route as anonymous / member / administrator / owner / a user of another
workspace, hostile-input fuzzing of every route, targeted attacks, and a stress
test of a production build. Every finding below was **reproduced against the
running app before it was fixed, and re-tested after**.

No test files were added to the repository (by request); the attack scripts were
run from a scratch folder.

## Findings

| # | Severity | Finding | How it was shown | Fix |
|---|---|---|---|---|
| 1 | **Critical** | Any Administrator could make themselves Owner, demote the Owner, deactivate the Owner (ending their sessions), or create a new Owner account. The role, status and create-user routes checked the permission but not *rank*. | An administrator changed their own role to Owner (204) and deactivated the real Owner. | `server/lib/rank.ts`: act only on people below you, assign only roles below yours, nobody changes their own role, only the Owner edits the Administrator role, nobody grants a permission they do not hold. 24 attack/allowed cases re-tested. |
| 2 | **High** | Stored XSS through file uploads. Files were served with the *uploader's* content type and `inline`; an HTML or SVG attachment ran as the app, with the opener's session. | An uploaded `evil.html` came back as `text/html; inline` to another channel member. | Inline only if the bytes really are PNG/JPEG/WebP/GIF; everything else `application/octet-stream` + `attachment`; `nosniff`, sandbox CSP, `Cross-Origin-Resource-Policy`. |
| 3 | **High** | The WebSocket gateway could be crashed by one malformed or oversized frame (unhandled `error` event), cutting realtime for every user. Also: no `Origin` check, 100 MB default frame size, no message-rate or connection limits, sockets outlived sign-out, unreachable cleanup for sockets that closed during setup. | A 5 MB frame killed the process. | Error handlers first; `maxPayload` 4 KB; `Origin` allow-list; 20 frames/s; 10 sockets per person; sessions re-checked every 30 s; listeners attached before any `await`; `/health` reveals nothing. 13 hostile-frame cases survived. |
| 4 | **High** | Session token exposure: the cookie value was the stored session id, returned in the login response body and listed by `/users/me/sessions`; also used verbatim in Redis rate-limit key names. | Login response had `accessToken` equal to the cookie; the sessions list contained the live id. | Cookie is a random 256-bit token; only its SHA-256 is stored, keyed on, listed, or used in Redis keys; the body no longer carries it. (Everyone is signed out once on deploy.) |
| 5 | **High** | Request-size limits could be skipped: they trusted `Content-Length`, so a chunked body had no limit. | A 60 MB chunked "JSON" body was fully buffered and parsed against a 1 MB limit. | `readBytes()` counts bytes as they arrive; used for JSON, images, logos, file uploads and OAuth token requests. Refused bodies are drained so the connection stays usable. |
| 6 | **High** | Production dependencies: Next.js 16.3.5 (RCE paths in image optimisation and `use cache`, SSRF, cache poisoning), `zod`, `sharp`, `source-map-js`. | `npm audit`: 1 critical, 3 high. | Next 16.4.6 and patched versions. `npm audit --omit=dev`: 0. (7 moderate remain, all in ESLint tooling, never shipped.) |
| 7 | **High** | Production would start with the **publicly known default** `ENCRYPTION_SECRET` (and default database password, http `PUBLIC_URL`), encrypting stored credentials with a key printed in the source. | Read of `server/env.ts`. | `server/lib/production-check.ts`, run at server start: refuses missing, placeholder or short secrets, the default DB password, missing Redis, non-https public URL. |
| 8 | **Medium** | Client address taken from the client-controlled left of `X-Forwarded-For`: per-IP rate limits could be dodged by rotating a made-up address, and false addresses were written to the audit log and session list. | 40 forgot-password requests with 40 forged addresses all passed a limit of 20; the session recorded `6.6.6.6`. | `TRUSTED_PROXY_HOPS`: read from the right by the number of trusted proxies; ignored when 0. |
| 9 | **Medium** | DNS rebinding could bypass the SSRF guard (the name was checked, then resolved again by `fetch`). | Simulated hostile DNS answered public, then 127.0.0.1. | `safeFetch` validates the address the connection actually uses; no redirects; response capped. Used by webhooks, slash commands, OAuth and single sign-on. |
| 10 | **Medium** | A flood of sign-ins starved Node's worker-thread pool, which also does the DNS lookups database connections need: 24 of 300 requests failed with 500 and queued for 7 s. | 100 concurrent bad logins. | At most 3 hashes at once, short queue, fast 503 beyond it. After: 0 errors; normal requests stayed at ~40 ms. |
| 11 | **Medium** | Cross-origin state-changing requests accepted from other origins on the same site (e.g. another port on localhost). | Login accepted from `http://localhost:4000`. | Origin check in `handler()`; `evil.example`, `null` and other ports now 403. |
| 12 | **Medium** | No security headers: no CSP, clickjacking protection, `nosniff`, referrer policy, HSTS; `X-Powered-By` revealed the framework. | Response headers. | `next.config.ts`: CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP, HSTS (production), `no-store` + sandbox CSP on `/api`. |
| 13 | **Low** | Password hashing at Node's default scrypt cost (16 MiB, ~40 ms) with the parameters not stored, so it could never be raised. | Measured. | N=2^16, r=8, p=2 (OWASP), parameters stored in each hash, upgraded at next sign-in, timing equalised for unknown/old accounts. |
| 14 | **Low** | A NUL character in any text reached Postgres and produced a 500 (16 routes). | Fuzzing. | Rejected with 400 centrally (body, path, query). |

## Checked and found sound

- **Secrets:** none in the working tree or the whole git history; `.env.local` never committed; no server variable or secret value in the browser bundle; no dotfile, source or `.env` reachable over HTTP; the API never returns hashes, secrets or full tokens (57 endpoints read as owner and scanned); logs contain no tokens, cookies or passwords. The one committed "capture" (`scripts/har`) was a screenshot.
- **Authentication boundary:** of 138 route/method pairs, 127 refuse anonymous callers with 401 and the other 11 are the public ones by design; 53/53 admin pairs refused to a member.
- **Tenant isolation:** 17/17 attempts by a real user of another workspace refused (read, write, search, DMs, admin, avatars, logos).
- **Private channels, DMs, other people's messages:** all refused to non-members.
- **SQL injection:** every query is parameterised; the only interpolations are constants and one fixed-map table name.
- **XSS in messages:** React rendering, no `dangerouslySetInnerHTML`, links only `http(s)` with `noopener`.
- **SSRF guard:** 34 bypass forms blocked (decimal/hex/octal IPs, IPv6-mapped, metadata addresses, `user@host` tricks, non-http schemes).
- **Single sign-on:** PKCE, one-time `state` bound to the browser, nonce, signature/issuer/audience/expiry checks; 13 forged-token cases refused (unsigned, wrong key, HS256 with the public key, wrong audience…).
- **One-time secrets:** a 1-use invite redeemed by 25 parallel requests created exactly 1 account; a reset link used 20 times at once succeeded once.
- **HTTP layer:** 100 KB URLs/headers → 431, request-smuggling probe → 400, 1,500 stalled connections cost nothing.
- **Logout:** a copied cookie is dead after sign-out.

## Stress test (production build, 8 cores)

| Scenario | Result |
|---|---|
| Mixed reads, 60 concurrent | 645 req/s, p99 141 ms, 0 errors |
| Writes, 50 concurrent | 583 req/s, p99 199 ms, 0 errors |
| Search, 80 concurrent | limited to 60/min per user as designed (429); latency unaffected |
| 100 concurrent bad sign-ins | ~10/s handled, the rest a fast 503; 0 errors; other requests unaffected |
| 1,500 stalled connections | normal requests 14 ms |
| WebSocket floods and malformed frames | all refused or cut off; gateway never down |

## Update 2026-12-04

- Dependency audit, now a CI gate: `ws` (the live-connection gateway's library) had a new high-severity advisory (unbounded automatic pong replies → memory exhaustion, GHSA-37g9-w4hg-h9qr). Upgraded to 8.23.1; `npm audit --omit=dev` reports 0. The gateway's frame limit, origin check and session check were re-verified against it.
- The attacks in this audit are now automated tests (`tests/`, README → Testing): privilege escalation, upload XSS, session-token storage, lockout, body limits, cross-origin changes, security headers and CSP nonces, and a route-surface check that every route requires a session.

## Added 2026-12-05 (after the audit)

- Key rotation (`ENCRYPTION_SECRET_PREVIOUS`, `rotate-secrets`), structured JSON logs with request ids and secret masking, a common/breached password check, malware scanning of uploads with a real ClamAV option, and a *real* "block programs and scripts" rule (the storage page's earlier switches for these were decorative and enforced nothing — removed). See README sections of the same names.

## Review of the newest code, 2026-12-09

An independent read (a separate reviewer with no stake in the code, read-only) of what was added since the audit: shared channels between workspaces, phone push, boards, playbooks and workflows, and the directory sign-in change. Every finding was checked against the code by the author before fixing; the fixed ones each have a regression test that fails without the fix.

Fixed (2026-12-09):

- **A typed password could be sent to other workspaces' directories.** My change letting a `name@domain` that matches no account be tried against the directory (so an Active Directory user principal name works) asked every enabled directory of every workspace when the sign-in named none, so a mistyped email went, with the password, to a directory another workspace's administrator controls. Now a name with an "@" is asked only where unambiguous: the workspace is named, or exactly one directory is switched on (`server/lib/directory-scope.ts`). A bare username (no "@") still asks every directory, as before: it has no other way to be resolved.
- **Phone tokens outlived the session.** Ending every session (password reset, sign out everywhere, leaver) or deactivating a person left the native app's notification token, so a lost phone kept lighting up with message previews. Both now delete the tokens.
- **Anyone in the host's channel could remove the partner's people** (the guard only ran from the partner's side). Now neither side removes the other's.
- **The host's sensitive-data rules did not apply to the partner's posts and edits** in the host's channel. They do now (the poster's rules and the channel owner's).
- **A workflow kept relaying a channel after its maker left it.** It now requires the maker to still be in the channel it listens to.
- **Saved messages, mentions and followed threads stayed readable after leaving a channel or after a share ended.** They now require current membership.
- **Guests could read every playbook** and make one. They see none and make none.

## Second penetration review, 2026-12-09

Two further independent source reviews (authentication and identity; authorization, files, outbound requests, rendering, the gateway), each finding checked by the author before fixing; each fix has a test that fails without it (`tests/integration/pentest-fixes.test.ts` and others).

Fixed:

- **The owner could be signed in by a provider an administrator configured** (the earlier "decision for the owner"): the owner now signs in with a password only; no directory or single-sign-on identity is linked to or accepted for the owner (LDAP, SAML, OpenID Connect).
- **A read-only OAuth token could write** by padding the `Authorization` header ("Bearer  token"): the scope check and sign-in now read the header with one shared parser (`server/lib/bearer.ts`).
- **A link preview could freeze the whole server** (a page of unclosed `<meta` tags took a quadratic regular expression 20+ seconds): pages are scanned once, with a cap on tags.
- **A custom sensitive-data pattern could freeze the server** (`((a+))+$` passes the save-time check): custom patterns now run with a 100 ms limit and count as no match when cut off.
- **Team management reached private channels**: adding people to a team no longer puts them into private channels the person adding is not in.
- **An address claimed, not proved, could be squatted** (changing one's own email, or typing one on an invite link, then the real person signing in through single sign-on or the directory): such accounts are marked unconfirmed and providers do not link to them until an administrator confirms (`email-verified`).
- **Any member could remove anyone from a channel** including the owner, or the other person from a direct message: direct messages cannot have people removed, and nobody removes someone who outranks them.
- **Role switches that did nothing**: send messages, upload files, pin, edit and delete one's own messages are now enforced (bots are governed by their token, not a role's switches). `p_msg_delete_any` and `p_file_delete_any` remain unenforced: deleting others' messages and files is not a feature the app offers.
- **Open redirect after sign-in** (`next=/<tab>/evil.example`, `/\evil.example`): the target is resolved as a browser would and must stay on this site (`src/lib/safe-path.ts`).
- **Gateway**: a frame that named its event twice borrowed the larger call-signal allowance; and repeated call joins rang the other person each time (now once a minute per conversation).
- **Slash-command replies** skipped the channel owner's sensitive-data rules and the archived check; **a trailing dot** ("invoice.hta.") got past "block programs and scripts".

Not changed:

- With `OUTBOUND_ALLOW_PRIVATE=true` (a documented switch, off in production) any member can make link previews fetch internal addresses. Leave it off outside a trial.
- A sign-in with an "@" name that matches no account can take slightly longer than one that does where some directory is on (a network round trip).

## Remaining risks / recommendations

- ~~`script-src` allows inline scripts~~ — fixed 2026-11-14: per-request nonce + `'strict-dynamic'` (`src/proxy.ts`, `src/lib/csp.ts`). `style-src` allowed inline (React `style` attributes) — also fixed 2026-12-05: production allows no inline style elements or attributes except a few fixed hashes (README → Security → Content Security Policy; checked on every page by `tests/integration/csp-styles.test.ts`).
- Expensive password hashing means a distributed attacker can saturate sign-in capacity (~10/s) and delay legitimate sign-ins; rate-limit `/api/v1/auth/*` at the proxy too. (Done 2026-12-05: Caddy limits each address, `AUTH_RATE_LIMIT` a minute; many-address floods still need provider-level protection.)
- Until each person signs in once after the hashing upgrade, an old-hash account answers a wrong password ~40 ms slower than an unknown address.
- Two-factor sign-in was added afterwards (2026-11-14, README → Two-factor sign-in). Account lockout and security-event emails were added the same day (README → Security emails and account lockout).
- Set `TRUSTED_PROXY_HOPS` correctly in production; too high lets clients choose their address.
- Re-run `npm audit --omit=dev` on every release.
