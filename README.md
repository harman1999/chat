# Helix

Team communication for engineering organisations — a workspace / channel /
thread product (with teams inside one workspace) with a real backend: PostgreSQL, Redis, a WebSocket gateway,
session auth, an administration surface, and six kinds of integration.

Built with Next.js (App Router), TypeScript, Tailwind CSS v4, Zustand and
TanStack Query.

---

## Contents

- [Quick start](#quick-start) · [Prerequisites](#prerequisites) · [Environment](#environment-variables)
- [What runs where](#what-runs-where) · [Everyday commands](#everyday-commands)
- [Project map](#project-map) — which file does which job
- [How a request flows](#how-a-request-flows)
- [Architecture decisions](#architecture-decisions)
- [Complete setup guide (blank server, Docker or host, installing Caddy)](#complete-setup-guide-from-a-blank-server)
- [Deploying to production](#deploying-to-production) · [Backups](#backups-and-restore)
- [Testing](#testing) · [Security](#security) · [Observability](#observability)
- [Feature notes](#feature-notes) · [Design system](#design-system)
- [Troubleshooting](#troubleshooting) · [Desktop apps (Windows, Linux, macOS)](#windows-linux-and-macos-installers)

---

## Quick start

```bash
git clone <repo> && cd chat
npm install
cp .env.example .env.local     # defaults work as-is for local development
npm run db:up                  # Postgres + Redis in Docker, waits for health
npm run db:migrate             # applies server/db/migrations/*.sql in order
npm run bootstrap -- --workspace "Acme" --email you@acme.com --name "Your Name" --password "a long password"
npm run dev:all                # web on :3000, WebSocket gateway on :3101
```

Open <http://localhost:3000> and sign in with the owner account you created with
`npm run bootstrap`. More people can be added under Administration → Users, or with
`npm run create-user`.

### Prerequisites

| Need | Version | Why |
|---|---|---|
| Node.js | 22+ | The app |
| Docker + Compose | any current | Runs Postgres 16, Redis 7 and Mailpit |
| Free ports 3000, 3101, 5434, 6381, 1026, 8026 | — | Web, gateway, database, cache, mail (SMTP and inbox) |

Nothing else is installed globally. `tsx` runs the TypeScript scripts and is a
dev dependency.

The database ports are **deliberately offset** (5434 → 5432, 6381 → 6379) so
they never collide with a Postgres or Redis already installed on the machine,
and the Compose project is named `helix` so its containers stay separate from
any other stack.

### Environment variables

`cp .env.example .env.local`. Every variable has a working development default,
so the copy is enough to start. What each one does:

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql://helix:helix@localhost:5434/helix` | Postgres connection |
| `REDIS_URL` | `redis://localhost:6381` | Sessions, presence, pub/sub, rate limits |
| `STORAGE_DIR` | `./.storage` | Uploaded files on disk |
| `WS_PORT` | `3101` | The WebSocket gateway's own port |
| `WS_HOST` | every interface | The address the gateway listens on. With the reverse proxy on the same machine set `127.0.0.1`, so the gateway cannot be reached around the proxy (a systemd unit that does this is below). |
| `ENCRYPTION_SECRET` | dev fallback; **required in production** | AES-256-GCM key for stored credentials (outgoing OAuth, single sign-on, directory and two-factor secrets) |
| `ENCRYPTION_SECRET_PREVIOUS` | empty | Old secret(s), comma-separated, kept only while rotating the key; see *Rotating ENCRYPTION_SECRET* |
| `PUBLIC_URL` | `http://localhost:3000`; **https required in production** | Webhook URLs, invite and reset links, single sign-on addresses |
| `TRUSTED_PROXY_HOPS` | `0` in development, `1` in production | How many reverse proxies sit in front; see Security |
| `SMTP_HOST` / `SMTP_PORT` | empty / `587` (`localhost` / `1026` locally) | Outgoing mail. No host means no mail |
| `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASSWORD` | `false` / empty / empty | Implicit TLS and login, if your provider needs them |
| `MAIL_FROM` | `Helix <no-reply@helix.local>` | The sender shown on every email |
| `OUTBOUND_ALLOW_PRIVATE` | `false` (`true` locally) | Lets integrations reach private addresses |
| `NEXT_PUBLIC_USE_MOCK` | `false` | `true` serves fixtures with no backend at all |
| `NEXT_PUBLIC_API_URL` | `/api/v1` | Where the client sends REST calls |
| `NEXT_PUBLIC_WS_URL` | `ws://localhost:3101` | Where the client opens its socket |

Two deserve more than a table row:

**`ENCRYPTION_SECRET`** has a development fallback so a clean checkout runs, but
a **production server refuses to start** without a real one (at least 32 random
characters: `openssl rand -base64 32`), and also refuses the default database
password, a missing `REDIS_URL`, and a `PUBLIC_URL` that is not `https://`.
Rotating the secret makes existing stored credentials undecryptable — which is the
correct failure, since the alternative is silently trusting a default.

**`OUTBOUND_ALLOW_PRIVATE`** is off by default because a URL box that can reach
the internal network is server-side request forgery with a form around it. Local
integrations run on localhost, so `.env.local` turns it on deliberately. Leave
it off in production unless your integrations genuinely live on the same private
network.

### Running without a backend

`NEXT_PUBLIC_USE_MOCK=true` serves the whole UI from in-memory fixtures — no
Docker, no database, no migration. Useful for UI work. Integrations are the
exception: they have no fixtures, because a slash command's behaviour *is* an
external endpoint and a fixture would be pretending to be one.

---

## What runs where

Three processes, on purpose:

```
┌──────────────────┐   HTTP    ┌──────────────────┐
│  Browser         │ ────────► │  Next.js :3000   │  pages + /api/v1 routes
│                  │ ◄──────── │                  │
│                  │           └────────┬─────────┘
│                  │                    │
│                  │   WebSocket        │ publishes
│                  │ ◄──────────────────┼──────────────┐
└──────────────────┘                    ▼              │
                              ┌──────────────────┐     │
                              │ Postgres :5434   │     │  Redis pub/sub
                              └──────────────────┘     │
                              ┌──────────────────┐     │
                              │ Redis :6381      │ ◄───┘
                              └────────┬─────────┘
                                       │ subscribes
                              ┌────────▼─────────┐
                              │ WS gateway :3101 │  server/ws/server.ts
                              └──────────────────┘
```

**Why the gateway is a separate process:** Next route handlers cannot take an
HTTP upgrade, so a WebSocket server cannot live inside them. It runs as its own
Node process and subscribes to Redis pub/sub — which also means any number of
gateway processes can serve clients and all of them see every event. The API
never needs to know which socket a user is on.

`npm run dev:all` starts Docker, migrates, and runs both processes together. To
run them separately:

```bash
npm run dev     # Next.js
npm run ws      # gateway  (npm run dev:ws for watch mode)
```

---

## Everyday commands

### Running it

```bash
./scripts/helix.sh start      # or: npm run app:start
./scripts/helix.sh stop       #     npm run app:stop
./scripts/helix.sh status     #     npm run app:status
./scripts/helix.sh logs web   # follow a log (web | ws)
```

`start` brings up Docker (waiting for health), applies migrations, **seeds if the
database is empty**, and runs both processes detached — so the terminal is yours
again. `stop` leaves Postgres and Redis up, because they hold the database and
keeping them makes the next start seconds; `stop --docker` takes them down too.

Each service runs in its own process group, recorded in `.run/`. `next dev` and
`tsx watch` both spawn children, so killing the parent alone would orphan them
and leave the port held — the group is what gets signalled.

`npm run dev:all` still exists and does the same thing in the foreground, which
is what you want when you are watching the output.

**`scripts/README.md`** has the full walkthrough: first-run setup, what each
status line means, the log files, and a troubleshooting table.

### The rest

| Command | What it does |
|---|---|
| `npm run dev` | Next.js dev server on :3000, foreground |
| `npm run ws` / `dev:ws` | WebSocket gateway on :3101 (watch mode) |
| `npm run dev:all` | Docker + migrate + both processes together |
| `npm run build` / `start` | Production build / serve it |
| `npm run lint` | ESLint |
| `npx tsc --noEmit` | Typecheck |
| `npm test` | Unit tests (pure rules; no services; about 2 seconds) |
| `node tests/load/load.mjs` | Load test: 500 simulated people sign in, connect, open the app, chat and survive a gateway restart, against a real production stack; reports latency, delivery and CPU/memory (`tests/load/README.md`; not part of CI). | Docker, ~15 min |
| `npm run test:integration` | Integration tests against a real production build, Postgres, Redis and a mail catcher — see Testing |
| `npm run test:backup` | Backup and restore drill: destroys a throwaway database and recovers it |
| `npm run test:e2e` | Browser tests: a real Chromium against the production build (first time: `npx playwright install chromium`) |
| `npm run test:offsite` | Off-site copy: encrypted upload, read-back, trimming, fetch with the right and wrong key, alerts |
| `npm run db:up` / `db:down` | Start / stop Postgres and Redis |
| `npm run db:migrate` | Apply pending migrations |
| `npm run db:seed` | Load the demo workspace (idempotent) |
| `npm run db:reset` | Destroy the volume and rebuild from scratch |
| `npm run create-user -- --email … --name … --password …` | Add a person from the shell |
| `npm run reset-two-factor -- --email …` | Turn off someone's two-factor sign-in (lost phone) |
| `npm run bootstrap -- --workspace … --email … --name … --password …` | Create the first workspace and owner in an empty database |
| `PG_DOCKER_CONTAINER=helix-postgres scripts/backup.sh` | Back up the development database and `./.storage` |

Run `tsc`, `lint`, `npm test` and `build` before calling anything done. They catch
different things: the missing-field errors `tsc` finds are not caught by the dev server, and
`next build` compiles route types the dev server does not.

---

## Project map

### Root

| Path | Job |
|---|---|
| `docker-compose.yml` | Postgres 16, Redis 7 and Mailpit (a development inbox), project `helix`, offset ports, healthchecks |
| `tests/`, `vitest.config.mts`, `docker-compose.test.yml` | The test suites (see Testing); the compose file is a throwaway stack for them |
| `.github/workflows/ci.yml` | The pipeline: lint, types, unit tests, audit, integration tests, backup drill, image build |
| `next.config.ts`, `tsconfig.json` | Framework config; `@/*` → `src`, `@server/*` → `server` |
| `.env.example` | Every variable with a working default — copy to `.env.local` |
| `scripts/helix.sh` | Start / stop / status for the running app — see `scripts/README.md` |
| `scripts/create-user.ts` | Adds a member from the shell; same repo call the admin form makes |
| `docs/control-decisions.md` | Per-control record of build / wire / keep / delete, with reasons |
| `docs/integrations.md` | Integration design and the security reasoning behind it |

### `server/` — everything that touches the database

| Path | Job |
|---|---|
| `env.ts` | Typed configuration with defaults; the only place `process.env` is read |
| **`db/`** | |
| `db/client.ts` | `pg` pool plus `query`, `queryOne`, `transaction` helpers |
| `db/migrate.ts` | Migration runner — journalled, transactional, checksum-verified |
| `db/migrations/*.sql` | Numbered, applied in order, never edited once applied |
| `db/seed.ts` | Loads `src/data` fixtures into Postgres; idempotent |
| **`lib/`** — cross-cutting concerns | |
| `lib/http.ts` | **The highest-leverage file.** `handler()` wraps every route: error boundary, rate-limit chokepoint. Plus `parseBody` (zod), `json`, `problem`, `noContent` |
| `lib/session.ts` | Session cookies, bearer tokens, `requireSession` / `requireUserSession` |
| `lib/permissions.ts` | `requirePermission` — and where integration tokens are refused admin access |
| `lib/schemas.ts` | Every zod schema for request bodies, in one place |
| `lib/password.ts` | scrypt hashing for people's passwords |
| `lib/secrets.ts` | Token hashing (SHA-256), AES-256-GCM encryption, HMAC signing |
| `lib/outbound.ts` | The only way out to an admin-supplied URL — SSRF guard, signed delivery |
| `lib/dispatch.ts` | Fans a new message out to matching outgoing webhooks, detached |
| `lib/rate-limit.ts` | Fixed-window Redis counters and the per-route rules |
| `lib/audit.ts` | Appends to `audit_log`; never throws, always counted |
| `lib/metrics.ts` | In-process counters for the things that fail quietly |
| `lib/events.ts` | Publishes realtime events onto Redis pub/sub |
| `lib/redis.ts` | Redis clients and key builders |
| `lib/mail.ts`, `lib/mail-templates.ts` | `sendMail` (never throws, counted in metrics) and the email wording |
| `lib/oidc.ts`, `lib/sso-state.ts`, `repo/sso.ts` | Single sign-on: discovery, token exchange, ID-token checks; the settings and identity links |
| `lib/rank.ts` | Who may act on whom: Owner > Administrator > everyone else |
| `lib/session-token.ts`, `lib/client-ip.ts`, `lib/busy.ts` | Session token hashing; the trusted-proxy client address; "too busy" for work that must not pile up |
| `lib/outbound.ts` | `assertSafeUrl` and `safeFetch` — the only way out to an administrator-supplied URL |
| `lib/production-check.ts` | Refuses to start production on missing or default secrets (run from `src/instrumentation.ts`) |
| `lib/notify-email.ts` | When a mention or direct message becomes an email (`shouldEmail`) |
| `lib/storage.ts` | Object storage behind a narrow interface — swap for S3 |
| `lib/guard.ts` | Page-level redirect for signed-out visitors (routes authorise separately) |
| **`repo/`** — SQL in, domain types out. No SQL exists outside this directory. | |
| `repo/users.ts` | Directory, profile, preferences, sessions, `create` |
| `repo/channels.ts` | Channels, membership, archive, favourites |
| `repo/messages.ts` | Messages, reactions, attachments, pins, saves, pagination |
| `repo/threads.ts` | Follows, read cursors, the batched inbox |
| `repo/notifications.ts`, `repo/search.ts`, `repo/admin.ts` | Notifications, full-text search, admin reads |
| `repo/integrations.ts` | Bots, tokens, webhooks, commands, OAuth apps and connections |
| **`ws/server.ts`** | The gateway: authenticates the socket, caches channel membership, fans out |

### `src/app/` — routes

| Path | Job |
|---|---|
| `app/api/v1/**/route.ts` | The REST API — 130 handlers across 101 files, each authorising independently |
| `app/login`, `app/workspace` | Sign-in and the main three-column application |
| `app/settings/*` | Profile, preferences, appearance, notifications, account |
| `app/admin/*` | Dashboard, users, teams, roles, permissions, channels, storage, audit, integrations |
| `app/design-system` | Live token, type-scale and component reference |
| `app/globals.css` | **Every design token.** Colour, radius, elevation, type, density |

### `src/` — the client

| Path | Job |
|---|---|
| `components/ui/` | Primitives — button, dialog, dropdown, popover, sheet, tabs, tooltip |
| `components/common/` | Avatar, presence, badges, empty / loading / error states |
| `components/layout/` | App shell, top bar, right panel, mobile tab bar, the app menu (`app-menu.tsx`) |
| `components/sidebar/` | Workspace sidebar, team column (`team-rail.tsx`), channel and DM rows, invite dialog |
| `components/chat/` | Channel header, message list, dividers, composer (+ autocomplete) |
| `components/messages/` | Message row, body renderer, reactions, actions, attachments |
| `components/threads/`, `search/`, `notifications/`, `saved/` | Feature areas |
| `components/settings/`, `components/admin/` | Settings sections; the admin surface |
| `hooks/` | One hook per concern, all TanStack Query — `useMessages`, `useThread`, `useUsers`, `useTeams`, `useSlashCommands`, `useRealtimeBridge`, … |
| `services/` | The transport seam — one module per domain, plus `http.ts` and `realtimeClient.ts` |
| `store/` | Zustand: UI state, workspace selection, message cache, preferences |
| `config/` | Genuine build-time constants — languages, time zones, status presets |
| `data/` | Mock-transport fixtures **only**; no component imports these |
| `lib/` | Formatters, tokenizer, message grouping, keyboard registry, `cn` |
| `types/index.ts` | The domain model shared by server, services and UI |

---

## How a request flows

**Reading a channel:**

```
MessageList → useMessages() → messageService.list()
  → http.ts → GET /api/v1/channels/:id/messages
    → handler()          error boundary + rate limit
    → requireSession()   cookie or bearer token → SessionContext
    → isMember()         authorise
    → messagesRepo.list()  SQL → Message[]
```

**Sending one, and everyone else seeing it:**

```
composer → messageService.send() → POST .../messages
  → messagesRepo.create()
  → publish("message.created") ──► Redis pub/sub ──► ws/server.ts ──► sockets
  → dispatchOutgoing()  detached; matching webhooks, never awaited
  → 201 with the saved message
```

The optimistic message the composer inserted is reconciled with the server's id
when the response lands — without that, every sent message renders twice.

---

## Architecture decisions

**Components never import `src/data`.** That directory belongs to the mock
transport alone. Identity comes from `useCurrentUserId()`, people from
`useUserMap()` — both backed by the session. `src/config` holds the static
values that genuinely are part of the build.

```
component → hook (TanStack Query) → service → http.ts → mock | REST
```

**All SQL lives in `server/repo`.** Routes authorise and shape responses; repos
own the queries and map rows to domain types. No route writes SQL.

**`handler()` wraps every route**, which makes it the one place to put the error
boundary, validation and rate limiting. Rate limiting cannot be Edge middleware
— `ioredis` will not run there.

**Every route authorises independently.** `requirePage` only stops signed-out
visitors landing on an empty shell; it is not a security boundary.

**A bot is a `users` row** with `is_bot`, not a parallel actor type — so it has
channel memberships and an author identity, and every existing route works for
it unchanged. The consequence is that a bot must be a channel member to post
there; there is no privileged write.

**Denormalised counters are maintained by triggers, not application code.**
`channels.member_count` drifted twice while two code paths were responsible for
it; migration `0003` made it structural.

---

## Complete setup guide (from a blank server)

Everything needed to put Helix on a server and reach it at your own domain, from an
empty machine — two ways (Docker, recommended, or a host install with systemd and
Caddy), what you need first, installing Caddy, systemd units, health checks and
troubleshooting. Moved to its own file to keep this one shorter:
**[docs/setup-from-scratch.md](docs/setup-from-scratch.md)**.

---

## Deploying to production

`docker-compose.prod.yml` is a complete production-shaped stack: built images (no
source mounted, no dev server), HTTPS, migrations, health checks, and backups.

**The quick way — one script does all of it:**

```
./scripts/setup-production.sh
```

It checks the machine (Docker, free ports, that the domain points here), writes
`.env.production` with freshly generated secrets, builds and starts the stack, waits until it
is healthy, creates the workspace and its Owner, and prints the address and password once.
It asks for the domain, workspace name, owner name and email, and (optionally) SMTP. Everything
can also be given as options for unattended use (`--help` lists them). It is safe to run
again: it reuses `.env.production`, updates the stack (use it after a `git pull`), skips the
owner when a workspace exists, and never deletes data. `--domain localhost` sets up a local
trial with a self-signed certificate.

The manual steps it performs, if you prefer them:

```
cp .env.production.example .env.production      # fill in the domain, secrets, SMTP
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

| Service | What it does |
|---|---|
| `caddy` | The only public entrance (ports 80/443). Gets and renews the HTTPS certificate by itself, and serves the app and the live connection (`/ws`) from one address. |
| `web` | The application. |
| `ws` | The live-connection gateway. |
| `migrate` | Applies database migrations and exits; `web` and `ws` wait for it, so a deploy never runs against a schema it has not applied. |
| `postgres`, `redis` | Data, in named volumes, never published to the host. |
| `backup` | Nightly backup, and a weekly test that it restores (see below). |

**Before the first start**
1. Point your domain at the machine and open ports 80 and 443 (Caddy needs them to get a certificate). Set `SITE_ADDRESS`, `PUBLIC_URL` and `PUBLIC_WS_URL` (`wss://<domain>/ws`) to match.
2. Generate `POSTGRES_PASSWORD` and `ENCRYPTION_SECRET` (`openssl rand -base64 32` each). **Keep a copy of `ENCRYPTION_SECRET` somewhere else** (a password manager): stored credentials, including two-factor secrets, cannot be decrypted without it, so a backup is useless if it is lost.
3. Fill in `SMTP_*` and `MAIL_FROM`, or password reset, invitations and security emails are off.
4. Build needs internet access (the web app fetches its fonts from Google while building).

**Check the configuration first.** `scripts/preflight.sh` reads `.env.production` and reports everything wrong at once,
in plain words, before anything is built (`setup-production.sh` runs it for you and stops on a problem):

- **Fails** (blocks the deploy): a domain that cannot get a certificate (`localhost`, `example.com`, an IP address),
  `PUBLIC_URL` not `https://` or on a different host from `SITE_ADDRESS`, `PUBLIC_WS_URL` not `wss://…/ws`, a missing,
  short, default or reused `POSTGRES_PASSWORD` / `ENCRYPTION_SECRET`, a database password containing characters that break
  the database address (`/ @ : # %`), `TRUSTED_PROXY_HOPS=0` (everyone would appear to come from the proxy, so lockouts and
  rate limits would hit all people together), off-site copies without an encryption key, mock mode on.
- **Warns** (decide on purpose): no mail server (no password reset or security emails), no off-site copies, no alert
  webhook, `TRUSTED_PROXY_HOPS` other than 1 with the bundled Caddy, a key rotation left on, the private-address and insecure-LDAP
  switches, a scanner configured but not started, a world-readable `.env.production`.
- `--online` also checks that the domain resolves and the mail server answers; `--live` probes the running site over HTTPS
  (valid certificate and days left, http→https redirect, HSTS, the Content-Security-Policy, readiness of the app, database and
  Redis, that `/ws` reaches the gateway, that the metrics are not public). `--strict` makes warnings fail, for automation.
  It prints no secret and talks only to your own domain and mail server. The app also refuses to start on the worst of these
  (see below); this tells you before you build.

**First start: create the workspace and its owner.** A new database has the tables but
no workspace, roles or people, so nobody can sign in yet (the demo seed refuses to run in
production). Once the stack is up:

```
docker compose -f docker-compose.prod.yml --env-file .env.production exec web \
  node dist/scripts/bootstrap.mjs --workspace "Acme" \
  --email owner@acme.com --name "Ada Lovelace" --password "a long password"
```

It makes the workspace, its four built-in roles and permissions, a #general channel and the
Owner, and refuses to run again once a workspace exists. Sign in, then turn on two-factor in
Settings → Profile. (In development, `npm run bootstrap -- …` does the same against an empty
database.) Add everyone else in Administration → Users, by invitation, or with `create-user`.

**Good to know**
- Secrets are read when the server *starts*, not when it is built, and a start with a missing, placeholder or short secret, an `http://` `PUBLIC_URL`, or the default database password is **refused** (`server/lib/production-check.ts`).
- `PUBLIC_WS_URL` and `PUBLIC_API_URL` are baked into the browser bundle: changing either means `up -d --build`.
- **Sign-in flood limit at the proxy.** Caddy (built with a rate-limit module, `caddy/Dockerfile`; the first `up --build` needs internet for that)
  lets each client address make `AUTH_RATE_LIMIT` (default 60) a minute of sign-in, second-step, password-reset, passkey and
  single sign-on requests, and answers `429` with `Retry-After` beyond that, before the request reaches the app. Password hashing is
  deliberately expensive (about 10 a second), so without this a flood of sign-ins from one address could keep everyone else from
  signing in. Reading the session, signing out and the SAML metadata are not counted. It adds to the app's own account lockout and
  limits. The count is per connection address, so it is only right when Caddy faces the internet directly; behind a load balancer,
  change `{remote_host}` in the `Caddyfile` to the header it sets. A flood from *many* addresses is not stopped by this, only by
  your provider's DDoS protection or a CDN.
- `TRUSTED_PROXY_HOPS` is `1` because Caddy is the one proxy in front; it discards any `X-Forwarded-For` a client sends. With your own proxy, set it to the real number.
- Health: `GET /api/v1/health` (liveness) and `/api/v1/health?ready=1` (checks Postgres and Redis); the gateway answers `/health`. Prometheus text metrics, for an administrator's session or a scraper with `Authorization: Bearer $METRICS_TOKEN` (set `METRICS_TOKEN` to 32+ random characters in `.env.production`; bot tokens cannot read it): `/api/v1/admin/metrics/prometheus`.
- Logs are capped (10 MB x 5 per container) so they cannot fill the disk.
- Operator tools run inside the image, with no TypeScript loader (`bootstrap`, `create-user`, `reset-two-factor`, plus `dist/db/migrate.mjs`): `docker compose -f docker-compose.prod.yml exec web node dist/scripts/create-user.mjs --email … --name … --password …` and `… node dist/scripts/reset-two-factor.mjs --email …`. The demo seed refuses to run in production.
- Uploaded files live in the `storage` volume (one machine only). More than one web instance needs object storage: `server/lib/storage.ts` is the single place to swap in an S3 adapter.
- To update: `git pull`, then `up -d --build`. `migrate` runs first.

## Rotating ENCRYPTION_SECRET

Change the key when it may have leaked, when someone who knew it leaves, or on your own schedule.
Every stored credential (two-factor secrets, the single sign-on and directory secrets, outgoing
OAuth tokens) names the key it was encrypted with, so rotation needs no downtime:

1. Generate a new secret (`openssl rand -base64 32`). In `.env.production` set `ENCRYPTION_SECRET=<new>` and
   `ENCRYPTION_SECRET_PREVIOUS=<old>`, then `docker compose … up -d` (the app now writes with the new key
   and can still read what the old one wrote).
2. Report, then re-encrypt:
   ```
   docker compose -f docker-compose.prod.yml --env-file .env.production exec web node dist/scripts/rotate-secrets.mjs
   docker compose -f docker-compose.prod.yml --env-file .env.production exec web node dist/scripts/rotate-secrets.mjs --apply
   ```
   It says when everything stored is on the new key. A value no configured key can read is listed and left
   untouched (exit code 1): add the secret it was encrypted with to `ENCRYPTION_SECRET_PREVIOUS` and run it again.
3. Keep the old secret in `ENCRYPTION_SECRET_PREVIOUS` (and in your password manager) **as long as you keep
   backups from before the rotation** — restoring one needs it. After the last such backup has expired you may
   remove it.

Never lose the current secret: without it nothing stored can be read, and the two-factor secrets are gone.

## Phones and the installable app

Helix can be **installed as an app** on a phone or computer (a "progressive web app"): its own icon on the home screen, opens
full-screen, shows a friendly page when offline, and sends **push notifications** for mentions and direct messages even when
it is closed. There is nothing to set up on the server and no third-party service to sign up for.

- **Install:** Android / Chrome / Edge: **Settings → Notifications → Install** (or the browser's menu → *Install app*).
  iPhone and iPad (iOS 16.4 or newer): in Safari tap **Share → Add to Home Screen**, then open Helix from the home screen.
  The page has to be served over **https** (the setup script does that) for browsers to offer it.
- **Notifications:** in the installed app (or any modern browser), **Settings → Notifications → On your phone and computer →
  Notifications on this device**. The person is asked for permission by their browser; **Send a test** checks it works. People
  get a push for a mention, or a direct message, following their existing quiet hours (Do not disturb) and levels
  ("Mentions", "Nothing"…). If the app is open and visible, no banner is shown on top of it. Each notification replaces the
  previous one from the same conversation.
- **On iPhone, notifications only work from the installed app** (a Safari tab cannot receive them): the settings page says so.
- **How it works:** the browser's own push service (Google's for Chrome, Mozilla's, Apple's, Microsoft's) carries an
  *encrypted* message from this server to the device, signed with a key this server makes the first time (stored encrypted in the
  database). The push service cannot read the text. The server only sends to those services' addresses (an endpoint pointing anywhere
  else is refused, so a subscription cannot aim the server at internal addresses); `PUSH_EXTRA_HOSTS` adds more.
- **Privacy:** the notification shows the sender and the first ~140 characters of the message on the lock screen, like email
  notifications do. Signing out, "sign out everywhere", and deactivating a person all turn their devices' notifications off.
- **Not included:** a store listing (App Store / Google Play) — that needs a native wrapper; and badges/counts on the icon.
  Notifications are for mentions and direct messages only (the same people as email).


### Notifications in the native phone apps

The native apps (`mobile/`) get notifications through Firebase Cloud Messaging, for Android and iPhone. Set `FCM_SERVICE_ACCOUNT_FILE` to the path of the Firebase project's service-account JSON and restart; unset, phone apps simply get none while closed (web push is unaffected). The app registers its device token at `POST /api/v1/users/me/devices` (list: `GET`; turn off: `DELETE /users/me/devices/<id>` or `DELETE /users/me/devices` with the token; at most ten phones a person, and a phone belongs to whoever signed in on it last). The same rules as web push decide who is told (Do not disturb, quiet hours, levels). A token Firebase reports as gone is forgotten at once; five failures in a row also drop it. The test button in Settings sends to phones too. Tests: `tests/integration/push-phone.test.ts` (against a stand-in for Google's token endpoint and Firebase, which verifies the signed assertion) and `tests/unit/native-push.test.ts`.

## Logs

In production every line the web app and the gateway write is **one JSON object**, so a log collector
(Loki, Datadog, CloudWatch, or just `docker logs … | jq`) can filter without regexes:

```
{"time":"2026-12-05T10:15:02.123Z","level":"warn","service":"web","component":"request","msg":"[request] rate limited","requestId":"6e4f…","method":"POST","path":"/api/v1/auth/login","status":429,"ms":1,"ip":"203.0.113.9"}
```

- Every API response carries `X-Request-Id` (a caller's own well-formed id is kept, so you can trace through a proxy);
  the same id is on that request's log line and on any error it caused, so "it said something went wrong" can be found.
- By default only requests that went wrong are logged: server errors, 429, 503, and anything slower than 2 s. `LOG_REQUESTS=all`
  logs every request (about 100 lines a second at 500 busy people), `off` none. `LOG_LEVEL` (`debug|info|warn|error`, default
  `info`) and `LOG_FORMAT` (`json|text`; text in development) are the other settings.
- Nothing secret is written: passwords inside connection strings, bearer tokens, `hlx_…` tokens and session cookies are masked,
  and request paths never contain a webhook or invite token or a query string. IP addresses are logged on those request lines (the
  audit log already records them); remove them in your collector if your policy says so.
- Watch for `"level":"error"`, `"component":"ratelimit"` (Redis trouble) and `"component":"scan"` (scanner trouble).

## Passwords

At least 12 characters, and not one of these (the message tells the person which kind):
a common word with numbers or symbols added (`Password123456!`, `Welcome2024!!`, `P@ssw0rd`); a run or repeat
(`123456789012`, `qwertyuiop12`, `aaaaaaaaaaaa`, only digits under 16); or one built from their own name or email. This is an
offline rule-set, always on, applied when someone changes their password, resets it, joins by invite, or an administrator or
`create-user` sets one. There are no "one capital, one symbol" rules: a few unrelated words passes, and that is what to recommend.

**Breached-password check (optional):** `PASSWORD_BREACH_CHECK=hibp` (or `./scripts/setup-production.sh --breach-check`) also
refuses passwords that appear in public breach lists, using the Have I Been Pwned range service. Only the first **five characters**
of the password's SHA-1 are sent, never the password or the rest of the hash, and the reply is padded so even its size says nothing.
If the service cannot be reached the password is accepted and a warning is logged. It is off by default because it is a call to a
third party.

## Scanning uploads for malware

Off until you set it up. With **ClamAV** every file is streamed to the scanner and checked **before it is stored**: an infected
file is refused (422, "appears to contain malware"), never lands on disk, and the attempt is written to the audit log (`upload.malware_blocked`, critical).

- Run the scanner with the stack: `./scripts/setup-production.sh --scan` for a new install, or in `.env.production` set
  `COMPOSE_PROFILES=scan` and `CLAMAV_HOST=clamav` and run `docker compose … up -d`. It needs about 1.5 GB of memory and
  internet access for signature updates; **the first start downloads the signatures (a few minutes), and until it answers
  uploads are refused** (a "try again" message), because a scanner that is down must not mean "everything is clean".
- Prefer availability? `UPLOAD_SCAN_ON_ERROR=open` stores files unscanned while the scanner is down, and logs a warning.
- Your own scanner: point `CLAMAV_HOST` / `CLAMAV_PORT` (default 3310) at any `clamd`. `CLAMAV_TIMEOUT_MS` (30000).
- Files bigger than clamd's `StreamMaxLength` (25 MB by default) are answered with an error; raise it in clamd's config or
  they are refused (or stored unscanned with `open`). The app's own limit is 100 MB, which is also clamd's default stream limit (`StreamMaxLength`): raise both together.
- Attachments, profile photos and workspace logos are all scanned (photos and logos must also be real PNG/JPEG/WebP images). Files already
  stored are checked with the rescan tool below; counters `upload.scanned`, `upload.infected`, `upload.scan_failed` are in the metrics.
- **Scanning files that were stored before** (scanning switched on later, or the scanner was allowed to fail open): every file
  records whether it was scanned (`scan_status`). Run `docker compose -f docker-compose.prod.yml --env-file .env.production exec web node dist/scripts/rescan-files.mjs`
  to look (nothing changes), add `--apply` to record the results and **block** any infected file (kept on disk, served to no one),
  `--apply --delete` to remove infected files instead, `--all` to scan everything again (new signatures know more). It is safe beside the
  running app and can be stopped and re-run; files the scanner cannot judge (clamd refuses streams over its `StreamMaxLength`, 25 MB by
  default) are listed and left alone. It exits 1 if anything was infected or could not be scanned.
- **Administration → File storage** shows whether scanning is on, and has the real **Block programs and scripts** switch (on
  by default): `.exe`, `.msi`, `.bat`, `.sh`, `.jar`, `.apk` and similar are refused by name and by their first bytes (so renaming does not help).

## Backups and restore

The `backup` service writes a **set** every night (02:30 UTC): a PostgreSQL dump and an
archive of the uploaded files, with checksums. A set is only published once both
parts have been read back, so an interrupted run leaves nothing that looks like a
backup. Sets are kept 14 days (the newest three are never removed).

- **Where.** `BACKUP_PATH` on the host (default `./backups`, owner-only). **Copy that
  folder off the machine** (rsync, rclone, a cloud bucket, a second disk): a backup on the
  same disk does not survive losing it. Encrypt the destination — the dump holds every
  message and password hash.
- **Test it.** Every Sunday the service restores the newest set into a throwaway database
  and compares it, and logs `DRILL PASSED` (`docker compose … logs backup`). Run one
  yourself any time: `docker compose -f docker-compose.prod.yml run --rm tools /scripts/restore.sh --drill`.
  An untested backup is a hope.
- **Back up now:** `docker compose -f docker-compose.prod.yml run --rm tools /scripts/backup.sh`.
  List them: `… run --rm tools /scripts/restore.sh --list`.
- **Restore for real:**
  1. `docker compose -f docker-compose.prod.yml stop web ws`
  2. `docker compose -f docker-compose.prod.yml run --rm tools /scripts/restore.sh --yes` (the newest; add a time stamp for another; `--db-only` / `--files-only` for one half)
  3. `docker compose -f docker-compose.prod.yml exec redis redis-cli flushall` (so no session outlives the restore)
  4. `docker compose -f docker-compose.prod.yml up -d web ws`

  Anything newer than the backup is lost, and the same `ENCRYPTION_SECRET` must be set.
  Everyone is signed out by the restore (a backup also contains sessions that were ended
  after it was made, and they must not come back); `--keep-sessions` opts out.
- **Development stack:** `PG_DOCKER_CONTAINER=helix-postgres scripts/backup.sh` (and
  `restore.sh --drill`) work against `docker-compose.yml` and `./.storage`.

### Off-site copies

Set `OFFSITE_REMOTE` and the `backup` service copies every finished set off the machine at 03:00 UTC
(30 minutes after the backup), **encrypted first** with [age](https://age-encryption.org). Anything with
rclone support works as the destination: S3 and compatible (Backblaze B2, Wasabi, MinIO, R2), SFTP, Google Drive, Azure…

1. **Make a key pair, once, on your own computer** (not the server): `age-keygen -o helix-backup.key`. It prints the
   public key (`age1…`). Put the public key in `.env.production` as `OFFSITE_AGE_RECIPIENT`.
   **Keep `helix-backup.key` somewhere else** (password manager, a safe): it is the only thing that opens the copies.
   The server holds only the public key, so someone who breaks into it cannot read old backups. Without the key
   the copies are useless; sets are never sent unencrypted (the script refuses).
2. **Describe the destination** in `.env.production`: `OFFSITE_REMOTE=offsite:my-bucket/helix`, and give rclone its
   credentials in `offsite.env` next to the compose file (not committed). The remote is always called `offsite`:

   ```
   # S3-compatible
   RCLONE_CONFIG_OFFSITE_TYPE=s3
   RCLONE_CONFIG_OFFSITE_PROVIDER=Other          # AWS, Backblaze, Wasabi, Cloudflare… (see rclone docs)
   RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=…
   RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=…
   RCLONE_CONFIG_OFFSITE_ENDPOINT=https://s3.example.com
   # or SFTP to a second host
   RCLONE_CONFIG_OFFSITE_TYPE=sftp
   RCLONE_CONFIG_OFFSITE_HOST=backup.example.com
   RCLONE_CONFIG_OFFSITE_USER=helix
   RCLONE_CONFIG_OFFSITE_KEY_FILE=…
   ```

   Give the credentials **write, read, list and delete** on that one bucket or folder and nothing else (delete is
   needed to trim old sets; for ransomware resistance turn on bucket versioning or object lock on the provider side).
3. **Test it.** Start the service (`docker compose -f docker-compose.prod.yml --env-file .env.production up -d backup`), then
   `docker compose -f docker-compose.prod.yml exec backup sh -c '. /etc/backup.env; /scripts/offsite.sh --check'`.
   It writes, reads back and deletes a small encrypted file on the remote. The first real copy happens at 03:00 UTC, or
   run `… exec backup sh -c '. /etc/backup.env; /scripts/run-job.sh offsite /scripts/offsite.sh'` to send now.

Each copy is read back from the remote and compared before it counts, and a set only counts as complete once its
checksum file (uploaded last) is there. The newest `OFFSITE_KEEP` (default 30) sets are kept remotely.

**Getting a backup back** (the machine is gone): on a new host with Helix installed, run
`AGE_IDENTITY=/path/to/helix-backup.key scripts/offsite.sh --fetch [TIME]` (with the same `OFFSITE_REMOTE` and
`RCLONE_CONFIG_OFFSITE_*` set, and rclone and age installed). It downloads, decrypts and verifies a set into `BACKUP_DIR`;
then continue with `scripts/restore.sh --yes` as above. `scripts/offsite.sh --list` shows what the remote holds.
Practise this once; it is the real recovery path.

**Alerts.** Every scheduled job (backup, weekly restore drill, off-site copy) runs through `scripts/run-job.sh`: a failure
writes `JOB FAILED: …` to the log and, with `ALERT_WEBHOOK` set (a Slack-style incoming webhook; also works with
Mattermost, Discord's `/slack` URL and most alerting tools), posts it there. The next success posts "recovered", so a
quiet channel means all is well. A daily `backup-watch` (08:00 UTC) also raises an alert if no new backup, or no new
off-site copy, has appeared for `OFFSITE_MAX_AGE_HOURS` (36) — it catches the case where the scheduler itself has died, which a
job's own error report cannot.

## Testing

Three layers, each answering a different question.

| Command | What it proves | Needs |
|---|---|---|
| `npm test` | The pure rules: two-factor (RFC 6238 test vectors, replay window), who may act on whom, session-token hashing, the script policy, colour contrast, password hashing and legacy hashes, private-address blocking, upload sniffing, input validation, escaping in emails, request-body limits, start-up safety checks, client-address handling. About 170 tests, 2 seconds. | nothing |
| `npm run test:integration` | The real application, over HTTP: sign-in, sessions, lockout and unlock, two-factor end to end, password reset, security emails and admin alerts (read from a mail catcher), who may do what (including escalation attempts and a second workspace), uploads that must not run as the app, cross-origin and oversized requests, security headers and nonces, preferences, health, first-run setup — and a **route-surface test** that walks every route in the source tree and checks it refuses an anonymous caller (and every `/admin` route an ordinary member), so a route added later without a login check fails the build. About 270 tests plus about 200 generated route checks, 5 minutes (most of it the build and starting the directory). | Docker |
| `npm run test:e2e` | What only a browser sees: a real Chromium against the production build, the gateway, Postgres and Redis. Signing in and out (and that the form starts empty and shows one plain message for a wrong password), sending a message and finding it after a reload, **live delivery and "is typing" between two browsers**, markup in a message shown as text with nothing executed, **every screen loading with no script error, no failed request and no Content-Security-Policy violation**, who is offered Administration (and that typing its address as a member shows nothing), deactivating a person while they are signed in, a phone-sized screen with no sideways scrolling, and the installable app's manifest, icons and offline page. | Docker, Chromium |
| `npm run test:backup` | A backup restores: takes one, destroys the database and the files, restores them, and checks people, files (byte for byte), schema and that everyone is signed out; also that a damaged or unmigrated dump is refused. | Docker |
| `npm run test:offsite` | The off-site copy works: files reach the remote only encrypted, are read back and compared, old sets are trimmed, a fetch with the right key restores a verified set (the wrong key does not), a damaged set is reported without blocking newer ones, and a failed job raises an alert. | Docker |

`npm run test:all` runs the unit, integration, backup, off-site and preflight tests; `npm run test:e2e` is separate because it needs a browser
(`npx playwright install --with-deps chromium` once). It uses the same throwaway stack as the integration tests, with its own build in `.next-e2e` that points at
the gateway. Never run `playwright test` directly: the specs create accounts and refuse to start unless the runner started them. On a failure, open the trace:
`npx playwright show-trace test-results/<test>/trace.zip`.

**The integration tests also start the live-connection gateway** (`:3399`, with a one-second heartbeat instead of 30 s so a
signed-out connection closes quickly) and use two stand-ins: a fake OpenID Connect provider
(`tests/integration/fake-oidc-idp.ts`: discovery, signing keys, authorize and token endpoints that check PKCE and the client
secret, and ID tokens that can be forged — wrong nonce, audience or issuer, expired, signed with a stranger's key, unsigned,
or HMAC-signed with the public key) and a SAML provider. `gateway.test.ts` covers who may connect (no cookie, bad cookie, a token
in the address, a foreign Origin), what clients may send (4 KiB frame limit, 20 frames a second, typing relayed to channel
members only with the sender taken from the session, garbage ignored), the 10-connections-per-person cap, who receives what the
server publishes (channel, named people, workspace, nobody for no audience, no echo to the sender, membership changes picked up
without a reconnect), that signing out, deactivation and a removed session each close the live connection, and presence.
`oidc.test.ts` covers the settings, starting a sign-in (PKCE, state, nonce, the cookie), signing in and linking, auto-created
accounts and domain limits, deactivated accounts, forged tokens, the state cookie and one-time use, open redirects, and
"single sign-on required".

**The integration tests start a real OpenLDAP directory** (with its own throwaway certificates) for the LDAP sign-in tests, and **run a production build** on `:3300` (`NEXT_DIST_DIR=.next-test`, so it
can sit next to your dev server on `:3000`), against a private Postgres (`:5435`), Redis
(`:6382`), Mailpit (`:1027`/`:8027`) and OpenLDAP (`:1389`/`:1636`) from `docker-compose.test.yml` — nothing on disk, torn
down afterwards. They never touch your development database: the suite refuses to start unless
the runner launched it, and refuses a database that already holds other people. Useful options:

```
npm run test:integration -- lockout        # only files matching "lockout"
SKIP_BUILD=1 npm run test:integration      # reuse the last build (code unchanged)
KEEP_STACK=1 npm run test:integration      # leave the containers up to look at
```

Each test file signs in from its own made-up address (the app trusts one proxy, so
`X-Forwarded-For` sets it) and removes the accounts it created. A failing run prints the app's
own log, which is usually where the reason is.

**CI** (`.github/workflows/ci.yml`) runs on every push to `main`/`dev`, every pull request and
weekly: lint, typecheck, unit tests and `npm audit` (production dependencies); the integration
tests; the backup drill; and a build of the production image plus a check of both compose
files. It runs the same commands as above.

**Adding a test.** A rule that is a pure function goes in `tests/unit/`. Anything that needs a
session, the database or a header goes in `tests/integration/`, using `createUser()` /
`signIn()` / `owner()` from `helpers.ts`. A new route needs no test to be covered by the
route-surface check — but if it is meant to be public, it must be listed (with a reason) in
`PUBLIC` in `route-surface.test.ts`.

## Security

A full audit was done on 2026-11-13 — see `docs/security-audit.md` for what was
found and fixed. What protects the app, and what a deployment must do:

- **Two-factor sign-in.** Optional per person, and can be required for the workspace (see Two-factor sign-in). A password alone does not create a session once it is on.
- **Keep me signed in.** The sign-in form has a checkbox, on by default. Ticked, the sign-in lasts the workspace's session length (Administration → Authentication). Unticked, the cookie is dropped when the browser closes and the server ends the session after 12 hours at most — also when two-factor sits in between.
- **Sessions.** The browser holds a random 256-bit token (`HttpOnly`,
  `SameSite=Lax`, `Secure` in production). Only its SHA-256 is stored, keyed on
  and listed, so a copy of Postgres, Redis or the "active sessions" screen holds
  nothing that can be replayed. Sign-out, a password change and deactivation end
  sessions at once — including live WebSockets.
- **Who may act on whom.** The Owner outranks Administrators, who outrank everyone
  else. You may act only on people below you and hand out only roles below yours;
  nobody changes their own role; only the Owner edits the Administrator role, and
  nobody grants a permission they do not hold (`server/lib/rank.ts`).
- **Cross-site requests.** Changes made from another origin are refused
  (`server/lib/http.ts`); webhook and OAuth-token endpoints, which other servers
  call, are exempt by name. Pages send a nonce-based Content-Security-Policy
  (below), `X-Frame-Options: DENY`, `nosniff`, a referrer policy and (in production) HSTS;
  API responses are `no-store` and sandboxed.
- **Scripts need a nonce.** `src/proxy.ts` gives every page response a fresh random
  nonce, and `script-src` allows only scripts that carry it (plus ones those
  load). Inline scripts without it — what injected markup would be — and `eval`
  are refused. Consequences: every page renders per request (the root layout reads
  the nonce), and any new inline `<script>` must be given `nonce` from
  `headers().get("x-nonce")`. The policy text is `src/lib/csp.ts`.
- **No inline styles (production).** `style-src` allows only `<style>` elements with the
  nonce or the hash of the toast library's stylesheet, and `style-src-attr` allows no
  `style="…"` attribute except three fixed strings Radix writes on the server, by hash.
  Computed styles (a bar's width, a colour someone picked) are set through the element's
  style object with `components/ui/inline-style.tsx` (`Box`, `Skeleton css={…}`), which the
  policy allows. A new `style={…}` prop on something the server renders would be silently
  dropped by the browser, so `tests/integration/csp-styles.test.ts` fetches every page and
  fails on any style the policy would refuse; and `tests/unit/csp.test.ts` fails if sonner's
  CSS (hence its hash) changes. Development keeps `'unsafe-inline'` (the dev server injects styles).
- **Uploads.** A file is shown inline only if its bytes really are a PNG, JPEG,
  WebP or GIF. Everything else downloads as an opaque attachment under a sandbox
  CSP, whatever type the uploader claimed — an uploaded HTML page cannot run as the
  app. Bodies are size-limited as they arrive, not by trusting `Content-Length`.
- **Outbound requests** (webhooks, slash commands, OAuth, single sign-on) go
  through `safeFetch`, which refuses private addresses at *connection* time, so
  DNS rebinding cannot slip past the check, and never follows redirects.
- **Passwords** use scrypt N=2^16, r=8, p=2 (OWASP), with the parameters stored in
  each hash. Older hashes keep working and are upgraded at next sign-in. At most
  three hash at once; beyond a short queue a sign-in gets a quick 503, so a flood
  cannot starve the database connections that share Node's thread pool.
- **The gateway** checks the cookie and the `Origin`, limits frame size (4 KB),
  message rate and sockets per person, survives malformed frames, and cuts off a
  socket when its session ends.
- **Secrets.** Nothing sensitive is returned by the API or reaches the browser
  bundle; stored credentials are encrypted or hashed; logs hold no tokens.
  Production refuses to start on a missing, default or short `ENCRYPTION_SECRET`.

**Deploying safely**

1. Put the app behind a TLS-terminating reverse proxy that **appends** the client
   address to `X-Forwarded-For`, and set `TRUSTED_PROXY_HOPS` to the number of
   proxies. Without it the header is ignored (all callers share one address-scoped
   rate-limit bucket); never set it higher than the truth, or clients can pick
   their own address.
2. Set `ENCRYPTION_SECRET`, `DATABASE_URL`, `REDIS_URL`, `PUBLIC_URL` (https) and
   `NEXT_PUBLIC_WS_URL` (`wss://…`); the gateway's `Origin` check uses `PUBLIC_URL`.
3. Leave `OUTBOUND_ALLOW_PRIVATE` off unless integrations live on your own network.
4. Consider `UV_THREADPOOL_SIZE=8`, and rate-limit `/api/v1/auth/*` at the proxy
   too: password checks are deliberately expensive.

**If Redis goes down.** The app does not fall over and does not quietly drop its guard:
- *Refused with a clear 503 ("temporarily unavailable", `Retry-After`):* sign-in, the two-factor step, password reset, passkey/SSO steps that keep state there, adding a passkey, SCIM token guessing — everything that stands between a guesser and an account, because without Redis there is no lockout and no attempt counting.
- *Keeps working:* people already signed in (the session is checked against the database instead), reading, and sending messages (they are saved; live updates are dropped until Redis returns, so others see them on reload). Other rate limits stop applying meanwhile.
- *Recovers by itself* when Redis is back; no restart needed.
- *Telling you:* the readiness probe `GET /api/v1/health?ready=1` answers 503 (`cache:false`) — point your monitor at it; the log says `[ratelimit] Redis unavailable …` once a minute; and the counters `ratelimit.unavailable`, `redis.unavailable`, `realtime.dropped`, `database.busy` appear in `/api/v1/admin/metrics/prometheus`.
- One limit: a session ended *during* an outage (sign out, "sign out everywhere", deactivation) cannot clear its cached entry in Redis, which then lives until it expires (or the next time you restart Redis without its data); end important sessions after Redis is back.

**Known limits.** The page policy allows no inline styles in production (see
Security → Content Security Policy); there is no visual CAPTCHA, but repeated wrong
passwords trigger a self-hosted proof-of-work check (Security → Sign-in check); and
until each person signs in once after the hashing upgrade, an account with an old
hash answers a wrong password about 40 ms slower than one without.

---

## Observability

Two things fail quietly on purpose: the rate limiter fails open when Redis is
unreachable, so an outage cannot take the API down with it, and an audit write
that throws is swallowed, so it cannot roll back the action it describes. Both
are the right call and both leave no trace.

`server/lib/metrics.ts` counts them. `GET /api/v1/admin/metrics` exposes the
counters plus a live Redis check and the last audit timestamp, and the admin
dashboard renders a **System health** panel that states outright whether rate
limiting is in effect.

The counters are in-process by design: the first thing they must report is that
Redis is unreachable, which a counter stored in Redis could not do. They reset
on restart, and the panel says so. The audit timestamp is read from Postgres, so
it survives one.

---

## Feature notes

One subsection per feature — what it is, where it lives in the code, and any rule
worth knowing (adding people, invites, teams, bar colours, passkeys, S3 and the file
storage layout, SCIM, SSO/SAML/LDAP, DLP, legal holds, compliance export, OAuth
apps, webhooks, slash commands, and more). Moved to its own file to keep this one
shorter: **[docs/features.md](docs/features.md)**.

---

## Design system

All colour, radius, elevation and type values live as tokens in
`src/app/globals.css`. Components consume semantic names (`bg-surface`,
`text-fg-muted`, `border-border`, `bg-accent`) and never hardcode a colour.
Light and dark are two token sets behind the same names.

`/design-system` renders the tokens, type scale, button matrix, presence
treatments, form controls and the shared empty / loading / error states.

| Breakpoint | Sidebar | Details panel | Bottom nav |
|---|---|---|---|
| ≥ 1280px | Inline, collapsible to a 64px rail | Inline column | — |
| 1024–1279px | Inline, collapsible | Right slide-over | — |
| 768–1023px | Left drawer | Right slide-over | — |
| < 768px | Left drawer | Right slide-over | Visible |

---

## Troubleshooting

**`formatCompact is not a function`, or a module that clearly exists appears
undefined.** Stale Turbopack state, usually from running `npm run build` while
the dev server was running — they share `.next`. Stop the dev server,
`rm -rf .next`, start it again. Do not run a build against a live dev server.

**`tsc` fails on files in `.next/types` you did not write.** A previous
production build left route types behind. `rm -rf .next/types` and re-run.

**Realtime events stop arriving.** The gateway is a separate process and does
not hot-reload with `next dev`. Restart `npm run ws` after changing anything
under `server/`.

**Ports already in use.** 5434 and 6381 are already offset to avoid host
installs; change them in `docker-compose.yml` and `.env.local` together.

**Single sign-on says "could not be completed".** The server log (`./scripts/helix.sh
logs web`) has the reason: an unreachable issuer, a wrong client secret, or an
ID token that failed a check. Redirect address mismatches show up at the provider.
If you are locked out after requiring it, the owner can still sign in with a
password.

**No email arrives.** Check `SMTP_HOST` is set in `.env.local` and restart the app
(`./scripts/helix.sh restart`) — environment is read at start. Locally, make sure
the Mailpit container is up (`docker ps`) and look in <http://localhost:8026>.
The `mail.sent` / `mail.failed` counters in the admin metrics show what happened.

**A working app with nobody to sign in as.** The database was migrated but not
seeded. `./scripts/helix.sh start` checks for this and seeds automatically;
`npm run dev:all` does not — it migrates only. Run `npm run db:seed`.

**Starting completely over.** `npm run db:reset` destroys the volume and
rebuilds — schema, migrations and seed.

---

## Build history

Each phase was completed and verified before the next began.

| Phase | Scope | State |
| --- | --- | --- |
| 1 | Design tokens, typography, shell, sidebar, top bar, responsive layout | **Done** |
| 2 | Channel header, message list, reactions, composer, attachments | **Done** |
| 3 | Threads | **Done** |
| 4 | Global search, notifications, mentions | **Done** |
| 5 | Profile, preferences, appearance, account settings | **Done** |
| 6 | Admin: dashboard, users, channels, roles, permissions, audit logs | **Done** |
| 7 | Backend integration: auth, REST, WebSocket, PostgreSQL, Redis, storage | **Done** |
| 8 | Hardening: API test harness, authorization, validation, rate limiting, audit | **Done** |
| 9 | Identity decoupling, workspace directory, component test harness | **Done** |
| 10 | Versioned migrations, bounded queries, N+1 removal | **Done** |
| 11 | Channel membership (create, add, leave, archive), non-functional controls resolved | **Done** |
| 12 | Test coverage, CI, rate-limiter and audit observability | **Done** |
| 13 | Integrations: bots, webhooks, slash commands, OAuth 2.0 | **Done** |
| 14 | Slash command autocomplete in the composer | **Done** |
| 15 | OAuth consent screen, integration enable/disable, connection consumer | **Done** |
| 16 | Teams inside one workspace, team column and filter; create/switch workspace retired | **Done** |
| 17 | Blue sidebar and top bar, app menu, working status and availability | **Done** |
| 18 | Email: SMTP module, Mailpit inbox, reset-password by email | **Done** |
| 19 | Invite by email; email notifications for mentions and direct messages | **Done** |
| 20 | Single sign-on (OpenID Connect) | **Done** |
| 21 | Security audit and hardening (`docs/security-audit.md`) | **Done** |

### When the database is overloaded

If every database connection (10 per web process) stays busy for 5 seconds, or Postgres is restarting, requests are answered `503` with `Retry-After: 2` (code `busy`) instead of a `500`, and the counter `database.busy` goes up (the log says `[db] no connection available …` at most every 30 seconds). A steady trickle means the database or the web process count needs attention; the load test found this at about 100 common-word searches a second on two cores.
When a whole company opens the app in the same second, the heaviest reads (opening the app, showing a conversation, searching) go through a **lane** (`server/lib/admission.ts`): per web process, at most `LANE_OPEN` (4) opening requests and `LANE_SEARCH` (3) searches run at once and the rest wait their turn, in order; one that would wait longer than `LANE_MAX_WAIT_MS` (30 000), or when `LANE_MAX_QUEUE` (3 000) are already waiting, gets the same `503` `busy` with `Retry-After`. Without it, hundreds of requests asked for the 10 connections together and nearly all were refused (982 of 1000 opening requests, on a half-idle machine); with it, 1000 people opening the app in the same second all get in (median 44 s on two cores). The app asks again when a read is told "busy" (after the `Retry-After` wait, a little longer each time, with some chance added, 4 times; never a write). Raise the lane sizes on a machine with more cores (see `.env.example`). To measure a bigger machine for a company of 1400 or more, `docs/load-test-cloud.md` is the step-by-step for two rented machines.

### Being told when it is unwell

The backup container also watches the live site, once a minute, from the inside (`scripts/health-watch.sh`): the web app's
readiness check (`/api/v1/health?ready=1`, which fails when Postgres or Redis is unreachable), the live-updates gateway, and — if
you set `METRICS_TOKEN` — whether the failure counters `ratelimit.unavailable`, `redis.unavailable` and `database.busy` keep rising.
It says nothing for the first two minutes (a restart is not an alarm), then posts **one** message to `ALERT_WEBHOOK` (the same
webhook as backup failures), reminds you every hour while it lasts (`HEALTH_REPEAT_MINUTES`), and posts "recovered" when it is over.
Tune with `HEALTH_FAIL_AFTER` (3 checks), turn off with `HEALTH_WATCH=off`. It watches from the same machine, so it cannot see a
dead server or network: also point an outside uptime monitor at `https://your-domain/api/v1/health?ready=1`.

If you run Prometheus, `docs/prometheus-alerts.yml` has the scrape settings (a bearer `METRICS_TOKEN`) and ready-made alert rules.
Test the watch with `npm run test:health-watch`.

## Task boards

Open a channel and press the board icon in its header. Cards are edited by clicking them (title, description, assignee, due date) and moved by dragging them onto a column (to the end) or onto another card (into its place), or with the *Move to* menu (for keyboard and touch); a column can be renamed by clicking its name and removed when it is empty.

Every channel can have a board of cards in columns. It is made the first time it is opened, with **To do**, **In progress** and **Done**. Only people in the channel can see or change it (anyone else gets a 404); archived channels keep their board but it becomes read-only; deleting the channel deletes the board.

| Request | What it does |
| --- | --- |
| `GET /api/v1/channels/{id}/board` | The columns in order, each with its cards |
| `POST .../board/columns` `{name}` | Add a column (up to 20) |
| `PATCH` / `DELETE .../board/columns/{columnId}` | Rename; remove (only when it has no cards: `column_not_empty`) |
| `POST .../board/cards` `{columnId, title, description?, assigneeId?, dueDate?}` | Add a card (up to 500 per board). `assigneeId` must be in the channel; `dueDate` is `YYYY-MM-DD` |
| `PATCH .../board/cards/{cardId}` | Edit any of those fields; add `columnId` (and `position`, from 0) to move it |
| `DELETE .../board/cards/{cardId}` | Remove a card |

When a card is given to someone else (when it is made, or when its assignee changes), that person gets a notification and a push, saying who did it; assigning to yourself, or saving a card with the same person, notifies nobody. Cards have comments (open a card and write one; up to 200 per card, 2000 characters each; only the author can delete theirs; the person the card is given to is notified of others' comments). In the API: `GET`/`POST .../board/cards/{cardId}/comments` and `DELETE .../comments/{commentId}`. There are no labels. Changes show up live: every change tells the channel's members over the realtime connection (`board.updated`), and an open board re-reads itself.

### Playbooks

A playbook is a named list of steps (up to 30) that anyone in the workspace can make (up to 50 per workspace) and anyone in a channel can run. Running one adds a card for each step, in order, to the end of a column of that channel's board (the first by default; all of the steps or none if the board has no room), and each card says which playbook it came from. In the board, press **Playbooks**: *Run* next to a playbook, or write a name and one step per line to make one. Only the person who made a playbook, or someone who can change workspace settings, can edit or delete it.

| Request | What it does |
| --- | --- |
| `GET /api/v1/playbooks` | The workspace's playbooks |
| `POST /api/v1/playbooks` `{name, steps}` | Make one (names are unique, ignoring case) |
| `PATCH` / `DELETE /api/v1/playbooks/{id}` | Change (`name` and/or `steps`) or delete |
| `POST /api/v1/channels/{id}/board/playbooks` `{playbookId, columnId?}` | Run it on that channel's board |

## Workflows

Administration → System → **Workflows**: "when this happens in a channel, do this".

- **When:** a message in a channel contains a word or phrase (any case, anywhere in the message); a board card in a channel is moved to a chosen
  column (moving it within its own column does nothing); **someone joins the channel**; or **someone reacts to a message** in it (to any emoji, or
  only the one named: an emoji, or `:custom_name:`, which must exist); **at a set time**; or **when something outside calls its web address**.
- **At a set time:** every 5, 10, 15 or 30 minutes (on the clock: every 15 is :00, :15, :30, :45; never more often, which would flood a channel), every hour (at the minutes you give), every day, every weekday (Monday to Friday) or one day a week, at `HH:MM` by the clocks of a
  time zone you choose (daylight saving followed; the form offers your browser's zone). It runs as the person who saved it. The gateway checks every
  30 seconds (`WORKFLOW_SCHEDULE_SECONDS`; `WORKFLOW_SCHEDULE=off` stops it). Saving, switching on or changing the trigger works out the next time afresh
  without running anything, so switching one on at 09:05 does not run the 09:00 one. A run more than an hour late (the gateway was down) is not made up:
  it is recorded as skipped and the schedule carries on. Two gateways never run the same time twice. A schedule has nothing to check, so no "only if".
  `{{date}}` is the day in that zone.
- **A web address:** a workflow with this trigger gets its own secret address, `POST /api/v1/hooks/workflow/<secret>`, shown **once** when saved (only a
  hash is kept; **New address** makes another and the old one stops at once). The body may be empty or `{"text": "…"}` (up to 2,000 characters); `{{text}}`
  is that text and the text conditions look at it (person conditions are refused: nobody here made the call). Answers `202`; a wrong or switched-off address
  gets the same `404`. It runs as the person who saved it and still obeys the 30 runs a minute and the channels-you-are-in rules. Anyone with the address
  can start it, so treat it like a password.
- **Otherwise if, and otherwise:** when there is an "only if", the steps are tried like an if / else-if / else chain. After the main
  conditions come up to 5 **otherwise if** branches, each with its own conditions (up to 3, all must hold; the same rules as the main ones) and
  1 to 5 steps. They are tried in order and **the first branch whose conditions hold is the only one done**; if none holds, the final **otherwise** steps (up
  to 5) are done, and with none of those nothing happens. To mean "this *or* that", make two branches with the same steps. The history says which was done
  ("Did “otherwise if” branch 2." or "Did the “otherwise” steps."), and a failure is named the same way. A branch needs a condition and a step; branches
  and otherwise need a main "only if" to fail (a schedule has none, so it has no branches). Outside steps in a branch are hidden, kept through changes and
  signed like any other.
- **Only if** (up to 3, all of which must hold; none means every time): *the text contains* / *does not contain* a word or phrase, *it was done by* /
  *was not done by* a chosen person. "The text" is the message, the message that was reacted to, or the card's title (a join has no text, so text
  conditions are refused there); "done by" is whoever wrote, reacted, moved the card or joined.
- **Then** (1 to 5 steps, in order): post a message in a channel, add a card to a channel's board column, or **send to a web address outside** (see below). Text can use `{{user}}` (who sent the message, reacted, moved the card or joined), `{{channel}}`, `{{text}}` (the message, or the message reacted to, up to 300 characters), `{{card}}`, `{{column}}`, `{{emoji}}` (the reaction) and `{{date}}` (for a schedule or a webhook). What is filled in is never searched for more placeholders.
- **Sending to an outside service:** a step gives a web address and a text (the same `{{…}}` fields). The text is POSTed as JSON,
  `{"text": …, "content": …, "workflow": its name}`, which Slack, Discord and Microsoft Teams incoming webhooks accept (Zapier, n8n and your own
  code can read it too), with the header `X-Helix-Workflow: <id>`. It is **only for public addresses**: the same guarded fetch as outgoing webhooks
  (every address a name resolves to is checked, at the moment of connecting; no redirects; 8 seconds; the answer is capped), refused when saving and
  again when running; `OUTBOUND_ALLOW_PRIVATE` is the one switch that allows private ones. Any answer other than 2xx is a failed run (its history
  says "the service answered 500", never the address). **The address is the key to that service**, so after saving it is not given back by the
  API or the form (the list shows `https://host/(hidden)`); changing something else about the workflow keeps it, and changing it means typing it again.
  The audit log names only the host. The address itself cannot contain `{{…}}`. A workflow's web call cannot start another workflow
  (`/hooks/workflow/…` refuses a request that carries `X-Helix-Workflow`), so two workflows cannot call each other in a loop. **What the text
  contains leaves this workspace**, including from private channels the person who saved it is in: it is an administrator's decision, and the
  audit entry says where it goes.
- **Signed calls:** a workflow with an outside step has a **signing secret** (`hlx_wfs_…`), shown **once** when it is saved; **New signing secret** on the
  workflow replaces it (the old one stops verifying at once). It is kept encrypted, because signing needs it. Every call carries `X-Helix-Timestamp`
  (seconds) and `X-Helix-Signature: v0=<hex>`, the HMAC-SHA256, keyed with the secret, of the text `v0:<timestamp>:<exact body>`, the same scheme
  as outgoing webhooks. The receiver recomputes it over the raw body, compares in constant time, and rejects a timestamp more than a few minutes
  old (the time is inside what is signed, so a captured call cannot be replayed later). Changing a workflow's steps never shows a second secret; a
  workflow with no outside step has none; an older workflow made before signing existed sends unsigned until **New signing secret** is used.
  For a service that wants a login, a step can carry up to 3 **headers** (for example `Authorization` = `Bearer …`, or `X-Api-Key`). Names are letters, digits and
  dashes; the ones the system sets (`Host`, `Content-Type`, `Cookie`, `User-Agent`, `X-Helix-…`, `Proxy-…`, `X-Forwarded-…` and similar) are refused, a name
  cannot repeat, and a value is one line of plain text (up to 500 characters). Values are **encrypted in the database**, never given back (the list shows
  `(hidden)`), and kept out of history, errors and the log of changes. Leaving a value as shown keeps it, but only at the same place, with the same name and
  while the address still goes to the **same host**; point the step at another site and the value has to be typed again, so a saved login cannot be sent somewhere else.
- **Logging in first.** For a service that hands out a token, a step has **Log in to another service first**: a login address, a format (a form, which most token
  addresses want, or JSON), up to 5 fields (for example `client_id` and `client_secret`), where the token is in the JSON answer (`access_token`, or a dotted path
  like `data.token`), and the header and prefix to send it with (default `Authorization: Bearer …`). Before **each** call the fields are sent to the login address, the
  token is taken from its answer and sent with the call (a token is not kept between runs). The field values are **encrypted**, never given back (`(hidden)`), and
  kept through a change only at the same place, with the same name, while the login address stays on the **same host**. The login address is hidden like the call's, must
  pass the same safe-address rules, and the header cannot be one the system sets or one the step already sends. A failed login says why in words ("logging in failed
  (the service answered 401)", "its answer has no “access_token”") and **never** shows the address, the credentials or the token; the login's answer is not kept and
  is not `{{reply}}` (that is the call's own answer).
  **Basic logins:** the format **Basic: send a username and password in the header** sends no body and puts the two fields, which must be called exactly `username` and `password`
  (a username cannot contain a colon), in `Authorization: Basic …`; the token is then taken from the answer as above. The values are encrypted and hidden like any other login field.
  Not supported: a login that needs more than one request (a login, then a second call to turn its answer into a token).
- **Using the service's answer.** Steps after an outside step can use `{{reply}}` (what the service answered, as text) and `{{reply.field}}` (a field of a JSON
  answer; dots go deeper and a number picks from a list: `{{reply.items.0.title}}`). It is the answer of the **latest** outside step before it, in the same run and the
  same list of steps (using it with no earlier outside step is refused when saved). Each value is one line of at most 500 characters, an `@` in it is made
  inert so a service cannot notify people as the workflow's maker, nothing inside it is filled in again, a missing field or a non-JSON answer gives nothing, and a
  message that comes out empty fails that step with words. Answers up to 64 KB are read; a larger one fails the step. Answers are not kept in the history.
- **Who does it:** the person who saved the workflow. Steps can only reach channels that person is in (checked when saving, and again each time it runs), the channels must be public or private channels (not direct messages), and a card's column must be on that channel's board. If that person is deactivated or has left a channel, the run is recorded as failed, with the reason, and nothing after the failing step is done.
- **Safety:** what a workflow posts or adds never starts another workflow, so there are no loops. One workflow runs at most 30 times a minute; after that runs are skipped (once noted in its history). Posted messages go through the same checks as any message, including data-loss rules and archived channels.
- **Changing one:** **Edit** on a workflow loads it into the form (the trigger can become a different kind, steps can be added and removed);
  **Update workflow** keeps it as the same workflow, with its history. What it is changed to is checked exactly as when it is made. Because the
  steps are done as a person and may only reach that person's channels, **whoever saves a new trigger or new steps becomes the person it
  runs as** (checked against their channels, not the previous maker's), and the audit log says who it was before; renaming and switching
  on or off change nobody.
- **How a join is noticed:** a database trigger notes every new channel membership while an enabled "someone joins" workflow waits on that channel,
  whatever added the person (someone adding them, an invite, a team, the directory sync, a new account), and the gateway runs the workflows within
  about 5 seconds (`WORKFLOW_JOINS_SECONDS`; `WORKFLOW_JOINS=off` stops it). It is not retried; a note older than an hour (the gateway was down) is dropped
  rather than welcoming someone long after they arrived, and so is one for someone who is no longer a member or no longer active. It is not
  retroactive: people already in the channel are not welcomed when the workflow is made.
- **Limits:** 50 workflows per workspace; the last 50 runs of each are kept, the last 20 shown under **History**. Turning one off keeps it. Creating, changing and deleting are audited. Needs the "change workspace settings" permission.

| Request | What it does |
| --- | --- |
| `GET /api/v1/admin/workflows` | The workflows, each with how its last run went |
| `POST /api/v1/admin/workflows` `{name, trigger, conditions?, actions, branches?: [{conditions, actions}], elseActions?, enabled?}` (an action may be `{type: "call_url", url, text}`; `GET` hides its `url`) | Make one (triggers `message_keyword` / `card_moved` / `member_joined` / `reaction_added` / `schedule` / `webhook` — a webhook answers with its one-time `webhookUrl`; conditions `text_contains` / `text_excludes` / `person_is` / `person_is_not`, actions `post_message` / `create_card`) |
| `GET` / `PATCH` / `DELETE /api/v1/admin/workflows/{id}` | Its run history; change any of `name`, `enabled`, `trigger`, `conditions`, `actions`, `elseActions` (each replaced whole); delete. `POST /api/v1/admin/workflows/{id}/webhook` makes a new address for a webhook one |

Not included: "and"/"or" mixed inside one condition list (use branches for "or"), conditions beyond text and person, schedules more often than every 5 minutes, and outside calls whose login needs more than one request or HTTP Basic credentials.

## Calls, huddles and screen sharing

Every channel and direct message has one call. Press the phone icon in its header to start it, or **Join the call (n in it)** when someone is already in (the count is live, and shows before you join). The video icon starts it with your camera on. In the call (a small window at the bottom right) you can mute, turn the camera on and off, share a screen (it appears as its own picture, with no sound), and leave. In a direct message, the other people get a notification that a call started; channels are not rung.

How it works: browsers connect directly to each other (WebRTC), so sound and pictures never pass through Helix; the gateway only says who is in each call and relays the small setup messages (`call.join`, `call.leave`, `call.signal`; the server sends `call.state`, `call.signal`, `call.error`). Because everyone connects to everyone, **a call holds at most 8 people**.

- **Rules the gateway enforces:** you can only join a call in a channel you are in; you are taken out if you are removed from the channel or your connection closes; you are in a call once (joining from another tab takes it over, and the first tab leaves); you can only send setup messages to someone in the same call, from the connection you joined with; messages must be a session description or an ICE candidate, at most 16 KB; setup messages have their own, higher rate limit (150 a second), other frames keep the 4 KB / 20 a second limits.
- **Servers for connecting** (`GET /api/v1/calls/config`, signed-in people only): `STUN_URL` (default `stun:stun.l.google.com:19302`, which sends each person's public address to Google while a call is being set up; set your own to avoid that). People behind strict firewalls or some mobile networks cannot connect without a relay: set `TURN_URL` to your own TURN server (for example coturn) and either `TURN_SECRET` (coturn's `static-auth-secret`: each person is given a username and password of their own that stop working after an hour; the secret never leaves the server) or, the older way, `TURN_USERNAME` and `TURN_CREDENTIAL` (one credential, shared with everyone who is signed in). Without TURN, calls work between people who can reach each other directly or through STUN.
- **Permissions:** the page's `Permissions-Policy` now allows camera, microphone and screen capture for Helix itself (they were blocked outright before); the browser still asks each person.
- `GET /api/v1/channels/{id}/call` lists who is in a channel's call (channel members only).

Not included: recording, a call longer than the browser keeps its connections, more than 8 people (that needs a media server), ringing in channels, call history, background blur and noise suppression beyond what the browser does, and calls on the native apps (there are none yet). Not tested: real networks with NAT or a TURN server (the tests run two browsers on one machine), or Safari and Firefox.

## Several servers

One web process and one gateway handle about 650 requests a second (measured). To go beyond that, or to keep running when one machine fails, run more than one of each behind the proxy. Everything that has to be shared already is: **one Postgres, one Redis, and file storage in S3.**

What is safe to run more than once, and how (all tested with a second real gateway, `tests/integration/multi-gateway.test.ts`):

- **Live events** go through Redis, so a message, typing notice, call setup message or notification reaches people on every gateway; people can be on different gateways.
- **Presence** is counted across gateways (`helix:conns:<person>` in Redis): someone is shown offline only when their last connection, on any gateway, has closed. A gateway that dies leaves its people marked online for up to two minutes at most.
- **Calls:** the roster is in Redis; a person who joins from another gateway takes over from the first.
- **Background jobs** (retention, the directory check) take a Redis lock, so only one server does each round; scheduled messages and reminders are claimed in the database (`FOR UPDATE SKIP LOCKED`), so each is sent once.
- **Sessions, sign-in state, rate limits and lockouts** are in Redis or Postgres. Each server keeps its own metrics, so scrape every one (`/api/v1/admin/metrics/prometheus`) and add them up.

**Set up:**

1. Store files in S3 ([docs/features.md](docs/features.md) → File storage on S3) and set `MULTI_SERVER=true` on every server. With it set, a server **refuses to start** if `S3_BUCKET` and its keys are not set, because a file saved on one server's disk would be missing on the others.
2. Give every server the same `.env` (same `ENCRYPTION_SECRET`, `DATABASE_URL`, `REDIS_URL`, `PUBLIC_URL`).
3. Run the migrations once, from one machine.
4. Point the proxy at all of them. With the supplied Caddy, set `WEB_UPSTREAMS` and `WS_UPSTREAMS` to space-separated `host:port` lists, for example `WEB_UPSTREAMS="10.0.0.11:3000 10.0.0.12:3000"` and `WS_UPSTREAMS="10.0.0.11:3101 10.0.0.12:3101"`. Requests go to the server with the fewest open connections; a server that fails its health check (`/api/v1/health`, `/health`) or cannot be reached is skipped and the request is tried on another. No "sticky" sessions are needed.
5. Keep `TRUSTED_PROXY_HOPS` at the number of proxies in front. If the proxy itself is several machines behind a load balancer, set it to match.

Not covered, and still a single point of failure: **Postgres and Redis.** Use your provider's replicated or managed versions (with failover) to remove them. If Redis is down, live updates, sessions and rate limits stop, and the app tells people so. The proxy is also one machine unless you run several behind a load balancer of your own. Not tested: more than two gateways, or more than one web server (the web tier keeps no state of its own, but only the gateway was run twice in the tests).

## Where a sign-in came from (approximate)

The "New sign-in" email (and the other security emails that list the address) can say roughly where the address is: `Near: Bengaluru, Karnataka, India (approximate, from the address)`. It comes from a location database **on this machine**: looking an address up reads the file and sends nothing anywhere. Without the database, nothing changes and the emails say only the address.

- **Get it:** `npm run geoip-update` downloads the free DB-IP "City Lite" database (about 125 MB, CC BY 4.0) to `./.geoip/dbip-city-lite.mmdb`, checks that it opens and knows a test address, and only then replaces the old one. Set `GEOIP_DB` to keep it somewhere else (it is read by the web server, so the path must be readable there; with Docker, mount the folder and set `GEOIP_DB`). The app notices a replaced file within a minute, no restart needed.
- **Keep it current:** the database is published monthly. Run the command from a monthly cron job (for example `0 4 3 * * cd /var/www/chat && npm run geoip-update >> /var/log/helix-geoip.log 2>&1`).
- **Credit:** DB-IP asks for a credit where you describe the feature: *IP Geolocation by [DB-IP](https://db-ip.com)*. This README and the update command carry it; add it to your own privacy or security page too.
- **How good it is:** city-level at best, and sometimes wrong, especially for mobile networks, company VPNs and addresses of big providers (the email says "approximate" for that reason). It is a hint for the person reading, not proof of anything. Private, loopback and reserved addresses are never looked up. A location is never stored: it is worked out when the email is written.
- **Your own database:** any MaxMind DB file with `city`, `subdivisions` and `country` names in English works (for example MaxMind's GeoLite2-City, which needs a free MaxMind account); point `GEOIP_DB` at it.
- Helix reads the file with its own small reader (`server/lib/mmdb.ts`), so there is no extra package to install.

## Shared channels between workspaces

A channel of one workspace (the *host*) can be opened to another workspace (the *partner*) on the same server. Both sides must agree, and either can end it.

- The host's administrator (`p_admin_settings`) offers a public or private channel: `POST /api/v1/shared-channels {channelId, workspace: "<partner slug>"}`. Direct messages cannot be shared.
- The partner's administrator accepts or declines: `PATCH /api/v1/shared-channels/:id {accept}`. Until then nothing opens.
- Once accepted, a member of the channel on either side adds **their own** workspace's people (`POST /channels/:id/members`); nobody can add or remove people of the other workspace. The partner's administrator may place the first of its own people without being in the channel.
- The partner's people see the channel in their own sidebar data (`external: true`, `sharedWith`), read and post as themselves, and see each other's names. Archiving the channel stays with the host.
- Either administrator ends it with `DELETE /api/v1/shared-channels/:id` (or the host withdraws an unanswered offer). The partner's people are removed at once and told over the gateway; the host keeps every message. The offer can be made again later.
- Offering, accepting, declining and ending are written to each administrator's audit log.

Manage it in Administration → System → Shared channels (offer, accept, decline, end); a shared channel shows an "External · <host>" or "Shared · <partner>" badge in its header. Limits: `@mentions` resolve within the sender's own workspace only, so you cannot mention someone from the other side by username; the channel's board, workflows and playbooks belong to the host.

## Desktop app

A thin Electron shell in `desktop/` shows your server in a window of its own, with an unread badge, one instance only, and links opening in the system browser. The page runs sandboxed from your server as in a browser; only `https` servers (and localhost for testing), a few permissions (camera, microphone, notifications, screen share via the system picker) and navigation within your own server are allowed. The rules are in `desktop/policy.mjs` and tested in `tests/unit/desktop-policy.test.ts`. Run and build instructions, and what is still needed (signing certificates, auto-update), are in `desktop/README.md`. It has been run on a virtual display (`cd desktop && npm install && npm run smoke`); it has not been tried on a real desktop yet.

### Windows, Linux and macOS installers

1. Set your server's address once: repository variable `HELIX_URL` on GitHub (Settings → Secrets and variables → Actions → Variables), or type it when you run the workflow.
2. Every CI run already builds all three (Actions → the run → Artifacts at the bottom). For an installer aimed at your own server, use Actions → **Desktop apps** → Run workflow. Both build on GitHub's own machines, so you need no Mac or PC.
3. Download from the finished run (kept 30 days): `helix-desktop-linux` (AppImage, .deb), `helix-desktop-windows` (installer .exe), `helix-desktop-macos` (.dmg, .zip).
4. Install. They are **unsigned**: Windows SmartScreen says "unknown publisher" (More info → Run anyway); macOS says it cannot check the app (right-click → Open, once). Signing needs your own certificates.

Status: Linux was built and run here; all three builds pass in CI (run #33, 2026-12-11, on every push), and none of the three has been opened on a real machine. Workflow screens, including "otherwise if" branches, need no desktop update: the app shows your server's pages.

## Mobile apps

A Capacitor shell in `mobile/` shows your server in an iOS and Android app. The configuration is generated from the server address by `mobile/config.mjs` (https only; the app may navigate only within your server; Android debugging and mixed content off) and tested in `tests/unit/mobile-config.test.ts`. Build steps and what you still need to supply (developer accounts, signing keys, store listings, push credentials) are in `mobile/README.md`. Nothing has been built or run on a device yet.

### Two web processes on one machine (the systemd host)

The web app runs on one CPU core per process, so on a two-core machine a second copy uses the other core. A load test (250 people opening the app at once, one process) kept the web process at about 99% of a core while the second core sat mostly idle. Both processes are on the same disk, so they share the files folder and **S3 and `MULTI_SERVER` are not needed**; everything else is in Postgres and Redis (above).

- `helix-web.service` listens on port 3000 and `helix-web2.service` on 3002 (the same unit, with `-p 3002` in the `ExecStart` of both the unit and its `hardening.conf`). Both start at boot. After a build, restart both: `systemctl restart helix-web helix-web2`.
- The site's block in `/etc/caddy/Caddyfile` sends every request that is not `/ws` to both: `reverse_proxy 127.0.0.1:3000 127.0.0.1:3002 { lb_policy least_conn; lb_try_duration 3s; lb_try_interval 250ms; health_uri /api/v1/health; health_interval 10s; health_timeout 3s }` (one setting per line in the file). A stopped process is skipped and its requests go to the other (tested: with one stopped, every request still answered 200).
- Metrics are per process. `scripts/health-watch.sh` reads port 3000 directly, so it watches that process's counters only; its health check is the same for both.
- This does not help on a one-core machine, and it adds about 200 MB of memory.

## Scheduled jobs on a host without Docker

When the services run under systemd (not the `backup` container of `docker-compose.prod.yml`), schedule the jobs with cron. `deploy/helix-jobs.cron` goes to `/etc/cron.d/helix-jobs` and `deploy/helix-cron.env.example` to `/etc/helix-cron.env` (mode 600; add `ALERT_WEBHOOK` and the `OFFSITE_*` values there). It runs a backup every night at 02:15, a restore drill every Sunday, and the site watch every minute. `ALERT_WEBHOOK` may hold several destinations separated by spaces or commas; each gets every alert and a dead one does not stop the others (for Discord, append `/slack` to its webhook URL). Keep at least one outside the site being watched: a Helix webhook on the site itself cannot report that the site is down. Output goes to `/var/log/helix-backup.log` and `/var/log/helix-watch.log`. Set `PG_DOCKER_CONTAINER` if Postgres runs in Docker, or `DATABASE_URL` (and install `pg_dump`) if it does not. A backup on the same disk does not survive losing the machine: set `OFFSITE_REMOTE` and `OFFSITE_AGE_RECIPIENT` and add a line for `scripts/offsite.sh` as described in "Off-site copies".

## Interoperability tests (SAML and LDAP)

Besides the fast tests, two slower suites check Helix against independent implementations. They start containers and are run on request:

    SAML_INTEROP=1 npm run test:integration -- saml-keycloak    # Keycloak as the identity provider
    LDAP_AD=1      npm run test:integration -- ldap-ad          # Samba as an Active Directory domain controller

SAML is checked with the assertion signed, the whole response signed, both, RSA-SHA512 and an opaque name identifier, and refuses a wrong password and an untrusted certificate. LDAP is checked for sign-in by short name and by email, disabled accounts, password changes made in the domain, and roles from direct and nested groups.
An Active Directory user principal name that differs from the person's `mail` address can be typed at sign-in (since 2026-12-08): a name with an "@" that matches no account here is asked of the directory like a bare username, and signs in only with the right password and only if the person already has an account (or the workspace creates accounts for the directory's people). These tests are not a substitute for one run against your own tenant.
