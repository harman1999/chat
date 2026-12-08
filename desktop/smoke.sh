#!/bin/sh
# Starts the desktop app on a virtual display against HELIX_URL (default http://127.0.0.1:3000) and checks it.
#   cd desktop && npm install && ./smoke.sh        (needs xvfb and Electron's usual libraries on a headless machine)
cd "$(dirname "$0")" || exit 2
PORT=${SMOKE_PORT:-9333}
HELIX_URL=${HELIX_URL:-http://127.0.0.1:3000} xvfb-run -a -s "-screen 0 1280x900x24" npx electron . --no-sandbox --remote-debugging-port="$PORT" >/dev/null 2>&1 &
APP=$!
trap 'kill $APP 2>/dev/null; sleep 1; pkill -f "remote-debugging-port=$PORT" 2>/dev/null' EXIT
for _ in $(seq 40); do curl -s "http://127.0.0.1:$PORT/json" 2>/dev/null | grep -q '"page"' && break; sleep 1; done
sleep 4
node smoke.mjs "$PORT"
