#!/usr/bin/env bash
# NEXA AI MOBILE - start everything (server + quick tunnel + OmniRoute supervisor).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
LOG="${NEXA_LOG_DIR:-$PREFIX/tmp/opencode}"; mkdir -p "$LOG"

echo "== ports =="
curl -sf "http://127.0.0.1:${NEXA_PORT:-8090}/api/health" >/dev/null && echo "  server: already up" || { echo "  starting server"; setsid nohup node server/index.js > "$LOG/nexa-server.log" 2>&1 < /dev/null & sleep 2; }

setsid nohup bash scripts/supervise.sh > "$LOG/nexa-supervisor.out" 2>&1 < /dev/null &
setsid nohup bash scripts/supervise-omniroute.sh > "$LOG/omni-supervisor.out" 2>&1 < /dev/null &
sleep 2
U="$(cat data/public-url.txt 2>/dev/null || true)"
echo "== status =="
node scripts/healthcheck.js "http://127.0.0.1:${NEXA_PORT:-8090}" || true
[ -n "$U" ] && echo "  public:  $U" || echo "  public:  (tunnel starting; check $LOG/nexa-tunnel.log)"
echo "  local:   http://127.0.0.1:${NEXA_PORT:-8090}"