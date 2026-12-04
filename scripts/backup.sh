#!/bin/sh
#
# Backs up Helix: the database and the uploaded files, as one checked set.
#
#   scripts/backup.sh
#
# Writes to $BACKUP_DIR (default ./backups):
#   helix-db-<time>.dump        PostgreSQL custom-format dump (compressed)
#   helix-files-<time>.tar.gz   everything under $STORAGE_DIR
#   helix-<time>.sha256         checksums of both
#   LATEST                      the time of the newest complete set
#
# A set only exists once both parts are written, read back and checksummed: files
# are written under temporary names and renamed last, so an interrupted run leaves
# nothing that looks like a backup. Old sets are removed after $RETENTION_DAYS, but
# the newest three are always kept.
#
# How it reaches Postgres:
#   DATABASE_URL=postgresql://user:pass@host:5432/db      (what the container uses)
#   PG_DOCKER_CONTAINER=helix-postgres                     (the development stack:
#       PG_DOCKER_USER / PG_DOCKER_DB default to helix)
# BACKUP_OWNER=uid:gid makes the files belong to that user (the container runs as root).
#
# Plain POSIX sh, so it runs in the alpine backup container and on a host alike.
#
# !! A backup is only as good as the ENCRYPTION_SECRET kept somewhere else. Stored
# !! credentials (single sign-on secret, integrations, two-factor secrets) are
# !! encrypted with it; the dump cannot be decrypted without it.

set -eu

BACKUP_DIR=${BACKUP_DIR:-./backups}
STORAGE_DIR=${STORAGE_DIR:-./.storage}
RETENTION_DAYS=${RETENTION_DAYS:-14}
KEEP_AT_LEAST=3

# The dump holds every message and password hash: readable by the owner only.
umask 077

say() { printf '%s\n' "$*"; }
die() { printf 'backup: %s\n' "$*" >&2; exit 1; }

pg_dump_stream() {
  if [ -n "${PG_DOCKER_CONTAINER:-}" ]; then
    docker exec "$PG_DOCKER_CONTAINER" pg_dump -U "${PG_DOCKER_USER:-helix}" -d "${PG_DOCKER_DB:-helix}" -Fc
  else
    [ -n "${DATABASE_URL:-}" ] || die "set DATABASE_URL (or PG_DOCKER_CONTAINER for the development stack)"
    pg_dump --dbname="$DATABASE_URL" -Fc
  fi
}

# Reads a dump on stdin and lists its contents: proves it parses end to end.
pg_list_stream() {
  if [ -n "${PG_DOCKER_CONTAINER:-}" ]; then
    docker exec -i "$PG_DOCKER_CONTAINER" pg_restore --list
  else
    pg_restore --list
  fi
}

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$BACKUP_DIR"
TMP_DB="$BACKUP_DIR/.partial-$STAMP.dump"
TMP_FILES="$BACKUP_DIR/.partial-$STAMP.tar.gz"
TMP_SUMS="$BACKUP_DIR/.partial-$STAMP.sha256"
trap 'rm -f "$TMP_DB" "$TMP_FILES" "$TMP_SUMS"' EXIT

say "backup $STAMP"

# --- database ---------------------------------------------------------------
pg_dump_stream > "$TMP_DB" || die "pg_dump failed"
[ -s "$TMP_DB" ] || die "the database dump is empty"
LISTING=$(pg_list_stream < "$TMP_DB") || die "the database dump could not be read back"
ENTRIES=$(printf '%s\n' "$LISTING" | grep -c .)
# A dump of a database that was never migrated would "succeed" and be worthless.
printf '%s\n' "$LISTING" | grep -Eq ' TABLE public users ' || die "the database dump has no users table — is the database migrated?"

# --- files ------------------------------------------------------------------
if [ -d "$STORAGE_DIR" ]; then
  # Exit status 1 only means a file changed while being read — a person uploading
  # during the backup. That is normal; anything higher is a real failure.
  tar -czf "$TMP_FILES" -C "$STORAGE_DIR" . || [ $? -eq 1 ] || die "could not archive $STORAGE_DIR"
else
  # Nothing uploaded yet is a valid state: keep an empty archive so a set is always two parts.
  EMPTY=$(mktemp -d)
  tar -czf "$TMP_FILES" -C "$EMPTY" .
  rmdir "$EMPTY"
fi
tar -tzf "$TMP_FILES" > /dev/null || die "the files archive could not be read back"

# --- publish the set --------------------------------------------------------
DB="helix-db-$STAMP.dump"
FILES="helix-files-$STAMP.tar.gz"
mv "$TMP_DB" "$BACKUP_DIR/$DB"
mv "$TMP_FILES" "$BACKUP_DIR/$FILES"
# Names inside the file are relative, so it verifies from any directory it is copied to.
( cd "$BACKUP_DIR" && sha256sum "$DB" "$FILES" ) > "$TMP_SUMS"
mv "$TMP_SUMS" "$BACKUP_DIR/helix-$STAMP.sha256"
printf '%s\n' "$STAMP" > "$BACKUP_DIR/LATEST"
# In the container this runs as root, so the files would be unreadable to the person
# who has to copy them off the machine. BACKUP_OWNER=1000:1000 hands them over.
if [ -n "${BACKUP_OWNER:-}" ]; then
  chown "$BACKUP_OWNER" "$BACKUP_DIR/$DB" "$BACKUP_DIR/$FILES" "$BACKUP_DIR/helix-$STAMP.sha256" "$BACKUP_DIR/LATEST"
fi

size() { wc -c < "$1" | awk '{ printf "%.1f MB", $1 / 1048576 }'; }
say "  database  $DB  ($(size "$BACKUP_DIR/$DB"), $ENTRIES entries)"
say "  files     $FILES  ($(size "$BACKUP_DIR/$FILES"), $(tar -tzf "$BACKUP_DIR/$FILES" | grep -vc '/$') files)"

# --- retention --------------------------------------------------------------
# Newest first; skip the ones always kept; delete the rest if old enough.
REMOVED=0
for SUMS in $(ls -1 "$BACKUP_DIR"/helix-*.sha256 2>/dev/null | sort -r | tail -n +"$((KEEP_AT_LEAST + 1))"); do
  if [ -n "$(find "$SUMS" -mtime +"$RETENTION_DAYS" 2>/dev/null)" ]; then
    OLD=$(basename "$SUMS" .sha256); OLD=${OLD#helix-}
    rm -f "$BACKUP_DIR/helix-db-$OLD.dump" "$BACKUP_DIR/helix-files-$OLD.tar.gz" "$SUMS"
    REMOVED=$((REMOVED + 1))
  fi
done
[ "$REMOVED" -eq 0 ] || say "  removed $REMOVED set(s) older than $RETENTION_DAYS days"

say "done. Copy $BACKUP_DIR somewhere other than this machine — a backup on the same disk does not survive losing it."
