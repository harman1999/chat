#!/bin/sh
#
# Restores Helix from a backup made by scripts/backup.sh — or proves that it could.
#
#   scripts/restore.sh --list                    what backups there are
#   scripts/restore.sh --drill [TIME]            restore into a THROWAWAY database and
#                                                compare; touches nothing real. Run it
#                                                regularly: an untested backup is a hope.
#   scripts/restore.sh --yes [TIME] [options]    REPLACE the live database and files
#       --db-only | --files-only                 restore just one half
#       --clean-files                            empty the files directory first
#                                                (default: extract over it)
#       --keep-sessions                          do NOT sign everyone out (see below)
#       --revoke-integration-tokens              also revoke every bot token (use after a compromise)
#
# TIME is the stamp in the file names (20261204T023000Z); the newest if omitted.
# Same connection settings as backup.sh (DATABASE_URL, or PG_DOCKER_CONTAINER).
#
# Restoring for real:
#   1. docker compose -f docker-compose.prod.yml stop web ws     (nothing may be using the database)
#   2. scripts/restore.sh --yes
#   3. docker compose -f docker-compose.prod.yml exec redis redis-cli flushall
#        so no signed-out session survives in the cache (the restore itself already
#        signs everyone out; people just sign in again)
#   4. docker compose -f docker-compose.prod.yml up -d web ws
# The same ENCRYPTION_SECRET as when the backup was made must be set, or stored
# credentials cannot be decrypted.

set -eu

BACKUP_DIR=${BACKUP_DIR:-./backups}
STORAGE_DIR=${STORAGE_DIR:-./.storage}
SCRATCH_DB=helix_restore_drill

umask 077
say() { printf '%s\n' "$*"; }
die() { printf 'restore: %s\n' "$*" >&2; exit 1; }

MODE=""; STAMP=""; DO_DB=1; DO_FILES=1; CLEAN_FILES=0; KEEP_SESSIONS=0
for ARG in "$@"; do
  case "$ARG" in
    --list|--drill) MODE=${ARG#--} ;;
    --yes) MODE=restore ;;
    --db-only) DO_FILES=0 ;;
    --files-only) DO_DB=0 ;;
    --clean-files) CLEAN_FILES=1 ;;
    --keep-sessions) KEEP_SESSIONS=1 ;;
    --revoke-integration-tokens) REVOKE_BOT_TOKENS=1 ;;
    -*) die "unknown option $ARG" ;;
    *) STAMP=$ARG ;;
  esac
done
[ -n "$MODE" ] || die "say what to do: --list, --drill, or --yes (see the top of this file)"

# --- finding the set --------------------------------------------------------
if [ "$MODE" = list ]; then
  ls -1 "$BACKUP_DIR"/helix-*.sha256 2>/dev/null | sort -r | while read -r SUMS; do
    NAME=$(basename "$SUMS" .sha256); NAME=${NAME#helix-}
    say "$NAME  $(wc -c < "$BACKUP_DIR/helix-db-$NAME.dump" | awk '{ printf "%.1f MB", $1 / 1048576 }') database, $(wc -c < "$BACKUP_DIR/helix-files-$NAME.tar.gz" | awk '{ printf "%.1f MB", $1 / 1048576 }') files"
  done
  exit 0
fi

if [ -z "$STAMP" ]; then
  [ -f "$BACKUP_DIR/LATEST" ] || die "no backups found in $BACKUP_DIR"
  STAMP=$(cat "$BACKUP_DIR/LATEST")
fi
DB="$BACKUP_DIR/helix-db-$STAMP.dump"
FILES="$BACKUP_DIR/helix-files-$STAMP.tar.gz"
SUMS="$BACKUP_DIR/helix-$STAMP.sha256"
[ -f "$DB" ] && [ -f "$FILES" ] && [ -f "$SUMS" ] || die "backup $STAMP is not complete in $BACKUP_DIR (run --list)"

say "backup $STAMP"
# A copy that was damaged on the way (disk, transfer) must not be restored.
( cd "$BACKUP_DIR" && sha256sum -c "helix-$STAMP.sha256" > /dev/null ) || die "checksums do not match: this backup is damaged"
say "  checksums ok"

# --- talking to Postgres ----------------------------------------------------
# $1 = database to talk to; reads SQL on stdin when no -c is given.
psql_db() {
  DBNAME=$1; shift
  if [ -n "${PG_DOCKER_CONTAINER:-}" ]; then
    docker exec -i "$PG_DOCKER_CONTAINER" psql -U "${PG_DOCKER_USER:-helix}" -d "$DBNAME" -v ON_ERROR_STOP=1 -qAt "$@"
  else
    [ -n "${DATABASE_URL:-}" ] || die "set DATABASE_URL (or PG_DOCKER_CONTAINER for the development stack)"
    BASE=${DATABASE_URL%%\?*}
    psql "${BASE%/*}/$DBNAME" -v ON_ERROR_STOP=1 -qAt "$@"
  fi
}
live_db_name() {
  if [ -n "${PG_DOCKER_CONTAINER:-}" ]; then printf '%s' "${PG_DOCKER_DB:-helix}"; else BASE=${DATABASE_URL%%\?*}; printf '%s' "${BASE##*/}"; fi
}
# $1 = database to restore into, dump on stdin.
pg_restore_into() {
  if [ -n "${PG_DOCKER_CONTAINER:-}" ]; then
    docker exec -i "$PG_DOCKER_CONTAINER" pg_restore -U "${PG_DOCKER_USER:-helix}" -d "$1" --no-owner --exit-on-error
  else
    BASE=${DATABASE_URL%%\?*}
    pg_restore --dbname="${BASE%/*}/$1" --no-owner --exit-on-error
  fi
}

TABLES="users channels messages attachments audit_log"
counts() { # $1 = database
  for T in $TABLES; do
    N=$(psql_db "$1" -c "SELECT count(*) FROM $T" 2>/dev/null || echo "-")
    printf '%s=%s ' "$T" "$N"
  done
}

# --- drill ------------------------------------------------------------------
if [ "$MODE" = drill ]; then
  LIVE=$(live_db_name)
  say "  restoring into a throwaway database ($SCRATCH_DB); the live one is not touched"
  psql_db postgres -c "DROP DATABASE IF EXISTS $SCRATCH_DB" -c "CREATE DATABASE $SCRATCH_DB"
  trap 'psql_db postgres -c "DROP DATABASE IF EXISTS '"$SCRATCH_DB"'" >/dev/null 2>&1 || true' EXIT

  pg_restore_into "$SCRATCH_DB" < "$DB" || die "DRILL FAILED: the database dump did not restore"
  RESTORED=$(psql_db "$SCRATCH_DB" -c "SELECT count(*) FROM users")
  MIGRATIONS=$(psql_db "$SCRATCH_DB" -c "SELECT count(*) FROM schema_migrations")
  [ "$RESTORED" -ge 1 ] || die "DRILL FAILED: the restored database has no users"
  say "  database restored: $(counts "$SCRATCH_DB")($MIGRATIONS migrations)"
  say "  live now:          $(counts "$LIVE")"
  say "  (the two differ by whatever happened after the backup)"

  WORK=$(mktemp -d)
  tar -xzf "$FILES" -C "$WORK" || { rm -rf "$WORK"; die "DRILL FAILED: the files archive did not unpack"; }
  EXTRACTED=$(find "$WORK" -type f | wc -l | tr -d ' ')
  LISTED=$(tar -tzf "$FILES" | grep -vc '/$' || true)
  rm -rf "$WORK"
  [ "$EXTRACTED" = "$LISTED" ] || die "DRILL FAILED: unpacked $EXTRACTED of $LISTED files"
  say "  files unpacked: $EXTRACTED"

  say "DRILL PASSED: backup $STAMP restores."
  exit 0
fi

# --- the real thing ---------------------------------------------------------
LIVE=$(live_db_name)
say "  this REPLACES: $( [ $DO_DB -eq 1 ] && printf 'database "%s"  ' "$LIVE" )$( [ $DO_FILES -eq 1 ] && printf 'files in %s' "$STORAGE_DIR" )"
say "  it was made at $STAMP; anything newer is lost."

if [ $DO_DB -eq 1 ]; then
  # --clean drops each object before recreating it, so a half-used database ends
  # up exactly as the dump describes. The application must be stopped (see above).
  if [ -n "${PG_DOCKER_CONTAINER:-}" ]; then
    docker exec -i "$PG_DOCKER_CONTAINER" pg_restore -U "${PG_DOCKER_USER:-helix}" -d "$LIVE" --clean --if-exists --no-owner --exit-on-error < "$DB" || die "database restore failed — the database may be half restored; run it again"
  else
    BASE=${DATABASE_URL%%\?*}
    pg_restore --dbname="${BASE%/*}/$LIVE" --clean --if-exists --no-owner --exit-on-error < "$DB" || die "database restore failed — the database may be half restored; run it again"
  fi
  say "  database restored: $(counts "$LIVE")"
  # The backup still lists every session that was open when it was made — including
  # ones that were ended afterwards (a stolen laptop, a compromise). Bringing those
  # back would undo that, so by default everyone signs in again.
  if [ $KEEP_SESSIONS -eq 0 ]; then
    psql_db "$LIVE" -c "DELETE FROM sessions" > /dev/null
    say "  everyone has been signed out (use --keep-sessions to keep the backed-up sessions)"
    # The same reasoning for what else opens a door: a reset link or an app's sign-in grant that was spent or cancelled after the backup
    # was made is live again in it. (Reset links last an hour and app tokens are short; a person can ask for new ones.)
    psql_db "$LIVE" -c "DELETE FROM password_reset_tokens; DELETE FROM oauth_authorization_codes; UPDATE oauth_access_tokens SET revoked_at = now() WHERE revoked_at IS NULL" > /dev/null
    say "  password reset links and app sign-in grants have been cleared"
  fi
  if [ ${REVOKE_BOT_TOKENS:-0} -eq 1 ]; then
    psql_db "$LIVE" -c "UPDATE integration_tokens SET revoked_at = now() WHERE revoked_at IS NULL" > /dev/null
    say "  every integration (bot) token has been revoked: issue new ones under Administration → Integrations"
  else
    say "  NOTE: integration (bot) tokens are as the backup had them. If one was revoked after this backup, or you restore after a compromise,"
    say "        run again with --revoke-integration-tokens (integrations then need new tokens)."
  fi
fi

if [ $DO_FILES -eq 1 ]; then
  mkdir -p "$STORAGE_DIR"
  if [ $CLEAN_FILES -eq 1 ]; then
    find "$STORAGE_DIR" -mindepth 1 -delete
  fi
  tar -xzf "$FILES" -C "$STORAGE_DIR"
  say "  files restored: $(find "$STORAGE_DIR" -type f | wc -l | tr -d ' ')"
fi

say "restored. Flush Redis, then start web and ws again (see the top of this file)."
