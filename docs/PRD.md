# Watchman PRD

## Index
- problem: what is broken without Watchman
- what it is: the desktop app, its sessions, worktrees and proxy review
- what it is not: what people mistake it for
- users: who it is for
- scope: what is in the product now
- success: how to verify the main workflows and font size setting
- non-goals: what is deliberately not being built
- must never: what the proxy must never approve here
- governance: maintainer, setup, security reporting, license
- risks: open risks and gaps
- open questions: what still needs the owner

## Problem
Developers running multiple AI coding-agent CLIs (Claude Code, Codex, Cursor, etc.) have no unified interface: each lives in its own terminal, with no shared view of parallel work, no safe way to merge concurrent agent edits, and no memory of past mistakes or decisions across sessions.

## What it is
A desktop app (Tauri/Rust + React, v1.0.5) hosting tabbed agent sessions against locally-installed, already-authenticated provider CLIs — ten: Claude Code, Codex, Cursor, Grok Build, OpenCode, Antigravity, Pi, omp, fx, and Hermes Agent. Confirmed by README: Watchman "does not sell tokens"; tabs are sessions; the composer is the input. Worktree isolation is on-demand: a lone agent edits the project folder directly; only when a second agent starts while one is already working (or waiting on the user) in that folder does the new one get its own worktree, on first message, in `<project>-worktrees/` on a `mc/…` branch. Users can keep a second agent in the project folder anyway via "Current checkout" in the composer, or by disabling **Settings → Worktrees → A second agent gets its own worktree**. The left rail and Worktrees/Changes panels show live cards (branch, lines changed, each agent's provider/activity/duration/files, a pulsing cursor on the file being written). The Incord memory engine proxy reviews merge/discard decisions from project brief, standing rules, and prior decisions, given the conversations' ask, a dry-run merge, changed files, cross-agent file contention, and the diff; it can approve (merging only the exact reviewed commit), defer (user can "Merge anyway"), or ask the user directly if memory isn't running — nothing merges on its own without a proxy or explicit override. A dry-run merge detects same-file conflicts between sides and blocks the merge, naming the files to resolve. Discard asks first, then removes the worktree and uncommitted changes; committed work stays on its branch. Finished worktrees self-clean (checked shortly after launch, every ten minutes, and on window focus), including orphaned worktrees left by another agent tool in `.claude/worktrees/` after two hours of Git inactivity, with junctions/symlinks unlinked first so a shared `node_modules` isn't emptied; branches are always kept. Git needs global `user.name`/`user.email` set before Merge can commit. Inbox (GitHub, GitLab, Linear, Jira Cloud, Azure DevOps), notes, automations, voice I/O, phone/web pairing, and an expanding runtime API round it out.

### Agent access to Watchman itself (`/operator`)
Typing `/operator` (aliases `/mono`, `/monocode`) at the start of a composer message grants that thread a scoped local `app` CLI for the rest of the thread — `models.list`, `sessions.start/list/read/send/draft`, `folders.list/move`, `notes.list/read`. The transcript shows only the request text (README: in a translucent amber bubble); later turns in the same thread reuse the CLI without repeating the command. Other threads get no access; orchestration workers keep their separate scoped `control` workflow. This is a new attack surface not yet addressed in SECURITY.md.

## What it is NOT
- Not an LLM provider or token reseller.
- Not a replacement for Claude Code/Codex/etc.
- Not (yet) autonomous/self-merging — merges gated by Incord proxy judgment or explicit human override.
- Not a tool that worktree-isolates every agent by default anymore — isolation is now conditional on contention for the same project folder.
- CHANGELOG.md is currently empty (just the title heading) — no version-by-version history is tracked there despite the file existing.

## Users
Developers who run several AI coding agents, and new coders who have never used git: nothing may depend on a project having a repository (the owner, 2026-11-06). The owner's own use on Windows and an 8 GB Mac is the test of every release.

## Scope
- Multi-provider agent sessions (10 providers), on-demand worktree isolation, merge/discard via Incord proxy review.
- Bundled Incord memory engine, syncs to Incord Cloud or self-hosted server.
- Phone pairing (1.0.4) and Cloud box, end-to-end encrypted; phone pairing reachable via watchman.incord.ai (confirmed in README), paired from Watchman's Settings › Phones.
- OpenCode 2.x servers run alongside OpenCode 1.x (1.0.4).
- Proxy/Auditor toggled per project; decision cards.
- Agent CLI auto-updates only from Incord's own published packages.
- Uninstall runs engine's own `unsetup`.
- Inbox integrations: GitHub, GitLab, Linear, Jira Cloud (unscoped tokens only), Azure DevOps.
- Automations including conversation-title job and Jira polling trigger.
- Runtime API: steps 1-4 done; step 5 (web client) in progress.
- Voice replies shipped.
- Reviewable Plan mode, cross-harness Build handoff, task lists, checkpoints/undo, diff review, git graph, image viewer, handoff/second-opinion flows, session folders, archive, global search.
- Agent access to Watchman itself via `/operator`.
- Computer use (step 7, planned, unverified).
- Windows prebuilt installer (`Watchman_x64-setup.exe`, self-updating) is the only prebuilt package; macOS/Linux require building from source (`.deb`, AppImage, or `.rpm`), confirmed in README.
- Fedora/Enterprise Linux 10 build path documented, requiring EPEL (and on Oracle Linux 10, `oracle-epel-release-el10` + the `ol10_developer_EPEL` repo) — native `.rpm` avoids a Wayland/Mesa EGL crash the Ubuntu-built AppImage can hit.

## Success

- A user can start a session with an installed provider and continue the conversation from the same tab.
- A concurrent session can work in an isolated checkout, and a proposed merge goes through review.
- At the default font setting, Watchman UI text is 20% larger than before.
- In Settings → General, the Font size slider applies changes live in 10% steps from −50% to +50% relative to the new default. The setting returns to its saved value after restart.
- Watchman notifications and tooltips remain visible over an open Browser tab. Tooltips float over the page in their usual position, with the Browser at the same size and its pointer input available.
- Floating notices overlap across notice types, with the newest card fully visible. The user can expand the stack and act on older cards. Error and information notifications can be closed immediately and dismiss themselves after five seconds of display.
- The Browser screenshot button and shortcut capture the visible page with the mouse pointer when available. The image appears as an unsent attachment in the Browser's session or Chat page composer.

## Non-goals
- New provider adapters explicitly paused (CONTRIBUTING.md, also restated in README) until existing ten converge on shared session lifecycle, catalog probes, usage, approvals, and slash-command/skill wiring — a PR adding a new provider is closed on sight, even if the work is good; this section of CONTRIBUTING.md goes away once the pause lifts.
- No autonomous merging to main; no training/fine-tuning of frontier models.
- Any product-direction change (new surface, new provider behavior, shape-changing refactor) requires an issue opened first, per CONTRIBUTING.md — framed explicitly as "I'd rather you hear 'I'm already halfway through that' before you write it than after," not gatekeeping. New-provider PRs are not accepted even from a pre-opened issue until the pause lifts.

## Must never
- Merge, push or deploy without the review or the owner's approval the action requires.
- Switch off a guard, or route around a guard's or the proxy's refusal.
- Put a secret, key or cookie in memory, logs, findings, errors or the frontend.
- Pass a user id to an Incord service, or read the OS credential store without the owner's approval.
- Need a paid outside service to work, or hand steps after a clean install.
- Work on only one system: Windows, macOS and Linux share the same code.

## Governance
- Single maintainer; project explicitly "early," small focused PRs land faster than large ambitious ones. CONTRIBUTING.md: the maintainer may close a PR, ask to shrink it, or implement the idea differently — "a call about scope and timing, not about you or the quality of your work." Contributor Covenant (v2.1) applies to conduct; maintainer may warn, restrict, or ban. Conduct reports go through GitHub to maintainers, with an option to request privacy.
- Dev setup: Node.js 20+, current stable Rust, at least one provider CLI installed/logged in (one is enough — missing CLIs are disabled with an install hint, not a blocker). Pre-push gate: `npm run check` (vitest, `tsc --noEmit`, `cargo fmt`, `cargo clippy`, `cargo test` — same as CI), splittable into `check:web`/`check:rust`.
- Codebase layout (confirmed by CONTRIBUTING.md): `src/app/` (application composition, startup, window shell, release/update UI), `src/features/` (product behavior grouped by feature, UI+model+data+hooks+tests together), `src/integrations/harness/` (provider-independent harness core plus one folder per provider adapter), `src/platform/tauri/` (browser-to-Tauri adapters for filesystem, PTY, clipboard, platform behavior), `src/shared/` (reusable UI/hooks/utilities with no feature behavior), `src-tauri/src/` (Rust: PTYs, filesystem/git, session storage, native window). Each provider adapter under `src/integrations/harness/providers/<name>` pairs a lifecycle adapter (e.g. `claudeAdapter.ts`) with a pure, unit-tested protocol module (e.g. `claudeProtocol.ts`) — the entry point for provider-side bug fixes, fixable with only one provider CLI installed.
- Security reports go through private GitHub Security Advisories only, not public issues, with credit offered in the fix. Fixes land on `main` and in the next release only — no backport policy for older versions.
- SECURITY.md frames Watchman specifically as something that runs a coding agent on issues anyone can write and opens PRs from the result — its named threat boundaries are: hidden test/reference leakage to the worker, untrusted issue/connector/CI text causing action, secrets leaving via a pushed branch despite scanning, sandbox escape past a configured `[sandbox]` command, and `watchman mcp`/`watchman hook` (documented as read-only) being made to write. This describes an autonomous issue-working mode (`watchman issue`, `watchman improve --pr`) not otherwise described in README/CHANGELOG — open question whether this is current, legacy, or aspirational text.
- No sandboxing claim beyond worktree isolation — a Watchman session can edit files and run commands exactly as the underlying CLI would in a terminal; treat a bad prompt with that level of trust. Watchman itself holds no GitHub token (`gh` holds the login).
- MIT license, © 2026 Incord AI; design credited to MonoCode by Nick, whose MIT notice is retained in LICENSE; provider names/logos are trademarks of their owners (NOTICE).

## Risks
- Runtime API cloud mode (steps 8-10) unbuilt; step 6 deferred pending memory engine's per-project database work.
- Several engine routes Watchman already calls are not yet served.
- Security model depends on treating agent CLIs as if run directly in a terminal — confirmed verbatim in SECURITY.md.
- Phone pairing/Cloud box, sign-in flow's native-shell requests, and `/operator` CLI access are all new attack surfaces not yet addressed in SECURITY.md.
- SECURITY.md's threat model (hidden tests, `watchman issue`, `watchman improve --pr`, `watchman mcp`/`watchman hook`) describes capabilities not documented elsewhere in README/CHANGELOG — needs reconciling; may be stale from an earlier product shape or may describe an unreleased/CLI-only surface.
- Git config (`user.name`/`user.email`) must be set globally before Merge can commit — a first-run gap.
- CONTRIBUTING.md confirms: PRs may be closed, asked to shrink, or reimplemented differently at the maintainer's discretion; this is framed as a scope/timing call, not a judgment on contributor quality.
- CHANGELOG.md is empty (title only) — no recorded version history to cross-check version-specific claims (e.g. 1.0.4/1.0.5 feature attribution) against.

## Open questions
Whether SECURITY.md's `watchman issue` and `watchman improve --pr` text is current, legacy or planned: see ASSUMPTIONS.md.
