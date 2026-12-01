#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"

if [ ! -d "$SDK" ]; then
  echo "ERROR: Android SDK not found. Set ANDROID_HOME or ANDROID_SDK_ROOT." >&2
  exit 1
fi

# Auto-detect latest installed build-tools & compile platform (compatible with macOS & GitHub Actions)
BUILD_TOOLS="${ANDROID_BUILD_TOOLS_DIR:-$(ls -d "$SDK/build-tools/"* 2>/dev/null | sort -V | tail -n 1)}"
ANDROID_JAR="${ANDROID_PLATFORM_JAR:-$(ls -d "$SDK/platforms/android-"*/android.jar 2>/dev/null | sort -V | tail -n 1)}"

if [ -z "$BUILD_TOOLS" ] || [ ! -x "$BUILD_TOOLS/aapt2" ]; then
  echo "ERROR: Android build-tools (aapt2/d8/zipalign/apksigner) not found under $SDK/build-tools" >&2
  exit 1
fi
if [ -z "$ANDROID_JAR" ] || [ ! -f "$ANDROID_JAR" ]; then
  echo "ERROR: android.jar not found under $SDK/platforms" >&2
  exit 1
fi

# Load single-source version metadata
# shellcheck disable=SC1091
source "$DIR/version.properties"
APP_ID="${APP_ID:-dev.agyremote.app}"
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-1.0.0}"

WORK="$DIR/build"
DIST="$DIR/dist"
OUT_APK="${AGY_APK_OUT:-$DIST/agy-remote-v${VERSION_NAME}.apk}"

rm -rf "$WORK"
mkdir -p "$WORK/gen" "$WORK/classes" "$WORK/dex" "$DIST"

# Signing config: use env vars for release builds, or ephemeral debug keystore in build/ for local dev
if [ -n "${AGY_KEYSTORE_PATH:-}" ] && [ -f "${AGY_KEYSTORE_PATH}" ]; then
  KEYSTORE="$AGY_KEYSTORE_PATH"
  KEY_ALIAS="${AGY_KEY_ALIAS:?AGY_KEY_ALIAS is required when AGY_KEYSTORE_PATH is set}"
  STORE_PASS="${AGY_KEYSTORE_PASS:?AGY_KEYSTORE_PASS is required when AGY_KEYSTORE_PATH is set}"
  KEY_PASS="${AGY_KEY_PASS:-$STORE_PASS}"
  SIGN_MODE="release"
else
  KEYSTORE="$WORK/debug-ephemeral.keystore"
  KEY_ALIAS="agydebug"
  STORE_PASS="android-debug-ephemeral"
  KEY_PASS="$STORE_PASS"
  SIGN_MODE="ephemeral-debug"
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass "$STORE_PASS" \
    -keypass "$KEY_PASS" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 3650 \
    -dname "CN=AGYRemote Debug,O=AGYRemote,C=CN" >/dev/null 2>&1
fi

# Generate BuildConfig.java so Java code shares version metadata from version.properties
PKG_PATH="${APP_ID//.//}"
mkdir -p "$WORK/gen/$PKG_PATH"
cat > "$WORK/gen/$PKG_PATH/BuildConfig.java" <<EOF
package ${APP_ID};

public final class BuildConfig {
    public static final String APPLICATION_ID = "${APP_ID}";
    public static final int VERSION_CODE = ${VERSION_CODE};
    public static final String VERSION_NAME = "${VERSION_NAME}";
    private BuildConfig() {}
}
EOF

echo "Building AGY Remote v${VERSION_NAME} (code=${VERSION_CODE}, sign=${SIGN_MODE})"
echo "  build-tools: $BUILD_TOOLS"
echo "  platform:    $ANDROID_JAR"

"$BUILD_TOOLS/aapt2" compile --dir "$DIR/res" -o "$WORK/res.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$WORK/unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$DIR/AndroidManifest.xml" \
  --min-sdk-version 26 \
  --target-sdk-version 35 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --java "$WORK/gen" \
  "$WORK/res.zip"

find "$DIR/src" "$WORK/gen" -name "*.java" > "$WORK/java_sources.txt"
javac --release 11 \
  -classpath "$ANDROID_JAR" \
  -d "$WORK/classes" \
  @"$WORK/java_sources.txt"

find "$WORK/classes" -name "*.class" > "$WORK/class_list.txt"
"$BUILD_TOOLS/d8" \
  --min-api 26 \
  --lib "$ANDROID_JAR" \
  --output "$WORK/dex" \
  $(cat "$WORK/class_list.txt")

cp "$WORK/unsigned.apk" "$WORK/with_dex.apk"
(cd "$WORK/dex" && zip -q -u "$WORK/with_dex.apk" classes.dex)

"$BUILD_TOOLS/zipalign" -f -p 4 "$WORK/with_dex.apk" "$WORK/aligned.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$STORE_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out "$OUT_APK" \
  "$WORK/aligned.apk"

"$BUILD_TOOLS/apksigner" verify --print-certs "$OUT_APK" | head -n 6
ls -lh "$OUT_APK"
