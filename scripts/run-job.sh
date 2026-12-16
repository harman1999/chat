#!/bin/sh
#
# Runs one scheduled job and says so loudly if it fails.
#
#   scripts/run-job.sh NAME command [args...]
#
# On failure: a line in the log ("JOB FAILED: ..."), and — if ALERT_WEBHOOK is set — a
# POST to it with {"text": "..."} (what Slack, Mattermost, Discord-compatible and most
# alerting tools accept). A success after a failure sends a "recovered" message, so a
# silent channel means all is well. The state is kept in $BACKUP_DIR/.job-NAME.failed.
#
# Plain POSIX sh with busybox wget, so it runs in the alpine backup container.

NAME=${1:?job name}; shift
BACKUP_DIR=${BACKUP_DIR:-./backups}
MARK="$BACKUP_DIR/.job-$NAME.failed"
HOST=${ALERT_HOST_LABEL:-helix}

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

OUT=$(mktemp)
trap 'rm -f "$OUT"' EXIT
"$@" > "$OUT" 2>&1
CODE=$?
cat "$OUT"

if [ "$CODE" -ne 0 ]; then
  MSG="[$HOST] JOB FAILED: $NAME (exit $CODE) at $(date -u +%FT%TZ). Last output: $(tail -n 3 "$OUT" | tr '\n' ' ')"
  printf '%s\n' "$MSG"
  printf '%s\n' "$MSG" > "$MARK" 2>/dev/null
  notify "$MSG"
elif [ -f "$MARK" ]; then
  rm -f "$MARK"
  MSG="[$HOST] recovered: $NAME succeeded at $(date -u +%FT%TZ)"
  printf '%s\n' "$MSG"
  notify "$MSG"
fi
exit "$CODE"
