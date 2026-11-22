# Watchman Architecture

## Index
- shape: the parts and how they talk
- layout: which folder holds what
- agents: how a provider CLI is driven
- memory engine: what the bundled engine does
- worktrees: how parallel agents stay apart
- settings: where configuration lives

## shape
A Tauri desktop app: a React and TypeScript window, a Rust host for processes, files and git, and the Incord memory engine as a sidecar on `127.0.0.1:9180`. Agents are the user's own installed CLIs, started as child processes with their own logins. Nothing here sells or proxies model tokens.

## Layout
Generated from `.incord/layout.toml` by `inmem layout render --write`. Do not edit it by hand: change the layout file, get it approved, and render again.

```text
(root)               root files allowed: .gitattributes, .gitignore, CHANGELOG.md, CODE_OF_CONDUCT.md, CONTRIBUTING.md, Cargo.lock, Cargo.toml, LICENSE, NOTICE, README.md, SECURITY.md, game.html, index.html, minibar.html, package-lock.json, package.json, quick-composer.html, tsconfig.json, tsconfig.node.json, vite.config.ts, vitest.config.ts
.github/             Continuous integration, release workflows and contribution templates.
.incord/             Project layout and scheduled check configuration.
assets/              Project artwork and packaging assets.
dev/                 Standalone pages used for local frontend development. (may use: src/app, src/assets, src/config, src/features, src/instructions, src/integrations, src/platform, src/shared, src/styles)
docs/                Product, architecture and project documentation.
public/              Static frontend files served without transformation.
scripts/             Build, staging, packaging and project checks.
src/                 Frontend entry points and shared test setup. [its own files only] (may use: src/app, src/assets, src/config, src/features, src/instructions, src/integrations, src/platform, src/shared, src/styles)
src-tauri/           Tauri host, Rust commands, capabilities and bundled resources. (may use: vendor)
  src/app/           Application composition, startup, window shell and responsive layout. (may use: src/assets, src/config, src/features, src/instructions, src/integrations, src/platform, src/shared, src/styles)
  src/assets/        Assets imported into the frontend.
  src/config/        Configuration assembled for the app. (may use: src/shared, src/integrations)
  src/features/      Product features with their UI, models, data, hooks and colocated tests. (may use: src/app, src/assets, src/config, src/instructions, src/integrations, src/platform, src/shared, src/styles)
  src/instructions/  Instructions shipped with Watchman.
  src/integrations/  Harness integration with the shared interfaces and provider-specific adapters. (may use: src/config, src/shared, src/platform)
  src/platform/      Bridges to Tauri, browser and paired-device runtimes. (may use: src/app, src/assets, src/config, src/features, src/instructions, src/integrations, src/shared, src/styles)
  src/shared/        Reusable UI, hooks and utilities. (may use: src/styles, src/assets)
  src/styles/        Shared theme and application CSS.
vendor/              Vendored dependencies retained with their upstream licensing.
```

## agents
Each provider folder pairs a lifecycle adapter with a pure protocol module that has unit tests, for example `codex.ts` and `codexProtocol.ts`. `src-tauri/src/harness.rs` finds each CLI's binary, taking the newest install for Claude and Codex, and spawns it with `harness_spawn`. An agent running in Watchman is recorded by Watchman, and its hooks stay out of the way (`INCORD_RECORDED_BY`).

## memory engine
Built from the Chat repo and bundled by `scripts/stage-engine.mjs`. It holds memory and the code index, runs the guard and the proxy through each agent's hooks, and sets up every installed agent by itself. Its own docs are in that repo.

## worktrees
A lone agent edits the project folder. A second agent in the same folder gets its own worktree in `<project>-worktrees/` on a `mc/` branch. A merge is judged on a dry run, by the proxy or by the owner.

## settings
`src-tauri/memory-engine.json` is the one settings file for what the engine build needs, such as its features per system and where models come from. Models and plugins download from incord.ai with no hand steps.
