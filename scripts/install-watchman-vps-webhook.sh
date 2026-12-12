#!/usr/bin/env bash
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

# Install the event-driven GitHub release webhook listener on the incord.ai VPS
# (127.0.0.1:9199 behind Caddy /_hook/watchman-release), patch Caddyfile safely,
# and disable periodic 5-minute polling on watchman-dl-sync.timer.
#
# Reads WATCHMAN_WEBHOOK_SECRET from environment (or stdin when "-" is absent)
# and saves it only to /etc/incord/watchman-webhook.secret (chmod 600).

set -euo pipefail

DEST_DIR="${VPS_DL_DIR:-/opt/incord/web/dl/watchman}"
SYNC_URL="${WATCHMAN_SYNC_SCRIPT_URL:-https://raw.githubusercontent.com/incordai/Watchman/main/scripts/sync-watchman-vps.py}"
HOOK_URL="${WATCHMAN_WEBHOOK_SCRIPT_URL:-https://raw.githubusercontent.com/incordai/Watchman/main/scripts/watchman-release-webhook.py}"
SYNC_BIN="/usr/local/bin/sync-watchman-vps.py"
HOOK_BIN="/usr/local/bin/watchman-release-webhook.py"
SECRET_FILE="/etc/incord/watchman-webhook.secret"
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"

command -v python3 >/dev/null 2>&1 || { echo "python3 is required" >&2; exit 1; }
command -v systemctl >/dev/null 2>&1 || { echo "systemd is required" >&2; exit 1; }
command -v caddy >/dev/null 2>&1 || { echo "caddy is required" >&2; exit 1; }

if [ -z "${WATCHMAN_WEBHOOK_SECRET:-}" ]; then
  echo "WATCHMAN_WEBHOOK_SECRET env var is required" >&2
  exit 1
fi

install -d -m 700 /etc/incord
umask 077
printf '%s\n' "$WATCHMAN_WEBHOOK_SECRET" > "$SECRET_FILE"
chmod 600 "$SECRET_FILE"
unset WATCHMAN_WEBHOOK_SECRET

tmp_sync="$(mktemp)"
curl -fsSL "$SYNC_URL" -o "$tmp_sync"
install -m 755 "$tmp_sync" "$SYNC_BIN"
rm -f "$tmp_sync"

tmp_hook="$(mktemp)"
curl -fsSL "$HOOK_URL" -o "$tmp_hook"
install -m 755 "$tmp_hook" "$HOOK_BIN"
rm -f "$tmp_hook"

mkdir -p "$DEST_DIR"

cat > /etc/systemd/system/watchman-dl-sync.service <<EOF
[Unit]
Description=Sync Watchman releases into incord.ai versioned download folders
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 ${SYNC_BIN} --dest ${DEST_DIR}
StandardOutput=journal
StandardError=journal
EOF

cat > /etc/systemd/system/watchman-dl-webhook.service <<EOF
[Unit]
Description=Watchman GitHub release webhook listener (zero-poll download trigger)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 ${HOOK_BIN} --secret-file ${SECRET_FILE}
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

# Idempotently add route /_hook/watchman-release inside incord.ai Caddy block.
# Using `route` ensures reverse_proxy runs immediately without try_files interference.
cp "$CADDYFILE" "${CADDYFILE}.bak.$(date +%s)"
python3 - "$CADDYFILE" <<'PY'
import sys
from pathlib import Path

caddy_path = Path(sys.argv[1])
text = caddy_path.read_text(encoding="utf-8")
if "/_hook/watchman-release" in text:
    print("Caddyfile already routes /_hook/watchman-release")
    sys.exit(0)

marker = "incord.ai, www.incord.ai {"
idx = text.find(marker)
if idx < 0:
    raise SystemExit(f"Could not find {marker!r} in {caddy_path}")

insert_after = text.find("\n", idx) + 1
snippet = (
    "\troute /_hook/watchman-release {\n"
    "\t\treverse_proxy 127.0.0.1:9199\n"
    "\t}\n"
)
caddy_path.write_text(text[:insert_after] + snippet + text[insert_after:], encoding="utf-8")
print("Patched Caddyfile with route /_hook/watchman-release")
PY

caddy validate --config "$CADDYFILE" --adapter caddyfile
systemctl daemon-reload
systemctl disable --now watchman-dl-sync.timer 2>/dev/null || true
systemctl enable --now watchman-dl-webhook.service
systemctl restart watchman-dl-webhook.service
systemctl reload caddy
systemctl status --no-pager watchman-dl-webhook.service | head -n 12
