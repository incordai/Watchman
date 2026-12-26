# Watchman-RUST

Pure-Rust, Rune GPU-rendered desktop command center and CLI for the Incord ecosystem (`inmem`, `inveda`, `insi`, `inagent`, `inbrowse`, `incu`, and `incord-code`).

- **100% Pure Rust** — zero WebView, zero Electron, zero Node.js runtime, zero MCP (`0 MCP`).
- **Memory Safe** — `#![forbid(unsafe_code)]` across UI, kit, terminal, browser, and desktop crates; `#![deny(unsafe_code)]` in `watchman-engine`.
- **Native Windows 11 Acrylic / macOS / Linux GPU UI** — powered by `rune` + `rune-kit` + `alacritty_terminal`.

## Quick Start

```powershell
Set-Location D:\Projects\Watchman-RUST

# Type-check entire workspace (0 errors, 0 warnings)
cargo check -j 1 --workspace

# Run core crate verification suites
cargo test -j 1 -p watchman-kit -p watchman-term
cargo test -j 1 -p watchman-engine engine_api::tests

# Verify docs, layout, watch.toml, scratchpad folders, and code invariants
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/checks/scratchpad_and_docs.ps1

# Verify all 77 live local companion endpoints
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify_live_apis.ps1

# Build and launch watchman.exe
Stop-Process -Name watchman -Force -ErrorAction SilentlyContinue
cargo build --release -p watchman-desktop --bin watchman
Copy-Item -Force target\release\watchman.exe dist\Watchman-RUST\watchman.exe
Start-Process dist\Watchman-RUST\watchman.exe
```

## Workspace Structure

- `crates/watchman-theme` — Dark/Light liquid-glass color tokens, bundled Geist & Zen Dots fonts, typography, and pet sprites.
- `crates/watchman-icons` — Bundled SVG vector icon packs (Lucide, Hugeicons, Material, Provider glyphs).
- `crates/watchman-kit` — Glass/neumorphic UI primitives and automated workspace layout/line-count invariant tests.
- `crates/watchman-term` — Pure-Rust ConPTY/PTY terminal emulator (`alacritty_terminal`) with dirty-row `rune::grid()` rendering and smart `Ctrl+C`/`Ctrl+V` clipboard support.
- `crates/watchman-browser` — Native in-app browser host, URL validator, viewport presets, and screenshot capture bridge.
- `crates/watchman-engine` — Canonical service configuration (`memory_engine/config.rs`), centralized endpoint registry (`engine_api.rs`), 5-repo companion bridges, orchestrator parity engine, Haru intake/voice pipeline, DPAPI/Keychain secrets vault, and local/mobile RPC server.
- `crates/watchman-ui` — Rune desktop shell, pages (Workspace, Chat, Memory, Network, Design, Automations, Settings), and non-blocking reactive state.
- `apps/watchman-desktop` — Native desktop binary (`watchman.exe`).
- `apps/watchman-cli` — Headless CLI binary.

## Scratchpad & `.incord/` Integrations

Watchman-RUST uses `.incord/` for agent orchestration, verification, and session continuity:
- `.incord/watch.toml` — Shared `inmem` + `insi` automated background watch checks (every subsystem + Insi security catalog).
- `.incord/layout.toml` — Machine-enforced engineering folder layout rendered into `docs/ARCHITECTURE.md`.
- `.incord/plans/` — Active milestone & orchestration plans.
- `.incord/handoffs/` — Cross-session handoffs mirrored with `inmem`.
- `.incord/worktrees/` — Isolated Git worktrees for parallel sub-agent workers.
- `.incord/temp/` — Working scratchpad and check logs (gitignored).

## Documentation

Every project document lives under `docs/` and opens with a machine-checked `## Index`:

- [docs/PRD.md](docs/PRD.md) — Users, product scope, core capabilities, success criteria, non-goals, and hard red lines.
- [docs/ROADMAP.md](docs/ROADMAP.md) — Milestone plan with sub-agent-ready parts and explicit acceptance tests.
- [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md) — Platform, companion service, security, performance, and dependency assumptions.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Multi-crate architecture, 5-repo companion topology, scratchpad integrations, and machine-rendered folder layout.
- [docs/DESIGN.md](docs/DESIGN.md) — Brand identity, liquid-glass tokens, typography, spacing, components, motion, states, accessibility, and app checklist.
- [docs/PROCESS.md](docs/PROCESS.md) — Engineering workflow, orchestrator/worktree lifecycle, scratchpad conventions, and release process.
- [docs/VERIFICATION.md](docs/VERIFICATION.md) — Static invariants, unit suites, live 77-endpoint checks, watch loop, and desktop smoke checklist.
- [docs/SECURITY.md](docs/SECURITY.md) — Loopback isolation, `#![forbid(unsafe_code)]`, Risk Guard fail-closed gating, secrets redaction vault, and scanners.
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md) — Rust crate boundaries, `<2,000`-line limit, zero-hardcode config/API discipline, and Rune UI rules.
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — Service ports, build/stage commands, troubleshooting, log locations, and rollback steps.
