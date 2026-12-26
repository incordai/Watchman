# Watchman-RUST — Product Requirements Document

## Index
- users: who uses Watchman-RUST and how they work with it
- product overview: what Watchman-RUST is and the problem it solves
- core capabilities: workspace, chat, orchestration, terminal, browser, voice, and companion integrations
- success criteria: measurable release, parity, and verification bars
- non-goals: capabilities explicitly excluded from this product
- must never: hard safety, privacy, and architectural red lines

## Users
Watchman-RUST is built for solo founders, senior software engineers, and AI-assisted builders who run multiple coding agents, local memory services, and personal productivity connectors side by side on a single desktop machine (Windows 11, macOS, and Linux). Users expect a fast native GPU interface with full keyboard, voice, and multi-agent control—without browser tabs, Electron RAM bloat, or unreviewed agent actions mutating their repositories.

## Product Overview
Watchman-RUST is the 100% pure-Rust, Rune GPU-rendered desktop command center and CLI for the Incord ecosystem (`inmem`, `inagent`, `inveda`, `inbrowse`, `insi`, `incu`, and `incord-code`). It unifies multi-agent software engineering (Orchestrator sessions, Git worktrees, approval cards, embedded GPU terminal, native browser preview, code editor, and Whiteboard) with a privacy-first Personal Assistant (UMA Chat, live research, calendar, email, WhatsApp, X/Social Growth, and User DNA) inside one transparent liquid-glass native window.

## Core Capabilities
1. **Multi-Agent Orchestrator & Workspace**: Plan-first orchestration (`propose`, `delegate`, `approve`, `pause`, `resume`, `stop`), isolated Git worktrees per worker, per-agent peer channels, inline selection-based Question Forms (including visual palette swatches and light/dark background galleries), Risk Guard approval cards, and full transcript/session persistence.
2. **Embedded GPU Terminal (`watchman-term`)**: Pure-Rust `alacritty_terminal` ConPTY/PTY sessions rendered directly via `rune::grid()`, dockable on any edge or promoted to Top-Bar/Split tabs, with smart `Ctrl+C` copy/SIGINT, `Ctrl+V` paste, drag selection, OSC 8 / URL / file links, scrollback search, and agent CLI launchers.
3. **Personal Assistant (UMA Chat & Voice)**: Daily feed, 4-slot briefings, Haru voice filter and hands-free wake/dictation, live multi-source research via Inveda (`markets`, `crypto`, `edgar`, `news`, `docs`), structured visual cards (Weather, Market tabs, News/TrendKia, X posts, Whiteboard), deterministic Reply Quality Judge, and approval-gated connector actions (Email, Calendar, WhatsApp, Outreach, Social Growth).
4. **Memory, DNA, Design & Automations**: Live Knowledge Graph (2D + 3D Atlas), User & Assistant DNA, Design Studio media generation, Background Jobs, Auditor findings, Insi runtime error tracking, Project Secrets vault with engine redaction sync, and Mobile/Phone Link pairing.

## Success Criteria
- **Zero-error, zero-warning build**: `cargo check --workspace --all-targets` and `cargo build --release -p watchman-desktop --bin watchman` succeed cleanly on Windows/macOS/Linux producing `watchman.exe` / `watchman`.
- **1:1 Feature & API Parity**: Every Watchman-facing route across `inmem`, `inveda`, `inagent`, `insi`, and `incord-code` is wired dynamically through `engine_api.rs` and `memory_engine/config.rs`, verified by unit tests and `scripts/verify_live_apis.ps1`.
- **Strict Codebase Health**: All crate unit tests pass (`watchman-kit`, `watchman-term`, `watchman-engine`, `watchman-ui`), every `.rs` source file stays strictly below 2,000 lines, and UI/kit/term/browser/desktop crates enforce `#![forbid(unsafe_code)]`.
- **Responsive Native UX**: 60 FPS GPU rendering with transparent Acrylic/Mica glass, zero text clipping across viewports, reliable terminal copy/paste, and fail-closed approval gating for every risky tool or external send.

## Non-Goals
- Shipping an Electron, Tauri, or WebView2 browser shell for the desktop UI.
- Embedding or routing through Model Context Protocol (MCP) servers (`0 MCP` policy; all local services communicate over loopback HTTP/JSON or WebSocket).
- Cloud-hosting user secrets, raw `.env` values, or unredacted personal memory outside the owner's machine.
- Acting as an autonomous unattended agent that commits, pushes, or sends outbound messages without owner rules or explicit approval.

## Must Never
- Must never include `unsafe` code in `watchman-ui`, `watchman-kit`, `watchman-term`, `watchman-browser`, or `watchman-desktop` (`#![forbid(unsafe_code)]`).
- Must never hardcode service ports, origins, headers, model IDs (`incord-mini`), or `/v1/` prefixes outside `memory_engine/config.rs` and `engine_api.rs`.
- Must never bypass Risk Guard, Owner Console approval cards, or privacy token boundaries (`{{OWNER_*}}`), or fall back to an unsigned-in / out-of-credit provider account.
- Must never write, log, or leak raw project secret values or provider API keys to stdout, crash logs, or Git-tracked files.
- Must never allow any `.rs` file to reach or exceed 2,000 lines or ship any binary name other than `watchman.exe` / `watchman`.
