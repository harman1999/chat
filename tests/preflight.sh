#!/usr/bin/env bash
#
# Tests scripts/preflight.sh: a good configuration passes, and each mistake it is meant to catch is caught.
#
#   npm run test:preflight          (no Docker, no network)
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
FAILED=0
pass() { echo "PASS  $1"; }; fail() { echo "FAIL  $1"; FAILED=$((FAILED + 1)); }

GOOD="$WORK/good.env"
cat > "$GOOD" <<'ENV'
SITE_ADDRESS=chat.acme-corp.io
PUBLIC_URL=https://chat.acme-corp.io
PUBLIC_WS_URL=wss://chat.acme-corp.io/ws
POSTGRES_PASSWORD=3f9a1c7e5b2d40869a1c7e5b2d4086ff
ENCRYPTION_SECRET=Zk3q9Wm1xV7pL2sT8yB4nR6dH0cF5gJaQeUiOoP+uXw=
SMTP_HOST=smtp.mailprovider.net
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=apikey
SMTP_PASSWORD=abc
MAIL_FROM=Helix <no-reply@acme-corp.io>
OFFSITE_REMOTE=offsite:bucket/helix
OFFSITE_AGE_RECIPIENT=age1abcdefghijklmnopqrstuvwxyz
ALERT_WEBHOOK=https://hooks.example.net/x
BACKUP_OWNER=1000:1000
BACKUP_PATH=/mnt/backups
ENV
chmod 600 "$GOOD"
touch "$WORK/offsite.env"

run() { scripts/preflight.sh --env "$1" 2>&1 | sed 's/\x1b\[[0-9;]*m//g'; }

# Expect the good file to pass with no failure (warnings about offsite.env/git are fine here).
OUT=$(run "$GOOD"); RC=${PIPESTATUS[0]}
scripts/preflight.sh --env "$GOOD" >/dev/null 2>&1 && pass "a good configuration passes" || { fail "a good configuration passes"; echo "$OUT"; }

# bad NAME 'sed expression that breaks the good file' 'text the report must contain'
bad() {
  local name=$1 edit=$2 expect=$3 f="$WORK/bad.env"
  sed -E "$edit" "$GOOD" > "$f"; chmod 600 "$f"
  local out; out=$(run "$f")
  if scripts/preflight.sh --env "$f" >/dev/null 2>&1; then fail "$name (should have failed)"
  elif printf '%s' "$out" | grep -qF -- "$expect"; then pass "$name"
  else fail "$name (failed, but not for the expected reason: $expect)"; printf '%s\n' "$out" | grep '✗'; fi
}
warns() {
  local name=$1 edit=$2 expect=$3 f="$WORK/warn.env"
  sed -E "$edit" "$GOOD" > "$f"; chmod 600 "$f"
  local out; out=$(run "$f")
  if ! scripts/preflight.sh --env "$f" >/dev/null 2>&1; then fail "$name (should only warn)"; printf '%s\n' "$out" | grep '✗'
  elif printf '%s' "$out" | grep -qF -- "$expect"; then pass "$name"
  else fail "$name (no warning containing: $expect)"; fi
}

bad "placeholder domain"            's/^SITE_ADDRESS=.*/SITE_ADDRESS=chat.example.com/'            "cannot get a real certificate"
bad "localhost"                     's/^SITE_ADDRESS=.*/SITE_ADDRESS=localhost/'                    "cannot get a real certificate"
# ...but a trial on this machine may use it (the load test and the README's local trial do).
sed -E 's/^SITE_ADDRESS=.*/SITE_ADDRESS=localhost/; s#^PUBLIC_URL=.*#PUBLIC_URL=https://localhost#; s#^PUBLIC_WS_URL=.*#PUBLIC_WS_URL=wss://localhost/ws#' "$GOOD" > "$WORK/local.env"; chmod 600 "$WORK/local.env"
scripts/preflight.sh --env "$WORK/local.env" --local >/dev/null 2>&1 && pass "--local lets a trial on localhost through" || fail "--local lets a trial on localhost through"
scripts/preflight.sh --env "$WORK/local.env" >/dev/null 2>&1 && fail "localhost is still refused without --local" || pass "localhost is still refused without --local"
bad "domain written as a URL"       's#^SITE_ADDRESS=.*#SITE_ADDRESS=https://chat.acme-corp.io#'    "bare domain"
bad "http PUBLIC_URL"               's#^PUBLIC_URL=https#PUBLIC_URL=http#'                          "must start with https://"
bad "PUBLIC_URL on another host"    's#^PUBLIC_URL=.*#PUBLIC_URL=https://other.acme-corp.io#'       "different host"
bad "ws:// instead of wss://"       's#^PUBLIC_WS_URL=wss#PUBLIC_WS_URL=ws#'                        "must start with wss://"
bad "missing POSTGRES_PASSWORD"     '/^POSTGRES_PASSWORD=/d'                                        "POSTGRES_PASSWORD is not set"
bad "short database password"       's/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=abc123/'             "shorter than 16"
bad "default database password"     's/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=helixhelixhelixhelix/' "placeholder"
bad "database password with a slash" 's#^POSTGRES_PASSWORD=.*#POSTGRES_PASSWORD=3f9a1c7e5b2d4086/9a1c7e5b2d4086ff#' "breaks the database address"
bad "missing ENCRYPTION_SECRET"     '/^ENCRYPTION_SECRET=/d'                                        "ENCRYPTION_SECRET is not set"
bad "short ENCRYPTION_SECRET"       's/^ENCRYPTION_SECRET=.*/ENCRYPTION_SECRET=tooshort/'           "shorter than 32"
bad "placeholder ENCRYPTION_SECRET" 's/^ENCRYPTION_SECRET=.*/ENCRYPTION_SECRET=changeme-changeme-changeme-changeme/' "placeholder"
bad "same secret twice"             's/^ENCRYPTION_SECRET=.*/ENCRYPTION_SECRET=3f9a1c7e5b2d40869a1c7e5b2d4086ffAAAA/; s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=3f9a1c7e5b2d40869a1c7e5b2d4086ffAAAA/' "same as POSTGRES_PASSWORD"
bad "TRUSTED_PROXY_HOPS=0"          '$a TRUSTED_PROXY_HOPS=0'                                       "appear to come from the proxy"
bad "TRUSTED_PROXY_HOPS not a number" '$a TRUSTED_PROXY_HOPS=one'                                   "whole number"
bad "off-site without a key"        's/^OFFSITE_AGE_RECIPIENT=.*/OFFSITE_AGE_RECIPIENT=/'           "never sent unencrypted"
bad "mock mode on"                  '$a NEXT_PUBLIC_USE_MOCK=true'                                  "NEXT_PUBLIC_USE_MOCK must be false"
bad "bad rate limit"                '$a AUTH_RATE_LIMIT=lots'                                       "AUTH_RATE_LIMIT"

warns "no mail server"              '/^SMTP_/d'                                                     "password reset"
# Running without email on purpose is accepted: no warning (so --strict does not fail on it).
sed -E '/^SMTP_/d; /^MAIL_DISABLED=/d' "$GOOD" > "$WORK/nomail.env"; echo "MAIL_DISABLED=true" >> "$WORK/nomail.env"; chmod 600 "$WORK/nomail.env"
out=$(scripts/preflight.sh --env "$WORK/nomail.env" 2>&1)
if printf '%s' "$out" | grep -q "mail is off on purpose" && ! printf '%s' "$out" | grep -qi "SMTP_HOST is not set"; then pass "mail off on purpose: accepted, no warning"; else fail "mail off on purpose: accepted, no warning"; fi
warns "mail off AND an SMTP host"       '$a MAIL_DISABLED=true'                                          "remove one of them"
warns "no off-site copies"          '/^OFFSITE_/d'                                                  "do not survive losing it"
warns "no alert webhook"            '/^ALERT_WEBHOOK=/d'                                            "ALERT_WEBHOOK is not set"
warns "TRUSTED_PROXY_HOPS=2"        '$a TRUSTED_PROXY_HOPS=2'                                       "exactly 2 proxies"
warns "private-address switch"      '$a OUTBOUND_ALLOW_PRIVATE=true'                                "private network addresses"
warns "insecure LDAP switch"        '$a LDAP_ALLOW_INSECURE=true'                                   "unencrypted"
warns "scanner without profile"     '$a CLAMAV_HOST=clamav'                                         "COMPOSE_PROFILES"
warns "rotation left on"            '$a ENCRYPTION_SECRET_PREVIOUS=0123456789012345678901234567890123456789' "rotation is in progress"
warns "wrong SMTP_SECURE for 465"   's/^SMTP_PORT=.*/SMTP_PORT=465/'                               "SMTP_SECURE=true"

chmod 644 "$GOOD"; run "$GOOD" | grep -q "readable by other users" && pass "a world-readable file is flagged" || fail "a world-readable file is flagged"
scripts/preflight.sh --env "$GOOD" --strict >/dev/null 2>&1; [ $? -eq 1 ] && pass "--strict turns warnings into a failure" || fail "--strict turns warnings into a failure"
scripts/preflight.sh --env "$WORK/missing.env" >/dev/null 2>&1; [ $? -eq 1 ] && pass "a missing file fails" || fail "a missing file fails"
run "$GOOD" | grep -qE 'Zk3q|3f9a1c7e5b2d4086|apikey|abc' && fail "secrets are never printed" || pass "secrets are never printed"

echo; [ "$FAILED" -eq 0 ] && echo "preflight: ALL PASSED" || echo "preflight: $FAILED FAILED"
exit $((FAILED > 0))
