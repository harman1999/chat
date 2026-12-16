#!/usr/bin/env bash
#
# Tests scripts/health-watch.sh against a fake site: quiet while healthy, silent through a blip, one alert
# when it persists, a reminder only after the repeat time, one "recovered", and a rising failure counter counts.
#
#   npm run test:health-watch          (no Docker, no network; needs python3 and wget)
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
WORK=$(mktemp -d); trap 'kill $SERVER 2>/dev/null; rm -rf "$WORK"' EXIT
PORT=$((20000 + RANDOM % 20000)); TOKEN=0123456789abcdef0123456789abcdef-token
echo 200 > "$WORK/ready"; echo 200 > "$WORK/gateway"; echo 0 > "$WORK/limit"; : > "$WORK/hooks"

python3 - "$WORK" "$PORT" "$TOKEN" <<'PY' &
import sys, http.server
work, port, token = sys.argv[1], int(sys.argv[2]), sys.argv[3]
read = lambda n: open(f"{work}/{n}").read().strip()
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, code, body=b""):
        self.send_response(code); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path.startswith("/api/v1/health"): return self.reply(int(read("ready")), b"{}")
        if self.path == "/gateway": return self.reply(int(read("gateway")), b"ok")
        if self.path == "/api/v1/admin/metrics/prometheus":
            if self.headers.get("Authorization") != f"Bearer {token}": return self.reply(401)
            return self.reply(200, f'# TYPE helix_ratelimit_unavailable_total counter\nhelix_ratelimit_unavailable_total{{label="a"}} {read("limit")}\nhelix_ratelimit_unavailable_total{{label="b"}} 1\nhelix_ratelimit_rejected_total{{label="x"}} 999\n'.encode())
        self.reply(404)
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); open(f"{work}/hooks", "a").write(self.path + " " + self.rfile.read(n).decode() + "\n"); self.reply(200)
http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
PY
SERVER=$!
for _ in $(seq 50); do wget -q -O /dev/null "http://127.0.0.1:$PORT/gateway" 2>/dev/null && break; sleep 0.1; done

export HEALTH_URL="http://127.0.0.1:$PORT" WS_HEALTH_URL="http://127.0.0.1:$PORT/gateway" ALERT_WEBHOOK="http://127.0.0.1:$PORT/hook" \
  BACKUP_DIR="$WORK/state" HEALTH_FAIL_AFTER=3 HEALTH_REPEAT_MINUTES=60 ALERT_HOST_LABEL=testhost METRICS_TOKEN="$TOKEN"
FAILED=0
pass() { echo "PASS  $1"; }; fail() { echo "FAIL  $1"; FAILED=$((FAILED + 1)); }
run() { sh scripts/health-watch.sh >"$WORK/out" 2>&1; }
alerts() { grep -c "$1" "$WORK/hooks"; }

run && pass "healthy: exits 0, says nothing" || fail "healthy: exits 0"
[ "$(wc -l < "$WORK/hooks")" -eq 0 ] && pass "healthy: no alert" || fail "healthy: no alert"

echo 503 > "$WORK/ready"
run; [ $? -eq 1 ] && pass "not ready: exits 1" || fail "not ready: exits 1"
run
[ "$(wc -l < "$WORK/hooks")" -eq 0 ] && pass "two failures in a row: still quiet (a restart is not an alarm)" || fail "two failures: still quiet"
echo 200 > "$WORK/ready"; run
rm -f "$WORK/hooks"; : > "$WORK/hooks"
echo 503 > "$WORK/ready"; run; run
[ "$(wc -l < "$WORK/hooks")" -eq 0 ] && pass "a recovery in between resets the count" || fail "recovery resets the count"
run
[ "$(alerts PROBLEM)" -eq 1 ] && pass "the third failure in a row raises one alert" || fail "third failure raises one alert"
grep -q "testhost" "$WORK/hooks" && grep -q "not ready" "$WORK/hooks" && pass "the alert names the host and the problem" || fail "alert names host and problem"
run; run
[ "$(alerts PROBLEM)" -eq 1 ] && pass "no repeat while it lasts (inside the repeat time)" || fail "no repeat inside the repeat time"
echo 1 > "$WORK/state/.health-watch/alerted"
run
[ "$(alerts PROBLEM)" -eq 2 ] && pass "a reminder after the repeat time" || fail "reminder after the repeat time"
echo 200 > "$WORK/ready"; run && pass "healthy again: exits 0" || fail "healthy again"
[ "$(alerts recovered)" -eq 1 ] && pass "one 'recovered' message" || fail "one recovered message"
run; [ "$(alerts recovered)" -eq 1 ] && pass "and not another" || fail "not another recovered"

rm -rf "$WORK/state"; : > "$WORK/hooks"
echo 500 > "$WORK/gateway"
run; run; run
[ "$(alerts gateway)" -eq 1 ] && pass "a gateway that does not answer is reported" || fail "gateway reported"
echo 200 > "$WORK/gateway"; run

rm -rf "$WORK/state"; : > "$WORK/hooks"
run   # first sample: nothing to compare with
for n in 5 9 14; do echo $n > "$WORK/limit"; run; done
[ "$(alerts "ratelimit.unavailable rose")" -eq 1 ] && pass "a failure counter that keeps rising for 3 minutes is reported" || fail "rising counter reported"
run; [ $? -eq 0 ] && pass "a counter that stopped rising is fine" || fail "stopped counter is fine"
echo 0 > "$WORK/limit"; run && pass "a counter that went down (restart) is fine" || fail "counter down is fine"
grep -q "rejected" "$WORK/hooks" && fail "ratelimit.rejected must not be watched" || pass "other counters (ratelimit.rejected) are not alarms"

wget -q -O /dev/null --header "Authorization: Bearer wrong" "http://127.0.0.1:$PORT/api/v1/admin/metrics/prometheus" 2>/dev/null && fail "fake server sanity" || pass "(sanity) the metrics endpoint wants the token"
unset METRICS_TOKEN; rm -rf "$WORK/state"; echo 100 > "$WORK/limit"; run && run && pass "without METRICS_TOKEN the counters are skipped" || fail "counters skipped without a token"

kill $SERVER 2>/dev/null
# Several destinations: each gets the alert, and a dead one does not stop the others. (Its own receiver: it
# records the path of every post.)
RPORT=$((40000 + RANDOM % 20000)); : > "$WORK/received"
python3 - "$WORK" "$RPORT" <<'PY' &
import sys, http.server
work, port = sys.argv[1], int(sys.argv[2])
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); open(f"{work}/received", "a").write(self.path + " " + self.rfile.read(n).decode() + "\n")
        self.send_response(200); self.send_header("Content-Length", "0"); self.end_headers()
http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
PY
RECEIVER=$!
for _ in $(seq 50); do (exec 3<>/dev/tcp/127.0.0.1/$RPORT) 2>/dev/null && break; sleep 0.1; done
rm -rf "$WORK/state"; echo 503 > "$WORK/ready"; echo 200 > "$WORK/gateway"
SAVED_HOOK=$ALERT_WEBHOOK
export ALERT_WEBHOOK="http://127.0.0.1:9/dead, http://127.0.0.1:$RPORT/hook2 http://127.0.0.1:$RPORT/hook3"
run; run; run
grep -q "^/hook2 .*PROBLEM" "$WORK/received" && grep -q "^/hook3 .*PROBLEM" "$WORK/received" && pass "an alert goes to every destination (comma or space separated), even after a dead one" || fail "alert goes to every destination"
grep -q "could not deliver the alert to http://127.0.0.1:9" "$WORK/out" && pass "and the dead one is named in the log" || fail "dead destination is named"
export ALERT_WEBHOOK=$SAVED_HOOK; kill $RECEIVER 2>/dev/null

echo
[ $FAILED -eq 0 ] && echo "health-watch: ALL PASSED" || { echo "health-watch: $FAILED FAILED"; exit 1; }

