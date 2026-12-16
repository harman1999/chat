#!/usr/bin/env bash
#
# Production configuration checklist: reads .env.production and tells you what is wrong
# BEFORE you deploy (and, with --live, whether the running site is set up right).
#
#   scripts/preflight.sh                       check .env.production
#   scripts/preflight.sh --env path/to/file    check another file
#   scripts/preflight.sh --online              also: does the domain resolve, does the mail server answer
#   scripts/preflight.sh --live                also: probe the running site over HTTPS (certificate,
#                                              redirect, HSTS, readiness, the live connection)
#   scripts/preflight.sh --strict              treat warnings as failures (for CI / automation)
#   scripts/preflight.sh --local               a trial on this machine (SITE_ADDRESS=localhost): the domain and
#                                              certificate checks become warnings. Never for a real deployment.
#
# Exit status: 0 = nothing blocking, 1 = at least one FAIL. A FAIL is something that would
# break the deployment or leave it unsafe; a WARN is something you should have decided on.
# The app itself also refuses to start on the worst of these (server/lib/production-check.ts);
# this reports them all at once, in plain words, before anything is built.
#
# It only reads the file and, with the flags above, talks to YOUR domain and YOUR mail
# server. It sends nothing anywhere else and prints no secret.

set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

ENV_FILE=".env.production"; ONLINE=""; LIVE=""; STRICT=""; LOCAL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV_FILE=${2:?--env needs a file}; shift ;;
    --online) ONLINE=1 ;;
    --live) LIVE=1; ONLINE=1 ;;
    --strict) STRICT=1 ;;
    --local) LOCAL=1 ;;
    -h|--help) sed -n 2,21p "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

if [ -t 1 ]; then G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; B=$'\033[1m'; N=$'\033[0m'; else G=""; Y=""; R=""; B=""; N=""; fi
FAILS=0; WARNS=0
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$1"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$1"; WARNS=$((WARNS + 1)); }
fail() { printf '  %s✗%s %s\n' "$R" "$N" "$1"; FAILS=$((FAILS + 1)); }
head_() { printf '\n%s%s%s\n' "$B" "$1" "$N"; }

[ -f "$ENV_FILE" ] || { fail "$ENV_FILE does not exist (cp .env.production.example $ENV_FILE, then fill it in)"; exit 1; }

# The last assignment wins, as in Docker Compose. Surrounding quotes are dropped.
get() {
  local v; v=$(grep -E "^[[:space:]]*$1=" "$ENV_FILE" | tail -1 | cut -d= -f2-)
  v=${v%$'\r'}
  case "$v" in \"*\") v=${v#\"}; v=${v%\"} ;; \'*\') v=${v#\'}; v=${v%\'} ;; esac
  printf '%s' "$v"
}
host_of() { printf '%s' "$1" | sed -E 's#^[a-z]+://##; s#[/?].*$##; s#:[0-9]+$##'; }
is_int() { case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }
weak() { printf '%s' "$1" | grep -Eqi '^(helix|change-?me|secret|password|test|ci-|example|xxx|todo|<)|changeme|your[-_ ]?(password|secret)'; }

# ---------------------------------------------------------------------------------------
head_ "The file"
PERM=$(stat -c %a "$ENV_FILE" 2>/dev/null || stat -f %Lp "$ENV_FILE" 2>/dev/null || echo "")
case "$PERM" in
  600|400|"") ok "$ENV_FILE is private to its owner" ;;
  *) warn "$ENV_FILE is readable by other users on this machine (mode $PERM): chmod 600 $ENV_FILE" ;;
esac
if git check-ignore -q "$ENV_FILE" 2>/dev/null || [ ! -d .git ]; then ok "it is kept out of git"
else warn "$ENV_FILE is not ignored by git — a commit would publish the secrets"; fi

# ---------------------------------------------------------------------------------------
head_ "Address and HTTPS"
SITE=$(get SITE_ADDRESS); URL=$(get PUBLIC_URL); WS=$(get PUBLIC_WS_URL)
SITE_HOST=${SITE%%:*}
if [ -z "$SITE" ]; then fail "SITE_ADDRESS is not set (your domain, e.g. chat.example.com)"
elif printf '%s' "$SITE" | grep -q '://\|/'; then fail "SITE_ADDRESS must be a bare domain (chat.example.com), not a URL"
elif [ "$SITE_HOST" = localhost ] || printf '%s' "$SITE_HOST" | grep -Eq '^[0-9.]+$|(^|\.)example\.(com|org|net)$|\.local$|\.test$'; then
  if [ -n "$LOCAL" ]; then warn "SITE_ADDRESS is '$SITE': fine for a trial on this machine (a locally trusted certificate), not for a real deployment."
  else fail "SITE_ADDRESS is '$SITE', which cannot get a real certificate. Use the domain people will type."; fi
else ok "domain: $SITE"; fi
if [ -z "$URL" ]; then fail "PUBLIC_URL is not set"
elif ! printf '%s' "$URL" | grep -Eq '^https://'; then fail "PUBLIC_URL must start with https:// (it is used in emailed links and single sign-on); it is '$URL'"
elif [ -n "$SITE" ] && [ "$(host_of "$URL")" != "$SITE_HOST" ]; then fail "PUBLIC_URL ($URL) is a different host from SITE_ADDRESS ($SITE): emailed links and single sign-on would go to the wrong place"
else ok "PUBLIC_URL: $URL"; fi
if [ -z "$WS" ]; then fail "PUBLIC_WS_URL is not set (wss://$SITE_HOST/ws)"
elif ! printf '%s' "$WS" | grep -Eq '^wss://'; then fail "PUBLIC_WS_URL must start with wss:// (an https page cannot open ws://); it is '$WS'"
elif [ -n "$SITE" ] && [ "$(host_of "$WS")" != "$SITE_HOST" ]; then fail "PUBLIC_WS_URL ($WS) is a different host from SITE_ADDRESS"
elif ! printf '%s' "$WS" | grep -Eq '/ws/?$'; then warn "PUBLIC_WS_URL does not end in /ws; the proxy routes only /ws to the live connection"
else ok "PUBLIC_WS_URL: $WS"; fi

# ---------------------------------------------------------------------------------------
head_ "Secrets"
PG=$(get POSTGRES_PASSWORD); ES=$(get ENCRYPTION_SECRET)
if [ -z "$PG" ]; then fail "POSTGRES_PASSWORD is not set"
elif weak "$PG" || [ "${#PG}" -lt 16 ]; then fail "POSTGRES_PASSWORD is a placeholder or shorter than 16 characters (openssl rand -hex 24)"
elif printf '%s' "$PG" | grep -q '[@/:?#% ]'; then fail "POSTGRES_PASSWORD contains one of @ / : ? # % or a space, which breaks the database address built from it. Use letters and digits only: openssl rand -hex 24"
else ok "database password is set and not a default"; fi
if [ -z "$ES" ]; then fail "ENCRYPTION_SECRET is not set (openssl rand -base64 32). Keep a copy outside this machine: backups cannot be read without it."
elif weak "$ES" || [ "${#ES}" -lt 32 ]; then fail "ENCRYPTION_SECRET is a placeholder or shorter than 32 characters (openssl rand -base64 32)"
elif [ "$ES" = "$PG" ]; then fail "ENCRYPTION_SECRET is the same as POSTGRES_PASSWORD: use separate secrets"
else ok "ENCRYPTION_SECRET is set and long enough (be sure a copy is stored somewhere else)"; fi
PREV=$(get ENCRYPTION_SECRET_PREVIOUS)
if [ -n "$PREV" ]; then
  if [ "$PREV" = "$ES" ]; then fail "ENCRYPTION_SECRET_PREVIOUS contains the current secret; list only the OLD ones"
  else warn "ENCRYPTION_SECRET_PREVIOUS is set: a key rotation is in progress. Once 'rotate-secrets --apply' has finished, remove it."; fi
fi

# ---------------------------------------------------------------------------------------
head_ "Proxy and client addresses"
HOPS=$(get TRUSTED_PROXY_HOPS)
if [ -z "$HOPS" ]; then ok "TRUSTED_PROXY_HOPS defaults to 1, which is right for the bundled Caddy"
elif ! is_int "$HOPS"; then fail "TRUSTED_PROXY_HOPS must be a whole number, not '$HOPS'"
elif [ "$HOPS" = 0 ]; then fail "TRUSTED_PROXY_HOPS=0 makes every person appear to come from the proxy's address: lockouts and rate limits would hit everyone together, and security emails would show the wrong address. It is 1 behind the bundled Caddy."
elif [ "$HOPS" = 1 ]; then ok "TRUSTED_PROXY_HOPS=1 (the bundled Caddy)"
else warn "TRUSTED_PROXY_HOPS=$HOPS: correct only if exactly $HOPS proxies sit in front and each one adds the address it saw. Too high lets a visitor choose the address the app records."; fi
RL=$(get AUTH_RATE_LIMIT)
if [ -n "$RL" ] && { ! is_int "$RL" || [ "$RL" -lt 1 ]; }; then fail "AUTH_RATE_LIMIT must be a positive whole number"; fi

# ---------------------------------------------------------------------------------------
MT=$(get METRICS_TOKEN)
if [ -n "$MT" ] && [ "${#MT}" -lt 32 ]; then fail "METRICS_TOKEN is only ${#MT} characters; use 32 or more random ones (it is a password for the metrics endpoint), or leave it empty"; fi

head_ "Mail"
SMTP=$(get SMTP_HOST); PORT=$(get SMTP_PORT); SEC=$(get SMTP_SECURE); FROM=$(get MAIL_FROM)
MAIL_OFF=$(get MAIL_DISABLED)
if [ -z "$SMTP" ] && [ "$MAIL_OFF" = true ]; then
  ok "mail is off on purpose (MAIL_DISABLED=true): nobody is emailed; an administrator resets passwords (Administration → People) and invitations are links to share"
elif [ -n "$SMTP" ] && [ "$MAIL_OFF" = true ]; then
  warn "MAIL_DISABLED=true but SMTP_HOST is set: remove one of them (mail is sent as long as SMTP_HOST is set)"
elif [ -z "$SMTP" ]; then warn "SMTP_HOST is not set (to run without mail on purpose, set MAIL_DISABLED=true): password reset, invitations and security emails (new device, lockout) are OFF. People who forget a password cannot recover it."
else
  ok "mail server: $SMTP:${PORT:-587}"
  is_int "${PORT:-587}" || fail "SMTP_PORT must be a number"
  if [ "${PORT:-587}" = 465 ] && [ "$SEC" != true ]; then warn "port 465 expects SMTP_SECURE=true"; fi
  if [ "${PORT:-587}" = 587 ] && [ "$SEC" = true ]; then warn "port 587 normally uses STARTTLS (SMTP_SECURE=false); SMTP_SECURE=true is for 465"; fi
  if [ -n "$(get SMTP_USER)" ] && [ -z "$(get SMTP_PASSWORD)" ]; then warn "SMTP_USER is set without SMTP_PASSWORD"; fi
  if [ -z "$(get SMTP_USER)" ] && ! printf '%s' "$SMTP" | grep -Eq '^(localhost|127\.|10\.|192\.168\.)'; then warn "no SMTP_USER for a remote mail server: most providers refuse unauthenticated mail"; fi
  if [ -z "$FROM" ] || printf '%s' "$FROM" | grep -qi 'example\.'; then warn "MAIL_FROM is empty or still the example address; mail from a domain you do not control is usually marked as spam"; fi
fi

# ---------------------------------------------------------------------------------------
head_ "Backups and alerts"
REMOTE=$(get OFFSITE_REMOTE)
if [ -z "$REMOTE" ]; then warn "OFFSITE_REMOTE is not set: backups stay on this machine and do not survive losing it (README → Off-site copies)"
else
  case "$(get OFFSITE_AGE_RECIPIENT)" in age1*) ok "off-site copies go to $REMOTE, encrypted" ;; *) fail "OFFSITE_REMOTE is set but OFFSITE_AGE_RECIPIENT is not an age public key (age1…): backups are never sent unencrypted" ;; esac
  [ -f offsite.env ] || warn "OFFSITE_REMOTE is set but there is no offsite.env with the remote's credentials (RCLONE_CONFIG_OFFSITE_*)"
fi
[ -n "$(get ALERT_WEBHOOK)" ] && ok "failure alerts go to a webhook" || warn "ALERT_WEBHOOK is not set: a failed backup or restore test is only written to the container log, where nobody looks"
[ -n "$(get BACKUP_OWNER)" ] && ok "backup files are handed to $(get BACKUP_OWNER)" || warn "BACKUP_OWNER is not set: backup files are root-only, so your own user cannot copy them (echo \$(id -u):\$(id -g))"
BP=$(get BACKUP_PATH)
case "$BP" in ""|./*|backups*) warn "BACKUP_PATH is inside the application folder (${BP:-./backups}); put it on a different disk or mount if you can" ;; *) ok "backups are written to $BP" ;; esac

# ---------------------------------------------------------------------------------------
head_ "Risky switches"
risky=""
[ "$(get OUTBOUND_ALLOW_PRIVATE)" = true ] && { warn "OUTBOUND_ALLOW_PRIVATE=true lets webhooks and single sign-on reach private network addresses"; risky=1; }
[ "$(get LDAP_ALLOW_INSECURE)" = true ] && { warn "LDAP_ALLOW_INSECURE=true lets directory passwords cross the network unencrypted"; risky=1; }
[ -n "$(get NEXT_PUBLIC_USE_MOCK)" ] && [ "$(get NEXT_PUBLIC_USE_MOCK)" != false ] && { fail "NEXT_PUBLIC_USE_MOCK must be false in production"; risky=1; }
[ "$(get UPLOAD_SCAN_ON_ERROR)" = open ] && { warn "UPLOAD_SCAN_ON_ERROR=open stores uploads unscanned when the scanner is down"; risky=1; }
case ",$(get COMPOSE_PROFILES)," in
  *,scan,*) [ "$(get CLAMAV_HOST)" = clamav ] || { warn "COMPOSE_PROFILES has scan but CLAMAV_HOST is not 'clamav': the scanner would run unused"; risky=1; } ;;
  *) [ -n "$(get CLAMAV_HOST)" ] && { warn "CLAMAV_HOST is set but COMPOSE_PROFILES does not include scan: nothing answers there, so uploads fail or go unscanned"; risky=1; } ;;
esac
[ -n "$risky" ] || ok "none of the risky switches are on"

# ---------------------------------------------------------------------------------------
if [ -n "$ONLINE" ]; then
  head_ "This machine and the network"
  if [ -n "$SITE_HOST" ] && command -v getent >/dev/null 2>&1; then
    IPS=$(getent hosts "$SITE_HOST" | awk '{print $1}' | sort -u | tr '\n' ' ')
    [ -n "$IPS" ] && ok "$SITE_HOST resolves to $IPS (check that this is this machine's public address)" || fail "$SITE_HOST does not resolve: point its DNS record at this machine, or Caddy cannot get a certificate"
  fi
  if [ -n "$SMTP" ]; then
    if (exec 3<>"/dev/tcp/$SMTP/${PORT:-587}") 2>/dev/null; then ok "the mail server answers at $SMTP:${PORT:-587}"
    else fail "cannot connect to the mail server at $SMTP:${PORT:-587} (wrong host or port, or this machine's outbound mail is blocked)"; fi
  fi
fi

if [ -n "$LIVE" ] && [ -n "$SITE_HOST" ]; then
  head_ "The running site (https://$SITE_HOST)"
  command -v curl >/dev/null 2>&1 || fail "curl is needed for --live"
  CODE=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "https://$SITE_HOST/api/v1/health?ready=1" 2>/dev/null)
  case "$CODE" in
    200) ok "HTTPS works with a certificate this machine trusts, and the app, database and Redis are ready" ;;
    000) fail "https://$SITE_HOST did not answer or its certificate is not valid (Caddy may still be getting it: docker compose … logs caddy)" ;;
    503) fail "the site is up but not ready: the database or Redis does not answer" ;;
    *) fail "the readiness check answered HTTP $CODE" ;;
  esac
  if [ "$CODE" = 000 ]; then
    warn "skipping the other live checks: nothing answered"
  else
  if command -v openssl >/dev/null 2>&1; then
    END=$(echo | openssl s_client -servername "$SITE_HOST" -connect "$SITE_HOST:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
    if [ -n "$END" ]; then
      DAYS=$(( ($(date -d "$END" +%s 2>/dev/null || echo 0) - $(date +%s)) / 86400 ))
      if [ "$DAYS" -lt 1 ]; then warn "could not read the certificate's expiry"
      elif [ "$DAYS" -lt 14 ]; then fail "the certificate expires in $DAYS days and has not renewed: check the Caddy log"
      else ok "the certificate is valid for another $DAYS days"; fi
    fi
  fi
  LOC=$(curl -s -o /dev/null -m 10 -w '%{http_code} %{redirect_url}' "http://$SITE_HOST/" 2>/dev/null)
  case "$LOC" in 30[1278]\ https://*) ok "plain http redirects to https" ;; *) warn "plain http does not redirect to https (got: ${LOC:-nothing}); is port 80 open?" ;; esac
  HEADERS=$(curl -s -D - -o /dev/null -m 15 "https://$SITE_HOST/" 2>/dev/null)
  printf '%s' "$HEADERS" | grep -qi '^strict-transport-security:' && ok "Strict-Transport-Security is sent" || warn "no Strict-Transport-Security header on the home page"
  printf '%s' "$HEADERS" | grep -qi '^content-security-policy:' && ok "a Content-Security-Policy is sent" || fail "no Content-Security-Policy header: the security headers are missing"
  printf '%s' "$HEADERS" | grep -qi '^server:.*caddy' && warn "the Server header names Caddy" || true
  WSCODE=$(curl -s -o /dev/null -m 10 -w '%{http_code}' -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==' -H "Origin: https://$SITE_HOST" "https://$SITE_HOST/ws" 2>/dev/null)
  case "$WSCODE" in
    101|400|401|403|426) ok "/ws reaches the live-connection gateway (HTTP $WSCODE)" ;;
    *) fail "/ws answered HTTP $WSCODE: it does not reach the gateway, so messages would not arrive live" ;;
  esac
  MCODE=$(curl -s -o /dev/null -m 10 -w '%{http_code}' "https://$SITE_HOST/api/v1/admin/metrics/prometheus" 2>/dev/null)
  case "$MCODE" in 401|403) ok "the metrics are not public" ;; 200) fail "the Prometheus metrics are readable without signing in" ;; *) ok "the metrics answer HTTP $MCODE to anonymous callers" ;; esac
  fi
fi

# ---------------------------------------------------------------------------------------
printf '\n'
if [ "$FAILS" -gt 0 ]; then printf '%s%d problem(s) to fix%s' "$R" "$FAILS" "$N"; [ "$WARNS" -gt 0 ] && printf ', %d to consider' "$WARNS"; printf '.\n'; exit 1
elif [ "$WARNS" -gt 0 ]; then
  printf '%sNothing blocking%s, %d thing(s) to consider.\n' "$G" "$N" "$WARNS"; [ -n "$STRICT" ] && exit 1; exit 0
else printf '%sAll checks passed.%s\n' "$G" "$N"; fi
