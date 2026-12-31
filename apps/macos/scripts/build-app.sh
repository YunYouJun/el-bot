#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$APP_DIR/../.." && pwd)"

CONFIG="release"
OPEN_AFTER="0"
INSTALL_APP="0"
for arg in "$@"; do
  case "$arg" in
    --debug) CONFIG="debug" ;;
    --open) OPEN_AFTER="1" ;;
    --install) INSTALL_APP="1" ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

# Swift Build can record the deployment target as the linked SDK, which makes
# AppKit use the legacy appearance even when compiling with the latest SDK.
MIN_MACOS="14.0"
SDK_VERSION="$(xcrun --sdk macosx --show-sdk-version)"
APP_VERSION="$(node -p "JSON.parse(require('node:fs').readFileSync(process.argv[1],'utf8')).version || '0.1.0'" "$APP_DIR/package.json" 2>/dev/null || echo "0.1.0")"
BUILD_ARGS=(
  -c "$CONFIG" --package-path "$APP_DIR"
  -Xlinker -platform_version -Xlinker macos -Xlinker "$MIN_MACOS" -Xlinker "$SDK_VERSION"
)
swift build "${BUILD_ARGS[@]}"
BIN_PATH="$(swift build "${BUILD_ARGS[@]}" --show-bin-path)/ElBotConsole"

rm -rf "$APP_DIR/build/ElBotConsole.app"
BUNDLE_DIR="$APP_DIR/build/ElBot.app"
rm -rf "$BUNDLE_DIR"
mkdir -p "$BUNDLE_DIR/Contents/MacOS" "$BUNDLE_DIR/Contents/Resources"
cp "$BIN_PATH" "$BUNDLE_DIR/Contents/MacOS/ElBot"
chmod +x "$BUNDLE_DIR/Contents/MacOS/ElBot"

HAS_LAYERED_ICON="0"
ICON_PLIST=""
if [[ -d "$APP_DIR/Icons/ElBot.icon" ]]; then
  xcrun actool "$APP_DIR/Icons/ElBot.icon" \
    --compile "$BUNDLE_DIR/Contents/Resources" \
    --output-format human-readable-text \
    --platform macosx \
    --target-device mac \
    --minimum-deployment-target "$MIN_MACOS" \
    --app-icon ElBot \
    --output-partial-info-plist "$APP_DIR/build/icon.plist"
  cp "$APP_DIR/Icons/icon.icns" "$BUNDLE_DIR/Contents/Resources/icon.icns"
  ICON_PLIST=$'  <key>CFBundleIconName</key>\n  <string>ElBot</string>\n  <key>CFBundleIconFile</key>\n  <string>icon.icns</string>'
  HAS_LAYERED_ICON="1"
else
  ICON_SRC="$APP_DIR/Resources/ElBot.icns"
  if [[ ! -f "$ICON_SRC" ]]; then
    ICON_SRC="$APP_DIR/Icons/icon.icns"
  fi
  if [[ -f "$ICON_SRC" ]]; then
    cp "$ICON_SRC" "$BUNDLE_DIR/Contents/Resources/ElBot.icns"
    ICON_PLIST=$'  <key>CFBundleIconFile</key>\n  <string>ElBot.icns</string>'
  fi
fi

cat > "$BUNDLE_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleLocalizations</key>
  <array>
    <string>zh-Hans</string>
    <string>en</string>
  </array>
  <key>CFBundleDisplayName</key>
  <string>el-bot</string>
  <key>CFBundleExecutable</key>
  <string>ElBot</string>
  <key>CFBundleIdentifier</key>
  <string>cn.elpsy.el-bot.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>ElBot</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
${ICON_PLIST}
  <key>LSMinimumSystemVersion</key>
  <string>${MIN_MACOS}</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
  <key>ElBotRepoRoot</key>
  <string>${REPO_ROOT}</string>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$BUNDLE_DIR"
codesign --verify --deep --strict "$BUNDLE_DIR"
if [[ "$HAS_LAYERED_ICON" == "1" ]]; then
  node "$REPO_ROOT/scripts/check-macos-icon.mjs" "$BUNDLE_DIR"
fi
touch "$BUNDLE_DIR"
echo "Built: $BUNDLE_DIR"

TARGET_BUNDLE="$BUNDLE_DIR"
if [[ "$INSTALL_APP" == "1" ]]; then
  INSTALL_DIR="${HOME}/Applications"
  mkdir -p "$INSTALL_DIR"
  TARGET_BUNDLE="${INSTALL_DIR}/ElBot.app"
  # Only restart the UI shell; never stop the headless `el-bot daemon`.
  pkill -x ElBot 2>/dev/null || true
  sleep 0.25
  rm -rf "$TARGET_BUNDLE"
  ditto "$BUNDLE_DIR" "$TARGET_BUNDLE"
  touch "$TARGET_BUNDLE"
  echo "Installed: $TARGET_BUNDLE"
fi

if [[ "$OPEN_AFTER" == "1" ]]; then
  if [[ "$INSTALL_APP" != "1" ]]; then
    # Only restart the UI shell; never stop the headless `el-bot daemon`.
    pkill -x ElBot 2>/dev/null || true
    sleep 0.25
  fi
  open "$TARGET_BUNDLE"
fi
