#!/usr/bin/env bash
#
# Proves that a backup really restores — end to end, against a throwaway database.
#
#   npm run test:backup
#
# Starts its own Postgres, makes a workspace, an owner and some uploaded files, takes
# a backup with scripts/backup.sh, then checks that:
#   - the set is complete and its checksums verify;
#   - the restore drill passes;
#   - a damaged copy is refused;
#   - after the database and the files are DESTROYED, scripts/restore.sh brings both
#     back — people, files, and the schema — and signs everyone out;
#   - a dump of a database that was never migrated is refused.
# Never touches the development database.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
NAME=helix-backup-drill-pg
PORT=5436
WORK=$(mktemp -d)
FAILED=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAILED=$((FAILED + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

docker rm -f "$NAME" >/dev/null 2>&1
docker run -d --name "$NAME" -e POSTGRES_USER=helix -e POSTGRES_PASSWORD=drillpw -e POSTGRES_DB=helix \
  -p "$PORT:5432" postgres:16-alpine >/dev/null || { echo "could not start Postgres"; exit 1; }
# The image starts a temporary server (socket only) to set itself up, then restarts as the real one. A
# check over the socket can pass against the temporary one and the next command then meets the restart, so
# ask over TCP, which only the real server answers, and want it three times running.
OK=0
for _ in $(seq 1 90); do
  if docker exec "$NAME" pg_isready -h 127.0.0.1 -U helix -d helix >/dev/null 2>&1; then OK=$((OK + 1)); else OK=0; fi
  [ "$OK" -ge 3 ] && break
  sleep 1
done
[ "$OK" -ge 3 ] || { echo "Postgres did not become ready"; exit 1; }

export DATABASE_URL="postgresql://helix:drillpw@localhost:$PORT/helix"
export REDIS_URL="redis://localhost:1"        # never contacted by migrate/bootstrap
export ENCRYPTION_SECRET="backup-drill-secret-8c1f0a7d3b9e4f21a6d5"
sql() { docker exec "$NAME" psql -U helix -d helix -tAc "$1"; }

# --- a database that was never migrated must not be "backed up" ----------------
export BACKUP_DIR="$WORK/backups" STORAGE_DIR="$WORK/storage" PG_DOCKER_CONTAINER="$NAME"
mkdir -p "$STORAGE_DIR"
OUT=$(sh scripts/backup.sh 2>&1); STATUS=$?
check "a dump of an unmigrated database is refused" "[ $STATUS -ne 0 ] && echo \"\$OUT\" | grep -q 'no users table'"
check "…and leaves nothing that looks like a backup" "[ -z \"\$(ls $BACKUP_DIR/helix-* 2>/dev/null)\" ]"

# --- real content -------------------------------------------------------------
npm run --silent db:migrate >/dev/null 2>&1 || { echo "migrations failed"; exit 1; }
npm run --silent bootstrap -- --workspace "Drill Inc" --email owner@drill.example --name "Drill Owner" --password "drill-owner-password-1" >/dev/null 2>&1 || { echo "bootstrap failed"; exit 1; }
mkdir -p "$STORAGE_DIR/uploads/a" && head -c 4096 /dev/urandom > "$STORAGE_DIR/uploads/a/one.bin" && echo "hello" > "$STORAGE_DIR/two.txt"
sql "INSERT INTO sessions (id, user_id, device_kind, device_label, browser, location, expires_at) SELECT 'deadbeef', id, 'web', 'x', '', '', now() + interval '1 day' FROM users LIMIT 1" >/dev/null
USERS=$(sql "select count(*) from users")
SUM_BEFORE=$(cd "$STORAGE_DIR" && find . -type f | sort | xargs sha256sum | sha256sum)

OUT=$(sh scripts/backup.sh 2>&1); STATUS=$?
check "a backup of a real database succeeds" "[ $STATUS -eq 0 ]"
STAMP=$(cat "$BACKUP_DIR/LATEST" 2>/dev/null)
check "the set is complete: database, files, checksums, LATEST" "[ -s $BACKUP_DIR/helix-db-$STAMP.dump ] && [ -s $BACKUP_DIR/helix-files-$STAMP.tar.gz ] && [ -s $BACKUP_DIR/helix-$STAMP.sha256 ]"
check "the backup files are readable by their owner only" "[ \"\$(stat -c %a $BACKUP_DIR/helix-db-$STAMP.dump)\" = 600 ]"
check "no half-written files are left behind" "[ -z \"\$(ls -A $BACKUP_DIR | grep '^\\.partial' )\" ]"
check "--list shows it" "sh scripts/restore.sh --list | grep -q $STAMP"

# --- the drill ----------------------------------------------------------------
OUT=$(sh scripts/restore.sh --drill 2>&1); STATUS=$?
check "the restore drill passes" "[ $STATUS -eq 0 ] && echo \"\$OUT\" | grep -q 'DRILL PASSED'"
check "…and removed its scratch database" "[ \"\$(sql \"select count(*) from pg_database where datname='helix_restore_drill'\")\" = 0 ]"
check "…and did not touch the live data" "[ \"\$(sql 'select count(*) from users')\" = $USERS ]"

# --- a damaged copy is refused -----------------------------------------------
cp -r "$BACKUP_DIR" "$WORK/damaged"; printf 'x' >> "$WORK/damaged/helix-db-$STAMP.dump"
OUT=$(BACKUP_DIR="$WORK/damaged" sh scripts/restore.sh --drill 2>&1); STATUS=$?
check "a damaged backup is refused (checksum)" "[ $STATUS -ne 0 ] && echo \"\$OUT\" | grep -qi 'damaged'"
check "a restore with no mode, or of a missing backup, is refused" "! sh scripts/restore.sh >/dev/null 2>&1 && ! sh scripts/restore.sh --drill 19990101T000000Z >/dev/null 2>&1"

# --- disaster, then recovery --------------------------------------------------
sql "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null 2>&1
find "$STORAGE_DIR" -mindepth 1 -delete
check "(the database and the files are gone)" "[ \"\$(sql \"select count(*) from pg_tables where schemaname='public'\")\" = 0 ] && [ -z \"\$(ls -A $STORAGE_DIR)\" ]"

OUT=$(sh scripts/restore.sh --yes 2>&1); STATUS=$?
check "the real restore succeeds" "[ $STATUS -eq 0 ]"
check "the people are back" "[ \"\$(sql 'select count(*) from users')\" = $USERS ]"
check "the owner's account and hash are back" "[ \"\$(sql \"select count(*) from users where email='owner@drill.example' and password_hash like 'scrypt\$%'\")\" = 1 ]"
check "the schema is complete (all migrations recorded)" "[ \"\$(sql 'select count(*) from schema_migrations')\" -ge 16 ]"
check "the files are back, byte for byte" "[ \"\$(cd $STORAGE_DIR && find . -type f | sort | xargs sha256sum | sha256sum)\" = \"$SUM_BEFORE\" ]"
check "everyone was signed out (a backup also lists sessions that were ended later)" "[ \"\$(sql 'select count(*) from sessions')\" = 0 ]"

echo
if [ $FAILED -eq 0 ]; then echo "backup and restore: ALL PASSED"; else echo "backup and restore: $FAILED FAILED"; fi
exit $FAILED
