# Watchman Runbook

## Index
- setup: what a machine needs
- run: starting it in development
- test: the checks to run
- build: making an installer
- release: publishing on Windows

## setup
Node.js 20 or newer (22 for the web bundler on the Mac), current stable Rust, and at least one provider CLI that is logged in. A missing CLI is disabled with a hint, not an error. Git needs a global `user.name` and `user.email` before a merge can commit.

## run
`npm install`, then `npm run tauri dev`.

## test
`npm run check` for everything. `npm run check:web` is Vitest and the type check, and `npm run check:rust` is format, Clippy and tests.

## build
`npm run build:windows` on Windows and `npm run build:macos` on the Mac. Each first builds and stages the engine from `INCORD_ENGINE_SRC` with the features in `src-tauri/memory-engine.json`. Never run two builds in one folder at once.

## release
`npm run set-version -- X.Y.Z`, add a CHANGELOG section, then `npm run release:windows` with the engine and signing settings it asks for. Upload the installer and its signature first and `latest.json` last. Publishing needs the owner's approval.
