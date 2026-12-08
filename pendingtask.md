# Pending tasks — what Helix lacks

Started 2026-11-12, last updated 2026-12-08. Not every item was re-checked against
the code, so confirm before starting one. `[x]` = done, `[ ]` = still to do.

## 0. Open after the 2026-12-08 deploy (needs you)

Production now runs everything up to the shared-channels screen (migrations 0034–0039). These are what is left from that deploy; each needs something only you can supply.

- [ ] **Push the unpushed commits and watch CI.** `git push origin dev` for `74a1fb5` (alerts recorded) and `4c9ee38` (several alert destinations). CI run 19 (`827333d`, the first with the v5 actions) has shown "running" for over an hour: open it on GitHub, cancel and re-run it, or paste the failing step.
- [ ] **Check the live site by hand.** Sign in on https://chat.example.com and click through a board, a workflow, a call and a shared channel. Nothing was signed in on production after the deploy; the new features are proven only by CI and tests.
- [ ] **A second alert destination outside the site.** Send a Slack or Discord (append `/slack`) webhook URL; it is appended to `ALERT_WEBHOOK` in `/etc/helix-cron.env` and tested with a failure and a recovery. The current webhook is on chat.example.com itself, so it cannot report the site being down.
- [ ] **Rotate the exposed webhook and bot token.** The incoming webhook URL and bot token pasted into chat on 2026-12-08 count as exposed: make a new webhook in Administration → Integrations, delete the old one, and update `ALERT_WEBHOOK`.
- [ ] **Off-site backup copy** (item 2). Send the storage destination (a new bucket and a NEW key) and the public `age1…` key (`age-keygen` on your own machine; keep the private file off this server); put the storage credentials into `/etc/helix-cron.env` yourself as `RCLONE_CONFIG_OFFSITE_*`. Then: `scripts/offsite.sh --check`, a nightly cron line, and `--watch`. `age` and `rclone` are installed; the pipeline was proven with a scratch key. Until then backups live only on this disk.
- [ ] **Test email** (item 4). Create a NEW SMTP account (the one pasted earlier is exposed), enter it in Administration → Notifications, tell me, and I send the test. Mail stays off until then (allowed).
- [ ] **Rotate the earlier exposed SMTP and Spaces credentials** (pasted into chat before 2026-12-08), whether or not you use them again.
- [ ] **Run the desktop shell once on a real desktop** (`cd desktop && npm install && HELIX_URL=... npm start`) and report what you see; nothing in `desktop/` or `mobile/` has been run on a device yet.

## 1. Before real users (production readiness)

Assessed 2026-11-14: fine for a closed internal pilot behind HTTPS, **not yet** for a
public or enterprise launch. Do these first, in this order.

- [x] **Deployment path** — done 2026-12-04. `Dockerfile` (standalone web build, bundled gateway and tools, non-root), `docker-compose.prod.yml` (Caddy HTTPS front on 80/443, web, ws, migrate-before-start, Postgres, Redis, capped logs), `Caddyfile`, `.env.production.example`, `/api/v1/health`, Prometheus metrics, `scripts/bootstrap.ts` for the first workspace and owner. Ported from `production-hardening` by hand rather than merged (that branch split off long before the security work). Tested end to end on a throwaway stack. README → Deploying to production.
- [x] **Backups with a tested restore** — done 2026-12-04. `scripts/backup.sh` / `restore.sh`, nightly `backup` service, weekly automatic restore drill, real restore tested (database and files destroyed, then recovered). README → Backups and restore.
- [x] **Off-site copies** — done 2026-12-05. Each backup is encrypted with `age` (public key only on the server) and copied with rclone to any S3 / SFTP / cloud remote, read back and compared, trimmed to `OFFSITE_KEEP` sets; `offsite.sh --fetch` brings one back with the private key. Every scheduled job runs through `run-job.sh`, which posts failures (and recovery) to `ALERT_WEBHOOK`; a daily `backup-watch` alerts when backups or copies stop arriving. `npm run test:offsite` (in CI). README → Off-site copies. **Still yours to do:** pick a destination, make the key pair, run `--check` against it, and practise one `--fetch` restore on a real remote (tested here against a folder, not a real S3/SFTP service).
- [x] Structured JSON logging with request ids, secret masking, and a request log for errors and slow calls — done 2026-12-05 (README → Logs)
- [ ] **A real run on the target host** (2026-12-08: the live probe, `scripts/preflight.sh --live`, was run against https://chat.example.com from this machine and passed every site check: certificate valid 87 more days, http→https, HSTS, CSP, app/database/Redis ready, `/ws` gateway, metrics not public. Still yours: decide `OFFSITE_REMOTE` and `ALERT_WEBHOOK`, move `BACKUP_PATH` to another disk, send one test email from Administration → Notifications). Original task: real domain and certificate, real SMTP is optional now: without credentials run with `--no-mail` / `MAIL_DISABLED=true` (checklist accepts it; admins reset passwords) — done 2026-12-06. The mail tests need no real SMTP (they use a test catcher). If you later add SMTP, send one real test email (Administration → Notifications). **2026-12-08 (production host):** deployed (backup, migrations 0034–0039, build, restart; health, websocket and new routes checked). Scheduled on the host through `/etc/cron.d/helix-jobs` (a copy is in `deploy/`): nightly backup 02:15, weekly restore drill, site watch every minute, monthly GeoIP refresh; each tested as cron runs it. Still open and only yours: `OFFSITE_REMOTE` + `OFFSITE_AGE_RECIPIENT` (a copy off this machine; backups are on the same disk today), `ALERT_WEBHOOK` is set (2026-12-08, a Helix incoming webhook on the site itself; a simulated failure and recovery both arrived; note: it cannot report the site being down, so a second destination outside this site, e.g. Slack or a phone push, is still advisable), and one test email.
- [x] **Automated tests and CI** — done 2026-12-04, at your request (they were removed on purpose on 2026-11-12). ~120 unit tests, ~150 integration tests against a real production build, a backup-restore drill, and `.github/workflows/ci.yml` (lint, types, unit, audit, integration, backup drill, image build). Break-it checks: five deliberate regressions were all caught. README → Testing.
- [x] **Run CI once for real.** Done 2026-12-08: pushed by the owner; run 18 (`d1982b0`) passed every job (lint/types/unit/audit, integration, browser, backup and restore, production image). The first runs found three things, all fixed: two lint errors (a render-time global write, a `let` that should be `const`), a race in the backup drill (Postgres readiness was checked over the socket, which the image's temporary setup server also answers; now checked over TCP three times running, and the compose healthchecks likewise), and a Node 20 deprecation warning (actions moved to v5).
- [x] Browser (end-to-end) tests — done 2026-12-05. `npm run test:e2e` (Playwright + Chromium, in CI): sign-in/out, messaging, live delivery between two browsers, markup shown as text, every screen loading cleanly (no script error, failed request or CSP violation), permissions, a phone-sized screen, the offline page. They found and fixed six real bugs: a sent message showed twice for a moment (the live update can beat the reply to the send); the sign-in form was prefilled with a demo address; the app asked for channel, DM and member lists before it knew the workspace (three 404s on every page load); a person created by an administrator joined no channel (the workspace's default-channels setting was never applied) and then saw a loading skeleton forever; the signed-in person's own status read "Offline" until a reload (no presence events were handled); and the passkey autofill attempt showed a raw browser error. Each fix was undone on purpose and its test failed. Also: three slow security-email tests had only the default 30 s and were passing by luck (now 90 s). Still open: component tests (the old suite was not replaced; the browser tests cover the screens end to end), accessibility scanning, other browsers (Firefox, Safari), and a visual-regression baseline.
- [x] Tests for the WebSocket gateway and for OpenID Connect single sign-on — done 2026-12-05. The integration runner now starts the gateway; `gateway.test.ts` (33 tests: who may connect, origin check, frame size and rate limits, the per-person cap, who receives what, session end closes the socket, presence) and `oidc.test.ts` (36 tests against a fake provider that checks PKCE and the client secret and can forge tokens). Each rule was broken on purpose and the tests failed (6 gateway breaks, 11 SSO breaks). Found and fixed: a Redis message that was valid JSON but not an object (`null`) threw inside the gateway's event handler. Added `WS_HEARTBEAT_MS` (default 30 s). Still not covered: SAML is tested separately; a real browser against the gateway; load on the gateway beyond the 500-person run.
- [x] **Review-found security and production fixes** — done 2026-12-06 (an independent read of the code; every finding verified before fixing; `tests/integration/audit-fixes.test.ts`, three of the fixes broken on purpose and caught). Fixed: an administrator could grant their own role any permission one request at a time (rank and held-permission rules now match the bulk route); OAuth tokens ignored their scopes (read-only tokens can no longer change anything; refresh tokens expire after 30 days); mentions notified people outside a private channel; the gateway could be held open with a malformed cookie (and now has a 5 s sign-in deadline); deleting a message left its files downloadable; abandoned uploads filled the disk (hourly sweep after 24 h, 40 unsent per person, no overwriting a stored file); a team manager could pull private channels in and list their names; a deactivated bot's webhook kept posting; archived channels took new messages and removed members could edit old ones; two people opening a DM at once made two; the rate limiter could leave a counter with no expiry; a `$` in the SMTP password was truncated by Docker Compose; the metrics endpoint had no way for a scraper in (`METRICS_TOKEN`). Left alone on purpose (low risk): the owner password is briefly visible in `ps` during first setup; unauthenticated routes bucket by whatever cookie is sent (sensitive routes bucket by address or account); search treats `%` and `_` as wildcards.
- [ ] **Independent penetration test.** The 2026-11-13 audit was a self-audit; an outside review will find different things. A brief to hand them is ready: `docs/pentest-brief.md` (scope, accounts, what is already tested, known limits). Needs you to commission it.
- [x] **Production configuration checklist** — done 2026-12-05. `scripts/preflight.sh` checks `.env.production` (domain, https/wss URLs, secrets, database-password characters, `TRUSTED_PROXY_HOPS`, mail, off-site copies, alerts, risky switches); `--online` and `--live` also check DNS, the mail server and the running site (certificate, redirect, HSTS, CSP, readiness, `/ws`, metrics). `setup-production.sh` runs it before building. `npm run test:preflight` (33 cases, in CI). Also fixed: the example told people to make the database password with `openssl rand -base64 32`, which can produce a `/` that breaks the database address. Not yet run with `--live` against a real site (that is the "real run on the target host" task).
- [x] Load test with 500 simulated people (`tests/load/`): chat core passes, two sign-in limits found and fixed — done 2026-12-05. Extended 2026-12-05 with `PHASES=search,upload,soak` (README in `tests/load/`). Smoke results on a 2-core, 4 GB box with 100 people: uploads (50 KB to 20 MB, 100 at once) all succeeded, web memory stayed under 200 MB. Search over 300,000 messages: with people searching at a normal pace (every ~10 s) everything succeeded, median 45 ms rare word / 350 ms common word, slowest 2.3 s (phrase). Under a stress burst (~100 searches/s) the database saturated, searches took 6 s+ and some returned 500 (connection-pool timeout). Soak of 2 minutes: 100% delivery, no latency drift. Still to do: a real multi-hour soak (`PHASES=soak SOAK_SEC=14400`) and the 500-person search/upload run on the target host; pool exhaustion now answers a retryable 503 (`database.busy` counter) instead of 500 — done 2026-12-06.
- [x] Redis outage behaviour: sign-in, second step, password reset, SCIM token guessing and the limits behind them now fail CLOSED (503); everything else fails open, signed-in people keep working — done 2026-12-05. Alerting on `/api/v1/health?ready=1`, the gateway and the failure counters is built in — done 2026-12-06 (`scripts/health-watch.sh` runs every minute in the backup container and posts to `ALERT_WEBHOOK`; `docs/prometheus-alerts.yml` for Prometheus users). Still to do by the operator: an *outside* uptime monitor on `/api/v1/health?ready=1` (nothing inside the box can see the box die).
- [x] `ENCRYPTION_SECRET` rotation: versioned ciphertext, `ENCRYPTION_SECRET_PREVIOUS`, and `rotate-secrets` to re-encrypt — done 2026-12-05 (README → Rotating ENCRYPTION_SECRET)
- [x] Password check: common words (with substitutions), runs/repeats/digits-only, own name/email — always on; breached-password lookup (Have I Been Pwned, k-anonymity) optional with `PASSWORD_BREACH_CHECK=hibp` — done 2026-12-05
- [x] Malware scanning of uploads with ClamAV (`--scan`; refuses when the scanner is down unless told otherwise), plus a real "block programs and scripts" rule; the storage page no longer has decorative switches — done 2026-12-05. Rescanning files already stored — done 2026-12-06 (`scripts/rescan-files.ts`, `scan_status` on attachments, infected files refused with 403; tested, and the block was broken on purpose and caught). Profile photos and workspace logos are scanned too — done 2026-12-07.
- [x] Rate-limit `/api/v1/auth/*` at the proxy — done 2026-12-05. Caddy is built with a rate-limit module (`caddy/Dockerfile`); each client address gets `AUTH_RATE_LIMIT` (60) a minute on sign-in, second step, reset, passkey and SSO endpoints, then `429` + `Retry-After`; the sign-in form shows a readable message. Tested against the real Caddyfile (limit applies, `/auth/me` and pages unaffected, resets after a minute) and the Caddyfile is validated in CI. Still open: attacks from many addresses need provider/CDN protection, and the limit has not been tried behind a real load balancer.
- [x] Re-run `npm audit --omit=dev` before each release — now a CI step (fails on high). First run found `ws` (gateway library); fixed 2026-12-04. 0 production issues; moderate ones remain in ESLint tooling only.

## 2. Sign-in and security

Done:
- [x] Single sign-on with OpenID Connect (Google, Entra, Okta, Auth0…) — 2026-11-13
- [x] Security audit and hardening — 2026-11-13 (`docs/security-audit.md`)
- [x] Two-factor login (authenticator app + recovery codes), requirable per workspace, admin and owner reset — 2026-11-14
- [x] "Keep me signed in" on the sign-in form — 2026-11-14
- [x] Scripts need a per-request nonce; `'unsafe-inline'` removed from `script-src` — 2026-11-14
- [x] Security emails: new device, lockout, two-factor events, password and email changes — 2026-11-14
- [x] Account lockout after 10 failed sign-ins, with email and audit entry; password reset lifts it — 2026-11-14

To do:
- [x] Admin "Unlock account" button, "Locked" badge, and email alerts to administrators on lockout patterns — done 2026-12-04
- [x] Single sign-on: SAML 2.0 (SP-initiated; signature, audience, issuer, recipient, timing, InResponseTo and replay checks; metadata endpoint; admin settings; tested with a forging test IdP and a real SimpleSAMLphp IdP) — done 2026-12-05
- [ ] SAML: test against a real Okta / Entra / ADFS tenant (2026-12-08: now also tested against Keycloak, an independent real IdP, in `tests/integration/saml-keycloak.test.ts`: assertion-signed, response-signed, both, RSA-SHA512, persistent name id, wrong password, wrong certificate; run with `SAML_INTEROP=1`. Still unproven: your tenant's own metadata, attribute names and encrypted assertions); add provider-initiated sign-in and single logout only if needed (both are deliberately off)
- [x] Directory sign-in: LDAP / Active Directory (search, then bind as the person), with test buttons, auto-create, requirement, STARTTLS/ldaps with verification — done 2026-12-05
- [x] LDAP: group→role mapping — done 2026-12-07
- [ ] LDAP: test against a real Active Directory (2026-12-08: now also tested against Samba acting as an AD domain controller, `tests/integration/ldap-ad.test.ts`, run with `LDAP_AD=1`: short-name and email sign-in, disabled accounts, password changes, direct and nested group roles. Known limit found: a user principal name that differs from the `mail` address cannot be typed to sign in, because anything with an "@" is looked up as an email address; short names and the mail address work. Not covered: LDAPS/StartTLS against AD's own certificate, large forests, referrals; nested groups are done 2026-12-07: opt-in "Include groups inside groups", walked by Helix up to 10 levels / 1000 groups, tested on OpenLDAP; only the real-AD run is left)
- [x] LDAP: people removed from the directory are signed out within the hour (careful background check with a safety stop; tested against a real OpenLDAP, broken on purpose and caught) — done 2026-12-07
- [x] LDAP: sign in with a bare username (sAMAccountName), and several servers with failover
- [x] Automatic provisioning and removal of people (SCIM 2.0, users) — done 2026-12-04
- [x] SCIM: Groups (provider groups become teams; deliberately never roles) — done 2026-12-07
- [x] SCIM: bulk operations — done 2026-12-07 (`POST /scim/v2/Bulk`: up to 100 operations, POST/PUT/PATCH/DELETE on `/Users` and `/Groups`, `bulkId:` references, `failOnErrors`; each operation runs the single-request code so validation, refusals and audit are unchanged; `tests/integration/scim-bulk.test.ts` (9) and `tests/unit/scim-bulk.test.ts` (6), two mutations caught)
- [x] SCIM: more than one token (up to 5, one per provider, each named and removable alone)
- [x] SCIM: a per-attribute mapping screen — done 2026-12-07
- [ ] SCIM: test against a real Okta / Entra tenant (2026-12-08: no independent SCIM server exists to run here, so nothing new was added; Entra's validator and Okta's SCIM test suite are hosted services that need your tenant; it is built to the spec and to their documented quirks, and tested with their request shapes, not with their service)
- [x] Passkeys (WebAuthn): passwordless sign-in and a second factor, with management in Settings — done 2026-12-04
- [x] Passkeys: offered during the forced two-factor setup; administrators can require a passkey for everyone — done 2026-12-05
- [x] Passkeys: switch passwords off for chosen accounts (passkey-only accounts)
- [x] Passkeys: browser autofill ("conditional UI") — the email field offers the passkey without a button — done 2026-12-05 (listening checked in a real browser; try choosing a passkey from the dropdown once yourself)
- [x] `'unsafe-inline'` removed from `style-src` in production (no inline style elements or attributes except a short list of fixed hashes) — done 2026-12-05
- [x] Admin lockout alerts in the app: a banner across Administration with Unlock buttons — done 2026-12-04
- [x] Sign-in alerts that include an approximate location — done 2026-12-08 (a location database read on this machine, nothing sent anywhere: `npm run geoip-update` fetches the free DB-IP City Lite; "Near: Bengaluru, Karnataka, India (approximate…)" in the security emails; own MMDB reader, no new package; `tests/unit/mmdb.test.ts` (6), `tests/unit/geoip.test.ts` (6), a sign-in email test in `security-mail.test.ts`, three guards broken on purpose and caught; tried on the real database; README → Where a sign-in came from). Needs a monthly cron to stay current; credit to DB-IP in your own privacy page
- [x] After repeated wrong passwords the next sign-in needs a self-hosted proof-of-work check (no third party, nothing shown) — done 2026-12-05. A visual CAPTCHA is not planned.

## 3. Email and push
Done:
- [x] Mail server (SMTP + Mailpit) and password-reset emails — 2026-11-12
- [x] Email the invite link when an admin invites someone — 2026-11-12
- [x] Email notifications for mentions and direct messages, with an on/off setting — 2026-11-12
- [x] Saved preferences load from the account on a new browser — 2026-11-13

To do:
- [x] Email and push for thread replies and keywords — done 2026-12-07 (README → Notification emails). Keywords now start empty, and only apply to people who add them.
- [x] Mobile push notifications (Web Push; iPhone needs the app added to the Home Screen) — done 2026-12-05. Push for thread replies and keywords done 2026-12-07. Still open: badge counts on the icon.

## 4. Apps
- [x] Installable web app (PWA): app icon, full-screen, offline page, and Web Push notifications for mentions and direct messages — done 2026-12-05 (README → Phones and the installable app)
- [ ] Native mobile apps — Capacitor scaffold done 2026-12-08 (`mobile/`: config generated from the server address, https only, navigation limited to the server, unit-tested). Not yet built or run on a device: needs a Mac with Xcode and/or Android Studio, an Apple Developer and a Google Play account, signing keys, store listings, and Firebase/APNs credentials for push when the app is closed (mobile push is not wired to the server yet). See `mobile/README.md`.
- [ ] Native desktop apps — scaffold done 2026-12-08 (`desktop/`, Electron: its own window, unread badge, links open in the browser, calls and screen share, sandboxed; the security rules are unit-tested). Not yet run on a real desktop or built into installers: that needs Electron installed on a machine with a display, plus your signing certificates (macOS notarisation, Windows) and, if wanted, auto-update. See `desktop/README.md`.

## 5. Calls
_Done 2026-12-08 as a mesh of up to 8 people. Tested with two real browsers on one machine (`tests/e2e/call.spec.ts`, `tests/integration/calls.test.ts` (7), `tests/unit/call-helpers.test.ts`, 8 safety rules broken on purpose and caught). **Still to do:** try it across real networks (needs `TURN_URL` for people behind strict firewalls), Safari and Firefox, and a media server if calls of more than 8 are wanted._
- [x] Voice and video calls — done 2026-12-08 (browser-to-browser WebRTC with signalling through the gateway; see Calls, huddles and screen sharing in the README)
- [x] Huddles — done 2026-12-08 (the same call: one per channel or direct message, joined with a click, live "n in it" count)
- [x] Screen sharing — done 2026-12-08 (in a call, as its own stream; `tests/e2e/call.spec.ts`)

## 6. Messaging extras
- [x] Scheduled messages (text; files and editing a scheduled message are not done)
- [x] Reminders ("remind me about this message"; free-text `/remind` reminders and custom times are not done)
- [x] Custom emoji (PNG/JPEG/WebP; animated GIFs and renaming are not done)
- [x] Link previews (title and description, fetched by the server; no images and no per-message dismiss yet)
- [x] Sidebar categories (personal; menus rather than drag and drop)
- [x] Guest accounts (made by an administrator; limited to their channels and the people in them; no invite link or expiry yet)
- [x] External shared channels — done 2026-12-08: offer, accept/decline, end, administration screen (Administration → System → Shared channels) and an "External"/"Shared" badge in the channel header; see README "Shared channels between workspaces".

## 7. Beyond chat
- [x] Workflow builder — first version done 2026-12-08 (when a message has a word, or a board card is moved to a column → post a message / add a card, up to 5 steps, with templates; run as the person who made it; no loops, rate-capped, run history; admin screen; `tests/unit/workflows.test.ts` (5), `tests/integration/workflows.test.ts` (7), `tests/e2e/workflow.spec.ts` (2); three safety guards broken on purpose and caught; README → Workflows). Not done: editing a saved workflow, schedule/new-member/reaction/webhook triggers, conditions, outside-service steps
- [x] Task boards and playbooks — done 2026-12-07 (a board per channel: columns, cards with assignee, due date, comments, drag and drop and a move menu; assignee notifications; live updates; playbooks that add a card per step; `boards.test.ts` (12), `playbooks.test.ts` (5), `tests/e2e/board.spec.ts` (5), guards broken on purpose and caught; README → Task boards, Playbooks). Not done: labels, per-card checklists, playbook edit screen (edit by API)
- [ ] App marketplace

## 8. Enterprise
- [x] Compliance export
- [x] Legal hold
- [x] Multi-server setup — done 2026-12-08, with limits (several web servers and gateways behind the proxy; fixed a real bug on the way: a gateway marked someone offline while they were still connected to another; `MULTI_SERVER` refuses to start without S3; Caddy load-balances `WEB_UPSTREAMS`/`WS_UPSTREAMS` with health checks; `tests/integration/multi-gateway.test.ts` (4, a second real gateway process), two guards broken on purpose and caught; README → Several servers). **Not done:** Postgres and Redis are still single instances (use managed/replicated ones), and only two gateways were tested, not several web servers
- [x] Data-loss-prevention tools

## 9. Other done work
- [x] Custom sidebar and top bar colours with a colour picker — 2026-11-14

## Suggested order
1. Section 1 — production readiness (a real CI run, a run on the target host, off-site backups, penetration test)
2. Items that need your input: GeoIP source for sign-in locations; real AD / Okta / Entra / ADFS tests
3. Email for thread replies and keywords, then mobile push
4. Mobile apps
5. Calls
6. Workflows and the rest
