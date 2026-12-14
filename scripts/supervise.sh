#!/usr/bin/env bash
# NEXA AI MOBILE - lightweight supervisor. Keeps the server alive; restarts the
# tunnel if it dies (note: a restarted quick tunnel gets a NEW hostname).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
LOG="${NEXA_LOG_DIR:-$PREFIX/tmp/opencode}"
mkdir -p "$LOG"
is_node() { [ "$(readlink /proc/$1/exe 2>/dev/null)" = "$(command -v node)" ]; }

while true; do
  # server
  SP=""
  for p in $(pgrep -f 'server/index\.js' 2>/dev/null); do is_node "$p" && SP="$p"; done
  if [ -z "$SP" ]; then
    echo "$(date -u +%FT%TZ) restarting server" >> "$LOG/nexa-supervisor.log"
    nohup node server/index.js >> "$LOG/nexa-server.log" 2>&1 &
    sleep 2
  fi
  # tunnel
  if ! pgrep -f 'cloudflared tunnel --url http://127.0.0.1:8090' >/dev/null 2>&1; then
    echo "$(date -u +%FT%TZ) restarting tunnel (URL will change)" >> "$LOG/nexa-supervisor.log"
    nohup cloudflared tunnel --url "http://127.0.0.1:8090" --no-autoupdate > "$LOG/nexa-tunnel.log" 2>&1 &
    for i in $(seq 1 25); do sleep 1; U="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG/nexa-tunnel.log" | head -1 || true)"; [ -n "$U" ] && echo "$U" > "$ROOT/data/public-url.txt" && break; done
  fi
  sleep 30
done