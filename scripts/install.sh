#!/usr/bin/env bash
# NEXA AI MOBILE - environment check (non-destructive). Prints what is present.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
ok(){ printf "  %-28s %s\n" "$1" "${2:-ok}"; }
echo "== runtime =="
ok "node" "$(node -v 2>/dev/null || echo MISSING)"
ok "npm" "$(npm -v 2>/dev/null || echo MISSING)"
echo "== android tooling (APK build) =="
ok "aapt2" "$(command -v aapt2 >/dev/null && echo present || echo missing)"
ok "d8" "$(command -v d8 >/dev/null && echo present || echo missing)"
ok "apksigner" "$(command -v apksigner >/dev/null && echo present || echo missing)"
ok "android.jar" "$([ -f "${ANDROID_HOME:-$HOME/android-sdk}/platforms/android-36/android.jar" ] && echo present || echo missing)"
echo "== Termux:API (voice + Android integrations) =="
for b in termux-tts-speak termux-speech-to-text termux-microphone-record termux-notification termux-clipboard-get termux-clipboard-set; do
  ok "$b" "$(command -v $b >/dev/null && echo present || echo 'missing (pkg install termux-api + Termux:API app)')"
done
echo "== optional services =="
ok "cloudflared" "$(command -v cloudflared >/dev/null && echo present || echo 'missing (public URL needs it)')"
ok "omniroute" "$(command -v omniroute >/dev/null && echo present || echo optional)"
echo "== next =="
echo "  npm test            # run the test suite"
echo "  bash scripts/nexa-start.sh"
echo "  NEXA_APP_URL=<url> bash android/build.sh   # build the APK"