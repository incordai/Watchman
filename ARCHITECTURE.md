# Watchman-RUST — Pure Native Rust + Rune Migration

A zero-WebView, GPU-native rewrite of **Incord Watchman** built on [Rune](https://github.com/anomalyco/rune) (DX12 / Metal / Vulkan) talking directly to the existing pure-Rust Incord engine binaries (`inmem`, `inagent`, `incode`, `insi`, `inbrowse`) and `redb` storage.

## Target Native Rust Stack

| Component | Target Crate / Engine | Status |
|---|---|---|
| **Main UI** | [Rune](https://github.com/anomalyco/rune) (`rune` + `rune-kit`) | Phase 1 — Active |
| **Terminal** | Ghostty-VT (`anomalyco/opencode` `crates/terminal`) | Phase 2 |
| **Code Viewer & Diff** | OpenCode `opencode-code-view` + `rune-kit` `diff` / `code_editor` | Phase 2 |
| **Code Editing** | Lapce editor logic (`floem-editor-core` / `lapce-xi-rope`) | Phase 2 |
| **Whiteboard** | Sketch + Vello (`michaelshimeles/sketch`) | Phase 3 |
| **Diagrams** | `rune-mermaid` (17 Mermaid diagram types native GPU) | Phase 1 — Wired |
| **3D Animated Blob** | `threers` (ThreeRS) | Phase 3 |
| **VRM Avatars** | Bevy VRM1 | Phase 3 |
| **Hand Tracking** | ORT (`ort`) + MediaPipe ONNX | Phase 4 |
| **Audio & Video** | Native MoQ crates (`moq-lite` / `moq-transfork`) | Phase 4 |
| **Integrated Browser** | OpenCode CEF architecture (`browser-engine` + `browser-pane`) | Phase 3 |
| **AI Engines** | Existing Incord Rust binaries (`inmem`, `inagent`, `incode`, `insi`) | Phase 1 — Live HTTP bridge |
| **Database** | Existing `redb` storage via Inmem (`memory_kg`, `dna.redb`, `sessions.redb`) | Phase 1 — Live HTTP bridge |

## Workspace Layout

- `crates/watchman-theme` — Exact 1:1 port of Watchman CSS variables (`src/styles/index.css`): Dark & Light modes, `hsl(250, 8%, 8%)` / `97%` base, `#d97757` clay accent, `#df8b70` logo cut glow, `#6fa37a` matte sage, `#e8c547` skill gold, Windows Acrylic / Mica glass translucency, spacing, radii, and typography mapped into `rune_kit::Kit`.
- `crates/watchman-icons` — Exact Incord turbine vector mark (`IncordMark`) and Watchman navigation icon set rendered natively via `rune::Icon`.
- `crates/watchman-engine` — Lightweight background-thread HTTP client (no heavy async runtime) polling live local Incord services (`inmem` `:9180`, `inagent` `:9182`) for health, projects, memory graph, Resend/unified inbox, outreach DNA leads, and chat.
- `crates/watchman-ui` — Core Watchman desktop shell (`TitleBar`, full & 48px `CompactProjectRail`, foldable brand menu, `Projects / Agents / Companies` rail sections, `WorkspaceSidebar` with `Sessions / Explorer / Changes`) and primary pages (`Chat`, `Inbox`, `Memory`, `Workspace`, `Automations`, `Network`, `Design`, `Agents`, `Company`, `Settings`, `Ctrl+K` Search overlay).
- `apps/watchman-desktop` — Native desktop entry point with Windows Acrylic backdrop, `--snap` headless PNG verification, and automated Rune `Runtime` UI tests.

## Building & Running on Windows

```powershell
# Run interactively (DX12 native window with Acrylic backdrop)
cargo run -p watchman-desktop

# Render headless PNG snapshot for visual verification
cargo run -p watchman-desktop -- --snap target/watchman-dark.png --scale 2 --theme dark
cargo run -p watchman-desktop -- --snap target/watchman-light.png --scale 2 --theme light

# Run headless UI interaction tests
cargo test --workspace
```
