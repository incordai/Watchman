#!/usr/bin/env bash
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

# Install the automatic Watchman release sync timer on the incord.ai VPS.
# Pulls complete releases from GitHub into /opt/incord/web/dl/watchman/<ver>/
# every 5 minutes without requiring any VPS SSH secret in GitHub Actions.

set -euo pipefail

DEST_DIR="${VPS_DL_DIR:-/opt/incord/web/dl/watchman}"
SCRIPT_URL="${WATCHMAN_SYNC_SCRIPT_URL:-https://raw.githubusercontent.com/incordai/Watchman/main/scripts/sync-watchman-vps.py}"
BIN_PATH="/usr/local/bin/sync-watchman-vps.py"

command -v python3 >/dev/null 2>&1 || { echo "python3 is required" >&2; exit 1; }
command -v systemctl >/dev/null 2>&1 || { echo "systemd is required" >&2; exit 1; }

tmp_bin="$(mktemp)"
curl -fsSL "$SCRIPT_URL" -o "$tmp_bin"
install -m 755 "$tmp_bin" "$BIN_PATH"
rm -f "$tmp_bin"

mkdir -p "$DEST_DIR"

cat > /etc/systemd/system/watchman-dl-sync.service <<EOF
[Unit]
Description=Sync Watchman releases into incord.ai versioned download folders
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 ${BIN_PATH} --dest ${DEST_DIR}
StandardOutput=journal
StandardError=journal
EOF

cat > /etc/systemd/system/watchman-dl-sync.timer <<EOF
[Unit]
Description=Poll GitHub Releases every 5 minutes for Watchman direct downloads

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now watchman-dl-sync.timer
systemctl start watchman-dl-sync.service
systemctl status --no-pager watchman-dl-sync.timer || true
