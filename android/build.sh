#!/usr/bin/env bash
# NEXA AI MOBILE - deterministic APK build.
# Uses Termux-provided (aarch64) aapt2/d8/apksigner + a Python zipalign.
# Usage:  NEXA_APP_URL="https://your-app.example" bash android/build.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$ROOT/.." && pwd)"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
PLATFORM="$SDK/platforms/android-36/android.jar"
AAPT2="$(command -v aapt2)"
D8="$(command -v d8)"
APKSIGNER="$(command -v apksigner)"
APP_URL="${NEXA_APP_URL:-}"
VERSION_NAME="1.0.0"
VERSION_CODE="1"
OUT="$ROOT/out"
DIST="$REPO/dist"
PKG_DIR="$ROOT/java/ai/nexa/mobile"

echo "==> toolchain"
echo "    aapt2:     $AAPT2"
echo "    d8:        $D8"
echo "    apksigner: $APKSIGNER"
echo "    platform:  $PLATFORM"
[ -n "$AAPT2" ] || { echo "aapt2 missing (pkg install aapt2)"; exit 1; }
[ -n "$D8" ] || { echo "d8 missing (pkg install d8)"; exit 1; }
[ -n "$APKSIGNER" ] || { echo "apksigner missing"; exit 1; }
[ -f "$PLATFORM" ] || { echo "android.jar not found: $PLATFORM"; exit 1; }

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

# 7. Align (Python zipalign)
echo "==> zipalign"
python3 "$ROOT/tools/zipalign.py" "$OUT/unaligned.apk" "$OUT/aligned.apk" 4

# 8. Keystore (generated once, never committed)
KEYS="$ROOT/keys"
KS="$KEYS/nexa-release.jks"
PWFILE="$KEYS/keystore.password"
ALIAS="nexa"
if [ ! -f "$KS" ]; then
  echo "==> generating release keystore"
  mkdir -p "$KEYS"; chmod 700 "$KEYS"
  PW="$(head -c 32 /dev/urandom | base64 | tr -d '\n=+/' | cut -c1-28)"
  printf '%s' "$PW" > "$PWFILE"; chmod 600 "$PWFILE"
  keytool -genkeypair -v -keystore "$KS" -alias "$ALIAS" \
    -keyalg RSA -keysize 4096 -validity 10950 \
    -storepass "$PW" -keypass "$PW" \
    -dname "CN=NEXA AI MOBILE, O=NEXA, OU=Mobile, C=US" >/dev/null 2>&1
  echo "    keystore: $KS"
  echo "    password: $PWFILE   (BACK THIS UP - losing it blocks future updates)"
fi
PW="$(cat "$PWFILE")"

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
"$APKSIGNER" verify --verbose --print-certs "$APK" | sed -n '1,14p'
echo
echo "APK: $APK"
ls -la "$APK"
