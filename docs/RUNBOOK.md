# Watchman-RUST — Operations Runbook

## Index
- local services and ports: default loopback endpoints, environment overrides, and health probes
- building and packaging: debug checks, release watchman.exe build, and dist staging
- troubleshooting and diagnostics: common failure modes for inmem, hooks, terminal, and voice
- logs and recovery: where Watchman and companion services store state and crash logs
- upgrading and rollback: safe binary replacement and clean child process shutdown

## Local Services and Ports
Watchman-RUST manages and connects to local Incord companion services strictly on `127.0.0.1` (all overridable via environment variables in `crates/watchman-engine/src/memory_engine/config.rs`):
- `inmem` (`INMEM_URL`, default `http://127.0.0.1:9180`) — health: `GET /v1/memory/health`
- `inveda` (`INVEDA_URL`, default `http://127.0.0.1:9090`) — health: `GET /v1/search/health`
- `insi http` (`INSI_HTTP_URL`, default `http://127.0.0.1:9184`) — health: `GET /v1/health`
- `insi errors` (`INSI_ERRORS_URL`, default `http://127.0.0.1:9185`) — health: `GET /health`
- `inagent` (`INAGENT_URL`, default `http://127.0.0.1:9186`) — health: `GET /health`
- `inbrowse` (`INBROWSE_URL`, default `http://127.0.0.1:9187`) — health: `GET /health`
- `incu` (`INCU_URL`, default `http://127.0.0.1:9189`) — health: `GET /v1/health`
- `mailpit` (`MAILPIT_URL`, default `http://127.0.0.1:8025`, SMTP `127.0.0.1:1025`) — health: `GET /api/v1/info`

Run `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify_live_apis.ps1` at any time to probe all 77 live endpoints and print per-endpoint latency and HTTP status.

## Building and Packaging
From `D:\Projects\Watchman-RUST`:
1. Fast check & unit tests:
   `cargo check -j 1 --workspace`
   `cargo test -j 1 -p watchman-kit -p watchman-term`
2. Release desktop build (`watchman.exe`) and staging into `dist\Watchman-RUST`:
   `Stop-Process -Name watchman -Force -ErrorAction SilentlyContinue`
   `cargo build --release -p watchman-desktop --bin watchman`
   `Copy-Item -Force target\release\watchman.exe dist\Watchman-RUST\watchman.exe`
   `Start-Process dist\Watchman-RUST\watchman.exe`
3. Full installer packaging: `scripts/package-windows.ps1` (NSIS), `scripts/package-macos.sh`, or `scripts/package-linux.sh`.

## Troubleshooting and Diagnostics
- **Copy-Item access denied on `dist\Watchman-RUST\watchman.exe`**: An existing Watchman process still locks the binary; stop it with `Stop-Process -Name watchman -Force` before copying.
- **`inmem` running outside Watchman's process tree**: On startup, `ensure_inmem_running()` cleanly runs `inmem stop` on detached daemons and respawns the bundled `inmem.exe` inside Watchman's managed child reaper so all sub-apps close together.
- **Risk Guard hook not firing on an isolated Antigravity account**: Restart Watchman so `run_inmem_setup_background()` syncs host `hooks.json` into `%APPDATA%\ai.incord.watchman\provider-accounts\antigravity\*` and confirm with `scripts/verify_live_apis.ps1`.
- **Slow `rules.for` or `orch.plan_context` (>8s timeout)**: Indicates `inmem` is invoking CPU-only `incord-mini`; configure a faster API/CLI model in Settings -> Background Jobs (`GET /v1/memory/settings/jobs`).
- **Terminal selection inside mouse-mode TUI apps**: Hold `Shift` while dragging to bypass TUI mouse forwarding, or click the Copy icon in the terminal header / right-click -> **Copy Visible Output**.

## Logs and Recovery
- Watchman desktop data & isolated provider profiles: `%APPDATA%\ai.incord.watchman\` (Windows) or `~/Library/Application Support/ai.incord.watchman/` (macOS).
- Incord engine state, owner token, and pre-install backups: `~/.incord/` (`~/.incord/owner.token`, `~/.incord/setup-sources.json`, `~/.incord/pre-install-backup/`).
- Project-local orchestration & scratchpad artifacts: `<project>/.incord/{temp,plans,handoffs,worktrees,watch.toml,layout.toml,PROJECT.md}`.
- If a crash occurs, inspect the Watchman crash log (`load_crash_log()`) and restart `inmem` via Settings -> Services -> Restart Engine.

## Upgrading and Rollback
1. Keep the previous working `dist\Watchman-RUST\watchman.exe` copied as `watchman.exe.prev` before replacing a release binary.
2. On clean shutdown, Watchman runs `perform_clean_shutdown()` and `reap_registered_children()` to release the instance lock and terminate managed sidecars cleanly.
3. To roll back, stop `watchman.exe`, restore `watchman.exe.prev`, and verify companion health with `scripts/verify_live_apis.ps1`.
