# Watchman-RUST — Roadmap

## Index
- m1-foundation-and-docs: project documentation, layout spec, watch checks, and scratchpad integrations
- m2-core-parity-and-api-hardening: 5-repo backend API wiring, terminal copy/paste, and orchestrator reliability
- m3-ui-polish-and-visual-cards: responsive GPU layout, design kit question cards, and studio asset resolution
- m4-release-and-cross-platform: release packaging, installer automation, and live regression suite

## m1-foundation-and-docs
Establish complete project governance, engineering folder boundaries, automated background watch checks, and `.incord/` scratchpad workflows before any new feature expansion.

Parts:
- **Project documentation suite**: author all 10 required `docs/*.md` files (`PRD`, `ROADMAP`, `ASSUMPTIONS`, `ARCHITECTURE`, `DESIGN`, `PROCESS`, `VERIFICATION`, `SECURITY`, `CONVENTIONS`, `RUNBOOK`) plus root `README.md` with `## Index` discipline; owns `docs/**`, `README.md`; test: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/checks/scratchpad_and_docs.ps1` verifies every required doc exists and opens with `## Index`.
- **Folder layout and watch automation**: define `.incord/layout.toml`, render `## Layout` into `docs/ARCHITECTURE.md`, configure `.incord/watch.toml` with Insi templates and per-subsystem checks, and provision `.incord/{plans,handoffs,worktrees,temp}` scratchpad folders; owns `.incord/layout.toml`, `.incord/watch.toml`, `scripts/checks/scratchpad_and_docs.ps1`; test: `inmem layout status` and `scripts/checks/scratchpad_and_docs.ps1` exit 0 with zero layout or watch errors.

## m2-core-parity-and-api-hardening
Ensure 100% end-to-end backend parity across `inmem`, `inveda`, `inagent`, `insi`, and `incord-code` with zero hardcoded configuration and rock-solid terminal and orchestrator execution.

Parts:
- **5-repo API bridges and secret/key sync**: centralize all service URLs in `memory_engine/config.rs` and `engine_api.rs`, sync Incode BYOK keys and project secret redaction values, and wire `inagent`, `inveda`, `insi`, and `.incode/serve.json` bridges; owns `crates/watchman-engine/src/engine_api.rs`, `crates/watchman-engine/src/memory_engine/config.rs`, `crates/watchman-engine/src/agents/service_bridges.rs`, `crates/watchman-engine/src/projects/secrets.rs`, `crates/watchman-engine/src/providers/api_pool.rs`; test: `cargo test -p watchman-engine engine_api::tests` and `cargo test -p watchman-engine service_bridges::tests` pass with zero scattered URLs or hardcoded addresses.
- **Terminal selection, clipboard, and orchestrator channels**: enforce smart `Ctrl+C` copy/SIGINT, drag-focus selection, direct OS clipboard write, and 1:1 orchestrator worktree/recovery/approval loops; owns `crates/watchman-term/src/**`, `crates/watchman-ui/src/pages/workspace/terminal.rs`, `crates/watchman-engine/src/agents/orch_parity.rs`; test: `cargo test -p watchman-term` and `cargo test -p watchman-engine orch_parity::tests` pass 100%.

## m3-ui-polish-and-visual-cards
Deliver 1:1 visual parity with OLD Watchman across Session question forms, UMA Chat reply judging, Design Studio media resolution, and Rune Kit invariants.

Parts:
- **Visual design question cards and reply quality judge**: parse `palette:` / `swatches:` / `gallery: backgrounds` directives into live swatch chips and light/dark background pickers in `question_card.rs`, and run deterministic `<1ms` UMA reply judging with `POST /v1/personal/judge/record`; owns `crates/watchman-engine/src/agents/design_visuals.rs`, `crates/watchman-engine/src/agents/reply_judge.rs`, `crates/watchman-ui/src/pages/workspace/question_card.rs`, `crates/watchman-ui/src/state/haru_voice_guard.rs`; test: `cargo test -p watchman-engine design_visuals::tests` and `cargo test -p watchman-engine reply_judge::tests` pass 100%.
- **Rune UI kit invariants and studio URL normalization**: enforce `<2,000` line ceiling, zero rounded pills, wrapped chip rows, and live `resolve_studio_file_url` normalization in Design Studio; owns `crates/watchman-kit/src/**`, `crates/watchman-ui/src/state/studio_browser.rs`; test: `cargo test -p watchman-kit` passes all 6 structural invariant tests.

## m4-release-and-cross-platform
Package reproducible release binaries and verify live companion service health before shipping updates.

Parts:
- **Release build and live API verification**: compile optimized `watchman.exe`, stage companion assets/decks into `dist/Watchman-RUST/`, and execute the 77-endpoint live suite; owns `apps/watchman-desktop/**`, `scripts/verify_live_apis.ps1`, `scripts/package-windows.ps1`; test: `cargo check --workspace` exits 0 and `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify_live_apis.ps1` reports live HTTP 200 across all active companion services.
- **Cross-platform packaging and NSIS installer**: keep Windows NSIS, macOS bundle, and Linux AppImage packaging scripts aligned with bundled sidecar binary discovery; owns `installer/**`, `scripts/package-macos.sh`, `scripts/package-linux.sh`, `scripts/deploy-release.ps1`; test: `cargo build --release -p watchman-desktop --bin watchman` produces `target/release/watchman.exe` cleanly.
