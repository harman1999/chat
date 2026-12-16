#!/usr/bin/env bash
#
# Sets up a brand-new production installation, start to finish.
#
#   ./scripts/setup-production.sh                     asks a few questions, then does everything
#   ./scripts/setup-production.sh --help              all the options
#
# What it does, in order:
#   1. checks this machine (Docker, Compose, openssl, free ports, that the domain points here)
#   2. writes .env.production with freshly generated secrets (mode 600; never overwrites one)
#   3. builds the images and starts the stack (HTTPS, web, gateway, database, Redis, backups)
#   4. waits until it is healthy and the HTTPS certificate works
#   5. creates the workspace and its owner account
#   6. tells you what to keep safe and what to do next
#
# Safe to run again: it reuses the existing .env.production and secrets, brings the stack
# up to date, and skips the owner if a workspace already exists. It never deletes data.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

COMPOSE_FILE="docker-compose.prod.yml"
ENV_FILE=".env.production"

DOMAIN=""
WORKSPACE=""
OWNER_EMAIL=""
OWNER_NAME=""
OWNER_PASSWORD=""
MAIL_DISABLED="" SMTP_HOST="" SMTP_PORT="587" SMTP_SECURE="false" SMTP_USER="" SMTP_PASSWORD="" MAIL_FROM=""
HTTP_PORT="80"
HTTPS_PORT="443"
ASSUME_YES=""
SKIP_DNS=""
ASK_SMTP="yes"
PROJECT=""
SCAN=""
BREACH=""

usage() {
  cat <<'EOF'
Usage: scripts/setup-production.sh [options]

Anything not given as an option is asked for (unless --yes, which then needs the required ones).

  --domain chat.example.com     the address people will open (required)
                                  "localhost" sets up a local trial with a self-signed certificate
  --workspace "Acme"            the workspace name (required)
  --owner-email you@acme.com    the first account, the Owner (required)
  --owner-name "Ada Lovelace"   their full name (required)
  --owner-password "…"          at least 12 characters; if omitted, a strong one is generated and shown once

  --smtp-host smtp.example.com  outgoing mail, for password reset, invitations and security emails
  --smtp-port 587  --smtp-secure true|false  --smtp-user …  --smtp-password …  --mail-from "Helix <no-reply@acme.com>"
  --no-smtp                     do not ask about mail (set it up later in .env.production)
  --no-mail                     run WITHOUT email on purpose (no SMTP credentials): setup stops mentioning it and
                                the checklist accepts it. Administrators reset passwords; invitations are links.

  --http-port 80  --https-port 443   host ports for the entrance (change only if these are taken)
  --project name                docker compose project name (default: helix-prod)
  --scan                        also run the ClamAV malware scanner for uploads (needs ~1.5 GB memory; the
                                  first start downloads virus signatures, uploads are refused until it is ready)
  --breach-check                check new passwords against the public breach lists (Have I Been Pwned: only the
                                  first 5 characters of the password's SHA-1 leave this server)
  --skip-dns-check              do not check that the domain points at this machine
  --yes                         ask nothing; fail if a required value is missing
  -h, --help                    this text
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --workspace) WORKSPACE="${2:-}"; shift 2 ;;
    --owner-email) OWNER_EMAIL="${2:-}"; shift 2 ;;
    --owner-name) OWNER_NAME="${2:-}"; shift 2 ;;
    --owner-password) OWNER_PASSWORD="${2:-}"; shift 2 ;;
    --smtp-host) SMTP_HOST="${2:-}"; ASK_SMTP=""; shift 2 ;;
    --smtp-port) SMTP_PORT="${2:-}"; shift 2 ;;
    --smtp-secure) SMTP_SECURE="${2:-}"; shift 2 ;;
    --smtp-user) SMTP_USER="${2:-}"; shift 2 ;;
    --smtp-password) SMTP_PASSWORD="${2:-}"; shift 2 ;;
    --mail-from) MAIL_FROM="${2:-}"; shift 2 ;;
    --no-smtp) ASK_SMTP=""; shift ;;
    --no-mail) ASK_SMTP=""; MAIL_DISABLED="true"; shift ;;
    --http-port) HTTP_PORT="${2:-}"; shift 2 ;;
    --https-port) HTTPS_PORT="${2:-}"; shift 2 ;;
    --project) PROJECT="${2:-}"; shift 2 ;;
    --scan) SCAN=1; shift ;;
    --breach-check) BREACH=1; shift ;;
    --skip-dns-check) SKIP_DNS=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1"; echo; usage; exit 1 ;;
  esac
done

if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; N=$'\033[0m'; else B=""; G=""; Y=""; R=""; N=""; fi
step() { printf '\n%s▸ %s%s\n' "$B" "$1" "$N"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$1"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$1"; }
die()  { printf '\n%s✗ %s%s\n' "$R" "$1" "$N" >&2; exit 1; }

# ask VAR "Question" [default] [secret]
ask() {
  local var="$1" question="$2" default="${3:-}" secret="${4:-}" reply=""
  [ -n "${!var}" ] && return 0
  if [ -n "$ASSUME_YES" ] || [ ! -t 0 ]; then
    [ -n "$default" ] && { printf -v "$var" '%s' "$default"; return 0; }
    die "Missing a value for: $question (pass it as an option, see --help)"
  fi
  if [ -n "$secret" ]; then read -r -s -p "  $question${default:+ [$default]}: " reply; echo
  else read -r -p "  $question${default:+ [$default]}: " reply; fi
  printf -v "$var" '%s' "${reply:-$default}"
  [ -n "${!var}" ] || die "$question is required."
}

random() { openssl rand -base64 "$1" | tr -d '\n'; }
# URL- and shell-safe secret for the database password (it ends up inside a connection string).
safe_random() { openssl rand -hex "$1"; }

dc() {
  local args=(-f "$COMPOSE_FILE" --env-file "$ENV_FILE")
  [ -n "$PROJECT" ] && args=(-p "$PROJECT" "${args[@]}")
  docker compose "${args[@]}" "$@"
}

env_value() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true; }

# ------------------------------------------------------------------ 1. this machine
step "Checking this machine"
command -v docker >/dev/null || die "Docker is not installed. Install Docker Engine first: https://docs.docker.com/engine/install/"
docker info >/dev/null 2>&1 || die "Docker is installed but not running, or this user cannot use it (try: sudo usermod -aG docker \$USER, then log in again)."
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing (the 'docker compose' command). Update Docker."
command -v openssl >/dev/null || die "openssl is needed to generate secrets."
command -v curl >/dev/null || die "curl is needed for the health check."
[ -f "$COMPOSE_FILE" ] && [ -f Caddyfile ] && [ -f Dockerfile ] || die "Run this from the application's folder (docker-compose.prod.yml, Caddyfile and Dockerfile must be here)."
ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo ok), Compose $(docker compose version --short 2>/dev/null)"

free_mem_mb=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 4096)
[ "$free_mem_mb" -ge 1500 ] || warn "Only ${free_mem_mb} MB of memory is free. The build needs about 2 GB; add swap or use a bigger machine if it fails."
free_disk_gb=$(df -Pk . | awk 'NR==2 {print int($4/1024/1024)}')
[ "$free_disk_gb" -ge 8 ] || warn "Only ${free_disk_gb} GB of disk is free; images, the database and backups need room (10 GB at least)."

# ------------------------------------------------------------------ settings
FRESH_ENV=""
if [ -f "$ENV_FILE" ]; then
  step "Found an existing $ENV_FILE — reusing it (its secrets are kept)"
  DOMAIN="$(env_value SITE_ADDRESS)"
  [ -n "$DOMAIN" ] || die "$ENV_FILE has no SITE_ADDRESS. Fix it, or move it aside to start over."
  HTTP_PORT="$(env_value HTTP_PORT)"; HTTP_PORT="${HTTP_PORT:-80}"
  HTTPS_PORT="$(env_value HTTPS_PORT)"; HTTPS_PORT="${HTTPS_PORT:-443}"
else
  FRESH_ENV=1
  step "A few questions"
  ask DOMAIN "Domain people will open (e.g. chat.example.com, or localhost for a trial)"
  DOMAIN="$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##')"
  [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] || die "'$DOMAIN' is not a valid domain name (no http://, no port, no path)."
  [[ "$DOMAIN" =~ ^[0-9.]+$ ]] && die "Use a domain name, not an IP address: HTTPS certificates are issued for names."
  ask WORKSPACE "Workspace name (e.g. your company)"
  ask OWNER_NAME "Owner's full name"
  ask OWNER_EMAIL "Owner's email address"
  [[ "$OWNER_EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || die "'$OWNER_EMAIL' does not look like an email address."
  if [ -n "$OWNER_PASSWORD" ] && [ "${#OWNER_PASSWORD}" -lt 12 ]; then die "The owner password must be at least 12 characters."; fi
  if [ -n "$ASK_SMTP" ] && [ -z "$ASSUME_YES" ] && [ -t 0 ]; then
    echo "  Mail is needed for password reset, invitations and security alerts. You can skip it and add it later."
    read -r -p "  SMTP host (blank to skip): " SMTP_HOST
    if [ -n "$SMTP_HOST" ]; then
      read -r -p "  SMTP port [587]: " p; SMTP_PORT="${p:-587}"
      read -r -p "  Use TLS from the start (port 465)? [false]: " s; SMTP_SECURE="${s:-false}"
      read -r -p "  SMTP user: " SMTP_USER
      read -r -s -p "  SMTP password: " SMTP_PASSWORD; echo
      read -r -p "  Send mail from [Helix <no-reply@$DOMAIN>]: " m; MAIL_FROM="${m:-Helix <no-reply@$DOMAIN>}"
    fi
  fi
  MAIL_FROM="${MAIL_FROM:-Helix <no-reply@$DOMAIN>}"
fi

# New secrets over an old database would lock the application out of its own data: the
# database keeps the password it was first created with. Refuse, and say how to go on.
if [ -n "$FRESH_ENV" ]; then
  volume="${PROJECT:-helix-prod}_pgdata"
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    die "A database from an earlier installation exists (volume '$volume') but $ENV_FILE is missing. Restore the original $ENV_FILE (it holds the database password and ENCRYPTION_SECRET); new ones would not open that data.
  To really start over and DELETE that data: docker compose -f $COMPOSE_FILE ${PROJECT:+-p $PROJECT }down -v   (this cannot be undone)"
  fi
fi

SCHEME_URL="https://$DOMAIN"; WS_URL="wss://$DOMAIN/ws"
if [ "$HTTPS_PORT" != "443" ]; then SCHEME_URL="https://$DOMAIN:$HTTPS_PORT"; WS_URL="wss://$DOMAIN:$HTTPS_PORT/ws"; fi
IS_LOCAL=""; [ "$DOMAIN" = "localhost" ] && IS_LOCAL=1

# ------------------------------------------------------------------ ports and DNS
step "Checking ports and the domain"
port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && { exec 3>&- 3<&-; return 0; } || return 1; }
if ! dc ps --status running --services 2>/dev/null | grep -qx caddy; then
  for port in "$HTTP_PORT" "$HTTPS_PORT"; do
    if port_in_use "$port"; then die "Port $port on this machine is already in use (another web server?). Stop it, or choose other ports with --http-port / --https-port."; fi
  done
  ok "Ports $HTTP_PORT and $HTTPS_PORT are free"
else
  ok "The stack's entrance is already running (update run)"
fi

if [ -z "$IS_LOCAL" ] && [ -z "$SKIP_DNS" ]; then
  resolved="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
  if [ -z "$resolved" ]; then
    die "$DOMAIN does not resolve to any address yet. Create the DNS record (A record pointing at this machine) and wait for it, or pass --skip-dns-check."
  fi
  mine="$(curl -fsS --max-time 6 https://api.ipify.org 2>/dev/null || true)"
  if [ -n "$mine" ] && [ "$mine" != "$resolved" ]; then
    warn "$DOMAIN points at $resolved but this machine's public address looks like $mine."
    warn "Caddy cannot get a certificate unless the domain points here (and ports 80/443 are open). Continuing anyway."
  else
    ok "$DOMAIN → $resolved"
  fi
elif [ -n "$IS_LOCAL" ]; then
  warn "Local trial: the certificate is self-signed, so browsers will warn. Use a real domain for production."
fi

# ------------------------------------------------------------------ 2. the settings file
if [ -n "$FRESH_ENV" ]; then
  step "Writing $ENV_FILE with new secrets"
  mkdir -p backups
  umask 077
  cat > "$ENV_FILE" <<EOF
# Written by scripts/setup-production.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). Never commit this file.
SITE_ADDRESS=$DOMAIN
PUBLIC_URL=$SCHEME_URL
PUBLIC_WS_URL=$WS_URL
HTTP_PORT=$HTTP_PORT
HTTPS_PORT=$HTTPS_PORT

POSTGRES_PASSWORD=$(safe_random 24)
# KEEP A COPY OF THIS SOMEWHERE ELSE (a password manager). Backups cannot be decrypted
# without it, and changing it breaks every stored secret (two-factor, SSO, integrations).
ENCRYPTION_SECRET=$(random 48)

SMTP_HOST=$SMTP_HOST
SMTP_PORT=$SMTP_PORT
SMTP_SECURE=$SMTP_SECURE
SMTP_USER=${SMTP_USER//\$/\$\$}
SMTP_PASSWORD=${SMTP_PASSWORD//\$/\$\$}
MAIL_FROM=${MAIL_FROM//\$/\$\$}
# true = no email on purpose (the checklist then does not warn). Ignored by the app: it sends mail whenever SMTP_HOST is set.
MAIL_DISABLED=$MAIL_DISABLED

BACKUP_PATH=./backups
BACKUP_RETENTION_DAYS=14
BACKUP_OWNER=$(id -u):$(id -g)
BACKUP_SCHEDULE=30 2 * * *
BACKUP_DRILL_SCHEDULE=0 4 * * 0
TRUSTED_PROXY_HOPS=1
$( [ -n "$SCAN" ] && printf '\n# Malware scanning of uploads (the scanner service runs because of COMPOSE_PROFILES)\nCOMPOSE_PROFILES=scan\nCLAMAV_HOST=clamav\nUPLOAD_SCAN_ON_ERROR=closed\n' )
$( [ -n "$BREACH" ] && printf '\n# New passwords are checked against the public breach lists (k-anonymity: 5 characters of a SHA-1)\nPASSWORD_BREACH_CHECK=hibp\n' )
EOF
  chmod 600 "$ENV_FILE"
  ok "$ENV_FILE written (readable by you only)"
  if ! grep -qx "$ENV_FILE" .gitignore 2>/dev/null && ! git check-ignore -q "$ENV_FILE" 2>/dev/null; then
    warn "$ENV_FILE is not in .gitignore — add it so the secrets are never committed."
  fi
fi

# ------------------------------------------------------------------ 3. build and start
step "Building and starting (the first build takes several minutes)"
dc config -q || die "The compose file or $ENV_FILE has a problem (see above)."
# The configuration checklist: stops here, before a long build, if something would break or be unsafe.
# A trial on this machine (--domain localhost) is allowed; the domain and certificate checks are warnings then.
PREFLIGHT_ARGS=(--env "$ENV_FILE")
[ "$DOMAIN" = "localhost" ] && PREFLIGHT_ARGS+=(--local)
if ! scripts/preflight.sh "${PREFLIGHT_ARGS[@]}"; then
  die "Fix the problems above in $ENV_FILE and run this again (it keeps your secrets)."
fi
dc up -d --build
ok "Containers started"

# ------------------------------------------------------------------ 4. wait until healthy
step "Waiting for the application to be ready"
healthy=""
for _ in $(seq 1 90); do
  if dc exec -T web node -e "fetch('http://127.0.0.1:3000/api/v1/health?ready=1').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then healthy=1; break; fi
  # A failed migration stops everything; say so rather than waiting it out.
  if [ "$(dc ps -a --format '{{.Service}} {{.ExitCode}} {{.State}}' 2>/dev/null | awk '$1=="migrate" && $3=="exited" && $2!=0 {print "failed"}')" = "failed" ]; then
    dc logs --tail 30 migrate || true
    die "Database migrations failed (log above). Nothing was lost; fix the cause and run this script again."
  fi
  sleep 4
done
if [ -z "$healthy" ]; then dc ps || true; dc logs --tail 40 web || true; die "The application did not become ready in six minutes (log above)."; fi
ok "Database, Redis and the application are ready"

tls_ok=""
for _ in $(seq 1 30); do
  code="$(curl -ks -o /dev/null -w '%{http_code}' --max-time 8 --resolve "$DOMAIN:$HTTPS_PORT:127.0.0.1" "https://$DOMAIN:$HTTPS_PORT/api/v1/health" 2>/dev/null || true)"
  if [ "$code" = "200" ]; then tls_ok=1; break; fi
  sleep 4
done
[ -n "$tls_ok" ] && ok "HTTPS entrance answers" || warn "The HTTPS entrance did not answer yet. For a real domain, Caddy may still be getting the certificate (check: docker compose -f $COMPOSE_FILE --env-file $ENV_FILE logs caddy)."

if [ -z "$IS_LOCAL" ]; then
  if curl -fsS -o /dev/null --max-time 10 "https://$DOMAIN:$HTTPS_PORT/api/v1/health" 2>/dev/null; then ok "The certificate is valid and trusted"
  else warn "Not reachable with a trusted certificate from here yet (DNS, firewall, or Caddy still working). Re-check in a minute."; fi
fi

# ------------------------------------------------------------------ 5. the owner
OWNER_CREATED=""
GENERATED_PASSWORD=""
step "Creating the workspace and its owner"
has_workspace="$(dc exec -T postgres psql -U helix -d helix -Atc 'SELECT count(*) FROM workspaces' 2>/dev/null | tr -d '[:space:]' || echo "")"
if [ "$has_workspace" = "0" ]; then
  [ -n "$WORKSPACE" ] && [ -n "$OWNER_EMAIL" ] && [ -n "$OWNER_NAME" ] || { ask WORKSPACE "Workspace name"; ask OWNER_NAME "Owner's full name"; ask OWNER_EMAIL "Owner's email address"; }
  if [ -z "$OWNER_PASSWORD" ]; then OWNER_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=\n')Aa1"; GENERATED_PASSWORD=1; fi
  if ! bootstrap_out="$(HELIX_PASSWORD="$OWNER_PASSWORD" dc exec -T -e HELIX_PASSWORD web node dist/scripts/bootstrap.mjs --workspace "$WORKSPACE" --email "$OWNER_EMAIL" --name "$OWNER_NAME" 2>&1)"; then
    printf '%s\n' "$bootstrap_out" | grep -v "$OWNER_PASSWORD" | sed 's/^/    /' >&2
    die "Could not create the owner (reason above). The stack is running; fix the value and run this script again."
  fi
  OWNER_CREATED=1
  ok "Workspace \"$WORKSPACE\" and owner $OWNER_EMAIL created"
elif [ "$has_workspace" = "" ]; then
  warn "Could not check whether a workspace exists; skipping the owner step. (Create one with the bootstrap command in the README.)"
else
  ok "A workspace already exists — left as it is"
fi

# ------------------------------------------------------------------ 6. done
step "Done"
HINT="docker compose${PROJECT:+ -p $PROJECT} -f $COMPOSE_FILE --env-file $ENV_FILE"
cat <<EOF

  Open:      ${B}$SCHEME_URL${N}
EOF
if [ -n "$OWNER_CREATED" ]; then
  cat <<EOF
  Sign in:   ${B}$OWNER_EMAIL${N}
  Password:  ${B}$OWNER_PASSWORD${N}$( [ -n "$GENERATED_PASSWORD" ] && echo "   (generated — shown only now; change it in Settings → Profile)" )

  Straight after signing in: turn on two-factor for the owner (Settings → Profile).
EOF
fi
cat <<EOF

  ${B}Keep safe${N} (copy them somewhere off this machine, e.g. a password manager):
    • ENCRYPTION_SECRET from $ENV_FILE — backups cannot be decrypted without it
    • the whole $ENV_FILE
  ${B}Backups${N}: nightly into ./backups (restore test every Sunday). Copy that folder off this machine regularly.

  Useful commands (from this folder):
    $HINT ps              what is running
    $HINT logs -f web     follow the log
    ./scripts/setup-production.sh${PROJECT:+ --project $PROJECT}    update after a git pull (re-run safe)
EOF
[ -z "$SMTP_HOST" ] && [ -z "$(env_value SMTP_HOST)" ] && [ "$MAIL_DISABLED" != true ] && [ "$(env_value MAIL_DISABLED)" != true ] && printf '\n  %s!%s Mail is not set up: password reset, invitations and security emails are off. Fill in SMTP_* in %s and re-run this script.\n' "$Y" "$N" "$ENV_FILE"
[ -n "$IS_LOCAL" ] && printf '\n  %s!%s This was a local trial (self-signed certificate). For production use your real domain.\n' "$Y" "$N"
echo
