#!/usr/bin/env bash
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0
#
# Canonical FULL production macOS build & install script for Watchman.app.
# Always stages `inmem` through `npm run stage:engine` so `src-tauri/memory-engine.json`
# enforces `--features owner_push,gpu-metal` AND verifies all 18 binary markers
# (including Web Push and Apple Metal GPU acceleration) before bundling.

set -euo pipefail

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=6144}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PROJECTS_DIR="${PROJECTS_DIR:-$(cd "$ROOT/.." && pwd)}"
APP_DEST="/Applications/Watchman.app"
TRIPLE="$(rustc -vV | awk '/^host:/ { print $2 }')"

echo "=== 1. Syncing Watchman source (skip with SKIP_GIT_SYNC=1) ==="
if [ "${SKIP_GIT_SYNC:-0}" != "1" ]; then
  if ! git remote get-url origin >/dev/null 2>&1; then
    git remote add origin https://github.com/incordai/Watchman.git
  fi
  git fetch origin main --depth=20
  git reset --hard origin/main
fi
git log -1 --oneline

echo "=== 2. Checking npm dependencies ==="
if [ ! -d node_modules ] || ! cmp -s package-lock.json node_modules/.package-lock.json 2>/dev/null; then
  npm ci
fi

echo "=== 3. Staging inmem via official stage:engine (enforces owner_push,gpu-metal + all 18 markers) ==="
if [ -z "${INCORD_ENGINE_SRC:-}" ]; then
  if [ -d "$PROJECTS_DIR/Inmem" ]; then
    export INCORD_ENGINE_SRC="$PROJECTS_DIR/Inmem"
  elif [ -d "$PROJECTS_DIR/inmem" ]; then
    export INCORD_ENGINE_SRC="$PROJECTS_DIR/inmem"
  fi
fi
npm run stage:engine

echo "=== 4. Staging web-reader & remaining production sidecars ($TRIPLE) ==="
mkdir -p src-tauri/binaries
npm run stage:web-reader
for BIN in insi mailpit gitleaks trivy insbx incode incu inagent inveda; do
  SRC=""
  if [ "$BIN" = "inagent" ] && [ -x "$PROJECTS_DIR/inagent/target/release/inagent" ]; then
    SRC="$PROJECTS_DIR/inagent/target/release/inagent"
  elif [ "$BIN" = "insi" ] && [ -x "$PROJECTS_DIR/insi/target/release/insi" ]; then
    SRC="$PROJECTS_DIR/insi/target/release/insi"
  elif [ "$BIN" = "incode" ] && [ -x "$PROJECTS_DIR/incord-code/target/release/incode" ]; then
    SRC="$PROJECTS_DIR/incord-code/target/release/incode"
  elif [ "$BIN" = "incu" ] && [ -x "$PROJECTS_DIR/incord-code/target/release/incu" ]; then
    SRC="$PROJECTS_DIR/incord-code/target/release/incu"
  elif [ "$BIN" = "inveda" ] && [ -x "$PROJECTS_DIR/inveda/target/release/inveda" ]; then
    SRC="$PROJECTS_DIR/inveda/target/release/inveda"
  elif [ -x "$APP_DEST/Contents/MacOS/$BIN" ]; then
    SRC="$APP_DEST/Contents/MacOS/$BIN"
  fi
  if [ -n "$SRC" ]; then
    cp -f "$SRC" "src-tauri/binaries/${BIN}-${TRIPLE}"
    chmod +x "src-tauri/binaries/${BIN}-${TRIPLE}"
    echo "  staged ${BIN}-${TRIPLE} from $SRC ($(du -h "src-tauri/binaries/${BIN}-${TRIPLE}" | awk '{print $1}'))"
  else
    echo "  ERROR: missing sidecar binary $BIN (expected in $APP_DEST/Contents/MacOS/$BIN or source target)" >&2
    exit 1
  fi
done

echo "=== 5. Preserving whiteboard & voice resources ==="
if [ -d "$APP_DEST/Contents/Resources/whiteboard/dist" ] && [ ! -d "src-tauri/resources/whiteboard/dist" ]; then
  mkdir -p src-tauri/resources/whiteboard
  cp -a "$APP_DEST/Contents/Resources/whiteboard/." src-tauri/resources/whiteboard/
fi
if [ -d "$APP_DEST/Contents/Resources/voice" ] && [ ! -f "src-tauri/resources/voice/kira.vrm" ]; then
  mkdir -p src-tauri/resources/voice
  cp -a "$APP_DEST/Contents/Resources/voice/." src-tauri/resources/voice/
fi

echo "=== 6. Building FULL production Watchman.app (CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS) ==="
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  MERGED_CONF="$(mktemp /tmp/tauri.macos.release.XXXXXX.json)"
  node -e '
    const fs = require("fs");
    const eng = JSON.parse(fs.readFileSync("src-tauri/tauri.engine.macos.conf.json", "utf8"));
    const rel = JSON.parse(fs.readFileSync("src-tauri/tauri.release.conf.json", "utf8"));
    const merged = { ...eng, ...rel, bundle: { ...(eng.bundle || {}), ...(rel.bundle || {}) }, plugins: { ...(eng.plugins || {}), ...(rel.plugins || {}) } };
    fs.writeFileSync(process.argv[1], JSON.stringify(merged, null, 2));
  ' "$MERGED_CONF"
  npx tauri build --bundles app,dmg --config "$MERGED_CONF"
  rm -f "$MERGED_CONF"
else
  MERGED_CONF="$(mktemp /tmp/tauri.macos.local.XXXXXX.json)"
  node -e '
    const fs = require("fs");
    const eng = JSON.parse(fs.readFileSync("src-tauri/tauri.engine.macos.conf.json", "utf8"));
    const rel = JSON.parse(fs.readFileSync("src-tauri/tauri.release.conf.json", "utf8"));
    const merged = { ...eng, plugins: { ...(eng.plugins || {}), ...(rel.plugins || {}) } };
    fs.writeFileSync(process.argv[1], JSON.stringify(merged, null, 2));
  ' "$MERGED_CONF"
  npx tauri build --bundles app --config "$MERGED_CONF"
  rm -f "$MERGED_CONF"
fi

NEW_APP="$ROOT/target/release/bundle/macos/Watchman.app"
if [ ! -d "$NEW_APP" ]; then
  NEW_APP="$ROOT/src-tauri/target/release/bundle/macos/Watchman.app"
fi
echo "Built full production app at: $NEW_APP"

if [ -x "$ROOT/target/release/watchman-cli" ]; then
  cp -f "$ROOT/target/release/watchman-cli" "$NEW_APP/Contents/MacOS/watchman-cli"
  chmod +x "$NEW_APP/Contents/MacOS/watchman-cli"
elif [ -x "$APP_DEST/Contents/MacOS/watchman-cli" ]; then
  cp -f "$APP_DEST/Contents/MacOS/watchman-cli" "$NEW_APP/Contents/MacOS/watchman-cli"
  chmod +x "$NEW_APP/Contents/MacOS/watchman-cli"
fi

# Package incu inside a dedicated LSBackgroundOnly helper bundle so macOS
# LaunchServices never spawns a duplicate "Watchman" Dock icon when incu starts.
if [ -x "$NEW_APP/Contents/MacOS/incu" ]; then
  INCU_HELPER="$NEW_APP/Contents/Helpers/IncuHelper.app/Contents"
  mkdir -p "$INCU_HELPER/MacOS"
  cp -f "$NEW_APP/Contents/MacOS/incu" "$INCU_HELPER/MacOS/incu"
  chmod +x "$INCU_HELPER/MacOS/incu"
  cat > "$INCU_HELPER/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>incu</string>
  <key>CFBundleIdentifier</key>
  <string>ai.incord.watchman.incu-helper</string>
  <key>CFBundleName</key>
  <string>IncuHelper</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSBackgroundOnly</key>
  <true/>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
PLIST
fi

if [ -n "${WATCHMAN_RELEASE_EXPORT_DIR:-}" ]; then
  mkdir -p "$WATCHMAN_RELEASE_EXPORT_DIR"
  VERSION="$(node -p "require('./package.json').version")"
  for f in "$ROOT/target/release/bundle/dmg/"*.dmg "$ROOT/src-tauri/target/release/bundle/dmg/"*.dmg; do
    [ -f "$f" ] && cp -f "$f" "$WATCHMAN_RELEASE_EXPORT_DIR/Watchman_${VERSION}_aarch64.dmg"
  done
  for f in "$ROOT/target/release/bundle/macos/"*.app.tar.gz "$ROOT/src-tauri/target/release/bundle/macos/"*.app.tar.gz; do
    if [ -f "$f" ]; then
      cp -f "$f" "$WATCHMAN_RELEASE_EXPORT_DIR/Watchman_${VERSION}_aarch64.app.tar.gz"
      [ -f "${f}.sig" ] && cp -f "${f}.sig" "$WATCHMAN_RELEASE_EXPORT_DIR/Watchman_${VERSION}_aarch64.app.tar.gz.sig"
    fi
  done
  ls -lh "$WATCHMAN_RELEASE_EXPORT_DIR"
fi

if [ "${SKIP_INSTALL:-0}" = "1" ]; then
  echo "=== 7. SKIP_INSTALL=1 set — cleaning staged binaries & build duplicate without touching $APP_DEST ==="
  LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  for DUP in \
    "$ROOT/target/release/bundle/macos/Watchman.app" \
    "$ROOT/src-tauri/target/release/bundle/macos/Watchman.app"
  do
    if [ -e "$DUP" ]; then
      "$LSREG" -u "$DUP" 2>/dev/null || true
      rm -rf "$DUP"
    fi
  done
  rm -rf "$ROOT/src-tauri/binaries"
  echo "Release artifacts exported; existing $APP_DEST preserved untouched."
  exit 0
fi

echo "=== 7. Installing clean $APP_DEST & removing duplicates ==="
pkill -f '/Watchman\.app/Contents/MacOS/watchman' 2>/dev/null || true
pkill -f '/incu http' 2>/dev/null || true
pkill -f '/inagent serve' 2>/dev/null || true
pkill -f '/web-reader .*api' 2>/dev/null || true
sleep 2

rm -rf "${APP_DEST}.bak"
if [ -d "$APP_DEST" ]; then
  mv "$APP_DEST" "${APP_DEST}.bak"
fi
cp -R "$NEW_APP" "$APP_DEST"
codesign --force --deep --sign - "$APP_DEST"
rm -rf "${APP_DEST}.bak"

LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
for DUP in \
  "$ROOT/target/release/bundle/macos/Watchman.app" \
  "$ROOT/src-tauri/target/release/bundle/macos/Watchman.app" \
  "$HOME/Applications/Watchman.app"
do
  if [ -e "$DUP" ]; then
    "$LSREG" -u "$DUP" 2>/dev/null || true
    rm -rf "$DUP"
    echo "  removed duplicate: $DUP"
  fi
done
rm -rf "$ROOT/src-tauri/binaries"
"$LSREG" -f "$APP_DEST" 2>/dev/null || true

echo "=== 8. Restarting launchd inmem & launching single $APP_DEST ==="
UID_NUM="$(id -u)"
launchctl kickstart -k "gui/${UID_NUM}/ai.incord.inmem" 2>/dev/null || true
sleep 4
open -a "$APP_DEST"
sleep 6

echo "=== 9. Live Verification (Single App + Metal GPU STT + Health) ==="
find /Applications "$HOME/Applications" "$PROJECTS_DIR" -maxdepth 4 -name 'Watchman*.app' 2>/dev/null || true
ls -lh "$APP_DEST/Contents/MacOS/" "$APP_DEST/Contents/Resources/"
curl -s -m 8 http://127.0.0.1:9180/v1/memory/stt/status || true
echo ""
curl -s -m 5 http://127.0.0.1:9186/health || true
echo ""
curl -s -m 5 http://127.0.0.1:9187/health || true
echo ""
