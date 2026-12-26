# Watchman-RUST — Assumptions

## Index
- runtime and platform: operating systems, GPU backend, and native binary assumptions
- companion services: local Incord daemons, ports, and lifecycle ownership
- security and privacy: loopback trust boundaries, credential vaults, and token handling
- performance and budgets: frame pacing, file size limits, and background timeouts
- external dependencies: pinned crates, CLI harnesses, and offline fallback behavior

## Runtime and Platform
- Watchman-RUST runs primarily on Windows 11 (x86_64) with Acrylic/Mica system material support, and targets macOS (Apple Silicon/x86_64) and Linux (Wayland/X11) through Rune's native GPU backend (`wgpu`).
- Users have a functional GPU or software-rasterized adapter capable of running Rune without WebView2, Chromium, or Node.js.
- The desktop binary is always named `watchman.exe` (Windows) or `watchman` (macOS/Linux), and sidecar binaries (`inmem`, `inagent`, `inbrowse`/`web-reader`, `incu`, `insi`, `gitleaks`, `trivy`) are resolved beside the executable, in `%LOCALAPPDATA%/Incord/bin`, `~/.incord/bin`, or `PATH`.

## Companion Services
- Local companion services listen strictly on loopback (`127.0.0.1`) using env-overridable defaults defined once in `crates/watchman-engine/src/memory_engine/config.rs`: `inmem` (`:9180`), `inveda` (`:9090`), `insi http` (`:9184`), `insi errors` (`:9185`), `inagent` (`:9186`), `inbrowse` (`:9187`), `incu` (`:9189`), and `mailpit` (`:8025` / SMTP `:1025`).
- Live `incord-code` runs publish their ephemeral loopback port in `<workspace>/.incode/serve.json`; Watchman validates that the URL is strictly loopback before connecting.
- Companion services may be offline at any moment; every UI read and background bridge degrades gracefully with actionable offline notices rather than blocking the UI thread.

## Security and Privacy
- Owner credentials (`~/.incord/owner.token`, `~/.incord/owner_app.key`) and per-project OS keychain / Windows DPAPI secret blobs stay strictly local and are never serialized to logs, crash dumps, or Git-tracked files.
- Cloud-bound prompts pass through local privacy tokenization (`{{OWNER_NAME}}`, `{{OWNER_LOCATION}}`, `{{OWNER_DOB}}`, etc.) and are detokenized on-device before rendering or voice playback.
- Risk Guard PreToolUse hooks and Owner Console approval cards fail closed whenever the local engine denies or is unreachable under supervised/ask-me modes.

## Performance and Budgets
- The UI event/render thread never executes blocking network calls or synchronous disk scans; all HTTP, Git, PTY, and CLI subprocess work runs on background threads and delivers state updates via `AppHandle::update_if`.
- Local CPU-only small LLMs (e.g. `incord-mini`) are never invoked unless explicitly configured in `GET /v1/memory/settings/jobs`; slow CPU fallback is skipped for real-time Haru voice filtering.
- Every Rust source file in the workspace stays strictly under 2,000 lines (enforced automatically by `watchman-kit::tests::no_source_file_exceeds_2000_lines`).

## External Dependencies
- The workspace pins `rune` and `rune-kit` to a specific verified Git revision in `Cargo.toml` and uses `alacritty_terminal 0.26`, `ureq 3`, and `serde`/`serde_json`.
- External coding CLIs (`agy`/Antigravity, `claude`, `codex`, `copilot`, `gemini`, `opencode`, `incode`, `hermes`) are discovered dynamically on disk; Watchman never falls back to an unauthenticated or out-of-credit provider account.
