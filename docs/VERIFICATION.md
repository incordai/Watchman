# Watchman-RUST — Verification Strategy

## Index
- compile and static invariants: workspace check, clippy strict lint, unsafe ban, and 2000-line ceiling
- unit and crate test suites: automated coverage across theme, kit, term, browser, engine, and ui
- live backend api verification: 77-endpoint verification script across all local companion services
- watch loop and insi checks: background verification schedule in .incord/watch.toml
- manual desktop smoke checklist: interactive GPU verification before releasing watchman.exe

## Compile and Static Invariants
Every code change must pass these non-negotiable static checks with zero errors and zero warnings:
- `cargo check -j 1 --workspace --all-targets`: verifies all 7 library crates, `watchman-desktop`, `watchman-cli`, and test targets compile cleanly.
- `cargo clippy --workspace --all-targets --locked -- -D warnings`: strict lint gate enforced by Insi's Rust check.
- `#![forbid(unsafe_code)]` in `watchman-theme`, `watchman-icons`, `watchman-kit`, `watchman-term`, `watchman-browser`, `watchman-ui`, and `watchman-desktop`; `#![deny(unsafe_code)]` in `watchman-engine`.
- `watchman-kit` structural tests (`cargo test -p watchman-kit`): enforces `no_source_file_exceeds_2000_lines`, `no_rounded_pills_anywhere_in_workspace`, `no_unwrapped_chip_rows_in_workspace`, and `no_w_full_wrap_inside_horizontal_icon_row`.
- `watchman-engine::engine_api::tests`: enforces `no_scattered_inmem_api_url_literals_outside_engine_api`, `no_hardcoded_service_addresses_or_headers_outside_config`, and `builds_dynamic_versioned_urls`.

## Unit and Crate Test Suites
Run targeted crate suites during iteration and the full suite before release:
- `cargo test -j 1 -p watchman-term` (15 tests): ConPTY spawn/render, dirty-row cache, smart `Ctrl+C`/SIGINT copy, `Ctrl+V` paste, link detection, history/layout persistence, and agent launcher sanitization.
- `cargo test -j 1 -p watchman-engine engine_api::tests service_bridges::tests design_visuals::tests reply_judge::tests orch_parity::tests runtime::methods::tests`: verifies 5-repo API bridges, `.incode/serve.json` loopback safety, visual palette/background directives, `<1ms` reply quality judge, orchestration parity, and owner-only RPC guards.
- `cargo test -j 1 -p watchman-ui haru_voice_guard::tests`: verifies ambient voice chatter hold, echo rejection, and send-phrase boundaries.
- `cargo test -j 1 -p watchman-kit`: verifies all 6 global UI & file-size invariants.

## Live Backend API Verification
Run `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify_live_apis.ps1` against running local services (`inmem :9180`, `inagent :9186`, `inbrowse :9187`, `incu :9189`):
- Verifies HTTP 200 and expected JSON keys across 77 live endpoints covering memory, registry, Risk Guard, rules, audit findings, settings, Haru intake, DNA/AI KB, Design Kit (`backgrounds`, `palette`), Owner Console, Orchestrator (`/v1/orch/models`, `/v1/orch/runs`), and Personal Assistant (OAuth, WhatsApp, Email, Calendar providers, Outbound Queue, Scheduler, Judge, Social Growth).
- Audits isolated Antigravity profile `hooks.json` presence and global Git commit identity.

## Watch Loop and Insi Checks
`.incord/watch.toml` registers every Watchman-RUST verification command alongside the `# BEGIN INSI WATCH MODULE` security catalog (`gitleaks`, `trivy`, `cargo clippy -- -D warnings`, plus `scripts/checks/scratchpad_and_docs.ps1`). `inmem`'s background watch loop executes due checks automatically, raising audit findings on failure and resolving them once fixed.

## Manual Desktop Smoke Checklist
Before shipping a `watchman.exe` release build, confirm interactively:
1. Terminal dock & Top-Bar terminal: drag-select text, press `Ctrl+C` (copies to clipboard with toast), press `Ctrl+C` with no selection (sends `^C`), press `Ctrl+V` (pastes), and click header Copy button.
2. UMA Chat: send a live weather/market/news query -> renders visual Weather/Market/News cards with favicons, summarizes cleanly without raw tool dumps, and records Reply Judge telemetry.
3. Session Orchestrator: open a project session, confirm selection-based QuestionForm (with color swatches/background gallery on design prompts), Risk Guard approval card, and isolated worker sidebar rows.
4. Responsive window resize: narrow and widen the window across Workspace, Chat, Memory, and Settings with zero text clipping or overlap.
