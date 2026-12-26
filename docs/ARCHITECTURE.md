# Watchman-RUST — System Architecture

## Index
- system overview: pure-Rust Rune GPU desktop and multi-crate workspace design
- workspace crates: responsibilities and strict dependency boundaries per crate
- companion services: loopback HTTP/WS architecture across all local Incord daemons
- data and state flows: UI polling, background workers, orchestration, and terminal rendering
- scratchpad and incord integrations: plans, handoffs, worktrees, temp scratchpad, and watch loop
- layout: the folder tree, one line per folder (generated from .incord/layout.toml)

## System Overview
Watchman-RUST is a pure-Rust, zero-WebView, zero-MCP desktop application and CLI built on the Rune GPU UI framework. Rendering, layout, text shaping, terminal grid emulation, browser host integration, and audio/voice handling run natively in Rust, while durable memory, orchestration state, research aggregation, personal assistant connectors, and security checks are provided over loopback HTTP/JSON and SSE by local Incord companion services.

## Workspace Crates
The Cargo workspace (`Cargo.toml`, Rust 2024 edition) separates concerns into 7 library crates and 2 binary apps:
- `crates/watchman-theme`: Dark/Light liquid-glass color tokens, bundled Geist & Zen Dots fonts, typography scale, spacing dimensions, and pet sprite sheets.
- `crates/watchman-icons`: Bundled SVG/vector icon paths (Lucide, Hugeicons, Material, Provider glyphs).
- `crates/watchman-kit`: Reusable glass/neumorphic UI primitives (`button`, `icon_button`, `badge`, `glass_input`, `glass_popover`, `glass_modal`, `neu_raised`, `neu_inset`) and compile-time/test structural invariants.
- `crates/watchman-term`: Pure-Rust ConPTY/PTY terminal emulator (`alacritty_terminal`) with dirty-row `rune::grid()` caching, smart `Ctrl+C`/SIGINT keymap, scrollback search, link detection, and layout/history persistence.
- `crates/watchman-browser`: Native in-app browser host abstraction, URL safety validator, device viewport emulation, and screenshot capture bridge.
- `crates/watchman-engine`: Core domain logic, canonical runtime config (`memory_engine/config.rs`), single-source endpoint registry (`engine_api.rs`), companion service supervisor, orchestrator parity engine, 5-repo API bridges, Haru intake/voice pipeline, personal chat/research/social/email clients, OS keychain/DPAPI secrets, and local/mobile RPC server.
- `crates/watchman-ui`: Full Rune desktop shell (`shell/`), workspace/chat/memory/network/design/settings pages (`pages/`), and reactive non-blocking state controllers (`state/`).
- `apps/watchman-desktop`: Thin native window host (`watchman.exe`), tray/menu integration, single-instance lock, crash log, and phase regression tests.
- `apps/watchman-cli`: Headless CLI entrypoint sharing `watchman-engine`.

## Companion Services
All local service addresses and API version prefixes are configured once in `crates/watchman-engine/src/memory_engine/config.rs` and consumed exclusively via `crates/watchman-engine/src/engine_api.rs`:
- **`inmem` (`127.0.0.1:9180`)**: Memory store, Knowledge Graph, User/AI DNA, Risk Guard & Owner Console approvals, Orchestrator state machine (`/v1/orch/*`), Design Kit (`/v1/design/*`), Studio files, OCR, and project/docs gates.
- **`inveda` (`127.0.0.1:9090`)**: Stateless live research across `markets`, `crypto`, `edgar`, `news`, `docs`, and URL `extract` (proxied via `inmem` and directly probeable via `engine_api::inveda`).
- **`insi` (`127.0.0.1:9184` HTTP / `127.0.0.1:9185` errors)**: Code health doctor/checks, runtime error ingestion & triage (`resolve`/`ignore`/`reopen`), and `.incord/watch.toml` security scanner catalog.
- **`inagent` (`127.0.0.1:9186`)**: Personal Assistant service—daily feed, briefings, email mailbox/cleanup/drafts, native WhatsApp, calendar providers/free-busy/booking, X & Social Growth copilot, outreach engine, outbound queue, scheduler, and Heartbeat Reply-Judge.
- **`inbrowse` (`127.0.0.1:9187`)**: Headless web reader, document/media extractor, and stealth fetch proxy.
- **`incu` (`127.0.0.1:9189`)**: Computer Use desktop drive controller with ESC kill-switch and human-yield guard.
- **`incord-code` (`.incode/serve.json`)**: Dynamic loopback run server exposing live `/v1/run/state`, `/v1/project/gate`, `/v1/tasks`, `/v1/team`, and `/v1/run/stop`.

## Data and State Flows
1. **Non-blocking UI loop**: `watchman_ui::poll` drives 60 FPS animations (dot fields, 3D atlas/globe/helix, voice orb, pet sprites), clipboard queue draining, media cache repaints, and 1-second timer ticks without blocking the render thread.
2. **Orchestration lifecycle**: Lead session submits prompt -> Haru intake/context pack -> `inmem` `/v1/orch/plan/context` & `/v1/orch/propose` -> Owner approval card or selection-based `QuestionForm` -> isolated `.incord/worktrees/*` worker dispatch -> test/audit verification -> dirty-aware merge & cleanup -> handoff persistence.
3. **Privacy & secrets**: Project secrets save to OS DPAPI/Keychain and sync to `inmem` `POST /v1/memory/secrets/values` for in-memory output redaction; Incode BYOK keys sync via `POST /v1/memory/agents/incode/keys` on save/delete and boot.

## Scratchpad and Incord Integrations
Watchman-RUST integrates directly with Incord's project workspace layout under `.incord/`:
- `.incord/temp/`: Agent scratchpad, incremental findings, check logs, and transient probe outputs (gitignored).
- `.incord/plans/`: Active milestone and orchestration plans read at every session start.
- `.incord/handoffs/`: Cross-session handoff summaries saved via `POST /v1/memory/handoff` and mirrored locally.
- `.incord/worktrees/`: Isolated Git worktrees provisioned per orchestration worker and cleaned up after merge.
- `.incord/layout.toml`: Machine-enforced folder architecture spec synced into this document's `## Layout` section.
- `.incord/watch.toml`: Shared Inmem + Insi background verification schedule (compile, tests, invariants, live APIs, gitleaks, trivy, clippy).
- `.incord/PROJECT.md`: Machine-local project identity header (`watchman-rust-t6rv1b`) maintained by `inmem`.

## Layout
Generated from `.incord/layout.toml` by `inmem layout render --write`. Do not edit it by hand: change the layout file, get it approved, and render again.

```text
(root)                    root files allowed: Cargo.toml, Cargo.lock, README.md, ARCHITECTURE.md, MIGRATION_MANIFEST.md, PARITY_MATRIX.md, MIGRATION_GAPS.md, PARITY_TESTS.md, PERFORMANCE_REPORT.md, AUDIT_REPORT.md, .gitignore, .gitleaksignore, .trivyignore, *.mp3
apps/pool-game/           Browser-based Classic 8-Ball pool game (HTML5 Canvas / JavaScript) with 1P vs CPU (Easy/Medium/Hard) and 2P local pass-and-play modes [at most file 2000 lines]
apps/watchman-cli/        Headless Watchman CLI binary sharing watchman-engine (may use: crates/watchman-engine) [at most file 2000 lines]
apps/watchman-desktop/    Thin native desktop window host producing watchman.exe, tray/menu bindings, single-instance lock, and desktop phase tests (may use: crates/watchman-theme, crates/watchman-icons, crates/watchman-kit, crates/watchman-term, crates/watchman-browser, crates/watchman-engine, crates/watchman-ui) [at most file 2000 lines]
assets/                   Runtime deck audio assets, voice-help clips, and static media shipped beside watchman.exe
crates/watchman-browser/  Native in-app browser host abstraction, URL safety validation, device viewport presets, and screenshot capture bridge (may use: crates/watchman-theme) [at most file 2000 lines]
crates/watchman-engine/   Core backend engine: single-source config and engine_api registry, companion service supervisor, 5-repo bridges, orchestrator parity, Haru pipeline, secrets vault, and local/mobile RPC [core: names no provider] [at most file 2000 lines]
crates/watchman-icons/    Bundled SVG vector icon sets (Lucide, Hugeicons, Material, and provider logos) [at most file 2000 lines]
crates/watchman-kit/      Reusable glass and neumorphic Rune UI primitives plus automated workspace layout and 2000-line invariant tests (may use: crates/watchman-theme, crates/watchman-icons) [at most file 2000 lines]
crates/watchman-term/     Pure-Rust ConPTY/PTY terminal emulator (alacritty_terminal) with dirty-row rune::grid rendering, smart copy/paste keymap, links, search, and history (may use: crates/watchman-theme) [at most file 2000 lines]
crates/watchman-theme/    Dark and light liquid-glass theme tokens, bundled Geist and Zen Dots fonts, typography scale, spacing dimensions, and pet sprite assets [at most file 2000 lines]
crates/watchman-ui/       Rune GPU desktop shell, feature pages (Workspace, Chat, Memory, Network, Design, Automations, Settings), and non-blocking reactive state controllers (may use: crates/watchman-theme, crates/watchman-icons, crates/watchman-kit, crates/watchman-term, crates/watchman-browser, crates/watchman-engine) [at most file 2000 lines]
installer/                Windows NSIS and desktop installer definitions
scripts/                  Verification, live API probing, scratchpad/docs checks, icon syncing, and cross-platform packaging scripts
```

