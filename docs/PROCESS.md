# Watchman-RUST — Engineering Process

## Index
- development workflow: plan-first execution, zero guessing, and incremental commits
- orchestrator and subagents: task splitting, worktree isolation, peer channels, and reviews
- scratchpad and incord files: how plans, handoffs, worktrees, and temp scratch files are maintained
- quality gates: docs gate, layout gate, watch checks, and code invariants
- release process: staging, binary packaging, and post-build verification

## Development Workflow
Every change in Watchman-RUST follows a strict read-before-edit and verify-before-report discipline:
1. **Context & Memory First**: Check `docs/` via `## Index`, read `.incord/plans/` and `.incord/handoffs/`, and inspect the exact target source lines (plus OLD Watchman `D:\Projects\watchman` when porting parity features) before writing any code.
2. **Plan, Then Go**: For multi-file or architectural tasks, state the exact files, invariants, and test criteria first; never guess API paths, payload shapes, or UI behavior.
3. **Minimal, Modular Edits**: Keep every module cohesive and strictly `< 2,000` lines; split cleanly into sibling modules whenever a file approaches ~1,900 lines.
4. **Verify Before Reporting**: Run `cargo check -j 1 --workspace`, relevant `cargo test` targets, `watchman-kit` structural checks, and live API probes when touching HTTP/service bridges.

## Orchestrator and Subagents
When operating in Watchman Orchestrator mode:
- **Mandatory Onboarding First**: Existing or new projects complete `docs/`, `.incord/layout.toml`, and folder organization before delegating coding tasks.
- **Worktree Isolation**: Each parallel worker operates in its own Git worktree under `.incord/worktrees/<task-id>` on a dedicated `mc/orch-*` branch so concurrent edits never collide.
- **Explicit Acceptance Tests**: Every delegated task declares its owned files and a concrete verification command (`test: ...`). Workers report facts and test outputs over peer channels (`POST /v1/agents/message` / `orch_report_fact`).
- **Safe Integration**: The lead runs `integrate_worker_worktree` (dirty-aware merge) and `cleanup_worker_worktree` (`only_if_unchanged` + branch prune) only after tests and review pass.

## Scratchpad and Incord Files
All orchestration and session continuity artifacts live inside `.incord/` at the repository root:
- `.incord/temp/`: Working scratchpad for incremental code audit notes, route diffs, and check logs (`task_scratchpad_append`). Never committed to Git.
- `.incord/plans/`: Active milestone and refactoring plans so every new session inherits the current roadmap state.
- `.incord/handoffs/`: Session handoff summaries written before `/clear` or context switches (mirrored with `POST /v1/memory/handoff`).
- `.incord/worktrees/`: Temporary Git worktrees for parallel sub-agents.
- `.incord/layout.toml` & `.incord/watch.toml`: Tracked engineering governance files enforced automatically by `inmem` and `insi`.

## Quality Gates
- **Docs Gate (`inmem`)**: All 10 required `docs/*.md` files must exist, open with a truthful `## Index`, satisfy PRD/ROADMAP/DESIGN structural checks, and contain zero open clarification markers or placeholder text.
- **Layout Gate (`inmem`)**: New source files must land inside a declared `[[part]]` in `.incord/layout.toml`, and `docs/ARCHITECTURE.md` `## Layout` must match `.incord/layout.toml` via `inmem layout render --write`.
- **Watch Loop (`inmem` + `insi`)**: `.incord/watch.toml` runs compile, unit tests, UI/size invariants, scratchpad/docs checks, live API verification, `gitleaks`, `trivy`, and `cargo clippy -- -D warnings`. Failing checks surface automatically as audit findings and auto-resolve on the next green run.

## Release Process
1. Confirm `cargo check --workspace`, `cargo test -p watchman-kit -p watchman-term -p watchman-engine`, and `scripts/checks/scratchpad_and_docs.ps1` all exit 0.
2. Stop any running `watchman.exe`, run `cargo build --release -p watchman-desktop --bin watchman`, and copy `target/release/watchman.exe` plus `assets/` into `dist/Watchman-RUST/`.
3. Run `scripts/verify_live_apis.ps1` and interactive smoke checks (terminal copy/paste, UMA Chat, Orchestrator question card, Risk Guard hook).
4. Package distributables using `scripts/package-windows.ps1`, `scripts/package-macos.sh`, or `scripts/package-linux.sh`.
