#!/bin/sh
# Starts the desktop app on a virtual display against HELIX_URL (default http://127.0.0.1:3000) and checks it.
#   cd desktop && npm install && ./smoke.sh        (needs xvfb and Electron's usual libraries on a headless machine)
cd "$(dirname "$0")" || exit 2
PORT=${SMOKE_PORT:-9333}
DATA=$(mktemp -d)   # a profile of its own: the run never touches a real one
# APP_BIN=dist/Helix-0.1.0.AppImage checks a built package instead of the source (it then uses the address baked into it
# unless HELIX_URL is set).
if [ -n "$APP_BIN" ]; then
  APPIMAGE_EXTRACT_AND_RUN=1 xvfb-run -a -s "-screen 0 1280x900x24" "$APP_BIN" --no-sandbox --remote-debugging-port="$PORT" --user-data-dir="$DATA" >/dev/null 2>&1 &
else
  HELIX_URL=${HELIX_URL:-http://127.0.0.1:3000} xvfb-run -a -s "-screen 0 1280x900x24" npx electron . --no-sandbox --remote-debugging-port="$PORT" --user-data-dir="$DATA" >/dev/null 2>&1 &
fi
APP=$!
trap 'kill $APP 2>/dev/null; sleep 1; pkill -f "remote-debugging-port=$PORT" 2>/dev/null; rm -rf "$DATA"' EXIT
for _ in $(seq 40); do curl -s "http://127.0.0.1:$PORT/json" 2>/dev/null | grep -q '"page"' && break; sleep 1; done
sleep 4
node smoke.mjs "$PORT"
