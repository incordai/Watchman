#!/bin/sh
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0
#
# Pre-remove hook for Watchman .deb and .rpm packages.
# Runs ONLY on a real uninstall (never on upgrade) to disconnect coding agents,
# restore tracked git core.hooksPath entries, and stop/remove per-user services
# (inmem systemd user unit, inagent, and XDG autostart). Local memory data under
# ~/.incord/data is preserved.

set -u

# Debian/Ubuntu dpkg passes: remove | purge | upgrade | failed-upgrade | deconfigure
# RPM passes remaining package count: 0 = uninstall, >=1 = upgrade
case "${1:-}" in
  remove|purge|0)
    ;;
  *)
    exit 0
    ;;
esac

CLI_BIN=""
for candidate in /usr/bin/watchman-cli /usr/local/bin/watchman-cli; do
  if [ -x "$candidate" ]; then
    CLI_BIN="$candidate"
    break
  fi
done

INMEM_BIN=""
for candidate in /usr/bin/inmem /usr/local/bin/inmem; do
  if [ -x "$candidate" ]; then
    INMEM_BIN="$candidate"
    break
  fi
done

run_for_user() {
  user="$1"
  home_dir="$2"
  [ -n "$user" ] && [ -d "$home_dir" ] || return 0
  if [ -n "$CLI_BIN" ]; then
    su -s /bin/sh "$user" -c "HOME='$home_dir' '$CLI_BIN' uninstall >/dev/null 2>&1" || true
  elif [ -n "$INMEM_BIN" ]; then
    su -s /bin/sh "$user" -c "HOME='$home_dir' '$INMEM_BIN' unsetup --force-stop >/dev/null 2>&1" || true
  fi
}

# Prefer the invoking desktop user if known; also clean any /home/* user with ~/.incord.
TARGET_USER=""
if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
  TARGET_USER="$SUDO_USER"
elif [ -n "${PKEXEC_UID:-}" ] && [ "$PKEXEC_UID" != "0" ]; then
  TARGET_USER="$(getent passwd "$PKEXEC_UID" 2>/dev/null | cut -d: -f1 || true)"
fi

CLEANED=""
if [ -n "$TARGET_USER" ]; then
  TARGET_HOME="$(getent passwd "$TARGET_USER" 2>/dev/null | cut -d: -f6 || true)"
  if [ -n "$TARGET_HOME" ] && [ -d "$TARGET_HOME/.incord" ]; then
    run_for_user "$TARGET_USER" "$TARGET_HOME"
    CLEANED="$TARGET_USER"
  fi
fi

for incord_dir in /home/*/.incord; do
  [ -d "$incord_dir" ] || continue
  user_home="${incord_dir%/.incord}"
  user_name="$(basename "$user_home")"
  if [ "$user_name" = "$CLEANED" ]; then
    continue
  fi
  if id "$user_name" >/dev/null 2>&1; then
    run_for_user "$user_name" "$user_home"
  fi
done

exit 0
