#!/usr/bin/env bash
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0
#
# Install Watchman headless CLI + ALL 6 mandatory Watchman connectors
# (`inmem`, `insi`, `incode`, `inveda`, `inbrowse`, `inagent`) on Linux (x86_64 or aarch64).
#
# Usage:
#   ./install-watchman-linux.sh                         # download from https://incord.ai/dl
#   ./install-watchman-linux.sh --from-dir /path/to/out # install from local build directory

set -euo pipefail

DEST="${WATCHMAN_INSTALL_DIR:-$HOME/.local/bin}"
BASE_URL="${WATCHMAN_BASE_URL:-https://incord.ai/dl}"
FROM_DIR=""
UPDATE_FLAG=""

while [ $# -gt 0 ]; do
  case "$1" in
    --from-dir) FROM_DIR="$2"; shift 2 ;;
    --dest)     DEST="$2"; shift 2 ;;
    --base-url) BASE_URL="$2"; shift 2 ;;
    --update)   UPDATE_FLAG="--update"; shift 1 ;;
    -h|--help)
      echo "Usage: $0 [--from-dir <DIR>] [--dest <DIR>] [--base-url <URL>] [--update]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

ARCH_RAW="$(uname -m | tr '[:upper:]' '[:lower:]')"
case "$ARCH_RAW" in
  x86_64|amd64)  ARCH="x86_64" ;;
  aarch64|arm64) ARCH="aarch64" ;;
  *)
    echo "Unsupported Linux architecture: $ARCH_RAW" >&2
    exit 1
    ;;
esac

mkdir -p "$DEST"
TOOLS=(watchman inmem insi insbx incode incu inveda inbrowse inagent)
MISSING=()

for tool in "${TOOLS[@]}"; do
  artifact="${tool}-linux-${ARCH}"
  target="${DEST}/${tool}"
  if [ -n "$FROM_DIR" ]; then
    if [ -f "${FROM_DIR}/${artifact}" ]; then
      install -m 755 "${FROM_DIR}/${artifact}" "$target"
      echo "[ok] installed ${tool} -> ${target}"
    else
      echo "[error] mandatory binary missing: ${FROM_DIR}/${artifact}" >&2
      MISSING+=("$tool")
    fi
  else
    tmp="$(mktemp)"
    if curl -fsSL "${BASE_URL}/${artifact}" -o "$tmp" 2>/dev/null; then
      install -m 755 "$tmp" "$target"
      rm -f "$tmp"
      echo "[ok] installed ${tool} -> ${target}"
    else
      rm -f "$tmp"
      echo "[error] mandatory binary unavailable: ${BASE_URL}/${artifact}" >&2
      MISSING+=("$tool")
    fi
  fi
done

if [ "${#MISSING[@]}" -gt 0 ]; then
  echo "ERROR: Missing mandatory Watchman binaries: ${MISSING[*]}" >&2
  exit 1
fi

echo ""
echo "Installed Watchman headless suite into: $DEST"
if ! printf '%s' ":$PATH:" | grep -q ":${DEST}:"; then
  echo "Add to your shell profile: export PATH=\"${DEST}:\$PATH\""
fi
"${DEST}/watchman" install-connectors ${UPDATE_FLAG:+$UPDATE_FLAG} >/dev/null 2>&1 || true
"${DEST}/watchman" setup --json >/dev/null 2>&1 || true
"${DEST}/watchman" status
echo ""
echo "Next step for Guard & Proxy alerts on your phone (free incord.ai account):"
echo "  watchman login && watchman pair"
