#!/bin/sh
#
# Copies Helix backups to somewhere that is not this machine — encrypted first.
#
#   scripts/offsite.sh                 send every finished set not yet sent, then trim the remote
#   scripts/offsite.sh --check         prove the settings work (encrypts, uploads and reads back a small test file)
#   scripts/offsite.sh --list          what is on the remote
#   scripts/offsite.sh --fetch [TIME]  download a set into $BACKUP_DIR and decrypt it, ready for
#                                      scripts/restore.sh. Needs AGE_IDENTITY=/path/to/private-key
#                                      (the key that goes with OFFSITE_AGE_RECIPIENT; keep it OFF this machine).
#   scripts/offsite.sh --watch         fail loudly if backups, or their copies, have stopped arriving
#
# Settings (environment):
#   OFFSITE_REMOTE           an rclone destination, e.g. offsite:my-bucket/helix  (unset = off, nothing happens)
#   OFFSITE_AGE_RECIPIENT    the PUBLIC key (age1...) files are encrypted to. Required: the server never holds
#                            the key that opens them, so stealing it does not expose old backups.
#   OFFSITE_KEEP             sets to keep on the remote (default 30)
#   OFFSITE_MAX_AGE_HOURS    --watch complains after this long without a new backup or copy (default 36)
#   RCLONE_CONFIG_OFFSITE_*  credentials for the remote named "offsite" (rclone reads these from the environment)
#
# Run it through scripts/run-job.sh so a failure raises an alert. Needs rclone and age
# (the backup container installs them when OFFSITE_REMOTE is set).

set -eu

BACKUP_DIR=${BACKUP_DIR:-./backups}
OFFSITE_KEEP=${OFFSITE_KEEP:-30}
OFFSITE_MAX_AGE_HOURS=${OFFSITE_MAX_AGE_HOURS:-36}
SENT="$BACKUP_DIR/.offsite-sent"

umask 077
# rclone prints a notice per call when it has no config file (credentials come from the environment).
export RCLONE_LOG_LEVEL=${RCLONE_LOG_LEVEL:-ERROR}
say() { printf '%s\n' "$*"; }
die() { printf 'offsite: %s\n' "$*" >&2; exit 1; }

MODE=push; STAMP=""
for ARG in "$@"; do
  case "$ARG" in
    --check) MODE=check ;; --list) MODE=list ;; --fetch) MODE=fetch ;; --watch) MODE=watch ;;
    -*) die "unknown option $ARG" ;;
    *) STAMP=$ARG ;;
  esac
done

older_than_hours() { [ -n "$(find "$1" -mmin +"$(( $2 * 60 ))" 2>/dev/null)" ]; }

if [ "$MODE" = watch ]; then
  [ -f "$BACKUP_DIR/LATEST" ] || die "no backup has ever completed in $BACKUP_DIR"
  older_than_hours "$BACKUP_DIR/LATEST" "$OFFSITE_MAX_AGE_HOURS" && die "the newest backup is older than $OFFSITE_MAX_AGE_HOURS hours ($(cat "$BACKUP_DIR/LATEST"))"
  if [ -n "${OFFSITE_REMOTE:-}" ]; then
    [ -f "$BACKUP_DIR/OFFSITE_LATEST" ] || die "no backup has ever been copied off this machine"
    older_than_hours "$BACKUP_DIR/OFFSITE_LATEST" "$OFFSITE_MAX_AGE_HOURS" && die "nothing has been copied off this machine for $OFFSITE_MAX_AGE_HOURS hours (last: $(cat "$BACKUP_DIR/OFFSITE_LATEST"))"
  fi
  say "watch: backups are arriving${OFFSITE_REMOTE:+, and so are their off-site copies}"
  exit 0
fi

if [ -z "${OFFSITE_REMOTE:-}" ]; then
  [ "$MODE" = push ] && { say "offsite: OFFSITE_REMOTE is not set — backups stay on this machine only"; exit 0; }
  die "OFFSITE_REMOTE is not set"
fi
command -v rclone >/dev/null 2>&1 || die "rclone is not installed"
REMOTE=${OFFSITE_REMOTE%/}

need_age() {
  command -v age >/dev/null 2>&1 || die "age is not installed"
  case "${OFFSITE_AGE_RECIPIENT:-}" in
    age1*) ;;
    *) die "set OFFSITE_AGE_RECIPIENT to your age PUBLIC key (starts with age1; make one with: age-keygen). Backups are never sent unencrypted." ;;
  esac
}

STAGE=$(mktemp -d "$BACKUP_DIR/.offsite-stage.XXXXXX" 2>/dev/null || mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

# Stamps (20261204T023000Z) of the sets on the remote, newest first.
remote_stamps() {
  rclone lsf "$REMOTE" --files-only 2>/dev/null | sed -n 's/^helix-\([0-9TZ]*\)\.sha256\.age$/\1/p' | sort -r
}

case "$MODE" in
  list)
    rclone lsf "$REMOTE" --files-only --format "sp" | grep -E 'helix-.*\.age' || say "(nothing on the remote)"
    ;;

  check)
    need_age
    say "offsite: testing $REMOTE"
    printf 'helix offsite check %s\n' "$(date -u +%FT%TZ)" > "$STAGE/plain"
    age -r "$OFFSITE_AGE_RECIPIENT" -o "$STAGE/helix-check.age" "$STAGE/plain" || die "encryption failed — is OFFSITE_AGE_RECIPIENT a valid key?"
    rclone copyto "$STAGE/helix-check.age" "$REMOTE/helix-check.age" || die "could not write to $REMOTE"
    rclone cat "$REMOTE/helix-check.age" | cmp -s - "$STAGE/helix-check.age" || die "what was read back is not what was written"
    rclone deletefile "$REMOTE/helix-check.age" || die "wrote a test file but could not delete it — check delete permission (needed to trim old sets)"
    say "offsite: OK — can write, read back and delete at $REMOTE"
    ;;

  fetch)
    need_age
    [ -n "${AGE_IDENTITY:-}" ] && [ -f "$AGE_IDENTITY" ] || die "set AGE_IDENTITY to the private key file that matches OFFSITE_AGE_RECIPIENT"
    [ -n "$STAMP" ] || STAMP=$(remote_stamps | head -n 1)
    [ -n "$STAMP" ] || die "no backups on $REMOTE"
    say "offsite: fetching $STAMP"
    mkdir -p "$BACKUP_DIR"
    for NAME in "helix-db-$STAMP.dump" "helix-files-$STAMP.tar.gz" "helix-$STAMP.sha256"; do
      rclone copyto "$REMOTE/$NAME.age" "$STAGE/$NAME.age" || die "could not download $NAME.age"
      age -d -i "$AGE_IDENTITY" -o "$STAGE/$NAME" "$STAGE/$NAME.age" || die "could not decrypt $NAME — wrong key?"
    done
    ( cd "$STAGE" && sha256sum -c "helix-$STAMP.sha256" >/dev/null ) || die "checksums do not match: the copy is damaged"
    for NAME in "helix-db-$STAMP.dump" "helix-files-$STAMP.tar.gz" "helix-$STAMP.sha256"; do mv "$STAGE/$NAME" "$BACKUP_DIR/$NAME"; done
    printf '%s\n' "$STAMP" > "$BACKUP_DIR/LATEST"
    say "offsite: $STAMP is in $BACKUP_DIR and verified. Next: scripts/restore.sh --yes $STAMP"
    ;;

  push)
    need_age
    touch "$SENT"
    SENT_NOW=0; BAD=""
    # Oldest first, so an interrupted run leaves the newest to the next one only if it must.
    for SUMS in $(ls -1 "$BACKUP_DIR"/helix-*.sha256 2>/dev/null | sort); do
      NAME=$(basename "$SUMS" .sha256); S=${NAME#helix-}
      grep -qx "$S" "$SENT" && continue
      DB="helix-db-$S.dump"; FILES="helix-files-$S.tar.gz"
      [ -f "$BACKUP_DIR/$DB" ] && [ -f "$BACKUP_DIR/$FILES" ] || continue
      # A damaged set is skipped (and reported at the end), not allowed to block the newer ones.
      ( cd "$BACKUP_DIR" && sha256sum -c "helix-$S.sha256" >/dev/null 2>&1 ) || { say "offsite: set $S fails its own checksums here — not sending a damaged backup"; BAD="$BAD $S"; continue; }
      say "offsite: sending $S"
      for F in "$DB" "$FILES"; do
        age -r "$OFFSITE_AGE_RECIPIENT" -o "$STAGE/$F.age" "$BACKUP_DIR/$F" || die "encryption of $F failed"
        rclone copyto "$STAGE/$F.age" "$REMOTE/$F.age" || die "upload of $F failed"
        # Read back what the remote holds and compare — an upload that "succeeded" is not yet a copy.
        rclone cat "$REMOTE/$F.age" | cmp -s - "$STAGE/$F.age" || die "the remote copy of $F differs from what was sent"
        rm -f "$STAGE/$F.age"
      done
      # The checksum file goes last: a set on the remote without it is incomplete and is ignored.
      age -r "$OFFSITE_AGE_RECIPIENT" -o "$STAGE/helix-$S.sha256.age" "$SUMS" || die "encryption of the checksums failed"
      rclone copyto "$STAGE/helix-$S.sha256.age" "$REMOTE/helix-$S.sha256.age" || die "upload of the checksums failed"
      printf '%s\n' "$S" >> "$SENT"
      printf '%s\n' "$S" > "$BACKUP_DIR/OFFSITE_LATEST"
      SENT_NOW=$((SENT_NOW + 1))
    done
    [ "$SENT_NOW" -gt 0 ] || { touch "$BACKUP_DIR/OFFSITE_LATEST" 2>/dev/null || true; }
    # An unchanged run still proves the remote answers.
    rclone lsf "$REMOTE" --files-only >/dev/null || die "cannot list $REMOTE"

    # Trim the remote to the newest $OFFSITE_KEEP complete sets.
    for OLD in $(remote_stamps | tail -n +"$((OFFSITE_KEEP + 1))"); do
      rclone deletefile "$REMOTE/helix-$OLD.sha256.age" || true   # first: the set stops counting as complete
      rclone deletefile "$REMOTE/helix-db-$OLD.dump.age" || true
      rclone deletefile "$REMOTE/helix-files-$OLD.tar.gz.age" || true
      say "offsite: removed $OLD from the remote (keeping the newest $OFFSITE_KEEP)"
    done
    [ -z "$BAD" ] || die "sent $SENT_NOW set(s), but these are damaged on this machine and were not sent:$BAD"
    say "offsite: done, $SENT_NOW new set(s) sent to $REMOTE"
    ;;
esac
