# Contributing to Watchman

Thank you for helping. Watchman measures and orchestrates coding agents, so its own bar is that a change is verified to work with real tests and live checks, not assumed to work.

Watchman is a **100% pure-Rust, Rune GPU-rendered native desktop application (`watchman.exe`) and headless CLI (`watchman-cli`)**. Small, focused pull requests with tests land much faster than large, sweeping ones.

Please don’t open PRs that add a brand-new provider harness right now — bug fixes, tests, protocol improvements, and UI polish on the existing providers are the best contributions. See [New providers](#new-providers).

## Get it running

You need a current stable Rust toolchain (`rustc` / `cargo` supporting Rust 2024 edition), Git, and at least one supported provider CLI installed and signed in:

- [Claude Code](https://claude.com/product/claude-code) — `claude auth login`
- [Codex](https://developers.openai.com/codex/cli) — `codex login`
- [Antigravity](https://antigravity.google/docs/cli-install) — `agy` (run once to sign in)
- [Cursor CLI](https://cursor.com/cli) — `agent login`
- [Grok Build](https://docs.x.ai/build/overview) — `grok login`
- [OpenCode](https://opencode.ai) — `opencode auth login`
- [GitHub Copilot CLI](https://github.com/features/copilot/cli) — `gh auth login`
- [Pi](https://pi.dev/) / [omp](https://omp.sh) / [fx](https://fx.sh) / [Hermes Agent](https://github.com/NousResearch/hermes-agent)

macOS, Linux, and Windows are supported targets.

```bash
# Type-check the full Rust workspace
cargo check --workspace --all-targets

# Run the native Rune GPU desktop app
cargo run -p watchman-desktop

# Run the headless CLI
cargo run -p watchman-cli -- --help
```

One provider is enough. Watchman probes installed CLIs at startup and disables missing ones with an install hint.

## Workspace layout

- `apps/watchman-desktop/` — Native Rune desktop entrypoint (`watchman.exe`), OS window chrome, tray, global hotkeys, and companion process supervisor (`inmem`, `insi`, `inbrowse`, `inagent`, `inveda`, `incu`, `insbx`).
- `apps/watchman-cli/` — Headless CLI (`watchman-cli`), orchestration control subcommand (`watchman-cli control`), and daemon management.
- `crates/watchman-engine/` — Core runtime: provider harnesses (`harness/`), multi-agent orchestration & worktree isolation (`agents/`), local memory/engine HTTP client (`memory_engine/`, `engine_api.rs`), projects & GitHub cloning (`projects/`), local `redb` storage (`local_db.rs`), and RPC methods (`runtime/`).
- `crates/watchman-ui/` — Pure-Rust Rune UI (`#![forbid(unsafe_code)]`): pages (`pages/`), navigation rail & modals (`shell/`), and application state (`state/`).
- `crates/watchman-kit/` — Reusable Apple Liquid Glass / neumorphic Rune UI primitives and responsive layout invariants (`#![forbid(unsafe_code)]`).
- `crates/watchman-theme/` — Semantic glass tokens, accent palettes, and typography scales.
- `crates/watchman-icons/` — Compiled vector icon set.
- `crates/watchman-term/` — Embedded GPU terminal powered by `alacritty_terminal` and portable PTY (`#![forbid(unsafe_code)]`).
- `crates/watchman-browser/` — Zero-WebView Chromium CDP browser panel (`#![forbid(unsafe_code)]`).
- `docs/` — Living engineering docs (`PRD.md`, `ARCHITECTURE.md`, `CONVENTIONS.md`, `DESIGN.md`, `PROCESS.md`, `ROADMAP.md`, `RUNBOOK.md`, `SECURITY.md`, `VERIFICATION.md`, `ASSUMPTIONS.md`).

## Engineering standards

- **Zero `unsafe` in UI/surface crates**: `watchman-ui`, `watchman-kit`, `watchman-term`, `watchman-browser`, and `watchman-desktop` enforce `#![forbid(unsafe_code)]`.
- **File size ceiling**: Keep every Rust source file at or below 2,000 lines.
- **No lint suppressions**: Fix root causes instead of adding `#[allow(...)]` or `#[expect(...)]`.
- **Responsive Rune text layout**: Never place `.wrap()` text directly inside horizontal `el()` without a vertical `col().w_full().min_w(0.0)` wrapper and `.w_full().min_w(0.0).shrink().wrap()`.
- **Doc comments**: Every production definition carries a plain-language `///` doc comment with a `Topic:` line; tests carry `Topic: tests`.

## Before you push

Run the same checks CI and Watchman's background verifier run:

```bash
cargo check --workspace --all-targets
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

On Windows, also run the docs, scratchpad, zero-unsafe, and 2,000-line ceiling check (plus the isolated real `inmem` API & hook proof suite before deploy):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/checks/scratchpad_and_docs.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/checks/verify_real_api_proofs.ps1
```

## New providers

New provider harnesses are paused until all existing adapters share identical catalog, usage, multi-account, approval, and skill/slash-command conventions. Fixes, tests, and protocol improvements for Claude, Codex, Antigravity, Cursor, Grok, OpenCode, Copilot, Pi, omp, fx, and Hermes Agent are very welcome.

## Pull requests

Keep each PR focused on one change and explain what changed and why. If you change UI behavior or layout, include a before/after screenshot.

For major architectural changes or new surfaces, open an issue first so we can align on scope.

Be kind: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security reports: [SECURITY.md](SECURITY.md).
