# Watchman-RUST — Coding & Design Conventions

## Index
- rust and module boundaries: crate layering, unsafe rules, and the strict 2000-line ceiling
- configuration and endpoint discipline: single source of truth for ports, URLs, and settings
- ui and rune kit rules: responsive layout, zero pills, focus safety, and clickable links
- documentation and topic comments: index-first docs and symbol-level Topic headers
- error handling and logging: non-blocking UI errors, safe redaction, and structured app logs

## Rust and Module Boundaries
- **Rust 2024 edition** across the entire workspace; keep dependencies minimal and pure Rust.
- **Strict `< 2,000` lines per `.rs` file**: No source file may reach or exceed 2,000 lines (`watchman-kit::tests::no_source_file_exceeds_2000_lines` fails CI/watch if violated). Extract cohesive sibling modules (e.g., `orch_parity.rs`, `service_bridges.rs`, `design_visuals.rs`, `reply_judge.rs`, `haru_voice_guard.rs`) once a file exceeds ~1,850 lines.
- **Crate Direction**: `watchman-theme` and `watchman-icons` are leaf crates; `watchman-kit` depends only on theme/icons/rune; `watchman-term` and `watchman-browser` never depend on `watchman-ui`; `watchman-ui` composes engine + kit + term + browser; `watchman-desktop` is a thin native host.
- **Safety Attributes**: Keep `#![forbid(unsafe_code)]` at the top of every UI/kit/term/browser/desktop module and `#![deny(unsafe_code)]` in `watchman-engine`.

## Configuration and Endpoint Discipline
- **Single Config Source**: Every default port, origin, header, and timeout lives exclusively in `crates/watchman-engine/src/memory_engine/config.rs` with environment variable overrides (`INMEM_URL`, `INVEDA_URL`, `INSI_HTTP_URL`, `INSI_ERRORS_URL`, `INAGENT_URL`, `INBROWSE_URL`, `INCU_URL`, `MAILPIT_URL`, `INCORD_API_VERSION`).
- **Single Endpoint Registry**: Every HTTP URL builder lives in `crates/watchman-engine/src/engine_api.rs`. Never scatter `inmem_api_url(...)`, `inagent_api_url(...)`, hardcoded `127.0.0.1:918*`, or `/v1/` literals across feature files—enforced automatically by `engine_api::tests`.
- **Zero Hardcoded Model Fallbacks**: Never hardcode `incord-mini` or force a specific CLI/model; always read active user settings (`GET /v1/memory/settings/jobs`, `GET /v1/memory/settings/active-cli`, `GET /v1/orch/models`).

## UI and Rune Kit Rules
- **Responsive Overflow Prevention**: Every text element inside a flex column or row uses `.min_w(0.0)` with `.wrap()` or `.truncate()`; every horizontal chip strip uses `.wrap()`; never place `.w_full().wrap()` inside a horizontal icon row.
- **Zero Rounded Pills**: Use `dim::RADIUS_CHIP` (`6–8 px`) for buttons/badges/chips and `10–12 px` for cards/modals—never pill radii (`radius >= height / 2`).
- **No Blocking on UI Thread**: All network, Git, filesystem scan, and subprocess calls run in background threads (`std::thread::spawn` / `rune::task::spawn`) and write back via `AppHandle::update` / `update_if`.
- **Direct Clipboard Parity**: Copy actions write via both `watchman_engine::copy_to_clipboard` and Rune's `tx.copy` with a confirmation toast.

## Documentation and Topic Comments
- Every Markdown document in `docs/` opens with `## Index` listing each `## <section>` heading verbatim with a concise summary; never leave unresolved clarification placeholders or `TBD` markers.
- New or modified public functions and modules include a concise doc comment explaining **what** they do, **why**, and their `Topic: <short job name>` where applicable (`Topic: tests` for unit tests).

## Error Handling and Logging
- Return structured `Result<T, String>` from engine functions; surface user-facing failures via `WatchmanState::push_notice` rather than panicking (`unwrap()` is forbidden on fallible I/O or mutex locks in production code—use `unwrap_or_else(|e| e.into_inner())` for mutexes).
- Log diagnostics via `watchman_engine::app_log_line(category, message)` and never print raw tokens, API keys, or secret values.
