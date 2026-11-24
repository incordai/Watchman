# Watchman Architecture

## Index
- shape: the parts and how they talk
- layout: which folder holds what
- agents: how a provider CLI is driven
- memory engine: what the bundled engine does
- orchestration: the engine's orchestrator and Watchman as its host
- voice: hands-free speech during a run
- dna: the DNA page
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
The engine is its own repository, Inmem (`D:/Projects/Inmem`), built and bundled by `scripts/stage-engine.mjs`. It holds memory and the code index, runs the guard and the proxy through each agent's hooks, runs the orchestrator, and sets up every installed agent by itself. Its own docs are in that repo.

## orchestration
There is one orchestrator and it lives in the engine (`src/agents/orchestration`, `api/orch_api.rs`). Watchman is its UI and its host (`features/orchestration`): it runs the engine's intents (worktrees, worker sessions, turns, approvals, integration), reports facts back, and shows the run. At Go, Watchman commits an uncommitted or imported project as its baseline (`src-tauri/src/project_repo.rs`, the project's git user first). A lead with finished work waiting is reminded by the engine, and by the heartbeat and idle watch if it stays idle (`sessions/model/heartbeat.ts`, `agentWatch.ts`). Each task's CLI and model are chosen by price against the task's bar (`watchman.model_ratings` in the settings file).

## voice
Hands-free voice speaks the run as it happens: approvals and cards that need the owner (answered by voice), one short line for what the proxy handles, the agent's replies (`voice/model/notificationSpeech.ts`, `voiceDecisions.ts`). The engine's speech is asked one request at a time, a sentence to say now ahead of lines made in advance, and a stalled holder is freed after 30 seconds (`voice/model/engineSpeech.ts`); every item logs whether it played (`speech.audio`).

## dna
Settings › DNA has two tabs (`features/dna`): User DNA, built only from the owner's own words and connected sources, never the agents' work, and Agent DNA, each agent's base, instructions and playbook. The field templates live in the settings file (`watchman.dna`). The plan for its later steps is `.incord/plans/dna-page.md`.

## worktrees
A lone agent edits the project folder. A second agent, or an orchestration worker, gets its own worktree inside the project, in `.incord/worktrees/`, on a `mc/` branch, kept out of git through `.git/info/exclude` with Watchman's other scratch. A merge is judged on a dry run, by the proxy or by the owner.

## settings
`src-tauri/memory-engine.json` is the one settings file: the engine build's features per system and where models come from; each CLI's orchestrator roles; the auditor's and the proxy's model per CLI (`audit_defaults.models`, `audit_defaults.proxy_models`, the proxy always on a cheaper model than the auditor); the fallback chain between agents; the model price table; the DNA templates. Models are named as specs (`newest:<family>`, `top:<family>`) resolved against each CLI's live list, never written in code. Models and plugins download from incord.ai with no hand steps.
