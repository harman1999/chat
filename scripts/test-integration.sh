#!/usr/bin/env bash
#
# Runs the integration tests against a real, throwaway copy of the app.
#
#   npm run test:integration                   everything
#   npm run test:integration -- security      only files matching "security"
#   SKIP_BUILD=1 npm run test:integration     reuse the build from the last run
#   KEEP_STACK=1 npm run test:integration     leave the test containers up afterwards
#
# What it does: starts a private Postgres, Redis and mail catcher (docker-compose.test.yml,
# on their own ports, nothing kept on disk); applies the migrations; builds the app
# into .next-test and starts it in production mode on :3300 — the same mode that
# ships, so security headers, the script nonces and the start-up safety checks are the
# real ones; then runs the tests and tears everything down. It never touches the
# development database, Redis or server, which can keep running.
set -uo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
COMPOSE="docker compose -f docker-compose.test.yml"
PORT=3300

# Tells the tests they were started here, against the throwaway stack (they refuse otherwise).
export HELIX_TEST_RUN=1
export DATABASE_URL=postgresql://helix:helixtestpw@localhost:5435/helix
export REDIS_URL=redis://localhost:6382
# Not a real secret; long and unlike a placeholder, so the production check accepts it.
export ENCRYPTION_SECRET=integration-run-secret-9f3a7c21d4b84e6aa1c05b7e2d48
# Production requires https here; the tests talk plain http to :$PORT directly.
export PUBLIC_URL=https://localhost:$PORT
# One proxy: lets each test file sign in from its own address (X-Forwarded-For),
# so they do not spend one another's per-address allowance.
export TRUSTED_PROXY_HOPS=1
export STORAGE_DIR=./.tmp-test-storage
# Files go to the throwaway disk folder above, never to a real bucket: the development .env may hold real
# S3 keys, and Next.js fills in anything left unset from it. Set explicitly, even to nothing. To test the
# S3 path against a stand-in server, give TEST_S3_BUCKET, TEST_S3_ENDPOINT, TEST_S3_KEY and TEST_S3_SECRET.
export S3_BUCKET="${TEST_S3_BUCKET:-}" S3_ENDPOINT="${TEST_S3_ENDPOINT:-}" S3_REGION="${TEST_S3_REGION:-}"
export S3_ACCESS_KEY_ID="${TEST_S3_KEY:-}" S3_SECRET_ACCESS_KEY="${TEST_S3_SECRET:-}"
# A small location database, so the sign-in alert tests can check the place that is shown.
export GEOIP_DB=./.tmp-test-geoip/test.mmdb
export SMTP_HOST=localhost SMTP_PORT=1027 SMTP_SECURE=false
export MAIL_FROM="Helix Test <test@helix.invalid>"
# Set explicitly, even to nothing: Next.js also reads .env.local, and a value left unset
# there would leak the development settings into the app under test.
#
# The LDAP tests connect to a directory on this machine (localhost:1389/1636), which is only
# allowed when private targets are; and some of them use an unencrypted connection to prove
# the settings are accepted and refused correctly, which needs the explicit trial switch.
export OUTBOUND_ALLOW_PRIVATE=true
export LDAP_ALLOW_INSECURE=true
export NEXT_PUBLIC_USE_MOCK=false NEXT_PUBLIC_API_URL=/api/v1 NEXT_PUBLIC_WS_URL=
# Smaller sign-in puzzles, so tests that fail many sign-ins on purpose stay quick.
export POW_MIN_BITS=10
# Uploads are scanned: by a stand-in for clamd that the test run starts (tests/integration/fake-clamd.ts).
export CLAMAV_HOST=127.0.0.1 CLAMAV_PORT=13310
# Inline translation talks to a stand-in for DeepL that the test run starts (tests/integration/fake-deepl.ts).
export DEEPL_API_KEY=test-deepl-key-not-real DEEPL_API_URL=http://127.0.0.1:13311/v2/translate
export LDAP_SYNC=off  # the directory check is run by hand in its test
export SCHEDULED_MESSAGES_SECONDS=1  # so a scheduled message is sent within a second of its time
export WORKFLOW_JOINS_SECONDS=1  # and a "someone joins" workflow runs within a second of the join
export WORKFLOW_SCHEDULE_SECONDS=1  # and a due schedule is picked up within a second
export METRICS_TOKEN=test-metrics-token-test-metrics-token-0001
# Push notifications are delivered to a stand-in push service started by the tests (an https server on
# this machine, with a throwaway certificate the app is told to trust). Real endpoints are only accepted
# for the known push services; PUSH_EXTRA_HOSTS adds this one.
PUSH_DIR=.next-test-push
rm -rf "$PUSH_DIR" && mkdir -p "$PUSH_DIR"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$PUSH_DIR/key.pem" -out "$PUSH_DIR/cert.pem" -days 2 \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost" >/dev/null 2>&1
export NODE_EXTRA_CA_CERTS="$PWD/$PUSH_DIR/cert.pem" PUSH_EXTRA_HOSTS=localhost TEST_PUSH_DIR="$PWD/$PUSH_DIR" TEST_PUSH_PORT=13443
# Notifications to the native phone apps go through Firebase: the app is pointed at a stand-in the tests start
# (tests/integration/fake-fcm.ts) and given a throwaway service-account key.
openssl genrsa -out "$PUSH_DIR/fcm-key.pem" 2048 >/dev/null 2>&1
openssl pkcs8 -topk8 -nocrypt -in "$PUSH_DIR/fcm-key.pem" -out "$PUSH_DIR/fcm-key-pkcs8.pem" >/dev/null 2>&1
node -e 'const fs=require("fs");const d=process.argv[1];fs.writeFileSync(d+"/fcm-account.json",JSON.stringify({project_id:"helix-test",client_email:"push@helix-test.iam.gserviceaccount.com",private_key:fs.readFileSync(d+"/fcm-key-pkcs8.pem","utf8")}))' "$PUSH_DIR"
export FCM_SERVICE_ACCOUNT_FILE="$PWD/$PUSH_DIR/fcm-account.json" FCM_API_BASE=http://127.0.0.1:13444 FCM_TOKEN_URL=http://127.0.0.1:13444/token TEST_FCM_PORT=13444
export TEST_FCM_PUBLIC_KEY="$PWD/$PUSH_DIR/fcm-pub.pem"
openssl rsa -in "$PUSH_DIR/fcm-key.pem" -pubout -out "$PUSH_DIR/fcm-pub.pem" >/dev/null 2>&1
export WS_PORT=3399
# The gateway's log, which the gateway tests read to be sure it never crashed.
export TEST_WS_LOG="$PWD/.next-test-ws.log"
export NEXT_DIST_DIR=.next-test
# E2E=1 (npm run test:e2e) runs the browser tests instead of the integration tests, on the same throwaway
# stack. They need the live connection, which is baked into the browser bundle at build time, so they get
# a build of their own (.next-e2e) that points at the gateway; the integration build is left alone.
if [ -n "${E2E:-}" ]; then
  export NEXT_DIST_DIR=.next-e2e
  export NEXT_PUBLIC_WS_URL=ws://localhost:$WS_PORT
fi
export NEXT_TELEMETRY_DISABLED=1
export TEST_BASE_URL=http://localhost:$PORT
export TEST_MAILPIT_URL=http://localhost:8027

APP_PID=""
WS_PID=""
CLAMD_PID=""
cleanup() {
  [ -n "$CLAMD_PID" ] && kill "$CLAMD_PID" 2>/dev/null
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null && wait "$APP_PID" 2>/dev/null
  [ -n "$WS_PID" ] && kill "$WS_PID" 2>/dev/null && wait "$WS_PID" 2>/dev/null
  if [ -z "${KEEP_STACK:-}" ]; then $COMPOSE down -v >/dev/null 2>&1; fi
  rm -rf "${PUSH_DIR:-.next-test-push}"
}
trap cleanup EXIT

echo "▸ starting Postgres, Redis, the mail catcher and a test directory"
$COMPOSE up -d --wait >/dev/null || { echo "could not start the test containers"; exit 1; }

echo "▸ applying migrations"
npm run --silent db:migrate || exit 1

if [ -z "${SKIP_BUILD:-}" ] || [ ! -d "$NEXT_DIST_DIR" ]; then
  echo "▸ building the app (production mode)"
  npm run --silent build > .next-test-build.log 2>&1 || { tail -30 .next-test-build.log; exit 1; }
fi

echo "▸ starting the app on :$PORT"
rm -rf .tmp-test-storage .tmp-test-geoip
node_modules/.bin/tsx tests/integration/make-geoip-fixture.ts
node node_modules/next/dist/bin/next start -p $PORT > .next-test-server.log 2>&1 &
APP_PID=$!
for _ in $(seq 1 60); do
  if curl -fs "http://localhost:$PORT/api/v1/health" >/dev/null 2>&1; then break; fi
  kill -0 "$APP_PID" 2>/dev/null || { echo "the app exited:"; cat .next-test-server.log; exit 1; }
  sleep 1
done
curl -fs "http://localhost:$PORT/api/v1/health" >/dev/null || { echo "the app did not start:"; cat .next-test-server.log; exit 1; }

echo "▸ starting the live-connection gateway on :$WS_PORT"
# A one-second heartbeat (30 s in production) so the tests can see a signed-out connection close quickly.
WS_HEARTBEAT_MS=1000 GUEST_EXPIRY_SECONDS=1 node_modules/.bin/tsx server/ws/server.ts > .next-test-ws.log 2>&1 &
WS_PID=$!
for _ in $(seq 1 40); do
  curl -fs "http://localhost:$WS_PORT/health" >/dev/null 2>&1 && break
  kill -0 "$WS_PID" 2>/dev/null || { echo "the gateway exited:"; cat .next-test-ws.log; exit 1; }
  sleep 1
done
curl -fs "http://localhost:$WS_PORT/health" >/dev/null || { echo "the gateway did not start:"; cat .next-test-ws.log; exit 1; }

echo "▸ running the tests"
if [ -n "${E2E:-}" ]; then
  # The integration tests make their own workspace in a global setup; the browser tests are started by
  # Playwright, which cannot load that, so the same workspace and owner are made here.
  HELIX_PASSWORD=owner-test-password-1 node_modules/.bin/tsx scripts/bootstrap.ts --workspace "Helix Test" --email owner@test.helix.invalid \
    --name "Test Owner" >/dev/null || { echo "could not create the test workspace"; exit 1; }
  # Uploads are scanned, and a browser test that attaches a file needs a scanner to answer: the same stand-in.
  node_modules/.bin/tsx tests/integration/run-fake-clamd.mts >/dev/null 2>&1 &
  CLAMD_PID=$!
  npx playwright test "$@"
else
  npx vitest run --project integration "$@"
fi
STATUS=$?
[ $STATUS -eq 0 ] || { echo; echo "── app log (tail) ──"; tail -25 .next-test-server.log; echo "── gateway log (tail) ──"; tail -15 .next-test-ws.log; }
exit $STATUS
