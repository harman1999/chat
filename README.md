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

Everything needed to put Helix on a server and make it reachable at your own domain, in order. There are two ways;
pick one:

| | **A. Docker (recommended)** | **B. Host install (systemd + Caddy)** |
|---|---|---|
| What runs | Everything in containers, Caddy included | Node app and gateway as systemd services, Postgres and Redis in Docker, Caddy installed on the machine |
| Caddy | Bundled, nothing to install | You install it (step 7 below) |
| Effort | One script | About 30 minutes, step by step |
| Choose it when | A new server, or you want the simplest path | You want the app on the host itself (this is how the first production machine was run), or you already run other sites behind Caddy |

### What you need (both ways)

| Need | Minimum | Notes |
|---|---|---|
| Server | Linux (Ubuntu 22.04 / 24.04 or Debian 12), **2 CPU cores, 4 GB RAM**, 20 GB disk | The build needs about 2.5 GB of memory: on 4 GB add the swap file in step 1. Allow disk for uploads and backups. About 100 people are comfortable on two cores. |
| Domain name | One name, e.g. `chat.example.com` | Its **A record** (and AAAA if you use IPv6) must point at the server's public address *before* you start; Caddy needs that to get a certificate. |
| Open ports | **80 and 443** from the internet, and 22 for you | Nothing else is published: the app (3000, 3002), gateway (3101), Postgres and Redis listen on `127.0.0.1` only. |
| Internet access from the server | Outbound | Certificates (Let's Encrypt), packages, `npm ci`, and the build fetches fonts from Google. |
| Mail server (optional) | Any SMTP account | Without it there is no password reset, invitation or security email; an administrator resets passwords instead. |
| Object storage (optional) | Any S3-compatible bucket | Without it uploaded files live on the server's disk. See *File storage on S3*. |

**Secrets to make first** (keep a copy of the encryption secret somewhere other than the server, e.g. a password manager; stored
credentials and two-factor secrets cannot be read without it, so a backup is useless if it is lost):

```bash
openssl rand -base64 32     # ENCRYPTION_SECRET
openssl rand -base64 24 | tr -d '/+=@:#%'     # the database password (no characters that break the database address)
```

### A. Docker

1. Install Docker: `sudo apt update && sudo apt install -y docker.io docker-compose-v2 git` (or follow docker.com's instructions).
2. Open the firewall: `sudo ufw allow 22 && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable`.
3. `git clone <repo> /opt/helix && cd /opt/helix`
4. `./scripts/setup-production.sh` — it asks for the domain, workspace name, owner name and email (and optionally SMTP), writes
   `.env.production` with generated secrets, checks the configuration (`scripts/preflight.sh`), builds and starts the stack, waits until
   it is healthy, creates the workspace and its Owner, and prints the address and the password once. Caddy is part of the stack and
   gets the certificate by itself: there is nothing to install. See *Deploying to production* for what it runs and how to update.

### B. Host install (systemd + Caddy)

Commands are for Ubuntu / Debian, as `root` (or with `sudo`).

**1. Prepare the machine**

```bash
apt update && apt upgrade -y
apt install -y git curl ca-certificates ufw openssl
ufw allow 22 && ufw allow 80 && ufw allow 443 && ufw enable
# Memory for the build on a 4 GB machine:
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

**2. Install Node.js 22** (the app needs 22 or newer)

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs
node -v      # v22.x
```

**3. Install Docker, and start Postgres and Redis** (the database and cache run in Docker, bound to this machine only)

```bash
apt install -y docker.io
DBPASS='<the database password you made>'
docker run -d --name helix-postgres --restart unless-stopped \
  -e POSTGRES_USER=helix -e POSTGRES_PASSWORD="$DBPASS" -e POSTGRES_DB=helix \
  -v helix-pgdata:/var/lib/postgresql/data -p 127.0.0.1:5434:5432 postgres:16-alpine
docker run -d --name helix-redis --restart unless-stopped \
  -v helix-redisdata:/data -p 127.0.0.1:6381:6379 redis:7-alpine redis-server --appendonly yes
```

(Postgres and Redis already installed on the machine work too: point `DATABASE_URL` and `REDIS_URL` at them.) The app refuses to start
in production with the default database password `helix`.

**4. Get the code and make the service user**

```bash
useradd --system --home-dir /var/lib/helix --create-home --shell /usr/sbin/nologin helix
git clone <repo> /var/www/chat && cd /var/www/chat
git checkout main
npm ci
mkdir -p .storage
```

**5. Write the settings** — create `/var/www/chat/.env` (replace the domain and secrets):

```bash
DATABASE_URL=postgresql://helix:<database password>@127.0.0.1:5434/helix
REDIS_URL=redis://127.0.0.1:6381
STORAGE_DIR=/var/www/chat/.storage
ENCRYPTION_SECRET=<the 32+ character secret>
PUBLIC_URL=https://chat.example.com
NEXT_PUBLIC_API_URL=/api/v1
NEXT_PUBLIC_WS_URL=wss://chat.example.com/ws
NEXT_PUBLIC_USE_MOCK=false
WS_PORT=3101
WS_HOST=127.0.0.1
TRUSTED_PROXY_HOPS=1
OUTBOUND_ALLOW_PRIVATE=false
# Optional: mail
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=...
SMTP_PASSWORD=...
MAIL_FROM=Helix <no-reply@example.com>
```

```bash
chown root:helix .env && chmod 640 .env       # only root and the service user can read it
```

The `NEXT_PUBLIC_…` values are built into the browser files: **change one and you must build again.** The full list of settings is in
*Environment variables*. A production start is refused with a missing or short secret, an `http://` `PUBLIC_URL`, or the default database
password.

**6. Create the tables, the first workspace and its Owner, then build**

```bash
cd /var/www/chat
set -a; . ./.env; set +a
npm run db:migrate
HELIX_PASSWORD='a long password for the owner' \
  npm run bootstrap -- --workspace "Acme" --email owner@acme.com --name "Ada Lovelace"
npm run build                                  # a few minutes; needs the memory from step 1
chown -R helix:helix .next .storage
```

**7. Install Caddy** (the web server that faces the internet, gets and renews the HTTPS certificate by itself, and passes requests to the app)

```bash
apt install -y debian-keyring debian-archive-keyring apt-transport-https gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy
systemctl status caddy        # active (running); it starts at boot
```

Caddy's own instructions for other systems are at <https://caddyserver.com/docs/install>. Then replace `/etc/caddy/Caddyfile` with the
following (one block for your domain: `/ws` goes to the gateway, everything else to the two web processes):

```caddyfile
chat.example.com {
	encode zstd gzip

	# The live connection (WebSocket).
	handle /ws {
		reverse_proxy 127.0.0.1:3101
	}

	handle {
		# Two copies of the web app (ports 3000 and 3002): any request may go to either, and one that stops answering is skipped.
		# On a one-core machine list only 127.0.0.1:3000 and skip the second service in step 8.
		reverse_proxy 127.0.0.1:3000 127.0.0.1:3002 {
			lb_policy least_conn
			lb_try_duration 3s
			lb_try_interval 250ms
			health_uri /api/v1/health
			health_interval 10s
			health_timeout 3s
		}
	}

	# The largest upload is 100 MB; the proxy refuses anything bigger before the app reads it.
	request_body {
		max_size 110MB
	}

	header -Server
}
```

```bash
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
```

The first request to the domain makes Caddy fetch the certificate (a few seconds). It needs ports 80 and 443 reachable and the domain
pointing here; if it cannot, `journalctl -u caddy -f` says why. The Caddy from `apt` does not include the sign-in flood limit that the Docker
stack's Caddy has (that one is built with an extra module); the app's own account lockout and limits still apply.

**8. Run the app as services.** Create three files in `/etc/systemd/system/`.

`helix-web.service` (the same file again as `helix-web2.service` with `-p 3002` and "second process" in the description; skip it on one core):

```ini
[Unit]
Description=Helix web (Next.js)
After=network.target docker.service
Wants=docker.service

[Service]
User=helix
Group=helix
WorkingDirectory=/var/www/chat
EnvironmentFile=/var/www/chat/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /var/www/chat/node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000
Restart=always
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
StateDirectory=helix
Environment=HOME=/var/lib/helix
ReadWritePaths=/var/www/chat/.next/cache /var/www/chat/.storage

[Install]
WantedBy=multi-user.target
```

`helix-ws.service` (the live-connection gateway):

```ini
[Unit]
Description=Helix WebSocket gateway
After=network.target docker.service
Wants=docker.service

[Service]
User=helix
Group=helix
WorkingDirectory=/var/www/chat
EnvironmentFile=/var/www/chat/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /var/www/chat/node_modules/tsx/dist/cli.mjs server/ws/server.ts
Restart=always
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload
systemctl enable --now helix-web helix-web2 helix-ws
systemctl is-active helix-web helix-web2 helix-ws caddy      # four times "active"
```

**9. Check it works**

```bash
curl -s localhost:3000/api/v1/health?ready=1          # {"status":"ready","database":true,"cache":true}
curl -sI https://chat.example.com/login | head -1     # HTTP/2 200
```

Open `https://chat.example.com`, sign in as the Owner from step 6 and turn on two-factor in Settings → Profile (Administration →
Security can then require it for everyone). `scripts/preflight.sh --live` checks the running site's certificate, redirect, security
headers, readiness and gateway from outside.

**10. Backups and the other optional parts**

- Scheduled jobs (nightly backup, weekly restore test, a site watch every minute): see *Scheduled jobs on a host without Docker*
  (`deploy/helix-jobs.cron`, `deploy/helix-cron.env.example`). Off-site copies: *Off-site copies*.
- Malware scanning of uploads (needs about 2 GB of memory):
  `docker run -d --name helix-clamav --restart unless-stopped --memory 2g -p 127.0.0.1:3310:3310 -v helix-clamav-db:/var/lib/clamav clamav/clamav:stable`,
  then add `CLAMAV_HOST=127.0.0.1` and `CLAMAV_PORT=3310` to `.env` and restart the services. The first start downloads signatures
  (a few minutes); until it answers, uploads are refused. See *Scanning uploads for malware*.
- Files in S3 instead of the disk: *File storage on S3*. Mail, single sign-on, LDAP, SCIM and the rest: *Feature notes*.

### Updating a host install

```bash
cd /var/www/chat
git pull
set -a; . ./.env; set +a
npm run db:migrate                       # safe to run every time; applies only what is new
npm run build
chown -R helix:helix .next
systemctl restart helix-web helix-web2 helix-ws
```

Three rules that have each caused an outage here:

1. **Do not run `npm ci` or `npm install` while the services are running** — it replaces the files under the running build and
   every page answers 500 until a rebuild. When `package-lock.json` changed: `systemctl stop helix-web helix-web2 helix-ws`, `npm ci`,
   `npm run build`, then start them again. To test dependency updates, use a copy of the project in another folder.
2. **Keep other folders out of the project folder.** A leftover `node_modules.old` or a backup copy inside `/var/www/chat` is picked up
   by the type check and the build runs out of memory. Move them somewhere else.
3. **A build that is cut off leaves `.next` half-written** (no `.next/BUILD_ID`): the running processes then log "no such file" errors.
   Rebuild to completion, then restart.

### If something does not work

| Symptom | Likely cause and fix |
|---|---|
| Browser shows a certificate error, or Caddy logs "challenge failed" | The domain does not point at this server yet, or port 80/443 is blocked (check `ufw status` and your provider's firewall). Fix, then `systemctl reload caddy`. |
| 502 Bad Gateway | The web services are not running or crashed: `systemctl status helix-web`, `journalctl -u helix-web -n 50`. |
| Page loads but live updates and typing indicators never arrive | The gateway: `systemctl status helix-ws`, and `NEXT_PUBLIC_WS_URL` must be `wss://<domain>/ws` (then rebuild). |
| Service refuses to start, "refusing to start in production" in the log | A secret is missing, short or still the default, `PUBLIC_URL` is not `https://`, or `REDIS_URL` is missing. The message names it. |
| `npm run build` ends with "heap out of memory" | Not enough memory (step 1 swap), or a stray folder inside the project (rule 2 above). |
| Every page answers 500 after an update | `.next` and `node_modules` do not match (rules 1 and 3): stop, `npm ci`, build, start. |
| Uploads fail, the storage check says `NoSuchBucket` | The S3 bucket name, region or key in `.env` is wrong or cut off. Check them with `npx tsx scripts/check-s3.ts` (after `set -a; . ./.env; set +a`). |
| Uploads answer "try again" | The malware scanner is configured but not up yet or out of memory: `docker ps`, `docker logs helix-clamav`. |
| Emails never arrive | `SMTP_*` wrong or empty; send a test from Administration → Notifications. |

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

### Adding a person

**Admin → Users → Add member**, or `POST /api/v1/admin/users`. This creates the
account outright rather than inviting one into existence — there is no mail
transport here, so the administrator sets the first password and passes it on.
The password is generated from a look-alike-free alphabet, never echoed back by
the API, and shown once.

From a shell — useful before anyone can sign in to use the form:

```bash
npm run create-user -- --email ada@northwind.io --name "Ada Lovelace" --password "s3cret!"
```

Both go through `usersRepo.create`, so they cannot drift apart.

### Integrations

**Admin → Integrations** covers bot accounts, incoming webhooks, outgoing
webhooks, slash commands, OAuth 2.0 applications and outgoing OAuth connections.
`docs/integrations.md` has the full design. In short: every credential is shown
once and stored as a hash; a bearer token can neither administer the workspace
nor change the account it acts as; and every outbound call goes through the SSRF
guard in `server/lib/outbound.ts`.

Typing `/` at the start of the composer opens the command list. Sending **runs**
the command rather than posting it as text.

`/oauth/authorize` is the consent screen a third-party application sends people
to; it renders scopes in plain English and names the redirect target. Every
integration can be disabled without being deleted. An outgoing webhook or slash
command may authenticate with a stored OAuth connection, whose token is
refreshed on demand.

### Email and password reset

Helix sends mail over SMTP (`SMTP_*` in `.env.local`). Locally that goes to
**Mailpit**, a catch-all inbox started by `npm run db:up`: nothing leaves the
machine, and everything the app sends can be read at <http://localhost:8026>.
In production, point `SMTP_HOST` at your provider. With no host set, features
that need mail say so instead of pretending to send.

**Running without email (no SMTP credentials).** Everything works except the emails themselves: sign-in, channels and files
need no mail. Forgot-password says to ask an administrator, who resets it under **Administration → Users**; an invitation
created without addresses is a link you copy and share; security alerts and notification emails are simply not sent (the
in-app bell and push still work). Set up with `./scripts/setup-production.sh --no-mail` (or `MAIL_DISABLED=true` in
`.env.production`) so the configuration checklist (`scripts/preflight.sh`) accepts it instead of warning. The mail tests
(`tests/integration/*mail*`, password reset) use a built-in test mail catcher, so they need no credentials and run in CI as usual.

**Forgot password** on the sign-in page emails a link to
`/reset-password?token=…`. The link works once and expires after an hour, only
its hash is stored, and asking again replaces the earlier link. Every address
gets the same answer, so the page cannot be used to find out who has an account;
requests are limited per address and per IP. Choosing a new password ends every
session that person had, records an audit entry, and sends a "your password was
changed" notice. Administrators can still reset someone's password by hand under
**Administration → Users**.

### Notification emails

**Settings → Notifications → Email** switches on emails about mentions and direct
messages (on by default). An email is sent only when all of these hold: the
setting is on; the person is away or offline (not at the app, not on Do not
disturb); it is outside their quiet hours, in their own time zone; and their
channel or direct-message level is not "Nothing" (direct messages need "All
messages"). There is at most one email per person per conversation every 10
minutes. Nobody is emailed about a channel they are not in. The rules are in
`server/lib/notify-email.ts`, in one readable function.

Two more reasons to be emailed (and pushed to phones), both for channel messages in channels the person is in, and neither if
they were already told because they were mentioned:

- **Replies in a thread you follow** (you follow a thread when you start it or reply in it, or choose Follow). Controlled by
  **Thread replies** in Settings → Notifications; it does not depend on the channel level.
- **Watch words** (**Keywords** in Settings → Notifications): a message containing one of your words, whole word, any case
  (`deploy` matches "Deploy!" but not "redeployment"). Not sent if your channel level is "Nothing". Nobody has any keywords
  until they add some.

### SAML single sign-on

**Administration → Authentication → SAML single sign-on** connects a SAML 2.0
identity provider (Okta, Microsoft Entra, OneLogin, ADFS, Keycloak…). Give the
provider two things from the page: the **Entity ID** (audience) and the **reply
(ACS) URL**; the same details are at `/api/v1/auth/saml/metadata` for import. Then
paste the provider's entity ID, sign-in URL and signing certificate (up to three,
so one can be rotated without a gap), and say which attribute holds the email
(default `email`; a NameID that is an email address also works).

- **Same rules as OpenID Connect:** allowed email domains, optional creation of
  Members, "require single sign-on" (passwords off for everyone but the owner, who
  must have signed in once through SAML first). Both can be on at once; the sign-in
  page shows a button for each.
- **What is checked.** The response must be signed (SHA-256 or better; SHA-1 is
  refused), come from the configured issuer, be addressed to this server (audience,
  recipient, destination), be within its validity window, answer a request this
  server made, and never have been seen before. A response with a DOCTYPE or entity
  is refused, as is an unsigned assertion beside a signed one. The browser that
  finishes the sign-in must be the one that started it (a cookie plus a one-time
  RelayState), which stops login-CSRF.
- **Not included (on purpose).** Sign-in started from the provider's dashboard
  (IdP-initiated), and single logout: both are weaker or need state this app does not keep.
- **The server log** says why a response was refused; the person only sees "could
  not be completed". The usual causes: the provider signs with SHA-1 (switch it to
  SHA-256), the certificate was rotated, or the clock is more than a minute off.

### Single sign-on

**Administration → Authentication → Single sign-on** connects an OpenID Connect
provider (Google, Microsoft Entra, Okta, Auth0, Keycloak …). Enter the provider's
issuer address, client ID and client secret (stored encrypted, never shown
again), and add the **redirect address** shown there to the provider. The sign-in
page then offers "Sign in with {name}".

- **Who gets in.** A person already linked to the provider identity (by its
  stable id, not their email); else the account whose email the provider has
  *verified*; else — only if "Create accounts for new people" is on — a new
  Member. Allowed email domains limit who can be linked or created; creating
  accounts needs at least one domain, so a public provider cannot let in
  everyone.
- **Requiring it.** Turns passwords off for everyone except the owner, who can
  always use one if the provider is down. An administrator must have signed in through single
  sign-on themselves first (the owner is not asked: they never sign in that way). Members of a workspace that requires it get no
  password-reset emails.
- **What is checked.** Authorization-code flow with PKCE, a one-time `state`
  bound to the browser by a cookie, a nonce, and the ID token's signature,
  issuer, audience and expiry (asymmetric algorithms only). The provider's
  address goes through the same private-address guard as webhooks.
- **SAML 2.0** is a separate section just below it (**Administration → Authentication → SAML single sign-on**). Directory sign-in (LDAP) and automatic provisioning (SCIM) have their own sections.

To try it locally without a real provider: `docker compose --profile sso up -d
mock-oidc`, then use issuer `http://localhost:8099/helix`, any client ID and
secret, and sign in with whatever username and email claims you type into its
form. Stop it with `docker compose --profile sso stop mock-oidc`.

### Two-factor sign-in

Anyone can turn on a second step in **Settings → Profile → Sign-in → Two-factor
authentication**: after the password, a 6-digit code from an authenticator app
(Google Authenticator, 1Password, Authy, Microsoft Authenticator …). Turning it on
asks for the password, shows a QR code (or a key to type in), and only switches on
once a code from the new entry has been entered. Ten one-time **recovery codes**
are shown once — each signs in once if the phone is lost, and "New recovery
codes" replaces the set.

- **Requiring it.** **Administration → Authentication → Two-factor authentication**
  makes it mandatory. People without it are walked through setting it up at their
  next sign-in, before they get a session. You must have it on yourself first, so
  you cannot lock yourself out. It cannot be turned off by someone in a workspace
  that requires it. Sessions already open are not interrupted. It does not apply to
  single sign-on, where the identity provider decides, nor to bots and tokens.
- **A lost phone.** An administrator opens **Users → ⋯ → Reset two-factor**; the
  person is signed out and can start again. Like a password reset, it works only
  on people below you in rank. For the **owner**, who has no one above them:
  `npm run reset-two-factor -- --email owner@example.com`.
- **How it is checked.** Standard TOTP (RFC 6238; SHA-1, 6 digits, 30 s, one step
  of clock drift either way). A code works **once** — it cannot be replayed in its
  window. A correct password alone gives no session: the browser holds a
  short-lived challenge (5 minutes, 5 wrong codes, single use), and attempts are
  also limited per account (10 per 15 minutes) and per address. The secret is
  stored encrypted; recovery codes only as hashes. Changing or turning off the
  setting asks for the password *and* a current code.
- **Everything is audited**: turning on and off, recovery-code use (as a warning),
  regeneration, and administrator resets (critical).
- **Not included.** Hardware keys / passkeys (WebAuthn) and SMS codes.

### LDAP / Active Directory

**Administration → Authentication → LDAP / Active Directory** lets people sign in with the
password they already have in the company directory — OpenLDAP, Active Directory, FreeIPA,
389 DS and anything else that speaks LDAP. They type their **email address** and directory
password on the normal sign-in page. The directory checks the password; **Helix never stores
it.** You need:

| Setting | Example |
|---|---|
| Directory address | `ldaps://dc.example.com` (or `ldap://…` with **STARTTLS** on). List up to 5 servers, separated by spaces or commas, for failover |
| CA certificate | only if the directory uses a private authority (paste the PEM) |
| Service account + password | a read-only account that can search for people; used to *find* them, never to sign anyone in |
| Search base | `ou=people,dc=example,dc=com` |
| Search filter | `(&(objectClass=inetOrgPerson)(\|(mail={{username}})(uid={{username}})))` — `{{username}}` is what the person typed; add a group condition to limit who may sign in |
| Attributes | email, name, and optionally job title and department |

The **OpenLDAP** and **Active Directory** buttons fill the usual values (the Active Directory
one skips computers and switched-off accounts). **Test the connection** and **Try a person**
check everything without saving or signing anyone in — try a real person, with their password,
before turning it on.

How a sign-in goes:
1. The service account finds the one person the filter matches (two matches, or none, is a refusal — never "the first").
2. Helix asks the directory to sign in **as that person** with the password typed.
3. If it accepts, the person is matched to their Helix account **by email** — the directory's email must be the account's email — and the account is marked directory-managed; their name, title and department are brought up to date. With **Create accounts for people in the directory** on, someone with no account yet gets one as a **Member** (joined to `#general`, no password of their own). Narrow the filter to who should be let in.
4. Everything after is the same as any sign-in: lockout after 10 failures, two-factor or a passkey if they have one (or the workspace requires it), the new-device email, deactivation, and the audit log (`auth.ldap_login`, `ldap.user_created`, `ldap.settings_updated`).

**Require the directory** turns off members' local passwords; the **owner always keeps one**, so a
**The owner never signs in through a directory or single sign-on** (since 2026-12-09): the owner signs in with their password, whatever is configured, and no provider is ever linked to the owner's account. Whoever may change those settings can make a provider vouch for any email address, so this keeps an administrator from signing in as the owner that way. The owner is therefore also not asked to prove a provider works before requiring it.

**An address that was only claimed is not linked.** An email a person changed to themselves, or typed on an invite link, is marked unconfirmed (nothing is sent to prove it). Single sign-on and the directory will not link a sign-in to such an account, so nobody can claim a newcomer's address first and share that person's account. An administrator who knows the address is theirs confirms it: `PUT /api/v1/admin/users/<id>/email-verified {"verified": true}` (needs the "Assign roles" permission, and not for oneself).
directory outage or a wrong setting cannot lock everyone out. If the directory cannot be reached,
members get a plain "directory unavailable" (503) — not a wrong-password failure, so it does not
count toward a lockout. Without the requirement, a local password is simply the fallback.

**Removing people.** Someone removed from the directory can no longer sign in. They are also **signed out
automatically**: every hour (`LDAP_SYNC_MINUTES`, default 60) the gateway looks up each directory-managed
person who is signed in, and ends the sessions of anyone the directory no longer has (or whose name now points at
someone else's address); the audit log records `ldap.signed_out_removed`. It is careful: it concludes nothing if the
directory cannot be reached, the service account is refused or the search base cannot be read; it never touches the
owner or people without a live session; and if five or more people (and over a quarter of those checked) vanish at
once it assumes the search base or filter is wrong, signs nobody out and says so in the log. It only ends sessions:
the account stays (deactivate in Administration → Users, or use SCIM, which does it for you).
**Ask the directory again every …** (default 1 day) still caps the longest a session can last.

What protects it:
- **Filter injection:** the typed name is escaped (RFC 4515) before it goes into a filter; `*`, `)(`, `\` and NUL are values, never syntax.
- **The empty-password trap:** many servers treat a bind with a name and an empty password as an anonymous login that *succeeds*. An empty (or NUL-containing) password is never sent.
- **Sign in with a username:** the sign-in box also takes a bare name (no `@`), such as `jsmith` or an Active Directory `sAMAccountName`. The directory is asked who that is (using your search filter, so it must match the name attribute), and the person's email from the directory picks the account. A username only works through a directory: it never opens a local password, and with no directory it fails like any wrong password. It needs the workspace link when several workspaces have a directory (up to 5 are tried). Without **Create accounts automatically**, the person must already have an account. Letters, digits, `.`, `_` and `-`, up to 64 characters.
- **Several servers:** they are tried in the order listed, and the next one is used only when one cannot be reached (down, unresolvable, certificate problem). A wrong service-account password stops at once (it would fail everywhere and could lock the account), as does any setting error. Every listed server must be encrypted.
- **Encryption is required:** `ldaps://`, or `ldap://` with STARTTLS. Plain `ldap://` is refused unless the server runs with `LDAP_ALLOW_INSECURE=true` (a local-trial switch; production start-up warns if it is on). Certificates are **always verified**, against the system authorities or the CA you pasted, including that the name matches.
- **Where a directory may be:** private addresses are normal; link-local and cloud-metadata addresses (169.254.x.x), "this host" and multicast never are; this machine itself only when the install allows private targets. The name is resolved and checked once, and the connection goes to the address that was checked.
- The service account's password is **encrypted at rest** and never returned; the audit log never contains it.

- **Groups to roles:** set **Where groups are** (the group base, e.g. `ou=groups,dc=example,dc=com`) and add rows of *group DN → role*. At each directory sign-in the person's role is set from the groups they are in (`member` or `uniqueMember`). Direct groups only, unless you tick **Include groups inside groups**: then the groups those are in count too, up to 10 levels and 1000 groups, and a loop of groups is harmless. This works the same on OpenLDAP and Active Directory because Helix walks the groups itself rather than using AD's chain rule. In several mapped groups they get the highest role (Administrator over the rest; among equal roles, the one listed first); in none, they get **People in none of these groups** (or keep their role, if that is left as "keep their role"). Rules that keep this safe:
  - The **Owner is never changed**, and no group can give the Owner role.
  - Only the Owner can map a group to Administrator; an administrator can map groups to roles below their own, and can leave an existing mapping as it is.
  - If the directory cannot answer the group question (a wrong group base, an outage), the role is **left alone** and sign-in carries on — never read as "left every group".
  - The role is set at sign-in, so a change in the directory shows at their next sign-in (and *Ask the directory again every…* bounds how long that can be). It also applies to accounts made at first sign-in. Each change is audited as `ldap.role_changed`.
  - *Try a person* shows their groups and the role they would get.

Trying it locally: `docker compose --profile ldap up -d openldap`, add `LDAP_ALLOW_INSECURE=true` to
`.env.local`, then use address `ldap://localhost:1389`, service account `cn=admin,dc=helix,dc=test`
(password `ldap-admin-password`), search base `ou=people,dc=helix,dc=test`, and sign in as
`ada.lovelace@helix.test` / `ada-demo-password`.

Tested against OpenLDAP, including STARTTLS and `ldaps://` with real certificates. **Not tested
against a real Active Directory** — the preset follows Microsoft's documented attributes; use
*Try a person* first. Not included: a background sync that applies group changes before the next sign-in, and changing a directory
password from Helix.

### Automatic provisioning (SCIM)

**Administration → Authentication → Automatic provisioning (SCIM) → Turn on** makes a token
and shows the **SCIM base URL** (`https://<your domain>/api/v1/scim/v2`). Give both to your
identity provider — Okta, Microsoft Entra ID, OneLogin or any SCIM 2.0 client — as an
HTTP-header (Bearer) token. From then on the provider creates people here, keeps their
details up to date, and deactivates them the moment they leave. Pair it with single sign-on:
people created by SCIM have no password of their own, so they sign in through the provider.

Each provider can have **its own token** (up to 5, each with a name such as “Okta”): **Add a token** makes another, **Remove** stops that one at once and leaves the rest, and **Turn all off** removes them all. Tokens are shown once and stored only as a hash.

| The provider does | What happens here |
|---|---|
| Creates a user | A **Member** is created (never an administrator), joins `#general`, and gets a password nobody knows. A role, group or password in the request is ignored. |
| Searches (`userName eq "…"`, `externalId eq`, `emails.value eq`, `id eq`) | Finds the person, so the provider links to an existing account instead of making a duplicate. Paged, 100 at most. |
| Updates name, display name, title, department, email | Applied. Changing the email warns the **old** address, like any email change. |
| Sets `active: false` (Okta, Entra) or deletes | The person is **deactivated and signed out everywhere at once**; sign-in is refused; **messages and history stay**. `active: true` brings them back. Nothing a provider does destroys data. |
| Touches an Owner or an Administrator | **Refused (403).** They are readable, never changeable, through SCIM — so a stolen provider token cannot lock the administrators out or hand anyone authority. Manage them in Administration → Users. |

How it is protected:
- The token is 256 random bits; only its **hash** is stored; it is shown once. There is one per
  workspace: **making a new one replaces the old at once**, and **Turn off** revokes it (people
  already created stay).
- The endpoints **ignore session cookies entirely** — a browser can never be tricked into
  calling them — and the token is useless on the rest of the API (and a session is useless here).
  Wrong tokens are throttled per address; real traffic is limited per token (1,000 a minute).
- Every create, deactivate, reactivate and email change is in the audit log as `scim.*`, recorded
  against whoever made the token, with `SCIM:` in the target. Making and revoking the token is
  `critical`.
- Provider quirks are handled: capitalised operations and the strings `"True"`/`"False"`
  (Entra), path-less patch objects (Okta), email filter paths, and attributes this server does
  not model (ignored, as the standard allows). Every value that is used is validated.

**Groups.** Groups the provider pushes (`/Groups`) become **teams** of the same name, and their members are the team's members — so joining a group puts someone in the team's channels, and leaving takes them out. It handles what Okta and Entra send: create with members, add, remove (by value list or `members[value eq "id"]`), replace, rename, `PUT`, and delete.

- The provider owns only the teams it created. A team made by hand is invisible to it (404 on read, change and delete), and a pushed group with the same name as one is refused (409).
- Groups **never change anyone's role**, whatever they are called ("Administrators" is just a team). Roles are managed in Helix, so a stolen provider token cannot hand out authority. Owners and administrators may be members of a team.
- Deleting a group deletes the team; its channels stay, and everyone keeps their access to them. A group's people must already exist (create users first); naming someone unknown is a 400. Up to 1,000 people in one request.
- Audited as `scim.group_created`, `scim.group_updated` and `scim.group_deleted`.

**Attribute mapping.** Administration → Authentication → **Attribute mapping** chooses where in the provider's user each field comes from: the sign-in address (`userName`, or the primary `emails` entry), the display name (`displayName`, `name.formatted` or the first name), the full name, the job title and the department — or "don't use the provider's", which leaves that field to people themselves (a provider's `PUT` then no longer blanks it). The defaults follow the standard. The **Try it** box shows what a sample user, pasted as your provider sends it, would become, without creating anything. A change applies from the provider's next request; nobody is changed retroactively, and it is audited as `scim.mapping_changed`. (`PUT/GET /api/v1/admin/scim/mapping`.) Roles, `active` and `externalId` are not mappable: they are never taken from anything but the standard attributes.

### SCIM bulk

`POST /api/v1/scim/v2/Bulk` (advertised in `ServiceProviderConfig`) takes up to 100 operations in one request. Each operation has a `method` (`POST`, `PUT`, `PATCH`, `DELETE`) and a `path` (`/Users`, `/Users/{id}`, `/Groups`, `/Groups/{id}`); a `POST` needs a unique `bulkId`, and later operations can refer to what it created as `bulkId:<name>` in `data` or in a path. Operations run in order, each by the same code as the single request with the same token, so the same validation, refusals (owners and administrators are never changed) and audit entries apply. A failed operation is reported in the response and the rest still run, unless `failOnErrors: N` is set, which stops after N failures. The request body is limited to 1 MB.

Not included: sorting, ETags and password sync.

### Passkeys

**Settings → Profile → Sign-in → Passkeys → Add a passkey.** A passkey is a key pair
kept on the person's device (phone, laptop, security key, or synced through their password
manager or account). The device asks for a fingerprint, face or PIN, and that is the proof.
It is used two ways:

- **Instead of a password.** The sign-in page has **Sign in with a passkey**: nothing to
  type, and it cannot be phished — a passkey made for this site does nothing on a look-alike.
  Because the device verified the person, it counts as password *and* second factor in one.
- **As the second step after a password.** Once someone has a passkey, a password sign-in
  asks for it (or a recovery code, or the authenticator app if they have one). A passkey
  alone therefore counts as "two-factor is on" — including for the workspace requirement.

How it works and what it protects:
- Only the **public** key is stored (`user_passkeys`), so a stolen database signs nobody in.
  The device must verify the person **every time** (user verification is required), the
  challenge is random, kept five minutes and **works once** (a captured response cannot be
  replayed), and a signature counter that goes backwards — a sign of a cloned key — is refused.
- The browser's answer must come from **exactly `PUBLIC_URL`'s origin**, and the passkey is
  bound to its **hostname**. Practical consequence: **changing the site's domain makes every
  existing passkey unusable** (people fall back to their password and add new ones). Pick the
  final domain before rolling passkeys out.
- Adding or removing one needs the **password** again, and sends an email; the first second
  factor an account gets also gets its **ten recovery codes**. A passkey cannot be removed
  while it is someone's only second factor and the workspace requires one.
- It is **not a way round the rules**: a deactivated account stays out, and where single
  sign-on is required passkeys stop working for everyone but the owner, like passwords.
- Failures all answer the same ("That passkey could not be used"), second-step failures
  share the two-factor limits (five wrong tries end the sign-in, ten pause the account, and
  the lockout emails and administrator alerts apply), and everything is in the audit log.
- An administrator's **Reset two-factor** removes passkeys as well as the app and the codes.
- Needs a browser with the platform's passkey API: Chrome 129+, Safari 18.4+, Edge, or
  Firefox 119+. Elsewhere the button is hidden and the password still works.

Not included: attestation checks (anyone's authenticator is accepted, which is the usual
choice outside regulated settings), accounts with no password at all, and setting up a
passkey during the forced setup that a workspace requirement triggers (that step is the
authenticator app; add a passkey afterwards in Settings).

#### Requiring passkeys, and autofill

- **Require a passkey for everyone** (**Administration → Authentication → Two-factor
  authentication**, you need a passkey yourself first). People without one add it at their next
  sign-in, before any session starts; someone with an authenticator app proves the code first.
  It also counts as two-factor, and the last passkey cannot be removed while it is required.
  Recovery codes still work as the way back in. Does not apply to single sign-on.
- **During a required two-factor setup** the person can pick a passkey instead of an app
  ("Use a passkey instead").
- **Autofill.** In browsers that support it, the email field offers the saved passkey in its
  dropdown; choosing it signs in with no button. The explicit button remains.

### Sign-in check (proof of work)

After three wrong passwords for an address (or from one network address), the next
sign-in must carry the answer to a small puzzle: the server sends a random string and the
browser finds a number that makes its SHA-256 hash start with a given number of zero bits
(16 ≈ about a second; up to 4 more as failures pile up). The person sees only "Running a
quick security check…". There is no third party and nothing to read or click, and no
data leaves your server. It makes every guess cost an attacker computing time; it does not
stop one who pays, which is what the lockout and two-factor are for. Each puzzle is random,
single-use and lapses after five minutes; failures are counted for any address typed, so it
reveals nothing about which addresses have accounts. `POW_MIN_BITS` (default 16) changes the
size; leave it. Behind a proxy set `TRUSTED_PROXY_HOPS`, or only the per-address-typed count applies.

### Security emails and account lockout

People are emailed about anything security-relevant on their own account, using
the same mail setup as everything else (nothing is sent without `SMTP_HOST`):

| Event | Email |
|---|---|
| Sign-in from a **new device** (browser + operating system) | Device, time, address. The account's first device is recorded quietly. |
| **10 wrong passwords in 15 minutes** | "Temporarily locked". One per window, however many guesses follow. |
| **10 wrong two-factor codes** after the right password | A serious warning: someone knows the password. |
| Two-factor turned on / off, recovery code used, new recovery codes | One each. |
| Password changed, **email changed** (sent to the *old* address), or reset by an administrator | One each. |

These cannot be turned off — an intruder could otherwise silence them first. Each
mail points only at the normal "Forgot password" page, never a "verify" link.

**Lockout.** Ten wrong passwords in 15 minutes lock the account until the window
ends — even the right password is refused meanwhile, and the answer is identical
for an address with no account, so a lock reveals nothing. Only failures count.
A password reset (by email link, or by an administrator) lifts it at once.
Trade-off: someone who knows an address can keep it locked; the owner is told and
can unlock it by resetting the password, and single sign-on is unaffected. Locks,
and two-factor lockouts, are written to the audit log.

**Unlocking, and alerts to administrators.** Administration → Users marks a locked
account with a red **Locked** badge, and its ⋯ menu has **Unlock account** (needs the
Authentication permission; only for people below your own level, like a password reset;
it clears the failed-attempt counts and nothing else, and is audited as `user.unlocked`).
One lockout is usually a typo, so it only reaches the person. Owners and administrators
are emailed when it stops looking like one — each at most once per window:

| Pattern | Alert |
|---|---|
| **3 different accounts** locked within an hour | "Several accounts were locked": someone is trying many (credential stuffing). Lists them. |
| **The same account locked 3 times** in 24 hours | "One account locked repeatedly". |
| Wrong two-factor codes after the **correct password** | "Someone has the password for …": two-factor stopped them, the password is known. |

Like the person's own notices, these cannot be turned off.

The same events appear **inside Administration**, as a red banner across the top of every
page for anyone who can manage authentication: how many accounts are locked out right now
(each with an **Unlock** button) and, if someone knew a password in the last 24 hours, a
plain statement of it. It says nothing when all is quiet.

### Scheduled messages

The clock beside **Send** writes a message now and sends it later: pick *In 1 hour*, *Tomorrow at 9:00*,
*Monday at 9:00*, or any date and time up to a year ahead. The gateway sends it (within about 15 seconds
of the minute chosen) **as its author, even if they are offline**, with everything a normal message
has: the live update, mentions, email and push, thread and watch-word notices, and outgoing webhooks.
**Scheduled messages** in the same menu lists a person's own (nobody else's), where each can be **edited** (the text, the time, or
both, in place) or cancelled. Editing is refused while the message is being sent, and a change is checked like a new one (a time
at least 20 seconds ahead and up to a year away; the sending checks still run when the time comes). One that was *Not sent* (a
rule blocked it, the channel was archived) can be fixed the same way: saving it puts it back in the queue, and it needs a new time.

**Files** can be scheduled too: attach them in the message box as usual, then pick a time (a file alone is enough; up to 10). They
are stored when attached, and go onto the message when it is sent. Until then they are marked as spoken for, so the daily sweep of
abandoned uploads leaves them alone however long they wait (up to a year); cancel the message, or take a file off it while editing
(the list shows each message's files), and they are abandoned again and swept like any unsent upload. The files must be your own
uploads that are not already on a message or another scheduled one; otherwise nothing is scheduled. They do not count toward the
limit of 40 files uploaded but not yet sent.

- It is sent with the checks of that moment: if the author has left the channel, it was archived, or
  the account was deactivated, **nothing is sent** and the message stays in their list marked *Not sent*
  with the reason (they can remove it).
- One that was being sent when the gateway stopped is **not sent again** (it may already have gone
  out); after 10 minutes it is marked *Not sent* so its author can check the channel and decide.
- Two gateways cannot send the same message twice. Up to 50 waiting messages per person. Text only for
  now (no files), and not slash commands.
- `SCHEDULED_MESSAGES=off` turns the job off for a process; `SCHEDULED_MESSAGES_SECONDS` (default 15) is how
  often it looks.

### Reminders

In a message's **⋮ menu → Remind me about this**, choose *In 20 minutes*, *In 1 hour*, *In 3 hours*,
*Tomorrow at 9:00*, *Monday at 9:00*, or **Pick a date and time…** for any moment up to a year ahead (at least a minute away; a time that has passed is refused with a message). At that time the message comes back as a **notification** (the bell,
live if the person is in the app) and a **push** to their devices, saying who wrote it and where.
Waiting reminders are listed, and can be removed, under the clock in the composer → **Scheduled and reminders**.

- Only for a message you can see; one in a conversation you are not in is the same as one that does not exist.
- **Nothing is revealed late:** if the message was deleted, you have left the conversation, or the account is
  no longer active by the time it is due, the reminder is quietly dropped, never delivered.
- One interrupted mid-delivery is tried again (a reminder twice is better than none). Up to 100 waiting per
  person, up to a year ahead. A reminder ignores quiet hours: you asked for that time.
- It is delivered by the same gateway job as scheduled messages (`SCHEDULED_MESSAGES=off` stops both).

**A note to yourself: `/remind`.** Type it in the message box, in plain words, and it is a reminder instead of a message:
`/remind in 2 hours call Anna`, `/remind tomorrow at 9 send the report`, `/remind friday 15:30 pay the invoice`,
`/remind on 2026-12-24 at 10 buy gifts`, `/remind at 5pm stand-up`. Times: *in N minutes/hours/days/weeks* (or *an hour*,
*half an hour*), *today / tonight / tomorrow*, a weekday (always the next one), a date as `YYYY-MM-DD`, and *at 9*, *9:30*,
*5pm*, *noon*. With a day but no time it is 9:00 (tonight is 20:00). A bare number after a day name ("friday 9 reports")
is part of the note unless it has `am`/`pm`, minutes or "at". The time is read in your browser's time zone and the answer
says the exact moment it chose; a time it cannot read is explained, and what you typed is kept. It arrives as a
notification titled *Reminder* (and a push), pointing back at the conversation you typed it in if you are still in it, and
shows in the list as *Note to yourself*. Notes count toward the same limit of 100, up to a year ahead, 500 characters each.
An integration that registers its own `/remind` command takes the name over.

### Custom emoji

In the emoji picker, **Add custom emoji…** takes a name (2–32 lowercase letters, digits or underscores) and a
small PNG, JPEG, WebP or **animated GIF** image (up to 256 KB). Anyone in the workspace can then type `:name:` in a message, or
react with it from the picker's **Custom** section. Up to 500 per workspace.

- Any member may add one; **the person who added it, or an administrator** (permission *Manage workspace settings*)
  may remove it. Removing it also removes every reaction made with it.
- Images are checked by their bytes (never by the name or the type the browser claims), **SVG is refused**
  (it can carry script), and each is **scanned for malware** like any upload. They are served only to members of
  the same workspace, with `nosniff` and a locked-down content policy.
- `:name:` is shown as the image only where the workspace has an emoji by that name; otherwise it stays as typed.
  A time such as `10:30:45` is never mistaken for one. A reaction with `:name:` is refused unless the emoji exists.
- **GIFs** are accepted for emoji only (not for profile photos or logos), recognised by their first bytes like the others, scanned,
  and served as GIFs with the same locked-down headers. A PNG or GIF may declare **at most 512 × 512 pixels**: a small file can claim
  an enormous picture that a browser then allocates memory for, so the size in its header is checked too (JPEG and WebP sizes are not read).
- **Renaming:** the pencil beside an emoji in the same list (the person who added it, or an administrator). Its picture and address stay,
  and **every reaction made with it moves to the new name**. Message text that says the old `:name:` is just text and is not rewritten
  (it shows as typed from then on). A name that is in use is refused. Other people's open screens show the old name on reactions until
  they next load the messages.
- Audit log: `emoji.added`, `emoji.renamed`, `emoji.removed`.

### Sidebar categories

Your own named groups in the sidebar, above **Channels**. Click **New category** at the bottom of the sidebar, or use the
**folder button** in a conversation's header to file it (a channel or a direct message) under a category, move it to another,
or take it out. A category's **⋯ menu** renames it, moves it up or down, or deletes it (what was in it goes back to Channels or
Direct messages). A conversation is in one category at a time and is shown there instead of its usual place.

- **Personal:** nobody else sees them, and they are per workspace. Up to 20, names of 1–40 characters, not repeated (in any case).
- Filing needs a conversation you are in and a category that is yours; a channel you leave drops out of your categories by itself.
- Not done: dragging to reorder or to file (use the menus), and sharing a category with other people.

### Guest accounts

A **guest** is someone from outside the company (a contractor, a client) who gets only the channels they are invited to.
Turn them on under **Administration → System → Guest accounts** (off by default), then **Add person** with the **Guest** role
and name the public channels they may use (leave it empty to add them to channels afterwards, private ones included). A guest
joins **no** channel by default — not even the workspace's default channels.

What makes a guest different is enforced by the server, not by what the screen shows:

- **They see only themselves and the people they share a channel or direct message with.** The company directory, search (by
  name or email), a person's profile and profile photo, and the list of teams are closed to them. Asking about someone outside
  those channels gets the same "not found" as for someone who does not exist.
- **They cannot** start a conversation with someone they cannot see, add people to a channel, or create channels or teams —
  **whatever permissions their role was given.** Members can still message a guest, and the guest then sees them.
- **They get no live "online" notices** about the rest of the company.
- **Only an administrator makes one**, and only while guest accounts are allowed (otherwise creating one, or changing someone's role to
  Guest, is refused). Turning the setting off later does not remove existing guests; it stops new ones being made.
- Changing an existing member into a guest does **not** remove them from the channels they are in — remove them from any they should not keep.
- **Guest invite links:** in **Invite people**, choose **Invite as → Guest**, tick the public channels they may use, and pick how long
  their access lasts (7, 30 or 90 days). The link (and the email, if you give addresses) makes a guest in exactly those channels, never
  the defaults. The count starts when they join, not when the link was made. The role and channels come from the link, never from what
  the person submits. When the time is up (checked every minute by the gateway, and
  sessions are never issued for longer than what is left) the account is deactivated and its sessions end, as if an administrator had
  switched it off; it is recorded in the audit log as `user.access_expired`. An administrator can reinstate it under Administration →
  Users, which also clears the end date (open-ended again). Needs guest accounts allowed, like any guest.
- **End dates by hand:** **Add person** has an optional *Access ends* field (for a guest, or a contractor with any role), and in the
  users list **⋮ → Set / Change access end date…** moves or removes it; the date shows as a badge. The same rules as a guest link
  (at least a minute ahead, up to three years, switched off by the gateway, reinstating clears it). Not for your own account, an
  Owner, or someone at your own level; recorded in the audit log as `user.access_end_set`. It never switches an account back on:
  a deactivated person stays deactivated until reinstated.
- **Guest links into private channels:** under the public list the dialog offers the private channels *you* are in, in a separate
  warned section. Ticking one needs a second box ("anyone who uses this link joins … and can read what is said there"); without it the
  server refuses (`confirm_private`), and it refuses a private channel you are not a member of. The link is tied to its maker: each time
  it is used the guest joins a private channel only if the maker is **still a member** of it (and still an active account), so someone
  who leaves the channel stops the link opening it, and a channel that was public when the link was made but is private now is never
  joined. The join page marks private channels, and the audit entry for the link says `PRIVATE: …`. Up to 10 private channels per link.
- **Keeping a guest to chosen channels (channel limits):** in **Administration → Users**, a guest's menu has **Limit channels…** (then **Change channel limit…**).
  Tick the channels they may be in (public ones, and private ones you are in); from then on **nobody can add them to any other channel**: not an owner, not a
  member of that channel, not a team, not a link. It is enforced in the database (migration `0052`, a check on every way into a channel), so no route, present or
  future, can get around it; the answer is `403 guest_channel_limit`. Direct messages with people they can see are not channels of that kind and still work, and
  an **empty list** keeps them to direct messages only. If they are already in channels that are not on the list, nothing changes until you confirm
  (**Remove them from those channels and save**; the message names the public channels, and only counts private ones you are not in). The badge says
  "Limited to N channels"; unticking the box lifts it. It applies **only to guests**, and goes when someone is given another role. You cannot limit yourself,
  an Owner, or someone at your level or above. A **guest invite link** has the same thing as a box, "Keep them to these channels only": the guest is then limited
  to exactly the channels they joined. Each change is in the audit log as `user.channel_limit_set`. API: `PUT /admin/users/{id}/channel-limit`
  `{channelIds: [...] | null, removeOthers?}`.
- **Keeping a guest to a number of channels (channel cap):** the same dialog has **Allow at most a number of channels**. A guest may then be in at most that many
  public and private channels (direct messages are not counted; **0** keeps them to direct messages only). Once they are in that many, **nobody can add them to
  another**, by any route; it is enforced in the database too (migration `0053`, the same check as the list above, with a lock on the guest so two people adding
  them at the same moment cannot both get in), and the answer is `403 guest_channel_cap`. Leaving a channel makes room. It can be used with the list: a channel
  must then be on the list **and** within the number. A guest who is already in more channels than the number is refused (`409 over_cap`, saying how many to take them
  out of); nobody is removed automatically, because which ones would it be. The badge says "At most N channels". It applies only to guests and goes when someone is
  given another role. A **guest invite link** has "Let them be in at most N channels in all": the guest joins the channels the link names, then is capped; a number
  below the number of channels the link names is refused when you make it. In the audit log as `user.channel_cap_set`. API: `PUT /admin/users/{id}/channel-cap`
  `{maxChannels: N | null}`.
- **When you add a guest directly** (Administration → Users → *Add member*, role Guest): under the channels they are put in there are **Keep them to exactly these channels** and **Allow at most N channels in all**. The account is created and put in the channels named first, and the list and the number are set after that (so they never refuse the guest's own first channels); a number below the channels named is refused before anything is made (`422 cap_below_channels`), and asking for either on a role that is not a guest is refused (`422 not_a_guest`). API: `lockChannels` and `maxChannels` on `POST /admin/users`.

### Link previews

A message that contains a web address shows a small card under it: the site, the page's title and a line about it
(up to three links per message). **The server fetches the page, never the reader's browser**, so the site never learns who is
reading. The address is checked like every other outbound request: public addresses only (judged when the connection is made, so a
name that is re-pointed at an internal address is still refused), at most three redirects with each one checked, only ports 80 and
443, never this app's own address, HTML only, the first 256 KB, four seconds.

- What a page returns is plain text, cut to length and stripped of control and direction-changing characters, and is only ever shown as text.
  **The link is the address written in the message**, never one the page claims for itself.
- The request names a *message*, not an address, so it is not a way to ask the server to fetch an arbitrary URL; only people who can read the
  message can ask. Pages are kept for a day (a failed one for an hour) and shared between everyone, so a busy channel does not mean a busy website.
- **Removing the cards:** the author of a message sees a small ✕ over the cards (on hover) and can remove them from that message
  for everyone; nothing is fetched for it afterwards. Only the author can, through `PUT /messages/{id}/link-previews`
  `{ hidden }` (which can also bring them back). Other people's open screens drop the cards the next time they load the message.
  A message that was edited keeps its choice.
- **The picture** (the page's `og:image`, or Twitter's) is fetched by the server with the same guards, never by the reader's browser:
  PNG, JPEG or WebP only, judged by the file's first bytes and not by what the site says (never SVG, which can carry script, and a file
  that says "PNG" and is not one is refused), at most 512 KB, and passed through the malware scan like an upload (an infected one, or
  one that cannot be scanned when the scanner is set to refuse, is simply not shown). It is kept with the page's text for a day and
  served from this app at `/api/v1/messages/{id}/link-previews/{0-2}/image` for people who can read the message: named by the
  message and the link's position, never by an address. It is served as an image only (`nosniff`, no script allowed), and not at
  all while the author has removed the cards. Any doubt means a card without a picture, not no card.
- `LINK_PREVIEWS=off` turns it all off.

### Legal holds

Administration → System → **Legal holds**. While a hold is active, what it covers cannot be destroyed. A hold covers the whole workspace, chosen channels, or chosen people's messages.

- **Retention** skips held messages, and keeps a thread's first message while any reply in it is held.
- **Editing** a held message keeps the earlier words; **deleting** it hides it from everyone but keeps the words and its files. Deleting a file on a held message is refused (409).
- Holds are placed and released by people with the settings permission, and both are in the audit trail. Releasing returns the content to retention at the next hourly run.
- Not covered: the virus-scan script removes infected files regardless, and a workspace delete (bootstrap only) is not blocked. There is no in-app way to delete an account.
- Up to 50 active holds per workspace. What a hold has kept is in `held_message_versions`; use the Compliance export to get it.

### Compliance export

Administration → System → **Compliance export** downloads every message as newline-delimited JSON (one message per line, oldest first). It covers every channel and direct message, and deleted messages (marked `deletedAt`; a legal hold keeps their words, and earlier versions of edited ones appear under `versions`). Each record has the channel, author name and email, thread root, attachments' names and sizes, and times.

`GET /api/v1/admin/compliance-export?from=2026-01-01&to=2026-02-01&channelId=…&userId=…` does the same from a script (`to` is exclusive; `userId` is the author). It is streamed a page at a time, needs the settings permission, is limited to 10 an hour, and every export is in the audit log as `compliance.exported`. File contents are not included, only their names.

### Data-loss prevention

Administration → System → **Data-loss prevention**. Rules look at message text as it is sent or edited, in every channel and direct message. A rule is a built-in detector (payment card numbers — checked with the Luhn digit, not just "16 digits" — US Social Security numbers, AWS access keys, private keys, API tokens) or a pattern you write, and its action is:

- **Block**: nothing is posted; the sender is told which rule matched (never the matched text) and can fix the message. A scheduled message that trips one fails when it comes due, with that reason.
- **Flag**: it is posted, and the audit log records `dlp.flagged` with the message id and rule name. The matched text is never logged.

Applies to messages, edits, incoming-webhook posts (refused with 422) and in-channel slash-command replies (shown only to the person who ran the command). Custom patterns are regular expressions, case-insensitive, up to 200 characters; nested repetition such as `(a+)+` and backreferences are refused because they can make matching very slow. Up to 50 rules; adding, changing and removing rules is audited.

Not covered: file contents and file names, and messages from before a rule was added.

### Passkey-only accounts

Administration → Users → the row's menu → **Passkey only**. The account's password is refused at sign-in (the reply is the same as for a wrong password) and "Forgot password?" sends it nothing, so a leaked password gets nobody in. The person signs in with their passkey.

- Needs a passkey already (409 otherwise), and is not offered for the Owner, who keeps a password as the way back in. Turning it on signs them out everywhere.
- Their last passkey cannot be removed while it is on. An administrator's "Reset two-factor" removes every factor, so it also switches this off.
- If someone loses every passkey: switch it off ("Allow password again"), then reset their password.
- Their password still confirms sensitive actions in Settings (adding a passkey); only sign-in refuses it. This also applies to directory (LDAP) sign-in for that person.
- `PUT /api/v1/admin/users/{id}/passkey-only` with `{"enabled": true}`; audited as `user.passkey_only_on` / `_off`. Needs the sign-in settings permission.

### File storage on S3

By default uploads (files, avatars, logos, custom emoji) are kept on this server's disk (`STORAGE_DIR`). Set these in `.env` to keep them in S3 instead:

```
S3_BUCKET=helix-data
S3_REGION=eu-west-2            # the bucket's region (default us-east-1)
S3_ACCESS_KEY_ID=…
S3_SECRET_ACCESS_KEY=…
# S3_ENDPOINT=https://blr1.digitaloceanspaces.com   # only for an S3-compatible server (DigitalOcean Spaces: region = its code, e.g. blr1; MinIO, R2)
```

The key needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` and `s3:ListBucket` on the bucket (the last one so a missing file reads as "not found", not "forbidden"). Restart the web server and gateway after changing it; with a bucket set but no keys the server refuses to start.

`npm run check-s3` writes, reads and deletes a small test object to prove the settings work. Requests are signed in `server/lib/s3.ts` (AWS Signature V4, no SDK). Files uploaded before you switched stay readable from the old disk; copy them across with `npm run migrate-storage` (a dry run), then `npm run migrate-storage -- --apply` (add `--delete-local` to remove each local file once S3 has it). Antivirus scanning, size limits and who may download a file are unchanged: the app still serves every download itself, so the bucket should stay private (no public access).

### Where a file's bytes are kept, and the folder structure

Whichever of the two storage backends above is in use, every uploaded file (not avatars, logos or
emoji, which keep their own simpler layout) is kept under the same folder shape — on S3's bucket or
under `STORAGE_DIR` on disk, it makes no difference:

```
files/<YYYYMMDD>/teams/<team id, or "none">/channels/<channel id>/users/<uploader id>/<file id>/<file name>
```

A file is scanned and stored the moment it is picked, before the message carrying it is sent — so
which channel (and so which team) it belongs to is not known yet. It is written first under a
placeholder path (`teams/none/channels/pending/users/<uploader>/<file id>/<file name>`), then moved to
its real path above the moment it is actually attached to a message (`server/repo/messages.ts`); a
direct message is a channel here too, so it is grouped the same way, always under `teams/none` since a
direct message belongs to no team. The day folder is the day it was first uploaded, not the day it was
sent, so a file picked late at night and sent after midnight still lands under the earlier date.

**Mounting a second server's storage instead of this one's disk:** when `S3_BUCKET` is not set, every
file simply goes under `STORAGE_DIR` (`./.storage` by default) using the structure above. That path
does not have to be a local disk — mount another machine's storage onto this one (NFS, SSHFS, a SAN
volume, anything the kernel can mount as a folder) and point `STORAGE_DIR` at the mount point:

```
STORAGE_DIR=/mnt/second-server/helix-files
```

then restart `helix-web` and `helix-web2`. Nothing else changes: scanning, the pending-path move, size
limits and the folder structure are all the same, since none of them know or care whether `STORAGE_DIR`
is local or a mount. (The move from the pending path to the final one is a plain file rename, which
works here because both paths are always under the same `STORAGE_DIR` mount — it never has to cross
filesystems.) This is a different thing from the S3 section above, which talks to a storage *service*
over HTTPS rather than a mounted folder; a self-hosted S3-compatible server (MinIO and similar) on a
second machine is also an option, and needs no mount at all — just set `S3_ENDPOINT` to it.

### Inviting people

**Invite people** (app menu) makes a link that expires after 1, 7 or 30 days and
can be used by 1 person, 10, or without limit. Type email addresses into the box
and the link is emailed to each (up to 20 at a time); leave it empty to share the
link yourself. People who already have an account here are listed instead of
emailed, and addresses the mail server rejects are listed so you can send those
by hand. The full link is shown once. Creating invites is limited to 10 an hour
per person. If mail is not set up, asking to email people is refused before any
link is made.

### Teams

A team is a group of people with channels of their own, inside the one fixed
workspace. **Administration → Teams** (owners and administrators) creates teams,
adds members and files channels under them. Access still comes from channel
membership: adding someone to a team puts them in the team's channels, and
removing them takes them out. The sidebar has a team column to filter channels by
team, showing unread counts for the teams you are not looking at.

### The app menu

Click the workspace name at the top left of the chat. The menu lists Channels,
Administration and Integrations (only for people allowed to use them), Invite
people, About and Sign out, with your current place ticked. It appears only in
the chat workspace; Settings and Administration have their own navigation.

### Bar colours

**Settings → Appearance → Bar colours** lets each person choose the colour of the
sidebar and of the top bar separately: the browser's colour picker (any colour), a
box for a hex code, and a row of ready-made colours. The change shows at once on
the page, is saved on the account (so it follows you to other devices), and applies
in light and dark themes alike; "Reset" returns a bar to the theme's own colour.

Everything else is worked out from the one colour (`src/lib/appearance-colors.ts`):
which way the text goes, secondary text, hover and selected states, borders and the
search field, held to WCAG contrast (tested across 680 colours, every hue and
lightness, the worst cases still about 4.5:1 for text). Values are stored as
`#rrggbb` only — the server refuses anything else, since they end up in a style
property — and cached in `localStorage` so a small script in the page head can
restore them before the first paint, with no flash of the default.

### Status and availability

Availability (Online, Away, Do not disturb) and a custom status ("Lunch", with an
emoji and an optional expiry) are separate. Both are set from the profile menu,
saved on the account and shown to colleagues.

### Everything else

Messages, threads, search, notifications, settings and administration are all
built out — message grouping and day dividers, thread panels and a Threads
inbox, full-text search scoped to the caller's channels, mentions, saved items
and drafts, per-user preferences, and a twelve-page admin surface with charts that
follow a validated categorical palette.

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

1. Store files in S3 (README → File storage on S3) and set `MULTI_SERVER=true` on every server. With it set, a server **refuses to start** if `S3_BUCKET` and its keys are not set, because a file saved on one server's disk would be missing on the others.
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
