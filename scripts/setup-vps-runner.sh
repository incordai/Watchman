#!/usr/bin/env bash
# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0
#
# Provision a non-root GitHub Actions self-hosted Linux x64 runner for incordai
# private repositories (`inveda-core`, `insi-core`, `incode-core`, etc.).
#
# Usage on VPS (as root):
#   bash setup-vps-runner.sh <ORG_REGISTRATION_TOKEN> [RUNNER_NAME]
set -euo pipefail

TOKEN="${1:-}"
RUNNER_NAME="${2:-incord-vps-linux}"
ORG_URL="https://github.com/incordai"
RUNNER_VERSION="2.339.0"
RUNNER_USER="github-runner"
RUNNER_DIR="/opt/actions-runner"

if [[ -z "$TOKEN" ]]; then
  echo "Usage: $0 <ORG_REGISTRATION_TOKEN> [RUNNER_NAME]" >&2
  echo "Get a token from: https://github.com/organizations/incordai/settings/actions/runners/new" >&2
  exit 1
fi

echo "=== 1. Installing system build & test dependencies ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends \
  ca-certificates curl git jq build-essential pkg-config libssl-dev \
  python3 python3-venv python3-pip golang-go php-cli nodejs npm \
  fish zsh xvfb xauth libicu-dev sudo

echo "=== 2. Creating dedicated non-root user: $RUNNER_USER ==="
if ! id "$RUNNER_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$RUNNER_USER"
fi
if getent group docker >/dev/null 2>&1; then
  usermod -aG docker "$RUNNER_USER" || true
fi
cat >/etc/sudoers.d/github-runner <<EOF
$RUNNER_USER ALL=(ALL) NOPASSWD: /usr/bin/apt-get
EOF
chmod 0440 /etc/sudoers.d/github-runner

echo "=== 3. Installing Rust (rustup) for $RUNNER_USER ==="
su - "$RUNNER_USER" -c '
  if [ ! -x "$HOME/.cargo/bin/rustup" ]; then
    curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable
  fi
  export PATH="$HOME/.cargo/bin:$PATH"
  rustup component add rustfmt clippy llvm-tools-preview
  rustup toolchain install 1.89.0 --profile minimal || true
  rustup toolchain install 1.93.0 --profile minimal --component rustfmt clippy || true
'

echo "=== 4. Downloading GitHub Actions runner v$RUNNER_VERSION ==="
mkdir -p "$RUNNER_DIR"
chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"
su - "$RUNNER_USER" -c "
  set -euo pipefail
  cd '$RUNNER_DIR'
  if [ ! -f config.sh ]; then
    curl -fsSL -o actions-runner.tar.gz 'https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz'
    tar -xzf actions-runner.tar.gz
    rm -f actions-runner.tar.gz
  fi
  ./config.sh --unattended --replace \
    --url '$ORG_URL' \
    --token '$TOKEN' \
    --name '$RUNNER_NAME' \
    --labels 'self-hosted,linux,x64,incord-vps' \
    --work '_work'
"

echo "=== 5. Installing & starting systemd service ==="
cd "$RUNNER_DIR"
./svc.sh stop 2>/dev/null || true
./svc.sh uninstall 2>/dev/null || true
./svc.sh install "$RUNNER_USER"
./svc.sh start
./svc.sh status
echo "=== DONE: $RUNNER_NAME is online for $ORG_URL ==="
