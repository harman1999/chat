# Complete setup guide (from a blank server)

_Moved out of README.md to keep it shorter. Linked from the README's [Complete setup guide](../README.md#complete-setup-guide-from-a-blank-server) pointer._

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

