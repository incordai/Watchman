#!/usr/bin/env bash
# Cross-platform Watchman-RUST macOS .app / .dmg packager
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

cargo build --release --bin watchman --bin watchman-cli

APP_DIR="$ROOT/dist/Watchman.app"
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

cp "$ROOT/target/release/watchman" "$APP_DIR/Contents/MacOS/Watchman"
cp "$ROOT/target/release/watchman-cli" "$APP_DIR/Contents/MacOS/watchman-cli"
chmod +x "$APP_DIR/Contents/MacOS/Watchman" "$APP_DIR/Contents/MacOS/watchman-cli"
if [ -f "$ROOT/apps/watchman-desktop/icons/icon.icns" ]; then
  cp "$ROOT/apps/watchman-desktop/icons/icon.icns" "$APP_DIR/Contents/Resources/icon.icns"
fi

cat > "$APP_DIR/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Watchman</string>
  <key>CFBundleDisplayName</key><string>Watchman</string>
  <key>CFBundleIdentifier</key><string>ai.incord.watchman</string>
  <key>CFBundleExecutable</key><string>Watchman</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundleVersion</key><string>1.0.9</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

if command -v hdiutil >/dev/null 2>&1; then
  DMG="$ROOT/dist/watchman-rust-macos.dmg"
  rm -f "$DMG"
  hdiutil create -volname "Watchman" -srcfolder "$APP_DIR" -ov -format UDZO "$DMG"
  echo "Packaged: $DMG"
else
  echo "Packaged app bundle: $APP_DIR"
fi
