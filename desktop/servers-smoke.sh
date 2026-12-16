#!/bin/sh
# Starts the real desktop app on a virtual display with NO server configured, and checks the "Servers" feature end to end:
# it asks for one, refuses bad addresses, opens a good one, saves it, and opens it again at the next start.
#   cd desktop && npm install && ./servers-smoke.sh [http://127.0.0.1:3000]      (a server to open; a local http one is allowed)
cd "$(dirname "$0")" || exit 2
SERVER=${1:-http://127.0.0.1:3000}
PORT=${SMOKE_PORT:-9334}
WORK=$(mktemp -d)
# A copy of the app without app-config.json, so nothing is set at build time.
mkdir "$WORK/app" && cp main.mjs policy.mjs servers.mjs picker-preload.cjs add-server.html package.json "$WORK/app/" && ln -s "$PWD/node_modules" "$WORK/app/node_modules"
cleanup() { kill $APP 2>/dev/null; sleep 1; pkill -f "remote-debugging-port=$PORT" 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT
start() {
  (cd "$WORK/app" && env -u HELIX_URL xvfb-run -a -s "-screen 0 1280x900x24" npx electron . --no-sandbox --remote-debugging-port="$PORT" --user-data-dir="$WORK/data" >/dev/null 2>&1) &
  APP=$!
  for _ in $(seq 40); do curl -s "http://127.0.0.1:$PORT/json" 2>/dev/null | grep -q '"page"' && break; sleep 1; done
}
start
node servers-smoke.mjs "$PORT" first "$WORK/data/servers.json" "$SERVER" || exit 1
cleanup_app() { kill $APP 2>/dev/null; sleep 1; pkill -f "remote-debugging-port=$PORT" 2>/dev/null; sleep 2; }
cleanup_app
start
node servers-smoke.mjs "$PORT" second "$WORK/data/servers.json" "$SERVER"
