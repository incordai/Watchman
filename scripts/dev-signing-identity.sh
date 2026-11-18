#!/bin/bash
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

# Makes the local signing identity a macOS dev build is signed with, once.
#
# Why: macOS keeps a permission grant (Accessibility, Screen Recording,
# Microphone, Automation) for a program by its signature. An ad hoc signature
# (`codesign -s -`) is only the program's own hash, so every rebuild is a new
# program and every grant is asked for again. A signature from one fixed
# certificate is the same across rebuilds, so the grants stay.
#
# `tauri dev` reads this identity by name (src-tauri/src/macos.rs,
# `dev_signing_identity`), so nothing else needs setting after this runs.
# `WATCHMAN_DEV_SIGN_IDENTITY` names a different one if you have it.
#
# Only for development on one's own Mac. Releases are signed by
# .github/workflows/release.yml with the Developer ID, and never use this.
#
#   bash scripts/dev-signing-identity.sh
set -euo pipefail

if [ "$(uname)" != "Darwin" ]; then
  echo "dev-signing-identity: macOS only" >&2
  exit 1
fi

NAME="Watchman Local Signing"

find_id() {
  security find-identity -p codesigning | awk -v n="\"$NAME\"" 'index($0, n) { print $2; exit }'
}

ID=$(find_id)
if [ -n "$ID" ]; then
  echo "dev-signing-identity: \"$NAME\" is already in your keychain ($ID)"
  exit 0
fi

DIR=$(mktemp -d)
trap 'rm -rf "$DIR"' EXIT
# The file's password only protects it between these two commands; it is deleted below.
PASS=$(openssl rand -hex 12)

# A certificate that may sign code and nothing else, good for twenty years.
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 \
  -subj "/CN=$NAME" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -addext "keyUsage=critical,digitalSignature" \
  -keyout "$DIR/key.pem" -out "$DIR/cert.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$DIR/key.pem" -in "$DIR/cert.pem" \
  -out "$DIR/identity.p12" -passout "pass:$PASS" 2>/dev/null
# Only codesign may use the key without asking.
security import "$DIR/identity.p12" -P "$PASS" -T /usr/bin/codesign >/dev/null

ID=$(find_id)
if [ -z "$ID" ]; then
  echo "dev-signing-identity: the identity was imported but codesign cannot see it" >&2
  exit 1
fi
echo "dev-signing-identity: made \"$NAME\" ($ID)"
echo "Rebuilds of the dev app are now signed with it; grant each permission once more."
