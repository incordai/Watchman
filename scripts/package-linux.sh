#!/usr/bin/env bash
# Cross-platform Watchman-RUST Linux AppDir & tarball packager
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

cargo build --release --bin watchman --bin watchman-cli

STAGE="$ROOT/dist/Watchman.AppDir"
rm -rf "$STAGE"
mkdir -p "$STAGE/usr/bin" "$STAGE/usr/share/applications"

cp "$ROOT/target/release/watchman" "$STAGE/usr/bin/watchman"
cp "$ROOT/target/release/watchman-cli" "$STAGE/usr/bin/watchman-cli"
chmod +x "$STAGE/usr/bin/watchman" "$STAGE/usr/bin/watchman-cli"

cat > "$STAGE/usr/share/applications/incord-watchman.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Watchman
Comment=Native Pure-Rust AI Workspace
Exec=watchman
Categories=Development;Utility;
Terminal=false
DESKTOP

TARBALL="$ROOT/dist/watchman-rust-linux-x86_64.tar.gz"
tar -C "$ROOT/dist" -czf "$TARBALL" Watchman.AppDir
sha256sum "$TARBALL" > "$ROOT/dist/watchman-rust-linux-x86_64.sha256"
echo "Packaged: $TARBALL"
