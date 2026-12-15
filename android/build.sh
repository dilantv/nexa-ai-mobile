#!/usr/bin/env bash
# NEXA AI MOBILE - deterministic APK build (portable: Termux + CI).
# Usage:  NEXA_APP_URL="https://your-app.example" bash android/build.sh
# Env overrides: ANDROID_HOME, ANDROID_JAR, AAPT2, D8, APKSIGNER,
#                KEYSTORE_BASE64, KEYSTORE_PASSWORD
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$ROOT/.." && pwd)"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
APP_URL="${NEXA_APP_URL:-}"
VERSION_NAME="1.3.0"
VERSION_CODE="4"
OUT="$ROOT/out"
DIST="$REPO/dist"
PKG_DIR="$ROOT/java/ai/nexa/mobile"
KEYS="$ROOT/keys"

# --- resolve platform android.jar (highest available unless overridden) ---
PLATFORM="${ANDROID_JAR:-}"
if [ -z "$PLATFORM" ]; then
  PLATFORM="$(ls -d "$SDK"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1 || true)"
fi
[ -f "$PLATFORM" ] || { echo "android.jar not found (set ANDROID_JAR or install a platform)"; exit 1; }

# --- resolve tools: env override -> PATH -> SDK build-tools ---
pick() { # pick <envval> <name> 
  if [ -n "${1:-}" ]; then echo "$1"; return; fi
  local p; p="$(command -v "$2" 2>/dev/null || true)"
  if [ -n "$p" ]; then echo "$p"; return; fi
  ls "$SDK"/build-tools/*/"$2" 2>/dev/null | sort -V | tail -1 || true
}
AAPT2="$(pick "${AAPT2:-}" aapt2)"
D8="$(pick "${D8:-}" d8)"
APKSIGNER="$(pick "${APKSIGNER:-}" apksigner)"

echo "==> toolchain"
echo "    aapt2:     ${AAPT2:-MISSING}"
echo "    d8:        ${D8:-MISSING}"
echo "    apksigner: ${APKSIGNER:-MISSING}"
echo "    platform:  $PLATFORM"
[ -n "$AAPT2" ] || { echo "aapt2 missing"; exit 1; }
[ -n "$D8" ] || { echo "d8 missing"; exit 1; }
[ -n "$APKSIGNER" ] || { echo "apksigner missing"; exit 1; }

rm -rf "$OUT"; mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex" "$DIST" "$PKG_DIR" "$ROOT/assets"

# 1. Generate Config.java + assets/config.json with the baked-in URL
cat > "$PKG_DIR/Config.java" <<EOF
package ai.nexa.mobile;
public final class Config {
    public static final String APP_URL = "${APP_URL}";
    public static boolean hostMatches(android.net.Uri u) {
        try { String h = u.getHost(); return h != null && APP_URL.contains(h); }
        catch (Exception e) { return false; }
    }
}
EOF
printf '{"url":"%s"}\n' "${APP_URL}" > "$ROOT/assets/config.json"

# 2. Compile resources
echo "==> aapt2 compile"
"$AAPT2" compile --dir "$ROOT/res" -o "$OUT/compiled-res.zip"

# 3. Link resources + manifest + assets -> base.apk (no dex yet)
echo "==> aapt2 link"
"$AAPT2" link \
  -o "$OUT/base.apk" \
  -I "$PLATFORM" \
  --manifest "$ROOT/AndroidManifest.xml" \
  -A "$ROOT/assets" \
  --java "$OUT/gen" \
  --min-sdk-version 24 \
  --target-sdk-version 36 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --auto-add-overlay \
  "$OUT/compiled-res.zip"

# 4. Compile Java
echo "==> javac"
javac -encoding UTF-8 -source 17 -target 17 -classpath "$PLATFORM" -d "$OUT/classes" \
  $(find "$ROOT/java" "$OUT/gen" -name '*.java')

# 5. Dex
echo "==> d8"
"$D8" --lib "$PLATFORM" --min-api 24 --release --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')

# 6. Merge classes.dex into the APK
echo "==> merge dex"
python3 "$ROOT/tools/add_dex.py" "$OUT/base.apk" "$OUT/dex/classes.dex" "$OUT/unaligned.apk"

# 7. Align (portable Python zipalign)
echo "==> zipalign"
python3 "$ROOT/tools/zipalign.py" "$OUT/unaligned.apk" "$OUT/aligned.apk" 4

# 8. Signing material: CI secret OR locally generated keystore
ALIAS="nexa"
if [ -n "${KEYSTORE_BASE64:-}" ]; then
  echo "==> using keystore from KEYSTORE_BASE64"
  mkdir -p "$KEYS"; chmod 700 "$KEYS"
  printf '%s' "$KEYSTORE_BASE64" | base64 -d > "$KEYS/ci.jks"
  KS="$KEYS/ci.jks"
  PW="${KEYSTORE_PASSWORD:?KEYSTORE_PASSWORD required with KEYSTORE_BASE64}"
else
  KS="$KEYS/nexa-release.jks"
  PWFILE="$KEYS/keystore.password"
  if [ ! -f "$KS" ]; then
    echo "==> generating release keystore"
    mkdir -p "$KEYS"; chmod 700 "$KEYS"
    PW="$(head -c 32 /dev/urandom | base64 | tr -d '\n=+/' | cut -c1-28)"
    printf '%s' "$PW" > "$PWFILE"; chmod 600 "$PWFILE"
    keytool -genkeypair -v -keystore "$KS" -alias "$ALIAS" \
      -keyalg RSA -keysize 4096 -validity 10950 \
      -storepass "$PW" -keypass "$PW" \
      -dname "CN=NEXA AI MOBILE, O=NEXA, OU=Mobile, C=US" >/dev/null 2>&1
    echo "    keystore: $KS  password: $PWFILE (BACK THIS UP)"
  fi
  PW="$(cat "$PWFILE")"
fi

# 9. Sign
echo "==> apksigner"
APK="$DIST/nexa-ai-mobile-${VERSION_NAME}.apk"
"$APKSIGNER" sign \
  --ks "$KS" --ks-key-alias "$ALIAS" \
  --ks-pass "pass:$PW" --key-pass "pass:$PW" \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --out "$APK" "$OUT/aligned.apk"

# 10. Verify
echo "==> apksigner verify"
"$APKSIGNER" verify --verbose --print-certs "$APK" | sed -n '1,8p'
echo "APK: $APK"
ls -la "$APK"