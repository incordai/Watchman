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

## layout
`src/app/` is composition, startup and the window shell. `src/features/` is product behaviour by feature, with UI, model, data and tests together. `src/integrations/harness/` is the provider-independent core plus one folder per provider. `src/platform/tauri/` adapts the browser to Tauri. `src/shared/` is reusable code with no feature behaviour. `src-tauri/src/` is the Rust host.

## agents
Each provider folder pairs a lifecycle adapter with a pure protocol module that has unit tests, for example `codex.ts` and `codexProtocol.ts`. `src-tauri/src/harness.rs` finds each CLI's binary, taking the newest install for Claude and Codex, and spawns it with `harness_spawn`. An agent running in Watchman is recorded by Watchman, and its hooks stay out of the way (`INCORD_RECORDED_BY`).

## memory engine
Built from the Chat repo and bundled by `scripts/stage-engine.mjs`. It holds memory and the code index, runs the guard and the proxy through each agent's hooks, and sets up every installed agent by itself. Its own docs are in that repo.

## worktrees
A lone agent edits the project folder. A second agent in the same folder gets its own worktree in `<project>-worktrees/` on a `mc/` branch. A merge is judged on a dry run, by the proxy or by the owner.

## settings
`src-tauri/memory-engine.json` is the one settings file for what the engine build needs, such as its features per system and where models come from. Models and plugins download from incord.ai with no hand steps.
