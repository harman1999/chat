# Pending tasks — what Helix lacks

Started 2026-11-12, last updated 2026-12-04. Not every item was re-checked against
the code, so confirm before starting one. `[x]` = done, `[ ]` = still to do.

## 1. Before real users (production readiness)

Assessed 2026-11-14: fine for a closed internal pilot behind HTTPS, **not yet** for a
public or enterprise launch. Do these first, in this order.

- [x] **Deployment path** — done 2026-12-04. `Dockerfile` (standalone web build, bundled gateway and tools, non-root), `docker-compose.prod.yml` (Caddy HTTPS front on 80/443, web, ws, migrate-before-start, Postgres, Redis, capped logs), `Caddyfile`, `.env.production.example`, `/api/v1/health`, Prometheus metrics, `scripts/bootstrap.ts` for the first workspace and owner. Ported from `production-hardening` by hand rather than merged (that branch split off long before the security work). Tested end to end on a throwaway stack. README → Deploying to production.
- [x] **Backups with a tested restore** — done 2026-12-04. `scripts/backup.sh` / `restore.sh`, nightly `backup` service, weekly automatic restore drill, real restore tested (database and files destroyed, then recovered). README → Backups and restore.
- [ ] **Off-site copies.** Backups land in `BACKUP_PATH` on the same machine. Automate copying them elsewhere (rclone / S3 / second host) and encrypt them; today that is a manual step. Also alert when a backup or a drill fails (it is only in the container log).
- [ ] **Structured (JSON) logging.** `production-hardening` has a `server/lib/log.ts` and uses it across the server; not ported (it touches many files). Logs are plain `console` output, capped by Docker.
- [ ] **A real run on the target host**: real domain and certificate, real SMTP, then the mail tests (see "Security emails").
- [ ] **Automated tests and CI.** All tests and the pipeline were deleted on 2026-11-12 on purpose; they are the biggest engineering risk now, because each security fix was only checked by hand once. Start with the security rules (rank checks, upload serving, session tokens, lockout, two-factor, CSP) — the scratch scripts used in the audit are the starting point.
- [ ] **Independent penetration test.** The 2026-11-13 audit was a self-audit; an outside review will find different things.
- [ ] **Production configuration checklist.** `TRUSTED_PROXY_HOPS` set to the real number of proxies (the app shows "address not available" in security emails until it is), `ENCRYPTION_SECRET`, https `PUBLIC_URL`, SMTP, Redis, non-default database password. The app refuses unsafe production config at start-up.
- [ ] Rate limits **fail open** when Redis is down (the app stays up, limits stop). Decide whether sign-in should fail closed instead, and alert on it.
- [ ] **Key rotation.** `ENCRYPTION_SECRET` protects stored secrets (SSO client secret, integration credentials, two-factor secrets); changing it today breaks them. Add a versioned key / re-encrypt step.
- [ ] Password rules: only 12 characters minimum today. Consider a check against known leaked passwords.
- [ ] Malware scanning for uploaded files.
- [ ] Rate-limit `/api/v1/auth/*` at the proxy as well (a flood of sign-ins can use up hashing capacity).
- [ ] Re-run `npm audit --omit=dev` before each release (production dependencies: 0 issues on 2026-11-14; 7 moderate remain in ESLint tooling only).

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
- [ ] Single sign-on: SAML
- [ ] Directory sign-in: LDAP / Active Directory
- [ ] Automatic provisioning and removal of people (SCIM)
- [ ] Two-factor: hardware keys / passkeys (WebAuthn)
- [ ] Remove `'unsafe-inline'` from `style-src` too (needs every `style={…}` attribute replaced by classes or CSS variables; styles cannot run code, so this is low risk)
- [ ] Admin lockout alerts also in the app (dashboard banner / notification), not only by email
- [ ] Sign-in alerts that include an approximate location (needs a GeoIP source)
- [ ] CAPTCHA after repeated failures (optional)

## 3. Email and push
Done:
- [x] Mail server (SMTP + Mailpit) and password-reset emails — 2026-11-12
- [x] Email the invite link when an admin invites someone — 2026-11-12
- [x] Email notifications for mentions and direct messages, with an on/off setting — 2026-11-12
- [x] Saved preferences load from the account on a new browser — 2026-11-13

To do:
- [ ] Email for thread replies and keywords (only mentions and direct messages are emailed today)
- [ ] Mobile push notifications

## 4. Apps
- [ ] Native mobile apps
- [ ] Native desktop apps (today there is only the responsive web page)

## 5. Calls
- [ ] Voice and video calls
- [ ] Huddles
- [ ] Screen sharing

## 6. Messaging extras
- [ ] Scheduled messages
- [ ] Reminders
- [ ] Custom emoji
- [ ] Link previews
- [ ] Sidebar categories
- [ ] Guest accounts
- [ ] External shared channels

## 7. Beyond chat
- [ ] Workflow builder
- [ ] Task boards and playbooks
- [ ] App marketplace

## 8. Enterprise
- [ ] Compliance export
- [ ] Legal hold
- [ ] Multi-server setup (high availability; today it is one web process and one gateway, ~650 requests/s measured)
- [ ] Data-loss-prevention tools

## 9. Other done work
- [x] Custom sidebar and top bar colours with a colour picker — 2026-11-14

## Suggested order
1. Section 1 — production readiness (deployment path, backups, tests and CI, penetration test)
2. SAML
3. Email for thread replies and keywords, then mobile push
4. Mobile apps
5. Calls
6. Workflows and the rest
