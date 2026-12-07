#!/bin/sh
# Writes the settings the scheduled jobs need to /etc/backup.env (cron does not pass the
# container's environment on). Values are single-quoted, so a password with $ or " is safe.
OUT=${1:-/etc/backup.env}
: > "$OUT"
env | grep -E '^(DATABASE_URL|STORAGE_DIR|BACKUP_DIR|BACKUP_OWNER|RETENTION_DAYS|OFFSITE_[A-Z_]+|RCLONE_[A-Z0-9_]+|ALERT_[A-Z_]+|HEALTH_[A-Z_]+|METRICS_TOKEN|WATCH_COUNTERS)=' | cut -d= -f1 | while read -r NAME; do
  eval "VALUE=\${$NAME}"
  printf "export %s='%s'\n" "$NAME" "$(printf '%s' "$VALUE" | sed "s/'/'\\\\''/g")" >> "$OUT"
done
chmod 600 "$OUT"
