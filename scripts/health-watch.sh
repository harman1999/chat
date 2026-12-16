#!/bin/sh
#
# Watches the running site from the inside and tells you when it is unwell. Run every minute
# (the backup container does, see docker-compose.prod.yml); needs no Prometheus.
#
#   scripts/health-watch.sh
#
# A "problem" is any of:
#   - the web app does not answer, or its readiness check fails (/api/v1/health?ready=1: Postgres or Redis down)
#   - the live-updates gateway does not answer
#   - with METRICS_TOKEN set: a failure counter rose since the last minute (ratelimit.unavailable,
#     redis.unavailable, database.busy — see WATCH_COUNTERS)
# It speaks only after HEALTH_FAIL_AFTER problems in a row (default 3: a restart or a blip is not an
# alarm), repeats every HEALTH_REPEAT_MINUTES (60) while it lasts, and says "recovered" once. The alert
# goes to ALERT_WEBHOOK as {"text": "..."} (Slack, Mattermost, Discord-compatible and most tools).
#
# Settings: HEALTH_URL (http://web:3000), WS_HEALTH_URL (http://ws:3101/health), METRICS_TOKEN,
# WATCH_COUNTERS ("ratelimit.unavailable redis.unavailable database.busy"), HEALTH_FAIL_AFTER, HEALTH_REPEAT_MINUTES,
# ALERT_WEBHOOK, ALERT_HOST_LABEL, BACKUP_DIR (where the small state files live, ./backups).
# Exits 0 when all is well, 1 when there is a problem (whether or not it alerted this time).
#
# Plain POSIX sh with wget (busybox's, in the alpine backup container).

HEALTH_URL=${HEALTH_URL:-http://web:3000}
WS_HEALTH_URL=${WS_HEALTH_URL:-http://ws:3101/health}
WATCH_COUNTERS=${WATCH_COUNTERS:-ratelimit.unavailable redis.unavailable database.busy}
FAIL_AFTER=${HEALTH_FAIL_AFTER:-3}
REPEAT_MIN=${HEALTH_REPEAT_MINUTES:-60}
HOST=${ALERT_HOST_LABEL:-helix}
STATE="${BACKUP_DIR:-./backups}/.health-watch"
mkdir -p "$STATE" 2>/dev/null || { echo "health-watch: cannot write $STATE" >&2; exit 2; }

notify() {
  [ -n "${ALERT_WEBHOOK:-}" ] || return 0
  # Quotes and backslashes would break the JSON; the text is ours, so just drop them.
  TEXT=$(printf '%s' "$1" | tr -d '"\\' | tr '\n' ' ')
  # ALERT_WEBHOOK may hold several destinations, separated by spaces or commas; each is tried on its own, so a dead
  # one never stops the others. (For Discord, append /slack to its webhook URL: it then accepts this format.)
  set -f
  for URL in $(printf '%s' "$ALERT_WEBHOOK" | tr ',' ' '); do
    wget -q -O /dev/null -T 15 --header 'Content-Type: application/json' \
      --post-data "{\"text\":\"$TEXT\"}" "$URL" 2>/dev/null \
      || curl -fsS -m 15 -H 'Content-Type: application/json' -d "{\"text\":\"$TEXT\"}" "$URL" >/dev/null 2>&1 \
      || printf '%s: could not deliver the alert to %s\n' "$(basename "$0")" "$(printf '%s' "$URL" | cut -d/ -f1-3)" >&2
  done
  set +f
}

PROBLEMS=""
add() { PROBLEMS="${PROBLEMS:+$PROBLEMS; }$1"; }

wget -q -O /dev/null -T 8 "$HEALTH_URL/api/v1/health?ready=1" 2>/dev/null \
  || add "the web app is down or not ready (database or cache unreachable): $HEALTH_URL/api/v1/health?ready=1"
wget -q -O /dev/null -T 8 "$WS_HEALTH_URL" 2>/dev/null \
  || add "the live-updates gateway does not answer: $WS_HEALTH_URL"

if [ "${#METRICS_TOKEN}" -ge 32 ]; then
  METRICS=$(wget -q -O - -T 8 --header "Authorization: Bearer $METRICS_TOKEN" "$HEALTH_URL/api/v1/admin/metrics/prometheus" 2>/dev/null)
  if [ -n "$METRICS" ]; then
    for NAME in $WATCH_COUNTERS; do
      SERIES="helix_$(printf '%s' "$NAME" | tr . _)_total"
      NOW=$(printf '%s\n' "$METRICS" | awk -v s="$SERIES" 'index($0, s "{") == 1 { total += $NF } END { print total + 0 }')
      FILE="$STATE/counter.$NAME"
      if [ -f "$FILE" ]; then
        BEFORE=$(cat "$FILE")
        # A counter that went down means the app restarted: nothing to compare.
        [ "$NOW" -gt "$BEFORE" ] 2>/dev/null && add "$NAME rose by $((NOW - BEFORE)) in the last minute"
      fi
      printf '%s' "$NOW" > "$FILE"
    done
  fi
fi

FAILS=$(cat "$STATE/fails" 2>/dev/null || echo 0)
if [ -z "$PROBLEMS" ]; then
  if [ -f "$STATE/alerted" ]; then
    MSG="[$HOST] recovered: the site is healthy again at $(date -u +%FT%TZ)"
    echo "$MSG"; notify "$MSG"
  fi
  rm -f "$STATE/fails" "$STATE/alerted"
  exit 0
fi

FAILS=$((FAILS + 1)); printf '%s' "$FAILS" > "$STATE/fails"
echo "health-watch: problem ($FAILS in a row): $PROBLEMS"
if [ "$FAILS" -ge "$FAIL_AFTER" ]; then
  LAST=$(cat "$STATE/alerted" 2>/dev/null || echo 0)
  NOWS=$(date +%s)
  if [ "$LAST" -eq 0 ] || [ $((NOWS - LAST)) -ge $((REPEAT_MIN * 60)) ]; then
    MSG="[$HOST] PROBLEM at $(date -u +%FT%TZ), for $FAILS checks: $PROBLEMS"
    echo "$MSG"; notify "$MSG"
    printf '%s' "$NOWS" > "$STATE/alerted"
  fi
fi
exit 1
