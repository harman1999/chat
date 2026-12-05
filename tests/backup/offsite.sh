#!/usr/bin/env bash
#
# Proves the off-site copy works — encrypted, verified, restorable, and noisy on failure.
#
#   npm run test:offsite
#
# Runs scripts/offsite.sh in a throwaway alpine container (with rclone and age installed)
# against a folder standing in for the remote. Needs Docker and internet for `apk add`.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
chmod 755 "$WORK"
docker run --rm -v "$PWD/scripts:/scripts:ro" -v "$WORK:/t" alpine:3 sh -c '
apk add --no-cache rclone age >/dev/null 2>&1 || { echo "FAIL  could not install rclone and age"; exit 1; }
FAILED=0
pass() { echo "PASS  $1"; }; fail() { echo "FAIL  $1"; FAILED=$((FAILED + 1)); }
ok()   { if sh -c "$2" >/t/out 2>&1; then pass "$1"; else fail "$1"; cat /t/out; fi; }
no()   { if sh -c "$2" >/t/out 2>&1; then fail "$1 (should have failed)"; else pass "$1"; fi; }
export BACKUP_DIR=/t/backups OFFSITE_KEEP=2 RCLONE_CONFIG_OFFSITE_TYPE=alias RCLONE_CONFIG_OFFSITE_REMOTE=/t/remote OFFSITE_REMOTE=offsite:
mkdir -p /t/backups /t/remote; cd /t/backups
mkset() { echo "db $1" > helix-db-$1.dump; echo "files $1" > helix-files-$1.tar.gz; sha256sum helix-db-$1.dump helix-files-$1.tar.gz > helix-$1.sha256; echo $1 > LATEST; }
for S in 20261201T023000Z 20261202T023000Z 20261203T023000Z; do mkset $S; done
age-keygen -o /t/key.txt >/dev/null 2>&1; age-keygen -o /t/other.txt >/dev/null 2>&1
export OFFSITE_AGE_RECIPIENT=$(grep -o "age1[a-z0-9]*" /t/key.txt | head -1)

no "refuses to send without an encryption key" "OFFSITE_AGE_RECIPIENT= sh /scripts/offsite.sh"
ok "--check can write, read back and delete" "sh /scripts/offsite.sh --check"
ok "sends the sets" "sh /scripts/offsite.sh"
ok "the remote holds only encrypted files" "! grep -rl \"db 2026\" /t/remote && ls /t/remote | grep -q \"\\.age\$\""
ok "keeps only the newest OFFSITE_KEEP sets on the remote" "[ \$(ls /t/remote | grep -c sha256) -eq 2 ] && [ ! -e /t/remote/helix-db-20261201T023000Z.dump.age ]"
ok "a second run sends nothing new" "sh /scripts/offsite.sh | grep -q \"0 new\""
ok "fetch with the right key restores a verified set" "BACKUP_DIR=/t/fetched AGE_IDENTITY=/t/key.txt sh /scripts/offsite.sh --fetch && grep -q \"db 20261203\" /t/fetched/helix-db-20261203T023000Z.dump"
no "fetch with the wrong key is refused" "BACKUP_DIR=/t/fetched2 AGE_IDENTITY=/t/other.txt sh /scripts/offsite.sh --fetch"
ok "watch passes when all is fresh" "sh /scripts/offsite.sh --watch"
touch -t 202001010000 /t/backups/OFFSITE_LATEST
no "watch fails when copies stop arriving" "sh /scripts/offsite.sh --watch"
touch /t/backups/OFFSITE_LATEST; touch -t 202001010000 /t/backups/LATEST
no "watch fails when backups stop" "sh /scripts/offsite.sh --watch"
touch /t/backups/LATEST
mkset 20261204T023000Z; echo broken > helix-db-20261203T023000Z.dump; rm -f .offsite-sent
no "a damaged set is reported" "sh /scripts/offsite.sh"
ok "...but a newer good set was still sent" "[ -e /t/remote/helix-20261204T023000Z.sha256.age ]"
no "an unreachable remote fails" "RCLONE_CONFIG_OFFSITE_REMOTE=/proc/nope sh /scripts/offsite.sh --check"
export ALERT_WEBHOOK=http://127.0.0.1:9/x
no "run-job passes the failure on" "sh /scripts/run-job.sh offsite sh /scripts/offsite.sh"
ok "...and remembers it" "[ -f /t/backups/.job-offsite.failed ] && grep -q \"JOB FAILED\" /t/backups/.job-offsite.failed"
echo "FAILED=$FAILED" > /t/result
[ "$FAILED" -eq 0 ]
'
RC=$?
echo; [ $RC -eq 0 ] && echo "off-site copy: ALL PASSED" || echo "off-site copy: FAILURES"
exit $RC
