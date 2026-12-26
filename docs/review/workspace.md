# Workspace Review

## Existing Crates and Apps
- `crates/watchman-theme`: Dark/light liquid-glass theme tokens, bundled Geist and Zen Dots fonts, spacing dimensions, and pet sprite assets.
- `crates/watchman-icons`: Bundled SVG vector icon sets (Lucide, Hugeicons, Material, and provider logos).
- `crates/watchman-kit`: Reusable glass and neumorphic Rune UI primitives plus workspace layout and 2000-line invariant tests.
- `crates/watchman-term`: Pure-Rust ConPTY/PTY terminal emulator (`alacritty_terminal`) with dirty-row `rune::grid` rendering, links, search, and history.
- `crates/watchman-browser`: Native in-app browser host abstraction, URL safety validation, device viewport presets, and screenshot capture bridge.
- `crates/watchman-engine`: Core backend engine: config and `engine_api` registry, companion service supervisor, orchestrator parity, Haru pipeline, secrets vault, and local/mobile RPC.
- `crates/watchman-ui`: Rune GPU desktop shell, feature pages, and reactive state controllers.
- `apps/watchman-desktop`: Thin native desktop window host producing `watchman.exe`.
- `apps/watchman-cli`: Headless Watchman CLI binary sharing `watchman-engine`.

## New Addition
- `apps/pool-game`: Self-contained browser-based Classic 8-Ball pool game (HTML5 Canvas + modular ES6 JavaScript) supporting 1P vs CPU (Easy/Medium/Hard) and 2P local pass-and-play. Isolated from the Rust workspace crates; no cross-crate dependencies or dead code impact.
