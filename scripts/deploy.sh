#!/usr/bin/env bash
# NEXA AI MOBILE - start server + Cloudflare quick tunnel (free, no login).
# Idempotent: reuses a running server/tunnel when possible.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
LOG="${NEXA_LOG_DIR:-$PREFIX/tmp/opencode}"
mkdir -p "$LOG"

is_node() { [ "$(readlink /proc/$1/exe 2>/dev/null)" = "$(command -v node)" ]; }

# 1. server
SERVER_PID=""
for p in $(pgrep -f 'server/index\.js' 2>/dev/null || true); do is_node "$p" && SERVER_PID="$p"; done
if [ -z "$SERVER_PID" ]; then
  echo "==> starting server"
  nohup node server/index.js > "$LOG/nexa-server.log" 2>&1 &
  SERVER_PID=$!
  sleep 2
else
  echo "==> server already running (pid $SERVER_PID)"
fi
curl -sf "http://127.0.0.1:${NEXA_PORT:-8090}/api/health" >/dev/null && echo "    health: ok" || { echo "    health: FAILED"; tail -20 "$LOG/nexa-server.log"; exit 1; }

# 2. tunnel
URL="$(cat "$ROOT/data/public-url.txt" 2>/dev/null || true)"
TUN_PID="$(pgrep -f 'cloudflared tunnel --url http://127.0.0.1:8090' 2>/dev/null | head -1 || true)"
if [ -z "$TUN_PID" ]; then
  echo "==> starting cloudflared quick tunnel"
  nohup cloudflared tunnel --url "http://127.0.0.1:${NEXA_PORT:-8090}" --no-autoupdate > "$LOG/nexa-tunnel.log" 2>&1 &
  for i in $(seq 1 25); do sleep 1; URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG/nexa-tunnel.log" | head -1 || true)"; [ -n "$URL" ] && break; done
  echo "$URL" > "$ROOT/data/public-url.txt"
else
  echo "==> tunnel already running (pid $TUN_PID)"
  URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG/nexa-tunnel.log" | tail -1 | head -1 || true)"
  [ -n "$URL" ] && echo "$URL" > "$ROOT/data/public-url.txt"
fi
echo "PUBLIC_URL=$URL"

# 3. verify
if [ -n "$URL" ]; then node scripts/healthcheck.js "$URL" || true; fi