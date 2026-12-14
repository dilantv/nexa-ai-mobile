#!/usr/bin/env bash
# Keep OmniRoute running on loopback with API-key auth required.
set -uo pipefail
LOG="${NEXA_LOG_DIR:-$PREFIX/tmp/opencode}"
mkdir -p "$LOG"
while true; do
  if ! pgrep -f 'omniroute serv[e]' >/dev/null 2>&1; then
    echo "$(date -u +%FT%TZ) restarting omniroute" >> "$LOG/omniroute-supervisor.log"
    OMNIROUTE_SERVER_HOST=127.0.0.1 REQUIRE_API_KEY=true nohup omniroute serve >> "$LOG/omniroute.log" 2>&1 &
    sleep 30
  fi
  sleep 20
done
