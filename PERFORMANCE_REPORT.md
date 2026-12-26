# Watchman Performance Benchmark Report (Original Tauri vs Native Rust + Rune)

## 1. Environment
- **OS**: Windows 11 (x86_64)
- **Original App**: `D:\Projects\watchman` (Tauri v2 + WebView2 + React 19 + Vite + TypeScript)
- **Migrated App**: `D:\Projects\Watchman-RUST` (Pure Rust + Rune GPU + Windows 11 Acrylic, 0 WebView2, 0 Node.js)
- **Last Measured**: `2026-12-25` (Post-Deliverable-C + Popup/Runner + Board Composer Cleanup + Pass 31 MiniBar/Global Popups + Inmem `BLOCKED:` Popup Release Build; live `watchman.exe` `112.03 MB`, `SHA256: 73fb9a06aa4633974d894e9b5852382f87ece4731a7248558044a8cad520d2c8`, PID `18840`; live GPU + `owner_push` `inmem.exe` `202.4 MB`, `SHA256: 840830a2a31c6495a4b947b2f24d6c5926424ccdb5e1168a5a370a55aaed7e6f`, PID `22024`, `search=gpu`, `rerank=gpu`, `accelerator_fallback=null`)

---

## 2. Measured Benchmarks (Original vs Native Rust)

| Metric | Original (`watchman` Tauri + WebView2) | Native Rust (`Watchman-RUST` + Rune GPU) | Delta / Evidence |
|---|---|---|---|
| **Distribution Footprint / Binary Size** | `D:\Projects\watchman\dist\` frontend alone = **70.08 MB (719 files)** + Tauri Rust host binary + Edge WebView2 Runtime (~250+ MB shared OS runtime) | Single self-contained `target/release/watchman.exe` = **110.93 MB**; `target/release/watchman-cli.exe` = **7.40 MB**; compressed `dist/watchman-rust-windows-x64.zip` = **42.78 MB** (`SHA256: e177135054bee48485a18d87216782b133104d32fa5189ba2fa7209bc5702ade`) | Zero external frontend files, zero WebView2; includes bundled Geist/Zen Dots fonts, 4 icon packs, sprites, 146 Voice-Help MP3s, `rustpotter`, `sonora`, `rusqlite`, `rustls`, `quinn` QUIC, `tungstenite` TLS, and `rune` GPU engine |
| **Process Count (UI)** | 1 Tauri host + 4–7 Edge WebView2 child processes (renderer, GPU, network, storage, audio) | **1 native process** (`watchman.exe`, PID `25440`, 0 WebView2 children) | Eliminates multi-process Chromium IPC and WebView2 z-order compositing overhead |
| **Idle RAM Consumption (Live Host)** | Multi-process WebView2 baseline (typically 350–650 MB combined Working Set across WebView2 children) | **153.06 MB Working Set** (idle, live re-sample `2026-12-25`) · **307.02 MB Private Bytes** (measured live on PID `25440` via `Get-Process`) | Companion daemons measured separately: `inagent` 40.29 MB WS, `incu` 5.29 MB WS, `inmem` 2,283.05 MB WS (shared across both apps) |
| **CLI Subcommand Latency (`target/release/watchman-cli.exe`)** | Node/TS or Tauri sidecar CLI | `methods`: **27 ms** · `pair`: **77 ms** · `status` (live local RPC): **155 ms** · `uninstall` (dry-run): **394 ms** · `login`: **770 ms** · `services`: **1,286 ms** (all **6/6 exit 0**) | Fresh Wave-12 release build (`7.40 MB`), pure-Rust zero-runtime startup |
| **Companion Live API Latency (`verify_live_apis.ps1`)** | Same local companion daemons (`inmem`, `inagent`, `inbrowse`, `incu`) | **15–43 ms** on core health endpoints (`inmem.groups` 16 ms, `inagent.outbound_queue` 24 ms, `inbrowse.health` 26 ms, `incu.health` 32 ms) across **77/77** passing HTTP 200 endpoints | All **77/77** endpoints pass with GPU `inmem.exe` and `TimeoutSec = 45` (`17/17` `.incord/watch.toml` checks green) |
| **Engine Unit Suite (`watchman-engine --lib`)** | N/A | **229/229 passed in 5.16 s** (plus `6/6` project gate E2E in `16.67 s` and `3/3` proxy/Insi E2E in `9.79 s`) | Includes bundled `rusqlite` SQLite importer, `rustls` SMTP/IMAP wire, `quinn` QUIC `moq-lite-07`, `memory.explain` bridge, LCS diff, UTF-8/regex search-replace, `rasterize_sketch_png`, `bar_pos.json`, AES-256-GCM vault |
| **Headless UI Suite Execution (44 UI + 46 Desktop Phases)** | N/A (requires browser/Playwright E2E) | **44/44 `watchman-ui` tests in 0.64 s** + **46/46 full-frame Rune desktop phases in 4.35 s** (~95 ms/phase) | Pure-Rust `rune::Runtime` deterministic testing without browser driver (includes Wave 12 Tab Groups & Multi-Window tests) |
| **Terminal Grid Rendering (`watchman-term`)** | `xterm.js` DOM/Canvas inside WebView2 + Tauri IPC serialization | Pure-Rust `alacritty_terminal 0.26` + GPU `rune::grid()` + dirty-row cache (`15/15` tests in **0.27 s**) | Zero IPC JSON serialization between PTY and GPU renderer |
| **Reply Quality Judge Latency** | JS/TS judge | Deterministic pure-Rust `< 1 ms` judge (`reply_judge.rs`) | Verified in `watchman-engine` unit tests |
| **Cold / Warm GUI Startup & GPU % (Side-by-Side)** | *Deferred per owner scope (`2026-12-25`)* (original `D:\Projects\watchman` release binary intentionally not built) | Live `watchman.exe` running continuously on host (`PID 25440`, `153.06 MB` WS, `1` process); fresh release packaged at `dist/watchman-rust-windows-x64.zip` | Original `D:\Projects\watchman` strictly unmodified (`OLD_DIFF=0`) |

---

## 3. Runtime Performance & Layout Warnings — Baseline vs Post-Remediation

| Baseline Finding (2026-12-24 Pass 0) | Root Cause | Remediation Applied | Post-Fix Status |
|---|---|---|---|
| **Main-thread blocking IO (161 ms)** on `nav-settings` `on_press` | Synchronous `is_autostart_enabled()` registry/disk call executed inline on UI thread (`crates/watchman-ui/src/state/mod.rs`) | Offloaded `is_autostart_enabled()` onto background worker thread delivering result via `AppHandle::update` | **RESOLVED** (0 ms UI-thread blocking on `nav-settings`) |
| **Invalid `.wrap()` on non-text containers** (`composer.rs:834`, `composer.rs:895`, `mailbox.rs:355`, `item_detail.rs:83,128,137`) | Calling `.wrap()` instead of `.flex_wrap()` on `row()` containers triggered Rune debug layout warnings | Replaced all 6 occurrences with `.flex_wrap()` | **RESOLVED** (0 invalid `.wrap()` warnings) |
| **Unkeyed sibling shift** (`shell/notices.rs` `notice-deck`, `pages/chat/drawers.rs` `uma-growth-drawer`) | Dynamic sibling insertion shifted indices without explicit `.key(...)`, risking animation state reuse | Added deterministic `.key(...)` identifiers to every dynamic sibling | **RESOLVED** (0 unkeyed-sibling warnings) |
| **Non-compliant pill corner radii (`> 12.0`)** (18 violations in `shell/air_desktop/*`) | `air_desktop` chips/buttons violated Watchman's `<= 12.0` corner radius invariant | Clamped all 18 radii to `<= 12.0` (`watchman-kit::no_rounded_pills_anywhere_in_workspace` now PASSES) | **RESOLVED** |
| **Large-file editor truncation & LCS diff scaling** | 800/1200 line caps in `viewer.rs` and naive O(N) misaligned diff in `checkpoint.rs` | Upgraded `viewer.rs` to 4,000-line paginated `rune_kit::syntax` rendering + "Show all" toggle, and `checkpoint.rs` to prefix/suffix-trimmed DP LCS unified diff (bounded at 4M cells) | **RESOLVED** |
