# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Task Board Swarm Replay Overflow Fix & Systemic Right-Side Clipping Fix Across All Pages (`watchman-kit/src/controls.rs`, `watchman-ui/src/shell/{mod.rs,task_board.rs}`, `pages/{agents,company,notes,design,chat,network}/mod.rs`, `pages/memory/{overview,records,topics,insights}.rs`, `pages/inbox/{mailbox,item_detail}.rs`, `pages/settings_dna/{agent,outreach_email_rules}.rs`):** Rebuilt Task Board Swarm Replay trace rows into clipped, wrapped vertical cards with compact `HH:MM:SS` timestamps and fixed `$-0.000` negative-zero formatting; clamped Task Board drawer width responsively to live viewport size; hardened root `main_pane` (`w(0.0).grow(1.0).min_w(0.0).clip_x()`) and `bounded_body` (`clip_x()`); wrapped split-pane right columns (`Agents`, `Company`, `Notes`, `Design`, `Chat`) in zero-basis `clip_x` flex slots and added `.clip_x()` + `.min_w(0.0)` to scrollable page containers across Memory, Network, and Inbox; moved `page_shell` padding onto its clipped inner column and enabled unconditional flex-wrapping on `settings_row` with responsive `.w_full().max_w(...)` DNA/Outreach inputs so right-side controls and text never clip off-screen.
- **Native Windows Taskbar/Window Icon, Centered Conditional Scroll-to-Bottom Button & Full User `bin` Install (`apps/watchman-desktop/src/{main.rs,os_hooks.rs}`, `crates/watchman-ui/src/{pages/workspace/mod.rs,state/workspace_tabs.rs}`, `scripts/deploy-release.ps1`):** Registered Watchman's 512×512 PNG logo via `rune::set_app_icon` before window creation so the Windows taskbar, titlebar, and Alt+Tab display Watchman's logo instead of a blank default icon; centered the transcript jump-to-bottom down-arrow button horizontally (`row().w_full().justify_center()`) and gated its visibility on real live scroll overflow (`on_scroll_offset_state` + `transcript_has_content_below`) so it only appears when content exists below the viewport; and updated deployment/install to populate `%LOCALAPPDATA%\Incord\Watchman`, `%LOCALAPPDATA%\Incord\bin`, `~/.incord/bin`, User `PATH`, and Desktop/Start Menu shortcuts.
- **Orchestrator Transient-Restart Auto-Resume, Stale-Cache Lead Wake Guard, 20s `inmem` + `inagent` Liveness Supervisor, Cost-Aware Lead & Final Commit/Push Prompt (`Watchman-RUST` `session_orch_loops.rs`, `heartbeat_loop.rs`; `Inmem` `agents/orchestration/{actions.rs,reliability.rs,text.rs}`):** Auto-resumes active orchestration runs when `inmem` restarts mid-run while Watchman stayed alive (`should_auto_resume_transient_restart_pause`, capped at 3 attempts with 25s interval and never overriding owner pause, stop, or budget hold); fixed `resolve_fresh_awaiting_lead` (`select_fresh_awaiting_lead`) so unreachable `inmem` or paused runs never fall back to stale cached `awaiting_lead_prompt` wakes; added a continuous 20-second `inmem` + `inagent` liveness supervisor (`should_auto_restart_inmem` / `should_auto_restart_inagent`) so if `inmem` (`:9180`) or `inagent` (`:9186`) ever exits mid-session Watchman automatically restarts both without waiting for an app restart; added live per-task and run `estimatedCostUsd` + `spendApi` (`GET /v1/memory/spend`) to `list`/`get`/`wait` and `<mission_state>` (`estimate_task_cost_usd` / `estimate_run_cost_usd`) plus `COST_AWARENESS_RULE` so Leads optimize cost (direct small doc/comment finalizations, batched fix messages, right-sized tiers) without ever compromising code quality, tests, or security; and updated `MODULE_REVIEW_RULE` so after committing all accepted modules the Lead explicitly asks the owner (via `owner_ask` or final summary) whether to run `git push`.
- **Inbox Email HTML Preservation, Right-Edge Clipping Fix & Manual Compose/Reply Template Picker (`Inagent` `connectors_live.rs`, `service.rs`; `Watchman-RUST` `pages/inbox/{email_html.rs,mailbox.rs,mod.rs}`, `state/inbox_ext.rs`):** Preserved raw `html` alongside plain `text` in `Inagent`'s `resend_get_received_rich`/`resend_get_sent_rich` and `GET /v1/personal/email/message` so Resend emails render as rich HTML with the `HTML`/`Plain` toggle instead of raw plain-text fallback; fixed right-side clipping in `email_html.rs` by switching link chips to `wrap_row` (`flex_wrap`) with bounded chip width, collapsing inline `[https://...]` tracking URLs to domain tags, soft-wrapping >56-char unbroken tokens, enabling text selection (`.selectable(true)`), and clipping the email body card cleanly; and added the exact same separated Investor vs. User email template picker (`apply_inbox_email_template_action`, auto-selecting the pool's configured `From` address) inside both Inbox **New Email Compose** and **Inline Reply**.
- **GitHub Issue Anti-Spam Filter, Close-on-Resolve/Clear & Safe `incordagent` Relay Support (`Inmem` `guard/github_issues.rs`, `api/settings_api.rs`, `guard/github_issues_tests.rs`):** Added `is_github_worthy` so automated GitHub issues are only opened for confirmed high/critical Bugs or Security findings (`severity >= 4`, blocking all `FindingCategory::Improvement`, `static_sensor` style metrics, and test-only file spam); prioritized `Step::Close` ahead of opens in `sweep_with` with a per-sweep cap (`MAX_OPENS_PER_SWEEP = 5`); added `close_open_issues_for` inside `clear_audit_findings` and `clear_solved_audit_findings` so cleared/resolved findings close their linked GitHub issues before rows are removed; and added zero-secret server-side relay fallback (`INCORD_GITHUB_ISSUE_RELAY` / `services.github_issue_relay`, `bot: "incordagent"`) for zero-auth public issue posting & closing.
- **Uma Company Email Access & Per-Pool Senders, Strictly Separated Investor/User Email Templates, and Native Platform Posting Policy Engine (`Inagent` `email_templates.rs`, `platform_policy.rs`, `connectors_live.rs`, `outreach.rs`, `outreach_intel.rs`, `service.rs`; `Watchman-RUST` `engine_api.rs`, `memory_engine/uma_email_policy.rs`, `agents/uma_tools.rs`, `state/dna_outreach.rs`, `pages/settings_dna/outreach_email_rules.rs`):** Synced Watchman's non-secret `agent-mail-server.json` & `agent_mail` Resend connector metadata into `Inagent`'s `check_email_access()` and honored explicit `from_address` across Resend, Gmail MIME, and SMTP (`GET /v1/personal/email/accounts`); added strictly separated `investor_sender_email` vs. `user_sender_email` per-pool defaults and per-playbook `sender_email`/`default_template_id` overrides; shipped 10 built-in pool-pure email templates (5 Investor/VC with zero Pro-credits copy + 5 User/Developer/Customer with zero fundraising copy) plus custom CRUD (`GET/POST/DELETE /v1/personal/outreach/templates`) wired into 5-layer fused outreach composition; upgraded `platform_policy.rs` (`GET /v1/personal/platform/rules`) to reject raw Markdown (`**bold**`, `## headings`, `[label](url)`, fenced code) on X, LinkedIn, Facebook, and plain-text Email while allowing full Markdown and blocking `#hashtags` on Reddit; exposed `email_accounts`, `outreach_templates`, and `platform_rules` as direct Uma tools; and added compact dropdown/tooltip Settings › DNA › Agent › Outreach cards for Company Email Access & Senders, Separated Email Templates, and Platform Posting Policies.
- **Strict AI Auditor vs. Insi Automations UI Separation (`pages/automations/{auditor.rs,insi_checks.rs,mod.rs}`):** Removed duplicate `Insi checks`, `Issues Insi worked`, `Runtime errors`, `AI Research`, `GitHub`, and `Insi` settings sections from the **AI Auditor** panel so AI Auditor shows only `Findings` and `Settings` (Triggers, Instructions, AI Model, Review), and moved `GitHub account`, `Insi AI model` (used only when optional AI Research is ON), and live status exclusively into the standalone **Insi** panel.
- **Orchestrator Stale-Loop Control-Grant Race Fix, Auto-Resume on Prompt & Instant `<orchestration_resume_state>` Checkpoint (`orch_efficiency.rs`, `session_orch_loops.rs`, `session.rs`):** Fixed a concurrency race where an exiting superseded orchestration host loop blindly called `revoke_lead_control_grant` and `cancel_orch_loop` on the newly resumed loop (causing `Connection revoked or unauthorized` in `watchman-cli control`), registered the Lead's control grant synchronously inside `orch_run_resume_active`, wired `maybe_auto_resume_paused_orch_on_prompt` in `send_session_turn` so typing `"resume the work"` in the composer immediately resumes a paused orchestration run, and injected a compact `<orchestration_resume_state>` block (`build_orch_resume_context_block`) on Lead cold/resumed turns so the Lead acts immediately on exact failed/pending `task_id`s without re-reading already-accepted work.
- **Orchestrator Stream-Drop Auto-Recovery, Frame-Safe Error Solutions, Changed-Files Bar Clearance & Quota Banner Guard (`session_fallback.rs`, `orch_cards.rs`, `pages/workspace/mod.rs`, `transcript.rs`, `session_polish.rs`):** Added transient agent stream-drop patterns (`conversation update stream lost`, `subscriber fell behind`, `connection to the agent was interrupted`, `stream lost`, `broken pipe`, `connection reset`) to `classify_turn_failure` so Watchman auto-retries/recovers instead of failing long-running workers; aligned `lead_run_notice` inside the 860px composer frame with `clip_rounded`, bounded headlines, and concrete `Solution:` guidance (`orchestration_error_solution`) for every error class (plus `Solution:` lines on auth and quota banners); hid the bottom `Changed N files` strip during active/paused orchestration runs, filtered internal `.incord/` scratch paths, and added 68px bottom scroll padding so the runner mascot never overlaps `Keep`/refresh buttons; and fixed `is_quota_limit_turn` so the manual account-switch banner only appears on genuine unrecovered failed quota turns rather than succeeded replies or auto-recovered turns.
- **Orchestrator Efficiency & Token-Diet Suite — Tiers 1, 2 & 3 (`Inmem` `title_job.rs`, `orch_api.rs`, `code_edits_api.rs`, `edit_marks.rs`, `spend.rs`; `Watchman-RUST` `orch_efficiency.rs`, `engine_api.rs`, `os_sandbox.rs`, `session_orch_loops.rs`):** Hard-skipped LLM `title job` CLI spawns on internal orchestration wake/lead/worker prompts (assigning deterministic 0-token titles cleanly); wired `INMEM_TRIM_AUTO=1` into sandboxed workers plus high-signal worker shell output compression (`trim_worker_shell_output`) and `inmem trim` guidance; added mid-task worker context checkpoint rotation (`should_checkpoint_worker_context` at 120K / 3× estimate + compact `<2K` `build_worker_checkpoint_handoff_prompt`); injected a concise `HostCapabilityManifest` into cold-start lead/worker context and added zero-LLM pre-review classification (`classify_worker_pre_review` + `is_host_capability_mismatch_issue`) so Windows sandboxes never deadlock on Linux-only ELF/WSL tests; added lightweight `GET /v1/orch/runs/{id}?summary=1` polling (`orch_fetch_run_summary`) shrinking status polls from ~81 KB to <3 KB; silenced 60× advisory HTTP 400s on `POST /v1/memory/code/edits/mark` for out-of-checkout worktree/artifact edits; added adaptive worker model/effort tiering (`select_adaptive_worker_tier`); and recorded real orchestration `TurnSettled` token counts into `spend.redb` under `source::ORCHESTRATOR` (`"orchestrator"`).
- **Uma 7-Gap Outreach & Reply-on-Reply Intelligence Engine (`Inagent` `outreach_intel.rs`, `outreach.rs`, `service.rs`; `Watchman-RUST` `engine_api.rs`, `bi_graph/query.rs`, `uma_tools.rs`, `watchman-cli`, `state/dna.rs`, `pages/settings_dna/agent.rs`):** Closed all 7 outreach conversion gaps with strictly separated Investor (`investors`, `inv:*`) vs. User/Customer (`users_customers`, `org:*`) pools enforced end-to-end; added direct `prospect_graph.redb` → `inagent` batch import (`POST /v1/personal/outreach/import_bi`, `watchman-cli bi queue-campaign`, Uma `bi_queue_campaign`, and 1-click **Queue 10 Investors** / **Queue 10 Users** UI buttons); added per-project pool-scoped playbooks (`GET/POST /v1/personal/outreach/playbooks`); replaced hardcoded Pro-credits templates with 5-layer context fusion (Prospect Graph thesis/portfolio/hiring triggers + live `Inmem` Project Memory proofs + Owner DNA voice + thread history + pool-specific CTA so Investors never receive Pro-credits spam); built the multi-turn Reply-on-Reply intent state machine (`POST /v1/personal/outreach/reply` handling `OptOut`, `Referral` auto-spawning same-pool warm leads, `TimingSnooze`, `MeetingRequest` with live Google Calendar busy-slot merging & prospect timezone inference, `Objection` playbook rebuttals, `TechnicalQuestion` live project-memory answers, and `Interested`); added the bounded Follow-Up Cadence engine (`POST /v1/personal/outreach/followups/run` strictly skipping replied/snoozed/booked/suppressed leads); unified cross-channel dedupe on canonical `bi_id`; and added closed-loop per-pool funnel telemetry (`POST /v1/personal/outreach/outcome`) feeding winning angles back into `Inmem` AI DNA.
- **Portable Prospect Intelligence Graph (`prospect_graph.redb`) with Strictly Separated Investor vs. User/Company Pools, Live Collectors, Inmem Graph Sync & 6-Hour Auto-Watch (`bi_graph/{mod,schema,ingest,query,tests}.rs`, `uma_tools.rs`, `watchman-cli`, `heartbeat_loop.rs`, `state/dna.rs`, `pages/settings_dna/agent.rs`):** Added a pure-Rust (`#![deny(unsafe_code)]`) portable `redb` intelligence database (`prospect_graph.redb`) storing Investors/VCs (`bi_investors`, `inv:*`, `pool: "investors"`) and Users/Customer Companies (`bi_organizations`, `org:*`, `pool: "users_customers"`) in strictly separate tables and query lanes so they are never mixed; wired live polite open-feed collectors (VC List CC-BY-4.0, FindFunding paginated API, Awesome OSS Investors, YC 6,429 companies + hiring + daily `changes/latest.json`, Dealroom AI market maps + live signals, HN Who-is-Hiring official Firebase API, and Greenhouse/Lever/Ashby public ATS job boards) with per-source incremental delta cursors; added idempotent Inmem Knowledge Graph sync (`POST /v1/memory/graph/nodes` with separate `pool` tags & `RelatedTo` edges), dedicated Uma direct tools (`bi_stats`, `bi_search_investors`, `bi_search_users`, `bi_search_opportunities`, `bi_refresh`, `bi_sync_graph`), `watchman-cli bi <build|refresh|stats|query|sync-graph>`, automatic 6-hour delta refresh inside `heartbeat_loop.rs`, and live separated Investor/User counters + Refresh/Sync controls in Settings › DNA › Agent › Outreach.
- **Uma Project Memory Access, DNA Outreach Project / Platform Targeting & Lead Network Graph, and Live Social Growth Niche Drafting (`local_db.rs`, `uma_tools.rs`, `dna_full.rs`, `social_growth.rs`, `state/dna.rs`, `state/social_growth.rs`, `pages/settings_dna/agent.rs`, `pages/chat/drawers.rs`, `chat_prompt.rs`):** Gave Uma live access to all active workspace projects and `inmem` project memory (`project_list`, `project_memory_context`, `project_facts`, `project_roadmap`, plus `social_growth_status`/`refresh`/`config`/`draft` direct tools and automatic `OWNER ACTIVE PROJECTS & OUTREACH LEAD CONTEXT` injection); added an **Outreach Projects, Research Sources & Target Audience** panel in Settings › DNA › Agent › Outreach with live `inagent`-hydrated `offer_summary`, editable **LinkedIn Dork Queries** & **X Search Queries**, source toggles (`LinkedIn`, `X`, `GitHub`, `HN`, `Reddit`), one-click **Fill from Project Memory**, and a live GPU **Outreach Lead Network Graph** (`mermaid_diagram_card` + `Graph`/`DNA` badges + **Open Knowledge Graph** jump); and fixed `social_growth.rs` to parse `inagent`'s real nested `config`/`social_growth`/`x_growth` payload (`cross_platform_drafts`, `x_growth.draft_suggestions`, `cross_platform_trends`, `opportunities`), fixed `POST /v1/personal/draft/social` (`commanded_by_owner`, `owner_prompt`, `draft_text`) and `POST /v1/personal/social/schedule` (`body`, `scheduled_at_unix`, `approved`) contracts, and added live **Niche Research & Watch Rules** + **Ready Niche Drafts** (`Edit` / `Queue Card` / `+2h`) inside the Social Growth Copilot drawer.
- **Explorer VS Code–Style Right-Click Context Menu, Copy Path & Add to Chat (`explorer_tab.rs`, `sidebar/mod.rs`, `workspace_sidebar.rs`):** Added inline `Add to Chat (@file)` and `Copy Path` quick buttons on selected Explorer rows plus a full right-click context menu across Explorer tree and search rows (`Add to Chat`, `Copy Path`, `Copy Relative Path`, `Open / Expand`, `Reveal in File Explorer`, `New File / Folder`, `Rename`, `Delete`).
- **Full Live Runtime Wiring of Adaptive Tool Records & Waves 1–10 + Real 45-Check Proofs & Benchmarks (`Inmem` `watchman_api.rs`, `watchman_events.rs`, `jobs.rs`; `Watchman-RUST` `session_hooks.rs`, `session.rs`, `pages/chat/thread.rs`, `pages/notes/editor.rs`, `os_hooks.rs`, `main.rs`, `shell/footer.rs`, `watchman-browser/cdp.rs`, `session_channels.rs`, `session_fallback.rs`, `workspace_sidebar.rs`, `verify_real_api_proofs.ps1`; `watchman-benchmarks` `run_watchman_perf_bench.ps1`):** Auto-optimized every `watchman/record` tool call into lossless Zstd `RAW_BLOBS` with background zero-LLM filter promotion (`watchman_filter_promotion`); wired `evaluate_prefix_stability` into every live session turn and `should_hibernate_idle_session` into `sweep_cache_guard`; rendered fenced `mermaid` blocks natively via GPU cards across Coding Station, UMA Chat, and Notes Preview; added `--single-panel` (`640×720`) quick-window launch mode and live `saved Xk tok` footer badge; wired `ANNOTATED_DOM_JS` into CDP (`read_annotated_dom` / `browser.read` `format=annotated` / `browser.read_annotated`) and `SentenceQueue` into live streaming TTS; wired `collect_recent_project_files` into Quick Open; extended `verify_real_api_proofs.ps1` with real end-to-end proofs 38–42 (`inmem trim`, `code_trace`, `code_claim`/`code_release`, `RAW_BLOBS` roundtrip, `browser-host` origin gate + stdio framing); and added `run_watchman_perf_bench.ps1` writing real measured latencies and token savings to `scores.jsonl`.
- **Orchestrator Resilience, Sliding-Window Wake Limiter, Cold-Cache Handoff Divider & Waves 6–10 (`heartbeat_runtime.rs`, `heartbeat_loop.rs`, `settings_agents.rs`, `worktree_setup.rs`, `cache_guard.rs`, `branched_tree.rs`, `transcript.rs`, `task_board.rs`, `design_js.rs`, `watchman-cli`, `search.rs`, `Inmem` `machine.rs`):** Added actionable `Next step:` recovery guidance on lead/worker failures and downstream worktree inheritance (`sync_dirty_main_files_to_worktree`) so uncommitted integrated files carry into M1/M2 worktrees; guaranteed fresh `GET /v1/memory/session/packet` reload on cold/expired cache, compact, clear, and restart with a visible centered-icon terminal handoff divider (`ic::BRAIN` pill replacing the middle dot); added configurable sliding-window wake rate limiting (default 3 wakes per 10 minutes, auto-resetting on progress, escalating stalled runs to Proxy or Owner Notification, plus auto-resume for non-owner-paused runs); added prompt-cache prefix-stability monitor, startup provider prewarm, and idle hibernation (`cache_guard.rs`); added native pure-Rust Rune GPU Mermaid diagram renderer (`flowchart`, `sequence`, `state`, `class`); throttled idle empty-workspace repaints to cut idle CPU; added chronological `SwarmReplay` metrics in the Task Board Trace tab; added compact `[id]` interactive DOM extraction (`ANNOTATED_DOM_JS`) and strict local-origin + native-messaging framing (`watchman-cli browser-host`); and added recency-weighted file collection (`collect_recent_project_files`) and deterministic `scores.jsonl` benchmark logging.
- **Native Live CLI Output Trimming (`inmem trim`), One-Shot `code_trace`, Serialized Merge Lock & Cargo Build Coordinator (`worktree_setup.rs`, `os_sandbox.rs`, `search.rs`, `project_sites.rs`, `Inmem` `watchman_events.rs`, `headless_cmd.rs`, `code_index/tools.rs`, `insi_runner.rs`):** Added `inmem trim` live CLI output trimmer + `inmem trim gain` with call-#1 builtin shape trimming and fixed PowerShell/Bash `canonical_tool_key` extraction; added one-shot `code_trace` ranked AST investigation packets; enforced fail-loud `SearchLimits` (`search_project_content_bounded`) skipping `.incord/` and `.log`; added per-repo serialized worktree merge locking (`with_repo_merge_lock`); coordinated shared worktree `CARGO_TARGET_DIR` + bounded `CARGO_BUILD_JOBS` + optional `sccache` across all 6 worker harnesses and Insi; and defaulted container runtimes to headless Docker (WSL2 on Windows, Colima on macOS/Linux) with a dedicated Colima entry.
- **5-Built-in Automations Split — Proxy, Static Checks (0 AI), Insi (0 AI, Research OFF), AI Auditor (AI Only), Background Jobs (`pages/automations/mod.rs`, `insi_checks.rs`, `auditor.rs`, `state/automations_split.rs`):** Separated free deterministic **Static Checks** (ON by default, 0 AI) and **Insi** isolated tests (ON by default, 0 AI, opt-in AI Research OFF by default) into standalone Automations built-in cards and editors independent from the opt-in **AI Auditor** (`llm_enabled`, OFF by default), and filtered noisy low-severity `static_sensor` style metrics (`severity <= 3`) out of the Project Board.
- **Native Text Selection & Copy Across App & Terminal (`workspace/mod.rs`, `transcript.rs`, `chat/thread.rs`, `notes/editor.rs`, `notices.rs`, `task_board.rs`, `orch_cards.rs`, `watchman-term/keymap.rs`, `terminal.rs`):** Enabled Rune `.selectable(true)` and `.selection_group(true)` across Coding Station transcripts, UMA Chat streams, Markdown replies, Notes previews, Task Board alerts, and Owner Decision details; added Windows `Ctrl+C` (`\u{3}`) terminal smart-copy handling and immediate selection highlight redraws.
- **39-Check Real Pre-Deploy API & Hook Proof Suite (`scripts/checks/verify_real_api_proofs.ps1`):** End-to-end verification against an isolated `inmem.exe` instance covering GPU health, session handoffs, lessons/todos/mistakes, Tool Records, Personal Memory + DNA + Knowledge Graph, Owner Console SSE + Proxy, hook gates (`pre-tool`, `code-edit`, `permission-request`), Option B topic filtering, and saved-session garbage filtering.
- **Per-Task Go Card Model Picker & Worker Summary (`orch_cards.rs`, `orch_recovery.rs`, `workspace_sidebar.rs`, `dropdown.rs`):** Go cards display explicit worker counts and assigned models in the header and provide a wider searchable multi-provider Model Picker dropdown per task synced via `PATCH /v1/orch/proposals/{id}`.
- **Live USD Cost Telemetry (`Inmem` `spend.rs` + `spend_api.rs`, `watchman-engine` `inmetric.rs`, `pages/memory/insights.rs`):** Computes cached/uncached USD costs from `model_prices` on `GET /v1/memory/spend` (`cost_usd_24h`, `total_cost_usd_24h`) and surfaces `~$X.XX` directly on the Insights `Tokens tracked` dial.
- **Universal Multi-Provider Tool Call Recording (`Inmem` `watchman_api.rs`, `ledger_api.rs`, `capture_session.rs`):** Records completed tool calls from ALL providers (`agy`, `claude`, `codex`, `copilot`, `cursor`, `windsurf`) via `POST /v1/memory/watchman/record` and Watchman `tool_step` capture events into `watchman.redb` so Tool Records populate across every agent.
- **Orchestration-to-Task-Board Sync (`Inmem` `orch_api.rs`, `watchman-engine` `task_board.rs`):** Automatically mirrors approved orchestration runs into `/v1/memory/tasks` and merges live `/v1/orch/runs` into the Task Board dropdown and snapshot so the Task Board drawer never shows `"No tasks yet"` when runs exist.

### Fixed

- **Runner Game 3×5 Pixel Arcade Font + Center Scroll-to-Bottom Hurdle, Real-Time Roadmap Sync, Non-Transparent Viewport-Clamped Right-Click Menus & Compact Multi-Toggle Dropdown Settings (`watchman-theme`, `watchman-kit/{glass,dropdown}.rs`, `composer_runner.rs`, `state/arcade/runner.rs`, `pages/workspace/{mod,composer,terminal_overlay}.rs`, `sidebar/explorer_tab.rs`, `shell/titlebar.rs`, `state/workspace_tabs.rs`, `pages/settings_dna/{mod,agent,policy}.rs`, `state/dna.rs`):** Ported old Watchman's exact 3×5 bare pixel-art arcade font (`pixelText.ts`) for `SPACE TO PLAY` and `HI 00085 00051` right above the composer rim (zero gray pill boxes); added the centered scroll-to-bottom down-arrow button (`session-jump-to-bottom`) integrated as an active hurdle that the idle runner pet leaps over; wired live orchestration worker completion (`X/Y tasks`) into the composer Roadmap progress strip and triggered immediate roadmap refresh on task status changes instead of waiting 30s; fixed swapped `pin(left, top, right, bottom)` coordinates across all 4 right-click menus (top-bar tabs, tab groups, terminal, Explorer) with dynamic viewport clamping and a crisp opaque `context_menu_surface` / `menu_bg` matching notifications; and built reusable `multi_toggle_dropdown` (`ToggleDropdownSpec`) + compact `settings_group`/`settings_row` with `(i)` tooltips across Settings › DNA › Agent & Policy.
- **Real Per-Message Date & Time Across Sessions/Chat/Orchestrator + Compact Single-Line Computer Use (`incu`) Card (`usage.rs`, `transcript.rs`, `chat/thread.rs`, `chat/cards.rs`, `state/session*.rs`, `state/chat_prompt.rs`):** Replaced every hardcoded `"now"` timestamp and stuck `"now · .."` orchestrator lead duration across Coding Station transcripts, UMA Chat bubbles, Orchestrator lead turns, and sidebar items with real local date+time (`Dec 29, 2:43 PM`) and accurate elapsed durations (`14.2s`, `1m 12s`), and simplified the inline Computer Use (`incu`) chat display into one compact human-readable line (`Computer Use · Opened Brave Browser  [Done]  Dec 29, 12:15 PM`) with zero raw JSON dumps and no nonsensical `Undo Action` button.
- **Rich Task Board Overview (Goal, Required Tests, Acceptance & Worker Subtasks), Zero-404 Orch Loading, Shared Sandbox Tools Dir, `lesson_write` `why` Field, `:9185` Single-Flight Guard & Lead-Verified Review Acceptance (`task_board.rs`, `state/task_board.rs`, `shell/task_board.rs`, `os_sandbox.rs`, `orchestrator.rs`, `services.rs`, `http.rs`, `Inmem` `actions.rs` & `topic_naming.rs`):** Upgraded the Task Board drawer to default to a comprehensive **Overview** tab showing the full task objective/plan, required tests & acceptance criteria with `PASS`/`FAIL`/`PENDING` status, all worker subtasks (model, scope, required test, status, result/error), and real `X/Y workers done` progress; auto-selected active tasks ahead of stale stopped runs and eliminated spurious HTTP 404 polls on orchestration-only runs; mounted `<project>/.incord/temp/tools` (`WATCHMAN_TOOLS_DIR`) inside `insbx` worker sandboxes so Lead-installed toolchains avoid `%USERPROFILE%` `Access is denied`; added the required non-empty `why` field to `save_plan_decision_memory` (eliminating HTTP 400 on `POST /v1/memory/lesson_write`); serialized `ensure_insi_errors_running` with a single-flight lock + TCP port check (eliminating `bind 127.0.0.1:9185: os error 10048`); suppressed false `http.slow` noise on intentional `?timeout_s=` long-polls; added `leadVerifiedEvidence` support to `Inmem`'s `control review` gate so Lead-verified work no longer wastes an extra worker turn just to echo `Remaining issues: none`; and backed off `topic_naming` cleanly for 5m with an accurate budget-pause log when the hourly background cap is reached.
- **DNA Page Full Live Wiring — Float `completion_pct`, Null Outreach Fields & Live Company/Projects DNA (`dna_full.rs`, `state/dna.rs`, `pages/settings_dna/{mod.rs,policy.rs}`):** Fixed `fetch_dna_snapshot_full()` failing silently whenever `inmem :9180` returned `"completion_pct": 83.0` (float into `u32`, which wiped out all Identity fields, 38 Contacts, Voice fingerprints, Episodic Signals, and newly added Holdings/Watchlist & Learning Map items) via `deserialize_pct_u32` and per-table fault-tolerant parsing (`parse_dna_snapshot_value`); fixed `fetch_outreach_dna_full()` silently dropping all 37 live leads and LinkedIn/X queries whenever `inagent :9186` returned `"booking_link": null` / `"owner_timezone": null` via null-tolerant deserializers (`parse_outreach_dna_value`); surfaced real DNA load/save notices & errors in `state/dna.rs`; and replaced the static Company DNA placeholder with live workspace projects, outreach promotion toggles, and founder/company context from `dna.redb`.
- **All-12-Provider Orchestration Shell Permission Elevation, Multi-Provider Isolated Profile Pre-Creation & Sidebar Worktrees / Queued Mascot Polish (`os_sandbox.rs`, `protocol_agy.rs`, `protocol_codex.rs`, `runner.rs`, `accounts.rs`, `session_orch_loops.rs`, `session_fallback.rs`, `sessions_tab.rs`, `workspace_sidebar.rs`):** Unified headless orchestration lead/worker permission handling across all 12 CLI providers (`antigravity`, `claude`, `codex`, `grok`, `incode`, `copilot`, `cursor`, `hermes`, `fx`, `opencode`, `pi`, `omp`) via `effective_orchestration_proxy_level` in `runner.rs` and `should_auto_approve_codex_orchestration_request` in `protocol_codex.rs` so `watchman-cli.exe control` and worker build/test commands never deadlock while planning stays strictly read-only and Incord `PreToolUse` hooks remain enforced; pre-created isolated profile directories across all providers in `apply_isolated_account_env` and granted `--keep-w` on Antigravity's named profile `.gemini/{antigravity-cli,config,projects}` inside `insbx` to prevent Windows `mkdir ... Cannot create a file when that file already exists` crashes; classified Antigravity startup/mkdir failures as fallback-eligible (`CrashedEmpty`); stopped marking `"queued"` workers as `active` in `tasks_to_subagents` and deduplicated outer worktree header mascot animation when inline agents are visible; folded internal `mc/orch-*` / `orch/*` / `mc-orch-*` worktrees into the single project Worktree card instead of rendering a duplicate second box while preserving user worktrees; and wired the `N agent ⌄` chevron to show/hide inline agents and subagents.
- **Proactive 98% Fallback With Handoff, Live 60s Per-Account Usage Heartbeat, Antigravity GPT/Claude Cross-Bucket Fallback & Mascot Active-State Gating (`session_fallback.rs`, `session_hooks.rs`, `session_orch_loops.rs`, `session.rs`, `heartbeat_loop.rs`, `project_menu.rs`, `sessions_tab.rs`, `transcript.rs`, `orch_cards.rs`, `shell/task_board.rs`):** Polled all provider accounts concurrently on `refresh_usage()` every 60s while active (and after every settled or failed turn), overwriting `providers.snapshot.account_usage` directly so both exhaustion and quota recovery are reflected immediately with zero shadow cooldown state; added proactive 98% pre-turn switching with memory handoff across sessions and orchestration workers (6 hops); stopped account-wide Codex/Claude usage limits from burning hops on other models of the same dead account; searched all accounts and both Antigravity quota buckets (Gemini + Claude/GPT) during cross-provider fallback while excluding >= 95% accounts; and gated project, worktree, session, and subagent mascot animations strictly on actively working agents/runs so stopped or paused work never keeps hopping.
- **Proxy Codex Stdin Overflow, 99k-Row Trajectory Scan, Task Drawer `ESCALATED`/404 & Bounded PDF Inflation (`task_board.rs`, `documents.rs`, `Inmem` `codex/cli.rs`, `local_agent.rs`, `agy/trajectory.rs`, `agents/task_board.rs`):** Streamed Codex CLI prompts via stdin (`codex exec -`) to eliminate Windows `The command line is too long.` Proxy failures; filtered Antigravity trajectory SQLite queries to `step_type IN (14, 15)` to remove 4.7s full-table scans; resolved worker `assignmentId` / `orch-<run_id>` tags to their parent Task Blackboard; stopped mapping stopped/cancelled/failed orchestration runs to `ESCALATED` in the Task Drawer (preventing fake `Approve` buttons and `HTTP 404` errors) and sorted active runs first; and bounded PDF stream `ZlibDecoder` inflation (`4 MiB`/stream, `2 MiB` extracted text, `32 MiB` file cap).
- **Memory Page Global Footer Layout, Opaque Prompt Outline Hover & Project `.incord/` Scratchpad (`shell/mod.rs`, `pages/memory/mod.rs`, `pages/workspace/mod.rs`, `os_sandbox.rs`, `session_orch_loops.rs`):** Bounded the main page body slot (`h(0.0) + grow(1.0) + min_h(0.0) + clip_rounded(0.0)`) and removed the duplicate bottom `Notes`/`Refresh` bar from the Memory sub-rail so Memory follows the global `UsageFooter` cleanly without overflow; switched the prompt outline hover preview to opaque `opaque_popup_surface`; and restored per-project `<project>/.incord/temp/scratchpad/<sid>/scratchpad.md` creation for orchestration workers.
- **Sidebar Incord Memory-Session Linking, Cold-Session Handoff Restart & Heartbeat Usage Auto-Refresh (`sessions/memory.rs`, `state/session.rs`, `state/session_hooks.rs`, `sessions_tab.rs`, `heartbeat_loop.rs`):** Persisted linked Incord engine session IDs (`memory_session_ids`) with a compact sidebar brain indicator, cleared stale native `provider_session_id` on app reopen and cold-session restarts so agents start fresh lightweight threads seeded by `GET /v1/memory/session/packet` instead of resuming huge built-in provider transcripts, showed `"Preparing handoff & loading session memory packet…"` during cold-session restarts, and linked automatic provider quota refresh (`refresh_usage`) to Heartbeat, 10-minute cadence, and settled turns.
- **Stop Escalating Memory-Served Reads & Capture Antigravity Tool Results (`Inmem` `escalate.rs`, `capture_session.rs`, `watchman/mod.rs`):** Exempted `"Not an error:"`, `"Served from memory:"`, and `"WATCHMAN HAS ALREADY RUN THIS CALL"` responses from `escalate_repeat_block` so successful memory-served reads never raise false `LEVEL 1 Tool call | Repeated guard block` Owner Console popups; captured Antigravity `toolCall.result` / `tool_result` outputs and added `read_file` (`Path`) to Watchman's deterministic read allowlist.
- **Clean Worktrees Card, Human-Readable Transcript & Tabbed Terminal Dock (`sessions_tab.rs`, `session.rs`, `transcript.rs`, `session_hooks.rs`, `terminal.rs`, `orch_cards.rs`):** Restored the rounded old-app Worktrees card (`N agent` rows, indented edited files, and subagents), defaulted transcript activity folds to collapsed (`work_open: false`), filtered raw `Think`/`Reasoning` steps from visible chat UI (retaining them in background state for voice narration), removed the noisy subagent strip from `ProjectTerminalDock`, and restored compact inline orchestration worker rows.
- **Task Board Header Overflow & Stale-Run Go Conflict (`task_board.rs`, `session_orch.rs`, `Inmem` `orchestration/service.rs`):** Clipped and bounded the Task Board selector inside its flex slot so long titles truncate cleanly without overlapping `+ New task` / `Repo map`, auto-stopped stale `paused` runs with zero active workers when approving a new orchestration proposal, and stopped bouncing run-conflict `400` errors back to Codex as automated rewrite prompts.
- **Harmless PermissionRequest Auto-Allow & Saved-Session Garbage Filter (`Inmem` `permission_request.rs`, `session_topics.rs`, `worth_keeping.rs`, `watchman-engine` `sessions/memory.rs`):** Auto-allowed secret-free `.md`/docs edits, read-only git/repo inspection commands, and local memory bookkeeping calls with zero Owner Console popups or Proxy tokens; blocked internal orchestration/Go-refusal/heartbeat prompts from creating `Session:` topics or saving as owner turns; and stripped `<watchman_proposal>`, `<watchman_orchestration_plan>`, `<thinking>`, and `<reasoning>` envelopes before saving memory.
- **Local DB Concurrency, Calendar Offset Instants & Test Isolation (`local_db.rs`, `calendar.rs`, `registry.rs`, `notes.rs`):** Made legacy JSON-to-`redb` migration atomic inside one write transaction with iterator error propagation, replaced lexicographical calendar timestamp bounds with offset-aware RFC 3339 instant parsing, tightened `is_cargo_test_exe_path` and `WATCHMAN_TEST_DATA_DIR` validation, and eliminated millisecond ID collisions in `save_note_in`.

- **Zero-Token Doc/Markdown Guard Exemption & Old-Project Onboarding (`Inmem` `pre_tool.rs`, `escalate.rs`, `docs_gate.rs`, `old_project.rs`):** Exempted `.md` / `docs/**` documentation edits and Antigravity native read tools from Proxy `forward_all` review (while keeping secret scanning enforced), and stopped hard-blocking existing/old codebases on generating 10 boilerplate docs + `.incord/layout.toml` before fixing code.
- **Free Static/Insi Checks vs Opt-In AI Auditor & Hook Token Diet (`Inmem` `audit.rs`, `audit_handover.rs`, `commit_gate.rs`, `hooks_session.rs`, `auto_checks.rs`, `proxy.rs`, `title_job.rs`):** Defaulted `llm_enabled: false`, `insi_research: false`, `max_rounds: 3`; skipped LLM debates on `static_sensor` findings; kept low-severity style metrics out of agent handovers and commit blocks; deduplicated session-start packets and all-green check walls; added a 0-token fast lane for repeated guard blocks; capped CLI title jobs at 30/day.
- **Cross-Provider Fallback & Codex Parity (`Inmem` `local_agent.rs`, `cli_fallback.rs`, `Watchman-RUST` `session_fallback.rs`, `runner.rs`, `protocol_codex.rs`):** Fixed duplicate `--skip-git-repo-check` crashes on Codex, implemented Antigravity Google↔Claude/GPT two-bucket cross-fallback with parsed `Resets in` cooldowns (6 hops), unified parent-session env scrubbing across all 7 harness runners, and aligned Codex `sandboxPolicy` + loopback `networkAccess`.
- **Orchestration Worker False `"Stopped by owner"`, Worker Fallback & False Auth Banner (`session_orch_loops.rs`, `transcript.rs`):** Cleared stale `CANCELLED_SESSIONS` flags before worker retries, added 3-hop automatic worker fallback, stopped individual worker stops from revoking the lead's control grant, fixed `is_auth_error_turn` so succeeded turns mentioning `401` never trigger a false sign-in banner, and persisted sanitized owner Coding Station messages into `personal` memory topics without duplicating agent replies.
- **Heartbeat & Idle-Watch Auto-Wake + Cross-Provider Mistake Gate (`heartbeat_loop.rs`, `heartbeat_runtime.rs`, `session_channels.rs`, `session_orch_loops.rs`, `Inmem` `mistake_gate.rs`):** Fixed automated wake prompts being wiped by `sync_active_session_context()` when targeting a background session, wired fresh `awaitingLead` polling and immediate idle-lead wake on `orch_run_wake_active`, broadened Codex/CLI mid-turn death detection without blocking on brief `paused: true`, ran `sweep_cache_guard` on the 60s idle-watch tick, skipped owner DNA observation on automated nudges, and enforced `mistake_gate` across all providers on repeated tool failures and owner corrections.

## [2.0.0] - 2026-12-27

### Added

- **100% Pure-Rust Native Desktop Architecture (`watchman.exe` + `watchman-cli`):** Replaced the Tauri/WebView/React frontend with a native Rune GPU-rendered workspace (`watchman-ui`, `watchman-kit`, `watchman-theme`, `watchman-term`, `watchman-browser`, `watchman-engine`, `watchman-desktop`, `watchman-cli`) enforcing `#![forbid(unsafe_code)]` across all UI, terminal, browser, and desktop crates and a strict 2,000-line per-file ceiling.
- **Add Project from Local Folder or GitHub URL (`project_places.rs`, `add_project.rs`, `project_dialogs.rs`):** Clicking `+` in the project rail opens a two-tab **Local folder | From GitHub** modal supporting `https://`, `ssh://`, `git@`, and `owner/repo` shorthand with live destination preview, optional custom folder name, refused-folder validation, non-interactive `git clone` with `gh auth git-credential` fallback for private repos, and immediate project registration and selection.
- **Adaptive Tool Optimization & Lossless Replay (`Inmem` `tool_records`):** Automatic tool discovery, output structure profiling, delta/filter compression rules, lossless Zstd raw-output archival for auditing, historical replay verification, and per-tool token-savings telemetry.
- **Pre-Commit Worktree Verification & `.incord/worktrees/` Isolation (`orch_parity.rs`, `Inmem` `verify/worktree`):** Orchestrator workers run in isolated per-task Git worktrees under `<project>/.incord/worktrees/` and support on-demand pre-commit Auditor + Insi milestone verification before final Git integration.
- **Insi Incremental Live Reporting & Auditor Finding Forwarding (`insi`, `Inmem` `insi_runner.rs`):** `insi` tests committed `HEAD` cleanly even when WIP files exist, shares a dedicated per-project `CARGO_TARGET_DIR` to eliminate 20+ minute cold rebuilds, executes fast security/doc checks before slow workspace test suites, flushes `observations.json` after every check, and automatically opens/resolves `insi_heartbeat` Code Auditor findings on failure/recovery.
- **Selective Per-File Commit Gate (`Inmem` `commit_gate.rs`, `commit_view.rs`):** Allows committing clean unaffected files selectively while blocking repo-wide commits (`git commit -a` / `git add -A` / `git add .`) or commits touching any file with open/approved Code Auditor findings.
- **Built-In Multi-Palette Gradient UI & Owner-Scoped Notification Limits:** Embedded multi-palette gradient styling and viewport-bounded scrollable notification cards.

### Fixed

- **Antigravity Orchestrator Model Dispatch (`harness/runner.rs`, `state/session_orch.rs`):** Stopped appending `-{effort}` suffixes to models without effort variants (such as `gemini-pro-orchestrator` / `Orchestrator (Carbon)` and `gemini-pro-orchestrator-neon` / `Orchestrator (Neon)`) and resolved dispatch effort against the actual selected model instead of a stale session model, eliminating `Antigravity: invalid model selection` errors while keeping every model choice user-controlled.
- **In-Place Orchestration Retry (`state/session_orch.rs`):** Clicking **Try again** on a failed orchestration proposal card now resets and reuses the existing user turn in place instead of appending duplicate user message bubbles to the conversation window.
- **Rune Card & Drawer Text Clipping (`orch_cards.rs`, `task_board.rs`, `question_card.rs`):** Replaced horizontal `el().w_full()` wrappers around `.wrap()` text with vertical `col().w_full().min_w(0.0)` containers plus `.w_full().min_w(0.0).shrink().wrap()` so long error banners, handoff notes, and verification commands wrap cleanly instead of clipping at the right border.
- **Worktree Integration & Cleanup Hardening (`orch_parity.rs`):** Merged committed worker branches before applying uncommitted edits with `git merge --abort` on conflict and 3-dot `HEAD...branch` diffs, rejected symlink traversal via `fs::symlink_metadata`, switched to NUL-delimited `git status --porcelain -z -uall` parsing with `Component::Normal` path checks and rename cleanup, made re-integration idempotent, and guarded `only_if_unchanged` cleanup against detached-HEAD and surviving branch commits.
- **Add Project Dialog Concurrency & Error Reporting (`add_project.rs`):** Added active-clone `busy` guards across dialog actions, deferred project preference persistence until registration succeeds, and logged/surfaced registration errors when cloning succeeds but registration fails.
- **Per-Project Settings, Drafts & Chat Model Isolation (`prefs.rs`, `agent_settings.rs`, `session.rs`, `workspace_tabs.rs`, `uma_chat.rs`):** Persisted independent per-project agent, model, effort, fast-mode, and mode toggles alongside per-session isolated composer drafts (with session-keyed textarea state) and independent UMA Chat model selection so switching projects or pages never leaks typed messages or model choices.
- **Proxy Authority Matching & Guard Hold-Before-Owner (`automations_full.rs`, `automations.rs`, `Inmem` `proxy.rs`, `owner.rs`):** Matched canonical project names from `/v1/owner/pending` against full-path Proxy briefs via `same_project_ref` so cards under active Proxy review display `"Proxy is on it"` instead of `"Your call"`, and held `ship-gate` and `layout:` standing cards in `Inmem` until Proxy finishes reviewing before alerting the owner.
- **Workspace Metadata, Calendar, DNA Observation & Audit Fixes:** Hardened `local_db.rs`, `documents.rs`, `notes.rs`, `calendar.rs`, `methods.rs`, `registry.rs`, `haru_voice_guard.rs`, `automations.rs`, `dna_observe.rs`, `dna_full.rs`, and `memory_topics_records.rs` across all open Code Auditor findings with zero Clippy warnings.

## [1.0.9] - 2026-12-11

### Added

- **All-in-One Engine, Sidecar & Host CLI Provisioning (`stage:engine`, `stage:incu`, `stage:insbx`, `stage:inveda`, `stage:insi`, `stage:incode`, `stage:inagent`):** Bundles `inmem`, `inagent`, `incode`, `incu`, `insbx`, `insi`, `inveda`, `web-reader`, `mailpit`, `gitleaks`, `trivy`, `whiteboard`, and `voice` across desktop installers and headless CLI bundles, with auto-provisioning for `gh`, `docker`, and `colima` (non-Windows).
- **Zero-MCP Loopback HTTP APIs:** Added internal loopback HTTP REST endpoints on `insi` (`127.0.0.1:9184`, `INSI_HTTP_ADDR`), `incu` (`127.0.0.1:9189`, `INCU_HTTP_ADDR`), and `insbx` (`127.0.0.1:9190`, `INSBX_HTTP_ADDR`).
- **Headless CLI Self-Update (`watchman update` / `watchman install-connectors --update`):** Added package/connector update commands and checks in `watchman-headless`.

### Fixed

- **Post-Warm Startup Readiness Gate (`ready_window.rs`, `memory_engine/mod.rs`, `watchman-headless`):** Defers startup API readiness checks until `voice` and counted local model downloads and warmups settle.
- **Windows Acrylic Liquid Glass & Control Surfaces (`index.css`, `WorkloadIdentitySettings.tsx`):** Removed button `backdrop-filter` glass-blocking layers under `html.has-native-glass` so Settings › Agents › Identity and action buttons render as transparent Apple Liquid Glass instead of dark rectangles, and aligned Account, Agent Identity, and Whiteboard control surfaces.
- **Windows Single NSIS Installer (`Watchman_1.0.9_x64-setup.exe`) & Clean Builds:** Standardized Windows distribution on the signed `.exe` NSIS installer with Watchman branding and eliminated compiler/clippy/manifest warnings across repositories.

## [1.0.8] - 2026-12-11

### Added

- **Watchman Linux Headless CLI & All-in-One Connector Suite (`watchman-headless`):** Unified headless Watchman runtime with CPU-aware activity heartbeat, multi-account & model-error failover, 3-stage pre-audit verification gate (`insi` cheap tests → committed `insi` security scan → independent AI auditor), and mobile owner QR pairing for headless servers.
- **Configurable Guard Escalation Limits:** User-configurable block/escalation thresholds in **Settings › Guards** so autonomous agents escalate cleanly to proxy or owner without stalling in retry loops.
- **Selective High-Signal Memory Backfill (`scripts/selective-backfill.mjs`):** Paced export and topic-indexed backfill for high-signal facts, decisions, mistakes, and lessons from legacy stores, with full unit test coverage.

### Fixed

- **Insights, Overview, Topics & Agent Identity UI Polish (Desktop + Mobile PWA):** Renamed sidebar/top-bar entry to **Insights**, moved page subtitles into top-bar info tooltips, rebuilt Insights cards with Overview tile/stat styling, removed redundant small gauge sub-labels on Overview, added 3 Tool-Records-style topic status cards on Topics, unified single-line inline approval cards across Desktop and Mobile PWA, and fixed right-edge button clipping and overflow on Agent Identity settings.

## [1.0.7] - 2026-12-08

### Added

- **Open-Standard Workload Authorization Grants (WAG) — Free & Local-First:** Local sovereign Ed25519 `wag+jwt` issuer (`auth.redb`), `/.well-known/jwks.json`, `/.well-known/openid-configuration`, RFC 8693 Token Exchange & RFC 7523 JWT-Bearer on `POST /oauth/token`, zero-downtime key rotation (24h grace), instant `jti` revocation, Okta/Auth0/Entra/Keycloak/Cloudflare IdP presets, and **Settings › Agents › Identity (WAG)**. Orchestrator workers auto-mint scoped grants on spawn and revoke on stop/cleanup; `Incode` allowlists `WATCHMAN_WAG_*`; `Inagent` supports automatic RFC 8693/7523 token exchange + 401 refresh; `Insi` scrubs parent session/WAG tokens from eval sandboxes.
- **Inmetric Local Insights & Live User Model Benchmarks:** Added local `inmetric` telemetry engine, Watchman Insights page, and **Settings › Model Table › Benchmark** for live side-by-side model testing (latency, TTFT, throughput, cost, quality) plus opt-in Ed25519-signed zero-PII community manifests for `incord.ai/benchmarks/`.
- **Inveda Live Research & 11,785-Card Hybrid RAG KB:** In-process Inveda category research endpoints (`/v1/memory/research/context`, `/categories`) and expanded pre-embedded hybrid RAG KB (11,785 cards including OpenStax Business/Marketing/Finance/Org Behavior, Finance Q&A, Goal-Step WikiHow, Everyday Psychology, and Social Reasoning), plus Background Heartbeat Reply Quality Judge, Discord Bot connector, and Social/X Growth tracking.
- **Project-Scoped Guard Approval Memory:** Remembers approved non-security file/symbol edits per project (`.incord/approved_edits.json`, manageable in **Settings › Guards**) while keeping read-before-edit, secret/credential blocks (Rule 4/5), and open Code Auditor commit gates strictly enforced.
- **Proxy Auto-Commit Guarantee:** Automatically commits safe finished project files when an orchestrator finishes or an idle agent leaves work uncommitted, gated by the full in-process secret scan and open Code Auditor checks.
- **Insi Proactive Evolution Research & Baseline Multi-Scanner Security Gate:** When Research is enabled, Insi scans developments in similar projects, writes `docs/experiments/<slug>.md`, implements and verifies changes with frozen `.insi-bench/` tests, and opens rich draft PRs with full research & project-fit analysis. Whole-repo security scanners compare against baseline so pre-existing findings in another subsystem do not deadlock unrelated fixes.
- **Voice Follow-Up Polish & Zero-Token Repeat-Last:** Contextual follow-up acknowledgements instead of repeating `"On it, let me look into that"`, plus instant zero-token local replay for `"come again"`, `"can you repeat that"`, `"say that again"`, and `"phir se bolo"`.
- **Zero-Extra-Token Chat Drafting, Rewrite Popup (Voice Mic + Text) & Local TTS Voice Picker:** Draft cards are written in the same AI turn with zero extra token calls, respect Draft-only vs Auto-send per-contact permissions, and include an inline **Rewrite** popup with both Voice Mic dictation and text instructions plus a local Kokoro TTS voice selector & audio preview right on every social/reply draft card.

### Fixed

- Fixed `.incord/` untracked runtime files (such as `.incord/intake/*.md`) causing Insi to remain stuck in `"waiting"`.
- Fixed macOS GUI and non-login shell `PATH` resolution in `Insi`, `insi doctor`, and `insi_runner` so bundled `incode`, `cargo`, and Homebrew scanners are always found.
- Fixed `< 10 GB` RAM machines (such as 8 GB Apple Silicon Macs) attempting to download or load `incord-mini` for auto-routed requests — all entry points now share `local_llm_fits()` (`10 GB`) and route directly to the configured default CLI/API model, never echoing raw prompts into draft cards on LLM errors.
- Fixed transient GPU proof speed failures permanently disabling healthy GPUs (speed-only marks now expire after 10 minutes while structural driver errors remain sticky) and ensured macOS builds always merge the signed updater configuration.
- Added `GET /v1/memory/rules/for?compact=1` (cutting rule prompt overhead from ~7.3K to <1K tokens), strengthened `AUDIT_SYSTEM` for metadata/embedded-field leak inspection, and added a reviewer self-contradiction guard in `task_board::submit_review`.

## [1.0.6] - 2026-12-06

### Added

- **Native Inbrowse REST HTTP API (`v0.4.2` stealth):** Watchman now supervises `web-reader --stealth api` on `127.0.0.1:9187` and wires Inmem and Inagent to call the local REST API directly (with seamless stdio MCP / Playwright fallback), unlocking live stealth DuckDuckGo, Hacker News, GitHub, YouTube, and structured page extraction for Research.
- **Orchestrator multi-account failover & selection:** Full multi-account profile selection per role, proactive quota warming across all configured accounts, and automatic account failover with handoff on usage limits.
- **Orchestrator machine-task awareness & zombie reaper:** `list`, `wait`, and `GET /v1/orch/runs/{id}` now surface live `machineTasks` (CPU%, free RAM, active builds, queued jobs, untracked builds, and zombie runners), and the orchestrator lead can invoke `jobs`, `kill_job`, and `reap_zombies` directly through the control CLI.
- **Permissions & macOS signing:** Skippable first-run permissions sheet and Settings › Permissions, plus local dev signing identity preservation (`scripts/dev-signing-identity.sh`).

### Fixed

- Fixed a nested Tokio runtime spin loop in detached `inmem queue-run` runners that could peg CPU at 100% and deadlock the build queue; added automatic zombie runner reaping and stale-worktree cleanup on run start, task cancel, pause, stop, and finish.
- The microphone prompt on macOS no longer appears unannounced on first launch.

## [1.0.5] - 2026-10-15

### Fixed

- The bundled memory engine is newer and fixes several ways its beliefs could get stuck: a block that never closed, a "cannot build" note that was never cleared, a 20-second wait to save memory during a rescan, a hold that did not restart when the same failure came back, and an extra day's wait before a failed document sweep was retried.

## [1.0.4] - 2026-10-14

### Added

- Watchman on your phone, away from home: pair a phone from Settings › Phones by QR code or short code, then use your sessions, chat, notifications and decision cards from the phone app at watchman.incord.ai. The connection is encrypted end to end; the relay in between can't read it.
- Settings › Phones › Cloud box: create your own cloud box, pair a phone with it, and choose which phones it lets in (read only or full) or remove them.
- OpenCode 2.x servers work alongside OpenCode 1.x.
- The model picker groups omp, Pi and Hermes models by provider, as it does for OpenCode.

### Changed

- The footer runs the full width of the window on every page, so a minimized notification never covers a message box. The Terminal button and running terminals show only on session pages, and the Terminal button now closes the terminal dock as well as opening it.
- Codex and Pi show token totals for the whole turn, not only its last request.
- Watchman runs the same `codex` your shell does. On Windows the native `codex.exe` from the official installer still comes first.
- The Claude model button shows the model's version.
- The Pi and omp model lists wait for models that extensions add late.
- The bundled memory engine is newer: it reads every project document in parts before asking you, and no longer drafts the same belief over and over.

### Fixed

- OpenCode sessions with no project open failed every turn; they now run in your home folder.
- New sessions sometimes opened in a different project from the one picked in the sidebar.
- New Window could open a blank window on Windows.
- A new session no longer picks an OpenCode model that doesn't exist; it keeps the model you used last until the live list loads.
- Listing Cursor's models no longer asks Cursor to sign in, which could open a browser.
- After a Claude session resumed, a stale usage limit could be reported for an unrelated error.
- An opened thinking row no longer repeats its first paragraph, and a bare "." from some models no longer shows as its own line.
- No phone session can start in Watchman's install folder.
- Many smaller fixes from upstream: skills cut at a multi-byte character, a refused fast mode taken for the usage limit, a resumed handoff recap sent on every turn, settings for a saved Claude version, reorder drags that never finished, and more.

## [1.0.3] - 2026-10-13

### Added

- Decision cards from your agents show anywhere in Watchman, one in front at full size with the rest waiting behind it: the command, the proxy's note, the agent's own options to pick from, Approve, Dismiss, What is it? and Revise, with your PIN when asked. They show whether or not a Proxy or Auditor was set up in Watchman.
- Each card counts down the time it has left on a bar along its bottom edge and leaves when it runs out. While an agent waits on the card, that is the agent's own wait as the engine reports it; a card nobody waits on runs to its expiry.
- Each card and each proxy reply has its own − that sends it to the footer as a chip with its countdown; clicking the chip brings it back.
- Automations shows the conversation-title job from the engine: active, with its model and how its last run went.

### Changed

- The proxy and the auditor are switched on and off per project, not for every project at once.
- A card says "Proxy is on it" only in a project the proxy watches; anywhere else it is your call at once.
- The bundled memory engine reports how long the agent waits on each decision card, gives sessions their titles again, and switches the proxy and the auditor per project.

### Fixed

- The memory engine's scheduled task now also repeats on a clock, so an engine that stopped comes back within a minute instead of at the next sign-in.

## [1.0.2] - 2026-10-13

### Added

- Settings › Account › Memory server: sync memory to Incord Cloud or to your own server running the Incord server code. Sign-in, the account and cloud sync all go to the server you choose; it can't be changed while sync is on.
- On Incord Cloud, "Turn on cloud sync" is offered once the account has an active memory plan; until then the page links to the plans.
- Uninstalling Watchman disconnects your coding agents from memory (hooks, the memory MCP server, rules) with the engine's own `unsetup`, once the bundled engine has it. Your memory is kept.

### Changed

- The sign-in's first two requests (the server's sign-in details and registering Watchman) are made by the app's shell, not the window, so a server other than Incord's can be reached.

### Fixed

- The bundled memory engine now closes every store and its network connection when stopped, so an update no longer leaves it to repair its stores on the next start.

## [1.0.1] - 2026-10-13

### Fixed

- Agent CLI updates are offered only from Incord's own packages, and Update installs exactly the version we published. Nothing is offered until we publish one.
- The sidebar no longer says "Couldn't read the engine's projects" when Watchman opens while it is starting the memory engine; the project list and the Orchestrator's recovery wait until the engine is up.

## [1.0.0] - 2026-10-13

### Added

- Watchman installs the Incord memory engine with itself and keeps it running in the background, even when Watchman is closed. It takes over from the Incord Memory app, connects your coding agents to memory, and shows the engine's state, with a Repair button, in Settings › Account.
- Every session is linked to its project, topics and earlier sessions in memory, and its agent starts from them. A folder memory has no project for becomes its own project.
- Plan mode plans from the project's memory and keeps an approved plan there.
- The Orchestrator plans from memory, can be run by the memory engine, and resumes a run cut off mid-flight.
- Worktrees: every new agent gets its own, shown live in the rail with the files it edits; merge or discard one from its card, and finished ones are removed.
- Phone and web: use the desktop from a phone on your network, with per-device access, notifications, sessions, terminal, notes and the memory engine.
- A command-line tool (`watchman-cli`) and `watchman serve`, so other programs and devices can drive Watchman.
- Voice reads replies, approval requests and Chat answers aloud.
- Terminal agents: run other agent CLIs in a tab. Terminals keep what they showed across a restart.
- Watchman Browser, with a design mode that sends a picked element to chat.
- Cost per turn and per session where the provider reports it, remaining usage in provider meters, and a subscription or API key for every provider account.
- Updates for Watchman come from incord.ai.

### Fixed

- Compaction keeps the verified work and drops tool output; context usage is reported correctly across compaction and subagent windows.
- Many fixes to scrolling, diffs, markdown, the explorer and worktree navigation, plus launch fixes on Windows, macOS 12 and ARM64 Linux.

## [0.4.2] - 2026-09-28

### Fixed

- Read-only Git checks no longer resolve the login-shell path, which could delay project stats and session saves after a Finder launch. Commits, sync, fetch, and clone still use that path when needed.
- The hidden project rail suspends its Git-stat listeners and reuses recent stats when reopened.
- Transcript updates no longer make the composer mascot measure layout on every animation frame.
- Startup and transcript saves no longer scan or reparse saved sessions for orphaned generated images; deleting a session still removes its referenced image files.

## [0.4.1] - 2026-09-28

### Fixed

- Reopening the project rail with Command/Ctrl+B keeps its project list and scroll position mounted, avoiding repeated Git-stat subscriptions and the delay of rebuilding the rail.
- The macOS Toggle Sidebar menu command affects only the focused window.

## [0.4.0] - 2026-09-28

### Added

- Operator can create and edit notes with `notes.write`; open Notes views refresh after an update.
- Operator can list and create project worktrees, start sessions in an existing checkout, and place new sessions in panes to the right or below another session.
- The project folder picker can open several folders at once, preserving their selection order and activating folders that are already open. In #443.
- Pasting a screenshot into the main or Quick composer attaches the image. Pasting a file or folder copied in a file manager attaches it to the message, including on Wayland. In #479.
- Codex-generated images appear in transcripts and persist across restarts, including images produced by subagents and BTW side conversations. Image assets are cleaned up when their messages or sessions are removed. In #399.
- Settings → Providers and the footer account picker show each Claude and Codex account's readiness and usage. The usage view suggests an account with more headroom when the current one is low or exhausted. In #492.
- Pi sessions show Anthropic or OpenAI Codex subscription usage when the configured provider supports it. In #431.
- Fedora and Enterprise Linux 10 users can install a native `.rpm` from GitHub Releases; CI builds and checks the package on Fedora and AlmaLinux. In #362.
- `Cmd/Ctrl+Shift+C` copies the selected Explorer path. The shortcut also works with non-Latin keyboard layouts and the focused project root. In #404.
- Completed plan and orchestrator turns have distinct animated celebrations, with their intent preserved in saved transcripts.

### Changed

- Provider usage is cached across Settings and footer views and refreshed on explicit request or appropriate polling intervals, avoiding duplicate CLI probes and unnecessary reloads.
- Project, session, editor, and transcript searches bound their work and cancel superseded requests. Session search no longer holds the write connection while scanning, and truncated results are indicated in the UI. In #462.
- Release workflow checkouts no longer persist GitHub credentials.

### Fixed

- Claude sessions keep the full native IDs of versioned models, including models missing from the live catalog, instead of selecting another generation or passing an invalid model name. In #488.
- The project picker keeps the project name visible when its parent path is long. In #507.
- `Cmd+K` clears the terminal when App: Search has been disabled or assigned another shortcut. In #491.
- Git commits launched from Finder or the Dock can find `gpg`, hooks, Git LFS, and credential helpers through the user's shell path. In #484.
- Codex free-plan monthly usage windows are recognized alongside session and weekly windows.

## [0.3.0] - 2026-09-27

### Added

- Settings → Keybindings can record, disable, and reset custom shortcuts for app, editor, tab, and menu commands. The native macOS and in-app menus show the active shortcuts, and conflicts with existing shortcuts are rejected. In #438.
- Settings → Providers can use an explicitly chosen Agent CLI binary path for each provider, with version validation and automatic detection when no path is set. In #407.
- `.jsonc` files receive comment-aware syntax highlighting in the editor and Git diff preview. In #382.
- Tab title menus can archive or delete all conversations in a tab.
- The macOS terminal supports Option and Command navigation and deletion shortcuts.

### Changed

- BTW side conversations open in an animated sheet, with improved submission and conversation restoration behavior. In #476.
- Second opinions can use a different model from the same provider when it is the only enabled provider. The picker excludes the model that produced the original answer and explains when no alternative is available. In #421.
- The compact sidebar has updated session and file icons and a clearer activity indicator; the compact project picker mascot is smaller.
- The redundant Changes button has been removed from Explorer.
- Finished streaming responses discard their temporary word-fade markup after the animation completes.

### Fixed

- Source-control file lists report paths relative to the workspace when the workspace is a subfolder of its Git repository, so nested workspaces no longer mix repository-relative and workspace-relative entries. In #465.
- Opening a file with CRLF line endings no longer doubles every line in the editor, preview, and diff view. Saving and staging keep the file's original line endings, and staged-only changes under `core.autocrlf` are shown instead of an empty diff. Fixes #411.
- MonoCode now prefers the Claude binary found by the user's shell, then the inherited PATH, before checking fixed install locations. A transient busy-binary error on Linux is retried. In #448.
- Claude shell commands are restored in session transcripts, including long command labels.
- Completed GitHub issues show the correct status icon in the Inbox. In #455.
- BTW submissions report failures, saved conversations survive edge cases, and OpenCode replies no longer duplicate or reorder streamed text. In #476.
- A malformed PTY data chunk is skipped without throwing from the terminal listener. In #472.
- Inline Claude subagents no longer leave a turn busy after reporting back, so captured plans can be built. New plan turns also keep their own plan blocks after an app restart. In #452.
- The macOS shortcut conflict test now checks the platform's Command modifier instead of Control. In #453.

## [0.2.0] - 2026-09-25

### Added

- **BTW** opens a read-only side conversation on a completed agent response without changing the main thread. Use the response's BTW control or `/btw` in the composer. Side conversations support Claude, Codex, Cursor, Grok, OpenCode, Pi, and omp, retain their threads and model settings, and use the provider that produced the original turn even after a handoff. In #353.
- `/operator` gives an agent opt-in access to MonoCode in that thread through a local `app` CLI. It can inspect models, start or draft sessions, read and message project sessions, organize folders, and read notes. App access lasts for that thread; `/mono` and `/monocode` remain supported aliases. See [Agent access to MonoCode](README.md#agent-access-to-monocode). In #423.
- Claude and Codex account controls show the cached account's plan, email, and organization in Settings, the account picker, and the usage popover. Identity refreshes after reconnecting. In #372.
- A usage-limit notice shows the provider's reset time and countdown, pauses queued messages, and offers manual resume or automatic resume after the limit resets.
- The macOS Quick composer global shortcut can be changed in Settings → Keybindings. The default remains Command+Shift+Space.

### Changed

- The selected Workspace sidebar tab is remembered separately for each project, including when a project is renamed.
- BTW controls and turn metrics sit with the transcript's response metadata; their hover and focus styles and the BTW popover spacing have been refined.
- Source-control diff utilities now cover reusing unchanged items and pruning stale entries, with tests for both behaviors.
- Composer controls fit better in narrow layouts. In #414 by @sambhavthakkar.

### Fixed

- Resuming an interrupted Codex session preserves its saved model and settings while the model catalog loads, instead of temporarily selecting another provider's model. In #422.
- Closing the last window quits the app on Linux, as it already does on Windows. In #419 by @sambhavthakkar.
- Escape handling waits for later keydown listeners, so controls can prevent the window-level Escape action when they handle the key themselves.

## [0.1.56] - 2026-09-24

### Added

- On macOS, Quick composer opens a floating prompt over any app with Command+Shift+Space. Choose a project, provider, model, permissions, and working copy; attach files or capture a screenshot; then press Return to start a session in the background or Command+Return to open it. Enable it in Settings → General. In #398.
- GitHub pull requests in the Inbox show check results, expandable GitHub Actions jobs and steps, and failure details. Failed checks can be sent individually or together to an agent for repair, with progress and the linked conversation tracked in the pull request. In #364.
- Single-clicking a file, diff, or search result opens a reusable preview tab. Double-clicking its tab or source item, or editing the file, makes it permanent. Preview state survives workspace restoration. In #385.
- Settings → Providers can set default providers, models, and picker visibility globally or for a selected project. Project defaults apply when opening or moving a blank session into that project. In #395.
- Settings → Editor has a **Format on save** toggle for Prettier-supported files; it is enabled by default. Turn it off to save the text as typed, including quote style. In #396.
- Background effects include **Haze**, available globally and per project with a live preview. In #390.
- When the project rail is compact, its sidebar opens temporarily as a drawer and closes on Escape, an outside click, or session selection. Project menus are available from the project picker even while the rail is hidden, including by right-click or keyboard. In #389.

### Changed

- The collapsed project rail defaults to icon mode for new settings; the hidden rail remains available.
- Compact-rail live-agent cards have more bottom spacing, and empty sidebar action groups no longer take up space.

### Fixed

- Non-plan Full Access Codex turns now accept supported MCP elicitation confirmations without an additional approval prompt.
- Claude tool rows reconcile complete streamed input, keep consecutive assistant messages separate, and show background tasks while Claude yields and later resumes.
- Codex streamed assistant and reasoning text is deduplicated per item instead of repeating completed content.
- Pi and omp ignore late tool-progress updates after a tool finishes, so completed cards do not return to a running state. In #391.
- The terminal dock keeps its last chosen side across projects, restarts, and reloads. In #400.
- Clicking a file in the activity log opens the path shown in its label; mismatched preview paths no longer show an unrelated diff, and home-relative paths resolve correctly. In #330.

## [0.1.55] - 2026-09-23

### Added

- Jira Cloud joins the Inbox with site, email, and API-token connection settings; issue browsing; descriptions and comment threads; comment posting; and shared project filters. **Ask** and **Start work** include the ticket's description and Jira identifier, and Start work lets you choose a local project. This integration uses API tokens without scopes; scoped tokens and Jira Data Center are not supported. See [Jira setup](https://github.com/hardbeat920/monocode/blob/v0.1.55/docs/jira.md).
- Jira issues support background activity notifications, project-level mute controls scoped to each Jira site, and **Issue appeared** automation triggers that run in the automation's selected workspace. Project lists follow pagination, connection failures remain isolated from other Inbox providers, and disconnecting clears saved credentials and cached Jira content.
- Conversations have in-transcript Find with match highlighting, previous/next navigation, and Command/Ctrl+F, F3, and Command/Ctrl+G shortcuts. Global conversation-search results now jump to the matching transcript block.
- Command/Ctrl+Up and Command/Ctrl+Down switch to the previous or next session inside the focused tab. Sessions already visible elsewhere swap panes instead of mounting twice.
- The session sidebar can be shown or hidden independently through the title bar, View menu, or Command/Ctrl+Shift+B, with the choice remembered across launches.
- Background artwork supports Dither, ASCII, Halftone, and Scanlines effects, processed in a worker and cached by image revision and theme. Effects can be selected globally or overridden per project with a live preview. Initial background-effect support in #347 by @404khai.
- Claude Opus 5.5 sessions have a dedicated animated welcome scene that adapts to the available space around the Composer, alongside the existing Astra welcome screen.

### Changed

- Chat is the default transcript layout; saved choices of chat or full-width layout remain unchanged.
- Sent prompts rise into the transcript, and the Composer moves into its dock on the first message without changing width. Streaming replies reveal words progressively, while tool steps use paced, masked entrance animations to smooth bursts of updates. Motion respects reduced-motion preferences.
- Switching sessions preserves recently rendered transcripts and scroll positions, prefetches neighboring sessions, and avoids redundant transcript saves. Deferred cleanup, memoized sidebar cards, and staged initial transcript rendering reduce work during navigation and improve first paint.
- Sidebar diff statistics use tighter spacing around thousands separators.
- The project background dialog stays within the viewport with scrollable content and updated effect controls.

### Fixed

- Explorer sorts numbered files and folders naturally, placing names such as `chapter-2` before `chapter-10` while keeping folders first. In #356 by @404khai.
- Opening a file in its default application validates the path and reports launch failures. File and tab context-menu actions show actionable errors instead of silently failing.

## [0.1.54] - 2026-09-22

### Added

- The latest user message can be recalled, edited, rewound, and resent across Codex, OpenCode, Pi, and omp sessions, with attachments, drafts, and provider state kept consistent through failures. In #261 by @shxntanu.
- Sessions can be linked to GitHub issues or pull requests from the sidebar. Linked identities persist, and event automations restore their work-item links while refreshing session titles.
- Markdown files have a shared document preview with collapsible frontmatter plus in-preview Find, match navigation, case, whole-word, and regular-expression filters, highlighting, and keyboard shortcuts.
- Explorer can optionally show Git-excluded files, resolved through repository ignore rules. In #217 by @kartava.
- File-editor syntax highlighting now covers C, C++, C#, Java, PHP, SQL, XML, SVG, YAML, Go, Dart, Swift, Kotlin, Ruby, shell, TOML, Scala, Lua, R, Perl, PowerShell, Objective-C, Protocol Buffers, and Dockerfiles. In #348 by @404khai.
- The Changes tab can pull the tracked current branch, with shared Git-operation progress, success or error feedback, and automatic refresh of changed files and open editors. In #352 by @jonathanlamela.
- Claude Code catalogs include Claude Opus 5.5 with extended thinking, fast mode, and 1M-context support for Claude Code 2.1.280 and newer. In #355 by @kartava.

### Changed

- Diff addition and deletion counts use thousands separators throughout the project rail, sidebar, editor, file tree, review, and unified diff views.

### Fixed

- Hermes turns stay busy while detached subagents are running and resume automatically with their completed transcripts instead of requiring a manual Continue. Hermes ACP usage updates also populate the context meter. In #335.
- Pressing Enter in the branch picker selects the highlighted branch while preserving the create-branch action for unmatched searches.
- Composer drafts survive closing and reopening a session pane. In #336 by @bluzername.
- Edited-turn resend recovery restores the prior transcript and draft cleanly when a provider rejects or fails the rewind, and accepted rewinds retain the right conversation state.
- The native macOS Window menu again includes the standard tiling actions such as Fill, Center, and Move & Resize. In #344 by @sensitiky.
- Generic Claude live-catalog aliases now include the concrete version reported by Claude Code, such as `Opus 5.5 (1M context)`, while retaining the stable alias used to launch sessions. The resolver handles future Claude family and version identifiers without requiring another display-label update.

## [0.1.53] - 2026-09-21

### Added

- The workspace picker can attach a session to an existing worktree from a submenu, instead of only creating a new worktree or staying on the current checkout.

### Fixed

- Add-to-chat from a file-only workspace still opens a split session pane when no session tab is already open, seeding a replacement from the first known session instead of dropping the request. In #325.
- Renaming a project folder on disk keeps that project's sessions, settings, recents, and terminals attached instead of treating the new path as a different project.
- Agent markdown, code blocks, and diagrams pick up their intended styles after the frontend source-tree move.

## [0.1.52] - 2026-09-20

### Added

- Automations can run agents on hourly, daily, weekday, or weekly schedules; launch immediately with **Run now**; or react to GitHub, GitLab, Linear, and Azure DevOps Inbox events without keeping the window in the foreground. The new Automations surface includes starter templates, reusable or isolated workspaces, run history, and slash-triggered skill selection in prompts. In #327.
- Antigravity is available on macOS and Linux as a live ACP provider with its own vector mark, model discovery, file and image attachments, permission requests, access modes, persisted session resume, cancellation and process recovery, and discovery of skills from `~/.gemini/antigravity/skills`. In #314 by @elijah7x.
- Azure DevOps joins the Inbox with PAT authentication for Azure Boards work items and Azure Repos pull requests, including attention filters, details, threads, comments, reviewers, and textual diffs for cloud and HTTPS on-premises organizations. Azure DevOps work-item and pull-request activity can also trigger automations. In #317 by @jonathanlamela.
- Composer messages can be saved as persistent session drafts instead of being sent immediately. Drafts survive restarts, appear in session status, can be sent later, and can be removed without changing conversation history.
- New sessions can choose the current checkout, an existing worktree, or a draft workspace that creates its worktree and a descriptive branch on the first turn. Draft workspaces support branch renaming and expose their checkout identity in the Explorer.
- The Changes panel can amend the latest local commit when `HEAD` has not been pushed, and resets amend mode when the branch or commit changes. In #324 by @kartava.
- GitHub issue and pull-request URLs render as interactive work-item chips with hover and keyboard-focus previews for metadata, state, labels, and assignees. An optional authenticated prompt can also star MonoCode through the GitHub CLI.
- The file editor has a draggable CodeMirror scrollbar with change and diagnostic markers, plus a full-width sticky search toolbar.
- Files can open as standalone top-bar workspace tabs through a persistent setting, and tab opening and closing can use reduced-motion-aware animations through a separate opt-in setting.
- The project rail has a persistent compact mode that gives workspace content more room while retaining project navigation and status.

### Changed

- Model controls use consistent reasoning-option behavior across providers, can show model settings as beside-picker pills, open the relevant model list directly, and identify the provider behind every favorite. Effort, service-tier, and fast-mode settings are grouped consistently, with effort icons for Pi and omp thinking levels and a speed icon for service tier. In #323 by @D3nnis72.
- Orchestrated workers use recoverable worktrees seeded from the lead checkout, apply checkpoints with conflict and symlink safeguards, support retrying stopped workers, and clean up their temporary branches.
- Automation creation opens directly into the template picker, keeps its filters and templates in one scrolling region, and lets prompt fields grow beyond the default Composer height.
- Worktree deletion no longer requires typing the worktree name, while commit actions, modal titles and borders, and provider-setting controls use clearer states and lighter styling.
- Banked Codex reset details appear only when resets are actually available, and project mascots no longer use a separate unavailable-reset state.
- The frontend source tree is organized by application composition, product feature, provider integration, platform adapter, and shared code instead of the former `chrome`, `surfaces`, and catch-all `lib` directories. In #331.
- Session removal, resilient boolean preference storage, and repository-backed GitLab and Azure DevOps Inbox fetching now use shared lifecycle and data-access helpers.

### Fixed

- Removing the final session associated with a worktree asks about deletion only when an unused worktree actually exists.
- Removing a saved draft is serialized with session persistence so reusing a session ID cannot restore the deleted draft.
- Antigravity ignores malformed configuration updates without losing valid options, fails closed when access-mode changes are rejected, and retires stale or blocked transports so cancelled, forgotten, timed-out, or replaced sessions cannot leak output into a later turn.

## [0.1.51] - 2026-09-18

### Added

- Git worktrees provide independent working copies for parallel sessions. The working-copy picker can create a worktree from a new or existing branch, open another working copy in a new session, and recover sessions whose worktree was removed. Settings → Worktrees lists branch, status, unpublished commits, and associated sessions, with guarded deletion that preserves branches and sessions by default. In #319.
- Settings → Providers can rename and remove named Claude Code and Codex accounts. Removing an account deletes its stored credentials, stops its running turns, and retains existing conversations with a clear prompt to switch accounts before continuing.
- The Go to File dialog now doubles as a fuzzy command palette when opened with Command/Ctrl+Shift+P or a leading `>`. Its first action reloads MonoCode, also available with Command/Ctrl+Shift+R, with confirmation before discarding unsaved files. In #296 by @MichaelOgunjimi.
- User messages can be copied with their attachments or saved directly to Notes, and selected transcript text offers the same Notes action with success and error feedback. Message timestamps remain visible even for prompts that contain only a note, handoff, or second-opinion card. In #291 and #320 by @ognjeeen.
- Agent question options support full keyboard navigation with Arrow keys, Home, End, number shortcuts, Enter, and Space for both single- and multi-select prompts.

### Changed

- Add-to-chat actions from file-only workspaces open a new session pane and seed its focused Composer with the quoted or plain text, leaving the caret ready at the end.

### Fixed

- Open editors reliably reload after agent edits and external file changes, including updates that race the initial file watch or preserve the previous modification time.
- Stopping a turn or beginning the next one cancels unresolved approval requests, removes stale approval controls, and marks their unfinished tools as cancelled.
- Conversations created before named Claude Code and Codex accounts were introduced continue under the default account instead of losing their provider session association.
- Composer focus follows the visible active session in split layouts instead of being captured by a hidden session.

## [0.1.50] - 2026-09-17

### Added

- Hermes Agent is available as an ACP harness with live model discovery, image and file attachments, permission prompts, in-flight redirects, and persisted session resume. Install Hermes, configure a provider with `hermes model`, and MonoCode will add it to the model picker. In #282.
- Projects can be organized into persistent, collapsible groups in the project rail, with custom names, colors, and mascots. Projects can be assigned or returned to the ungrouped section from their context menu.
- On Windows, closing a window can hide it to the system tray so running agents continue; the behavior is enabled by default, configurable in Settings, and paired with tray actions to reopen or fully quit MonoCode. Full quits coordinate every window, count all running turns, ask once, wait for workspace saves, recover from stale confirmations, and abort safely if required persistence fails. In #224 by @goujandev.
- Claude Code and Codex support multiple named accounts. Add or switch accounts from the usage footer; each project remembers its selection, and existing conversations remain pinned to the account that started them. In #280.
- OpenCode Go usage appears in the status-bar footer with five-hour, weekly, and monthly limits and reset countdowns. Credential discovery supports environment overrides, JSON and JSONC configuration, and XDG data directories. In #263 by @D3nnis72.
- The branch picker can create a branch through a dedicated name dialog, with the new branch immediately available for selection.
- Files can be dragged from the Explorer into the Composer, with a drag preview and the same attachment handling as files added through the picker.
- Project menus can open a project in a detected external editor on macOS, Windows, and Linux.
- Binary and image viewers can copy the original file to the macOS clipboard from their toolbar or context menu, with temporary success feedback.
- GitHub pull-request headers include an action to copy the head branch name. Closes #248 in #273 by @bluzername.
- Contributors can set `MONOCODE_DEV_APP_NAME` to run a separately named macOS development app without changing the default bundle identity. Invalid names and path traversal are rejected. In #284 by @MichaelOgunjimi.

### Changed

- Workspace and file tabs have more consistent alignment, spacing, active-state highlighting, rounded corners, and cursor behavior, while the terminal dock uses a simpler trailing layout.
- Changing an OpenCode session's access mode updates its live permissions immediately, and switching to Full Access automatically resolves residual approval prompts.
- Orchestrated workers use private scratch directories and canonical write-path checks. Paused runs remain inspectable, interrupted work can be retried after resuming, and invalid orchestration proposals are repaired before results are published.

### Fixed

- Pasting or dropping files from Finder into the file tree works reliably on macOS, including safe handling of symlink aliases; drop targeting also accounts for Windows display scaling. In #264 by @kartava.
- The Composer regains focus after answering a question, finishing an agent turn, or returning to the MonoCode window without stealing focus from another Composer or an open picker. In #292 by @MichaelOgunjimi.
- Context menus can use their intrinsic height, tab-group menus open on the correct side, light-theme popovers remain opaque, and reorderable tabs use the default cursor.
- Unix orchestration scratch directories retain restrictive `0700` permissions when their ownership is transferred to the worker.

## [0.1.49] - 2026-09-16

### Added

- Usage controls open detailed Claude and Codex limit views with per-window progress, reset times, and refreshed status. Codex accounts can inspect and redeem banked rate-limit resets with confirmation, while project mascots reflect whether resets are available.
- The Inbox menu and Inbox view can mark all visible activity as read with persistent state. In #253 by @ognjeeen.
- GitHub Inbox aggregation discovers work items from both fork and parent repositories and keeps operations and caches scoped to the correct repository.
- Shift-click selects a range of sidebar sessions, while Command/Ctrl-click adds or removes individual sessions from the selection. In #259 by @ognjeeen.
- Provider footer controls can launch the official browser sign-in flow for Claude Code, Codex, Cursor, Grok Build, and fx when authentication is required. Submitting while signed out opens the same focused sign-in experience instead of printing the CLI error into the transcript.

### Changed

- Settled turns fold advisor interjections, status rows, and delegated runs into the work trail while keeping errors, interruptions, and failed runs visible. Folded prose is visually quieter and status-only groups use a clearer label. In #237 by @elijah7x.
- Linked work-item panels remain mounted across workspace-tab switches for instant restoration, and their external-link action now sits in the responsive panel header.
- The first editor opened beside a conversation is placed to its left, preserving the session on the right.
- Transparent macOS windows use native visual-effect backing, and stationary glass layers are isolated from modal, popover, and notice animations for more stable compositing.
- Markdown mode tabs, skill selection, and Orchestrator controls have simpler styling and improved contrast across light and dark themes.

### Fixed

- Orchestration waits wake as soon as a worker requests approval or other input, including when input was already pending, and unavailable approval controls stay hidden.
- GitHub pull-request actions accept successful commands that produce no stdout and then refresh the pull request state.
- Inbox alerts are suppressed for activity created by the current user across GitHub, GitLab, and Linear.
- PowerShell and Windows shell commands preserve quoted and partially quoted arguments, recognize option aliases, and stop wrapper-flag parsing at file scripts. In #233 by @notsapinho.
- The branch picker focuses its search field after the popover becomes visible. In #246 by @actuallyakshat.
- The Claude usage footer no longer refreshes or writes credentials owned by Claude Code, avoiding refresh-token rotation races that could force frequent reauthentication.

## [0.1.48] - 2026-09-16

### Added

- Drag a split pane into the title-bar tab strip to detach it as a separate workspace tab. Chat, editor, and terminal panes keep their contents and focus.
- Configure sounds, desktop banners, and sidebar indicators by category for each project from Settings or the project and Inbox menus. Projects can be muted for one, four, or eight hours, until a custom time, or until manually resumed; bulk controls and persistent mute indicators are included, and muting hides Inbox badges without clearing unread activity. In #242 by @ognjeeen.
- GitHub pull-request details include confirmed actions to merge, convert between draft and ready, close, and reopen the pull request, then refresh the Inbox with its new state.
- Title-bar tabs show a teal completion check for an unseen agent response until the tab is viewed, while active runs keep their busy indicator.

### Changed

- Linked GitHub issues and pull requests open in a resizable panel beside their session instead of replacing it with the Inbox. Item identity stays pinned while the details scroll as one view, related threads are omitted from the side-panel layout, and review actions remain visually distinct.
- The usage footer names the active terminal process in place of the generic terminal label and uses tighter control and icon spacing.
- Moving a note to another project now uses the same searchable, keyboard-accessible project picker as the sidebar.
- Selection highlights, structural separators, and primary actions use shared theme-aware styling across the interface, and the application icons have been refreshed.
- Terminals answer OSC color queries with resolved colors from the active theme, and the project terminal dock no longer applies its own background tint.

### Fixed

- Paragraphs and lists in agent replies have clear, consistent spacing without adding trailing whitespace to the message. Fixes #218 in #239 by @bluzername.

## [0.1.47] - 2026-09-15

### Added

- Settings can now be searched by name or keyword across every page. Results jump directly to the matching row, the navigation is organized into **App**, **Agents**, and **Workspace** groups, and transcript and composer preferences have their own **Chat** page.
- Drag an inactive workspace tab onto any edge of an open pane to merge its complete layout into that workspace. Files, terminals, split arrangements, and focus move together, while dropping onto a blank session replaces it.
- Settings → Appearance includes a persistent **Accent color** control with named presets and a custom picker. The chosen color is applied to the composer send button and user-message bubbles with an automatically legible foreground.
- Model flyouts for handoffs, second opinions, alternate Plan builds, and orchestration assignments open an adjacent effort picker when the hovered model supports reasoning levels, and apply the chosen model and effort together.
- Windows now delivers native toast notifications for completed turns, input requests, and reminders. Notification clicks restore a minimized window and open the related session, while blocked notifications are reported with a link to Windows Settings. In #220 by @ardevdevts.
- Inbox issue details show when the issue was created. In #231 by @ognjeeen.
- Orchestration lead cards show a compact subagent summary with per-task status in a hover or keyboard-focus tooltip, and expand their full controls while active, selected, or busy.
- The **Working agents** preview remains available in the sidebar when the project rail is collapsed, including project identity, elapsed time, current activity, status, selection, and expandable overflow.
- The GitHub issue chooser includes a structured feature-request template and again permits blank issues.

### Changed

- OpenCode models are grouped under readable provider names in the model picker, and provider names are included in search.
- Activating a session now loads that harness's live model catalog immediately instead of waiting for the model picker to open.
- Codex shell activity unwraps launcher commands and presents file inspection as readable **Read**, **Find**, and **List** steps while preserving the underlying command preview, including in saved transcripts.
- Project terminal creation and activation controls have moved from the title bar to the usage footer, leaving more room for workspace tabs.

### Fixed

- Paused orchestration runs explain why resumption is unavailable, link to another running session that is blocking the checkout, wait for interrupted work to stop, and keep composer text, attachments, and the selected mode when a submission is rejected.
- Orchestration scopes accept valid absolute paths by rebasing them to the project root, reject paths outside the project with a clear error, and compare Windows drive, UNC, separator, case, and extended-length path forms consistently.
- Codex installations managed by Bun are detected when locating the CLI. In #82 by @jagadhis.
- Expanding an orchestration card no longer shifts its header downward.

## [0.1.46] - 2026-09-14

### Added

- **Agent orchestration v1** lets a lead agent coordinate up to four workers in the same checkout. Choose worker providers and models, review and edit the proposed assignments before starting, and let the lead manage dependencies, review results, request corrections, and redirect supported workers mid-turn. Overlapping write scopes are queued, and worker approvals and questions are routed through the lead. In #228.
- Orchestration workers are grouped under their lead in the sidebar, with status, model, and expandable details. **View agents** opens their transcripts beside the lead. Run history survives restarts, interrupted work pauses for review, and stopping the lead stops its workers too.
- Completed agent turns show provider-reported token usage, cache metrics, and output rate in a hover or keyboard-focus preview, with metrics retained in saved conversations.
- Web links in user messages show compact page-title and favicon previews while preserving the surrounding text. Preview requests validate public destinations and keep fetching outside the webview.
- Settings → Appearance includes a **Dark-mode lightness** slider and remembers its value independently of light mode.
- Chat backgrounds have separate opacity controls for empty and active sessions, including project-specific overrides. In #191 by @shxntanu.
- GitHub pull-request reviews in the Inbox can switch between changed hunks and full-file context. In #189 by @UtkarshRahim.
- **Close All Tabs** is available from the menu and Command/Ctrl+Shift+W. It closes the active tab's editor files first, then closes the workspace tabs on a subsequent invocation, retaining a blank session and confirming unsaved files and running terminals. In #215 by @kartava.
- Notes can be moved between projects without changing their order or losing edits during navigation. In #187 by @ognjeeen.

### Changed

- Closed conversations are prefetched on hover or press and retained in a bounded cache for faster reopening, with safeguards against stale loads and duplicate tabs.
- Inbox cards mount progressively to keep large lists responsive. In #209 by @notsapinho.
- Reordering tabs and projects uses shared motion settings, with smoother scrolling and consecutive drag gestures. In #206 by @ognjeeen.
- Sidebar session cards place linked work-item and archive controls together in the footer, show a single provider icon, and retain the default cursor on reorderable items.
- Linked work-item update notices now sit inside their session pane, make the agent action more prominent, and offer clearer open and dismiss controls.

### Fixed

- OpenCode falls back to readable local paths for unsupported attachment formats instead of sending provider-rejected file parts, and repairs sessions already stuck on an unsupported file turn. Fixes #211.
- **Supervised** access explicitly sets Claude Code's permission mode, preventing local default settings from silently switching the session to automatic approvals or bypassed permissions. In #203 by @prkl78.
- OMP advisor interjections no longer fold away complete answers or break assistant streams. Saved conversations recover interjection boundaries and status-split continuations, while long interjections collapse by default. In #156 by @elijah7x.
- Continuing a conversation dismisses its due reminder and linked-update notices while preserving future reminders. Linked-activity sounds no longer repeat when the same update remounts.
- Opening the sidebar project picker focuses its search field reliably. In #226 by @actuallyakshat.
- Background GitHub CLI and related helper commands no longer flash console windows on Windows. In #221 by @korefs.
- Nested transcript scrollers keep receiving wheel gestures when the outer transcript reaches an edge, including gestures over SVG icons and containers that scroll on only one axis.
- Orchestration cleanup releases checkout reservations when a window closes and removes stale run and worker ownership records when conversations are deleted. Worker tabs wait for their lead to open, sidebar controls remain independently keyboard accessible, and completed or stopped runs release the Undo lock.

## [0.1.45] - 2026-09-13

### Added

- Subagent rows show the child's model beside its step count when the provider reports it, and retain it in saved conversations.
- Subagent trails now include OpenCode child sessions and Pi/omp progress, including separate rows for parallel and chained tasks. Cursor recovers child messages and tools from its local stores, names foreground tasks correctly, and restores expandable rows in saved conversations. Cursor, Grok Build, and fx also route child updates carrying a parent tool ID into the same trails. OpenCode pairs concurrent runs by session ID, and repeated progress updates merge into their existing steps.
- Subagents now get a row each in the transcript, sitting under the agent's own work with an animated mascot, a shimmering name while the run is live, and a count of the steps it has taken. Clicking a row opens the subagent's trail inline, grouped into phases the same way the main transcript groups work, so a long run reads as what it said and the calls that followed rather than one flat dump. The rows keep their place while the work above them folds and re-folds. Claude and Codex both report their subagents' work; Codex spawns are named from their brief, stay running until the agent itself reports otherwise, and one spawned agent no longer shows up as several rows.
- GitLab's **Needs attention** Inbox view now uses pending GitLab To-Dos to include assignments, mentions, and review requests from every accessible repository. Remote-only items support details, discussions, comments, and merge-request diffs without requiring a local checkout.
- Sessions linked to a GitHub issue or pull request now surface unseen comments, reviews, commits, and state changes in the sidebar and in an activity notice. Open the new activity directly, add it to the composer for an agent to address, or archive or delete the session after its issue closes or pull request closes or merges.
- Settings → General can show an optional standalone effort picker beside the model picker for quicker changes, and remembers the preference. When the standalone control is hidden, the combined model picker shows the selected effort beside the model name.
- Click a skill in Settings → Skills to inspect its `SKILL.md` in a responsive inline panel, switch between rendered Markdown and source, and expand its metadata. The preview supports keyboard focus restoration and Escape-to-close. In #172 by @ognjeeen.

### Changed

- While an agent is busy, entering a follow-up replaces the **Stop** action with **Send** instead of showing both controls at once.

### Fixed

- Clicking or dragging a session card no longer selects its text.
- Computer Use access confirmations are accepted automatically when Codex is already running in Full Access mode; other MCP confirmations still require an explicit decision.
- GitLab Inbox repository detection no longer flashes console windows when it invokes Git on Windows. In #200.
- Claude Sonnet 5 appears only with Claude Code 2.1.197 or newer, preventing older CLI versions from receiving an unsupported model argument. In #199 by @nulljosh.
- Claude model choices resolve consistently between the CLI's short live aliases and MonoCode's full startup model IDs, so relaunching no longer switches a saved session to a different model family.

## [0.1.44] - 2026-09-12

### Added

- Set a reminder from a session's menu using a preset or custom date and time. MonoCode persists scheduled reminders, delivers a notification when one is due, keeps reminder notices available in the session, and shows the scheduled time when cancelling one.
- The model picker remembers the six most recently used models. Right-click the current model or press Command/Ctrl+Period to switch among them quickly.
- Notes support normalized tags that can be edited and searched, and selected text from an agent transcript can be saved directly as a note.
- File and terminal tab menus include **Close Others**, with confirmation before closing unsaved files or running terminals.

### Changed

- Model selection and model settings now share one searchable, keyboard-accessible picker with nested menus, provider tabs, favorites, and inline setting controls.
- Returning to a project restores its last active session, editor, or terminal instead of choosing a different pane. In #144 by @kinsomicrote.
- Failed tool activity stays concise by default and can be expanded directly from its transcript summary to inspect the error.
- Transcripts preserve the provider and model used for each turn, including across reloads, handoffs, second opinions, and Claude model switches.

### Fixed

- Markdown file links distinguish document headings from local paths, handle bare and percent-encoded filenames, reject encoded network paths, and navigate to the requested source location reliably after reload. In #146 by @yankawai.
- Codex transport retries and fallback diagnostics no longer appear as transcript events, while terminal errors and unrelated runtime warnings remain visible.
- Background tabs preserve the composer's measured height, so returning to a tab no longer collapses a multi-line draft to one row. In #182 by @goujandev.
- File attachments now reach Codex, Claude Code, Pi, and omp through a local-path fallback when they cannot be sent inline, including attachment-only messages and mid-turn follow-ups. ACP resource links and OpenCode file parts keep their native formats. Fixes #174.
- Approvals and questions from nested Claude, Codex, and OpenCode sessions route to the correct active parent session, queue safely when several arrive, and surface reply failures instead of leaving the turn stuck.
- Files selected from search, the file picker, or the filesystem open by their exact path instead of being redirected by fuzzy path matching.
- Web links in agent messages now open in the system browser instead of relying on unavailable in-webview navigation. Fixes #175.

## [0.1.43] - 2026-09-11

### Added

- Settings → Inbox now reports whether the GitHub CLI is installed and authenticated, alongside the existing GitLab and Linear connection controls. The Inbox shows only connected sources, falls back safely when one is disconnected, and offers an **Add connection** menu that opens the matching Settings card. In #166 by @goujandev.
- Use `/add-to-folder` in the composer to place the current session in an existing sidebar folder or create a new folder without interrupting the prompt.
- Ungrouped pinned sessions now appear in a dedicated **Pinned** sidebar section that can be collapsed independently for each project and expands automatically while searching.
- Click an image attachment in the composer to inspect it in a full-screen preview; close it with Escape, the close button, or the backdrop, and focus returns to the attachment.
- Right-click file links, inline file paths, and code-block paths in agent messages to open them in MonoCode or the default app, reveal them in the system file manager, or copy their absolute or project-relative path.
- macOS releases now include separate signed packages for Apple Silicon and Intel Macs.

### Changed

- The session change-review card now appears after the latest completed reply instead of above the composer, stays hidden while a turn is running, summarizes total additions and deletions, and shows up to three changed files before offering to expand the list.
- File mentions created from an editor selection use the concise `@file (line…)` form, and the line location is highlighted as part of the mention.
- Inbox item identity, metadata, related threads, actions, and pull-request tabs remain pinned while descriptions, comments, and diffs scroll beneath them.
- Navigation, menu, tab, and file labels use tighter, more consistent line heights.
- Windows no longer shows a redundant centered title between the tab strip and native window controls.

### Fixed

- Codex Full Access approvals no longer block a turn, native Codex questions and supported MCP confirmations appear in the shared input UI, optional questions show their timeout and remain open after interaction, and access-mode changes made during a turn are applied to the next turn. Pending-input notifications also track concurrent requests individually and clear correctly when Codex resolves or cancels them. In #139 by @gettyeuro.
- A failed provider connection is retired so the next prompt can reconnect cleanly. In-progress tools and approvals are settled as failed or cancelled, while failed subagents expand automatically and show the provider's error details instead of leaving a session looking stuck or successfully completed.
- Truncated labels preserve letter descenders across tabs, navigation, menus, file views, and search results. In #119 by @ognjeeen.
- The project logo picker opens in the selected project's directory instead of an unrelated location. In #163 by @ognjeeen.

## [0.1.42] - 2026-09-10

### Added

- GitLab joins the Inbox alongside GitHub and Linear. Connect GitLab.com or a self-managed instance from Settings, then browse and filter issues and merge requests, inspect details, comments, assignees, labels, and diffs, post comments, and start or discuss work without leaving MonoCode.
- Sessions started from a GitHub Inbox item, or whose first prompt references a GitHub issue or pull request, remember that work item. Session cards link back to it, Inbox rows show related thread counts, and issue or pull request details link to every matching current or archived thread.
- Settings → Skills lists file-based skills from MonoCode, the current project, personal folders, and supported harnesses. Filter or refresh the catalog, enable and disable individual skills, create a starter project or personal `SKILL.md`, and copy or reveal a skill's path. In #137 by @imnakul.
- Edit and Write activity in agent transcripts shows the tool's exact diff or written content in an accessible hover and keyboard-focus preview; click through to open the full file or diff.
- Right-click file tabs to open a file in its default app, reveal it in the system file manager, copy its name or absolute or project-relative path, or close the tab.
- Selecting code in the editor opens an **Add to chat** action that inserts the file and selected line range into the composer without copying the code itself.
- Press a mouse's middle button or scroll wheel on a workspace, file, or terminal tab to close it without selecting a background tab first. Existing unsaved-file and running-terminal confirmations still apply, and the sole blank workspace tab remains open. In #154 by @50BytesOfJohn.

### Changed

- The Settings model picker now uses MonoCode's theme-aware popover, with keyboard navigation, active-option announcements, and reliable focus restoration instead of the operating system's native select menu. In #149 by @ardevdevts.
- Skill names, sources, paths, and creation controls use the same sans-serif interface typography as the rest of Settings.

### Fixed

- Renaming a session remains editable when its agent is working, including when the turn starts after rename mode opens. In #143 by @yankawai.
- Disabling a project skill allows an enabled personal skill with the same name to take its place; disabling either path no longer hides the wrong skill.
- Empty sessions update their displayed project label immediately when the tab group's custom label is changed or cleared.

## [0.1.41] - 2026-09-09

### Added

- OMP models support fast mode, including live RPC and configuration updates with a clear fallback when a model does not support it.

### Changed

- The file explorer avoids unnecessary rerenders and preserves unchanged file-icon DOM for smoother updates.
- The Changes panel header consistently shows its label instead of replacing it with diff counts.

### Fixed

- The sidebar update control stays hidden when no update is available and prevents duplicate installs from concurrent clicks. In #132 by @fobsouza.

## [0.1.40] - 2026-09-08

### Added

- Working-tree reviews now separate staged changes against `HEAD` from unstaged changes against the index, including partially staged files.
- The Changes panel can organize files into a collapsible directory tree, remembers the selected list or tree view, and can open every change in one review.

### Fixed

- Code block syntax highlighting follows MonoCode's appearance preference instead of the system color scheme. In #117 by @kartava.
- Split conversation panes share one continuous chat background instead of repeating the image in every pane.
- Project search safely treats include filters beginning with `-` as path patterns instead of Git options. In #125 by @Karajelly.
- Release publishing validates and uploads the expected versioned artifacts for every supported platform.

## [0.1.39] - 2026-09-08

### Added

- Windows releases now check for, download, and install signed updates through the same in-app update flow as macOS.

### Changed

- The prompt outline remains visible on slightly narrower windows.
- Removed the scrolled transcript's top-edge fade and blur effect.

## [0.1.38] - 2026-09-08

### Added

- The sidebar project picker is now searchable and keyboard navigable, shows each project's parent path, and includes actions for opening a new project or starting a new tab.
- Right-click a title-bar tab to close that tab, the other tabs, or every tab to its left or right. Bulk closing still protects unsaved files and running terminals.
- Shift-click conversations in the sidebar to select several at once, then pin, unpin, archive, unarchive, move into or out of folders, or delete them together.
- Settings → Appearance → Chat background adds an on-device image behind empty sessions or every conversation, with adjustable visibility. Each project can override the global image from its project-rail menu.
- Long transcripts have a vertical prompt outline for jumping between turns. Hover or keyboard-focus a marker to preview its prompt and reply. In #90 by @kartava.
- Drag image files into a note to copy them into MonoCode's local note storage and insert them into the note at the cursor.
- Archive the focused conversation with Shift+Command/Ctrl+A. The shortcut stays out of editors, terminals, diffs, and open overlays. In #89 by @kualta.

### Changed

- Scrolled transcripts fade and blur smoothly beneath the title bar, and popover backdrops now use theme-aware tints.
- Light mode uses an opaque native window for legibility, preserves the dark-mode glass settings, and gives the composer theme-specific shadows and send-button states.

### Fixed

- Enabling Sounds now plays the switch cue immediately. In #111 by @kartava.
- Sidebar multi-selection clears reliably when its menu closes or the pointer moves outside the selected conversation cards.
- Chat background changes appear across open session panes immediately, and the empty-session arcade stays hidden when a background is visible.
- Composer keyboard handlers ignore active IME composition, preventing Enter, Escape, and picker actions from firing while composing text.

## [0.1.37] - 2026-09-07

### Fixed

- Improved transcript performance by rendering collapsed work only when opened, skipping hidden-tab layout work, and reusing line-height measurements across reflows.
- Pending approval controls remain visible when completed transcript work folds, and switching tabs preserves transcript state.

## [0.1.36] - 2026-09-07

### Added

- Filter Linear Inbox issues by team and project, including issues with no project. Team filters stay in sync with Settings. In #103.

### Fixed

- Improved performance in tool-heavy conversations by avoiding repeated rescans when grouping transcript activity.
- Projects with the same folder name keep independent names, colors, logos, and mascots. Existing appearance settings migrate to each project, and shared logo files remain available while another project uses them. In #104.
- Terminal focus stays in place after changing directories with `cd`. In #94.
- Wrapped inline code grows to fit its content, and list markers stay beside it. In #93.
- GitHub pull request lookups qualify the head branch with its repository owner.
- The Windows installer uses the MonoCode icon.

## [0.1.35] - 2026-09-06

### Added

- Inbox items have an **Ask** panel for discussing and analyzing GitHub and Linear issues and pull requests without leaving the Inbox. Discussions remain available while switching items, can be restarted, and stay out of project history, recovery, and notifications.
- Settings → Appearance → Interface scale zooms the full UI from 50–200% and persists the choice. Use Command/Ctrl with `+`, `-`, or `0`, the View menu, or the settings slider. In #86 by @xaccefy.
- Settings: Notifications, off by default. With it on, a system notification appears when a turn finishes or an agent waits on an approval or question in a session that is not on screen, whether MonoCode is in the background or another session is open; clicking it jumps to that session. Turning it on asks macOS for permission, and a blocked state links to System Settings. The Sounds setting decides whether the notification plays a sound, and the in-app cue is skipped when the banner fires. In #62 by @emircan-sahin.
- Windows is a supported desktop target. Terminals, agent CLIs, and the rest of the macOS/Linux feature set run there, the window uses Tauri Acrylic in place of macOS vibrancy, and releases include an x86_64 NSIS installer. In #46.

### Changed

- Completed agent work folds into a concise summary in the transcript, keeping the prompt and final answer prominent. Expand the summary to inspect the reasoning and tool activity behind it.
- Unified diff code, line numbers, and hunk headers are vertically centered within their rows. In #72 by @tcmarkfeld.

### Fixed

- Archiving or deleting an open conversation closes its related workspace panes, safely stops in-progress work, preserves the latest output when archiving, and cannot be undone by a queued background save. Unrelated tabs and files remain open. In #70.
- The sole blank workspace tab no longer shows a close control. Closing while an auxiliary pane is focused closes that pane without removing the blank tab.
- Composer highlights for commands and mentions stay aligned when editing moves the textarea's scroll position.

## [0.1.34] - 2026-09-05

### Added

- Navigate sessions with Shift+Command/Ctrl+Up or Down and projects with Shift+Command/Ctrl+Left or Right. The shortcuts follow the visible sidebar order and also work from an empty composer. In #47 by @MisterWanted.
- Session cards show an Archive or Unarchive action on hover and keyboard focus.
- OMP's native commands and custom workflows appear in the `/` picker, with descriptions and argument hints. Commands run through OMP with their arguments intact, and workflow dialogs support choosing options and entering text. MonoCode keeps `/plan` and `/compact`; use `/omp:plan` and `/omp:compact` for OMP's versions.
- The `@` file picker supports files and folders whose paths contain spaces and refreshes when the workspace changes, so newly created paths appear without restarting MonoCode. Unsafe control and bidirectional formatting characters are excluded from mention tokens. In #67 by @elanchezhiyanr.

### Fixed

- Opening a file from the explorer preserves the unfinished composer draft. In #76 by @kartava.
- Pi extension status and notification labels no longer expose raw ANSI styling codes; interactive option values remain unchanged.
- OMP commands that finish locally display their output and release the composer without waiting for an agent turn. Command inventory updates refresh the active session's picker, and ongoing OMP workflows no longer finish early on a nonterminal agent event. In #73.

## [0.1.33] - 2026-09-04

### Added

- Selecting Astra in the composer celebrates it with a pane-wide solar animation: champagne-gold meteors, star glints, a glowing sun, and orbiting rings. The effect replays on every selection, fades out automatically, and respects reduced-motion preferences.
- Diff reviews can be annotated line by line in both Unified and Editor views. Use the comment action on a changed line to write a note and add its file, line number, and code context to the active composer; collect multiple comments and send them to the agent in one prompt.
- Compact session context manually with `/compact` or the context meter on supported agent harnesses.

### Fixed

- Agent markdown supports mixed right-to-left and left-to-right text while keeping code and Mermaid blocks left-to-right.
- Popover glass backgrounds stay stable during opening and closing animations.

## [0.1.32] - 2026-09-04

### Added

- Plan mode is available from the composer’s + menu or with `/plan`. Supported agents produce a reviewable Plan card instead of starting implementation; open it to inspect or edit the full markdown, then approve the exact plan with Build.
- The Plan card and expanded markdown view have a split Build button. Use its model picker to implement the approved plan with another model or agent harness; cross-harness builds carry the session context through the existing handoff flow.
- Settings → General → Follow-up behavior can queue prompts sent during an active turn and dispatch them in order when the agent finishes. Queued prompts can be edited, removed, or sent immediately with Steer; interrupting a turn pauses the queue until you resume it. In #56 by @tcmarkfeld.
- Grok Build accepts image attachments in prompts.
- Live task lists from supported agent harnesses appear as a separate Tasks card with per-item status and a completion count, while provider-internal todo calls stay out of the activity feed. Partial task updates preserve the full checklist and its labels, and stopping a turn resets unfinished spinners. Task progress is saved in session history, searchable, and included in handoffs and second opinions.
- Session checkpoint Review opens a read-only unified diff of the exact before-and-after changes made by that session, with session-scoped file and line counts.

### Changed

- Diff reviews load files concurrently, prioritize the focused file, and render large changes progressively. Embedded pull request diffs use collapsible file cards, and large patches are no longer silently capped at 2,000 rendered lines.
- Sync Changes starts its pull and push without a separate push confirmation.
- The composer hides its internal scrollbar, and a disabled attachment button names the active harness that does not support attachments.
- Pull request CI cancels superseded runs while main-branch and other non-PR runs remain independent. In #57 by @tcmarkfeld.
- The README uses a higher-resolution application screenshot.

### Fixed

- Cursor background subagents stay visibly active until their result is delivered instead of making the session look stalled. In #61 by @D3nnis72.
- Session Undo preserves changes that existed before the agent turn and is disabled when another running session or a later edit makes restoration unsafe. Checkpoint operations are serialized so overlapping review, keep, and undo actions cannot race.
- Vertical wheel gestures over a horizontally scrollable unified diff code pane continue scrolling the surrounding review.
- Reordering the visible tabs for one project no longer moves hidden tabs belonging to other projects.
- Copying a code block no longer adds its final newline to the clipboard.
- ⌘W / Ctrl+W closes the active workspace tab or pane when the project terminal has focus instead of closing a terminal from the project-wide dock.
- The close button remains available on the last workspace tab.

## [0.1.31] - 2026-09-03

### Added

- Changes: a git graph under the working tree (swimlanes, merge arcs, HEAD ring). Click a commit for a read-only unified diff of that revision. The list is HEAD, its upstream, and the default branch — the newest 200 commits, not stashes or unmerged local branches. Drag the sash to resize; the Graph header collapses the pane.
- Opening an image file shows a viewer with zoom, dimensions, and file size instead of the text editor. The view reloads when the file changes.
- Inbox issue and pull request markdown shows GitHub and Linear images and videos inline.
- Changes: discard every unstaged file from the section header, with a native confirm.
- File → New Tab (`⌘T` / `Ctrl+T`), Inbox in the app menu, and a copy control on agent markdown code blocks. In #54 by @tcmarkfeld.
- Transcript turn status names the model and shows the harness icon while a turn is working, waiting, or done.

### Fixed

- Unified diff: every added or deleted line in a hunk can be staged, not only the first. The line-number gutter stays put while the code scrolls sideways, and the per-line stage control appears on hover.
- Closing other tabs with unsaved files uses a native confirm. `window.confirm` was swallowed when a macOS menu accelerator fired, so Close Other Tabs skipped the discard prompt. In #54 by @tcmarkfeld.

## [0.1.30] - 2026-09-02

### Added

- Settings → General → Diff view: Editor or Unified. Unified stacks every working-tree change in one **Changes** tab — GitHub-style review, editor syntax colours, sticky file headers and line numbers, and a single horizontal scroll that stops at the end of the line. Editor keeps the previous per-file working-tree tabs.

### Fixed

- Escape stops the in-flight agent turn you are focused on. Modals, pickers, search, and the editor still consume Escape first, and a terminal still uses Ctrl+C — Escape is not a PTY interrupt. In #44 by @MisterWanted.

## [0.1.29] - 2026-09-02

### Added

- Inbox rows show whether an issue or pull request is open, draft, merged, or closed. The icon changes with the status (not only the colour), and the detail header uses the same marks, so closed items are no longer the same grey as drafts. In #49 by @emircan-sahin.

### Changed

- Classic layout and the zen-mode toggle are gone. The workspace is always the project rail plus scoped tabs, and the transcript always folds tool work into phases above the final answer.
- Session folder menus show the same saturation picker as project colors, and the picker stays open.
- Agent and Task tools read as subagent work in the transcript — "Running a subagent" while they run — instead of a generic tool row. Codex nested-agent activity shows up the same way.

### Fixed

- Claude's AskUserQuestion (and the same clarifying-question flow on Cursor, Grok, and OpenCode) now opens a form above the composer. Questions come one at a time — answer or skip, then the next — instead of an Allow/Deny prompt that silently chose the first option.
- Agent CLIs no longer leak after a quit or a crash. `cursor-agent` survived as orphaned `node` processes because quit sent SIGTERM and exited before the delayed SIGKILL could land. Quit now waits for those trees to die, and the next launch reaps leftover agent processes from a previous run. Terminals close with the app; programs you started from a terminal are left alone.
- A Claude turn no longer looks finished while a background subagent is still running. Completion waits until those tasks settle.
- Clearing Merged or Closed on the inbox filter no longer snaps the list back to open items a moment later. An unfiltered inbox also fetches a longer page so open work is not crowded out by closed history. In #49 by @emircan-sahin.

## [0.1.28] - 2026-09-01

### Added

- Sidebar: group sessions into folders. Folders sit above pinned chats. Right-click a session to create a folder or add it to one, drag a session onto another to make a folder, or drag into an existing folder. Drag folders to reorder them. An open folder has a New session button that starts a chat in that folder.

### Changed

- Claude Code models are fetched from the CLI instead of a hardcoded list, so the picker matches what your install and account can run.

## [0.1.27] - 2026-09-01

### Changed

- Opening a project is faster. Session cards no longer compute +N/−N diffs on first paint, and the sidebar mounts a page of chats then loads more as you scroll.
- Session history is on the rail when the window appears. Recently opened chats stay cached so clicking a card paints without waiting on disk.

### Fixed

- Switching tabs keeps the transcript where you left it — the turn you were reading and the scroll position.
- Title bar tabs and window controls use the arrow pointer instead of a grab cursor.

## [0.1.26] - 2026-09-01

### Changed

- After an in-app update, a card on the project rail above Check for updates names the version. Click it for a What's new modal with the changelog. Settings → General still has What's new.

### Fixed

- A busy terminal could freeze the window. Output is batched before it reaches the UI, hidden windows skip extra work, and a killed agent cannot keep spawning.
- Installed Claude Code plugin skills now show up in the skill list. In #43.

## [0.1.25] - 2026-09-01

### Added

- Inbox: comment on GitHub pull requests and issues, and on Linear issues, from the detail pane. Reply stays in a GitHub review thread or Linear comment thread.
- Check for Updates lives in the app menu — next to Settings on macOS and in the File menu elsewhere — so you can check anytime; Settings → General has it too.
- Sidebar: pin a session from the context menu to keep it at the top until you unpin it.
- Settings → General: Empty session games. Turn it off to hide pac-man and snake from the empty pane. On by default.
- GitHub Releases ship a `.deb` and an AppImage for Linux (x86_64).

### Changed

- Second opinion uses overlapping chat bubbles instead of a fork/split glyph, so it no longer looks like branching a chat.

- The empty-session grid now slides between pac-man and snake on its own. Pac-man is chased by four project mascots through a maze that runs edge to edge; snake still hunts pellets and provider logos. Hover pauses the slider, the dots jump to a game, and take control plays whichever is on screen — three lives on pac-man, the same low/mid/hard speeds on both. The grid's random cell flicker is gone.

- Launch holds the logo until the restored workspace is ready, then fades to that first paint. The window stays up through the Dock bounce so the mark is visible instead of a blank or shifting chrome.

### Fixed

- Reloading a file keeps the editor's scroll position and selection instead of swapping the whole document. Find and replace run in the visible editor, not a hidden tab.

## [0.1.24] - 2026-09-01

### Added

- Handoff: a card-exchange icon next to Copy and Second opinion on a finished turn opens another provider in a split pane. A composer card holds the recap so you can add context before sending. The original session keeps its model.
- Status bar: when a terminal is running a command (a dev server, tests, …) a chip on the right shows three orange bars lighting in sequence, plus the process name. Click it to show or hide that terminal.

### Changed

- Zen tool-call rows no longer show a spinning dashed ring on the right while a step is running.

### Fixed

- Launch is one frame: the window stays hidden and opaque until the splash logo is painted, then glass turns on as that overlay dissolves. The empty-session grid fades in.

## [0.1.23] - 2026-08-31

### Added

- After an in-app update, MonoCode shows a notification with a **What's new** action. It opens the bundled notes in a read-only tab only when requested. The notes remain available under Settings → General → About.
- Inbox pull request and issue details load the conversation (comments, reviews, and review threads) in the background, so the description still appears first.
- Grok Build joins the provider list. Install it with `curl -fsSL https://x.ai/cli/install.sh | bash` and run `grok login` (or set `XAI_API_KEY`). MonoCode runs `grok agent stdio` like the other ACP harnesses: live turns, supervised approvals, model catalog, reasoning effort, context usage, skills from `.grok/skills`, and titles / commit / PR text.
- Search sits next to Inbox and Notes in the sidebar project picker, with the same ⌘K / Ctrl+K hint.

## [0.1.22] - 2026-08-31

### Added

- Settings → Appearance: System theme. The picker was Dark and Light only, so the app never followed the OS. System tracks the appearance while MonoCode is open; Dark stays the default, so existing installs do not flip. In #36 by @emircan-sahin.
- Search, Inbox, and Notes show Back and a sidebar toggle in the title bar when the project rail is closed, so you can get the rail back without leaving the overlay.

### Changed

- Deck layout: the project picker — label, logo or mascot, and switcher — lives in the sidebar header instead of the title bar. Inbox and Notes actions move there too when a project is open. The title bar picker remains only when Deck has no project.
- Live zen tool calls stay in a short autoscrolling window. A long research run no longer grows the transcript without bound; the open phase stays pinned to the newest step, then expands again when you reopen the group after the turn settles.
- Successful tool calls no longer show a checkmark. Failed and rejected rows stay marked, in red.
- Working-agent titles on the project rail are plain text instead of a shimmer, and idle status is muted.

### Fixed

- Drag the window from any empty spot in the header — title bar, sidebar, project rail, and the Inbox, Notes, Search, and Settings rows. Labels and gaps were dead zones, and a double click highlighted tab text instead of maximizing. In #37 by @emircan-sahin.
- Deleting a session in Deck stays on that project: a sibling tab opens if one exists, otherwise the emptied tab is replaced instead of jumping to another project's tab.
- Deck title bar tabs fill the available width instead of growing to a fixed size, and labels stay 13px until the tab is wide enough for the meta text.

## [0.1.21] - 2026-08-30

### Added

- Working agents on the project rail. When two or more chats are in flight — including parked ones from other projects — a card above Check for updates lists them so you can jump across. Finished turns stay until you open that session. Settings → General has a Working agents toggle (on by default) to hide the card.

## [0.1.20] - 2026-08-30

### Added

- Pi sessions load skills from Pi itself instead of scanning skill folders. The slash picker lists `/skill:name` the way Pi expects, and typing that prefix still finds the row. In #35 by @kinsomicrote.
- Settings → General: Anchor prompts to top. When you send, the new prompt sits at the top of the transcript and the reply grows into the space below. Off keeps the classic layout, with the latest message on the composer.
- Line numbers in the notes markdown source editor.

### Changed

- Shell tool rows that are really a read, search, or listing (`cat`, `grep`, `ls`, and similar) now show as `Read path`, `Find query`, or `List path` instead of the raw command.
- Icons across the chrome and transcript use a single stroke catalog. Fold/unfold marks are stroke-only so they match the rest of the set.

## [0.1.19] - 2026-08-30

### Added

- Notes: a markdown notebook on the project rail. Save a finished turn from the transcript, write your own, then mention it later with `@note` or add it to chat — the note shows as a card, the same way Inbox issues do. Settings → General has a Notes toggle (on by default) to hide it from the UI.
- Claude Code hooks now run. MonoCode used to launch the CLI with `disableAllHooks`, so every hook in your `settings.json` — command rewrites, blocks, notifications — was silently skipped. Settings → General has a "Claude Code hooks" toggle (on by default) to turn them back off if one misbehaves. MonoCode's own helper spawns, like title generation, stay hook-free. In #25.

### Changed

- Zen mode no longer ticks through one tool at a time. Related tool calls fold under the line the agent wrote to introduce them — a phase that stays open while it runs and collapses to a labelled header once the agent moves on, leaving an outline above the final answer. Click any group to read it back.
- The usage footer only shows on a session, and only polls the provider that session is using. Search, Inbox, and Settings hide it.
- Non-git folders keep the branch picker in the composer toolbar, labelled "No repo", so the bar does not jump when you open a plain directory.
- Title bar tabs are rounded pills without dividers. The project rail's search field and project cards share a fixed height.
- `#` headings are coloured in the notes editor and in markdown source preview.

### Fixed

- A permission prompt that a `PermissionRequest` hook resolves before you do is no longer labelled "Rejected" in the transcript.

## [0.1.18] - 2026-08-29

### Added

- Sounds in Settings → General: a short cue when a turn finishes, when a new inbox item lights the project-rail dot, or when an update is available. Switches click, and Copy on a finished turn plays a scan. Off mutes every cue.

### Fixed

- Skill tool rows only said `Skill`. They now show `Skill /name`, the same way reads show the file. In #32.
- Shell tool rows only showed the tool name (`bash` / `Bash`) for Claude, Pi, and some other providers, so you could not see or cancel the command that was about to run. The activity ticker now shows the command itself, matching Codex. In #32.
- The `@` mention picker in the composer only offered files, so you could not point the agent at a folder. Directories from the project tree are selectable now. In #34.
- Codex turns looked finished while the agent was still working: “Worked for” froze and the composer stop button went back to send, even though tools and text kept arriving. The turn now stays live until Codex actually completes it.

## [0.1.17] - 2026-08-29

### Added

- Second opinion: the scale icon next to Copy on a finished turn sends that work to another provider in a split pane. Hover a provider to pick its model. The reviewing session shows a compact card instead of the review prompt.

### Changed

- Provider CLIs stay warm for five minutes after a turn so follow-ups stay instant, then park. Title/commit one-shots no longer leave a second process running. The usage footer only polls Claude/Codex when a session in this window actually uses them.

### Fixed

- `npm run set-version` left `package-lock.json` behind, so the lockfile still called itself 0.1.0 sixteen releases on. The script now updates both of the version fields it carries, and the lockfile is back in sync.
- Closing a tab in Deck keeps the active tab in the current project when another tab from that project is open. In #22 by @kinsomicrote.
- Closing the last tab of a project in Deck no longer jumps to another project. Command+W stays where you are; Classic layout still flows across mixed-project tabs.
- Unused provider CLIs no longer start at launch. Catalog probes run only for harnesses in the restored workspace, or when you open that provider in the model picker. Pi/omp probes skip extensions so a leftover `pi` process cannot sit at ~1GB while you work in Codex or Claude. Diagnosed in #19.
- A Pi or omp turn that fails now reports why. Pi puts the failure on the assistant message (`stopReason: "error"`) instead of an error frame, so an expired provider token ended empty and looked like the agent ignoring you. In #23 by @emircan-sahin.
- The context meter stayed at zero for a Pi or omp turn. Usage lives on the assistant message (and the streaming partial), not the top of the frame. In #23 by @emircan-sahin.

## [0.1.16] - 2026-08-28

### Added

- Toggle zen mode with `⌘⌥Z` (`Ctrl+Alt+Z` on Windows and Linux).

### Changed

- Zen mode improvements.
- Finished turns show the time they completed next to the copy button.

### Fixed

- Full-width transcript layout: a user prompt no longer sits flush against the tool call under it.

## [0.1.15] - 2026-08-28

### Changed

- Sidebar tabs read as rounded segments inset from the row rather than full-height boxes with dividers: Sessions, Explorer, and Changes in both layouts, and the inbox's GitHub and Linear tabs.
- The classic sidebar's project header no longer floats over the session list, and the Explorer's toolbar and root folder row stay pinned while the tree scrolls under them.

### Fixed

- Zen mode: expanding a settled turn's toolchain no longer folds it again when the turn's earlier tool calls were already open. The summary and the `+N previous` disclosure now track their own state.

## [0.1.14] - 2026-08-28

### Added

- Zen mode in Settings → General quiets a noisy transcript. While a turn runs, edits collapse into the same one-line activity list as reads and searches instead of stacking full diff cards; once the turn settles the whole toolchain folds behind a single `12 tool calls · 4 files edited` line, leaving the agent's closing answer. Edits waiting on approval still show their diff, since you cannot judge a change you cannot see. Off by default.
- Transcript layout in Settings → General: Full width keeps user prompts as a spanning card, Chat aligns them to the right with a max width.
- Copy button on completed agent turns, copying the assistant prose and any plan as Markdown.
- Inbox pull requests have Summary and Code tabs, with the `gh`-backed diff rendered as highlighted file changes (large diffs are truncated).
- Inbox shows a dot on the project rail and on cards for items that are new or updated since you last looked.

### Changed

- Edit rows read as `Edit src/lib/appearance.ts` with a file-type icon and a clickable path, matching how reads and searches already render.
- Inbox authors and assignees show avatars from GitHub and Linear, falling back to initials.
- Inbox author moved into the detail metadata row alongside assignees and time, instead of repeating in the body.
- New workspaces default to the Deck sidebar layout.

### Fixed

- Streamed Markdown keeps headings, blank lines, tables, and repeated characters. Completed Claude/Codex snapshots no longer paste the same reply twice. Diagnosed in #15 by @kinsomicrote.

## [0.1.13] - 2026-08-27

### Added

- Show in picker in Settings → Providers: hide an installed provider from the model picker without removing it from Settings.

### Changed

- The model picker only shows providers whose CLI is installed. Uninstalled harnesses stay listed in Settings → Providers.

### Fixed

- Claude usage in the footer refreshes OAuth tokens before they expire and retries on 401, so the chip stays signed in. Failed sign-in shows expired instead of a generic error.
- GitHub inbox and `gh` subprocesses work when MonoCode is launched from Finder, by resolving the CLI through the login-shell PATH the same way harnesses do.

## [0.1.12] - 2026-08-27

### Added

- Inbox: assigned GitHub issues and pull requests from `gh`, plus Linear issues after you paste a personal API key in Settings → General. Start an issue in a local project; pull requests open on GitHub instead of starting a session from an untrusted branch. Linear Start includes the issue description, since agents cannot fetch Linear pages.
- Starting from Inbox shows a Linear or GitHub card above the composer — logo, identifier, title, team or repo — instead of pasting the issue into the textarea. Send still includes the issue for the agent; you can add a note or dismiss the card.
- Claude and Codex plan usage (5-hour and weekly) shows in a footer under the main pane: percent used and time until reset. If a provider isn't installed or signed in, the chip says not connected and isn't polled again until you refresh or relaunch.
- While a turn is running, the project's pixel mascot patrols the composer (or the changes bar), hops the jump-to-latest control, and occasionally grabs a coin. Turn it off in Settings → General.

### Fixed

- Inbox still lists the other source when GitHub or Linear fails, with the error on that tab instead of a blank inbox.
- Linear team hiding and status filters apply to the active tab, and Start errors show in the issue detail pane.

### Security

- Linear personal API keys stay on this Mac: written to the app data folder (`~/Library/Application Support/com.monocode.desktop/linear-token`) with owner-only permissions (`0600`). They are sent only to Linear's API to list and read issues, never to MonoCode servers, and never placed in the agent prompt. Disconnect deletes the file. GitHub uses the `gh` login already on the machine; MonoCode does not store a GitHub token.

## [0.1.11] - 2026-08-27

### Added

- Select text in a finished agent response and choose **Add to chat** to quote that excerpt in the same session's composer.
- Projects with no conversations yet show an empty sessions state instead of a blank list.
- Switching or creating a branch prompts to stash or commit when checkout would overwrite local changes.

### Changed

- Branch picker stays put with a loading skeleton while git lookup settles.
- Session history is cached across projects and refreshed in the background, so switching back is instant.
- Startup is lighter: Material icons and Mermaid load on demand, and git, harness, and model probes are cached.

### Fixed

- Switching projects no longer flashes a loading spinner over the session list.

## [0.1.10] - 2026-08-26

### Added

- omp ([oh-my-pi](https://omp.sh)) joins the provider list. Install it with `curl -fsSL https://omp.sh/install | sh` and log in, and MonoCode runs it like any other harness: live turns, steering, approvals, model catalog, and skills from `.omp/skills`.
- Check for updates in the classic sidebar footer.

### Changed

- Pi and omp share one adapter core. omp is a fork of Pi and speaks the same `--mode rpc` protocol, so both run on the same code path instead of two copies that drift apart.
- Classic layout opens the full settings page with `⌘,` instead of the appearance popover in the title bar. Section navigation lives in the sidebar while settings are open, and Settings sits at the bottom next to Check for updates.
- Deck layout shows Settings and Check for updates in the sidebar footer when the project rail is collapsed.
- Composer branch picker creates and checks out a branch in this folder.

### Fixed

- Deck layout no longer duplicates Settings and Check for updates when the project rail is open, or shows a title bar settings button while a project is selected.

## [0.1.8] - 2026-08-26

### Added

- Project rail context menu: Archive takes a project off the rail and keeps its conversations; Delete asks first, then also removes saved chats. Archived projects show up in Settings → Archive, where you can restore them to the rail or delete them. The folder on disk is left alone either way.
- Session branches: switching or creating a branch in a session checks it out in a git worktree, so the project's HEAD stays put. Sidebar changes and diffs follow that session's working copy, and the branch comes back when you restore the session.
- Per-provider default models in Settings → Providers. The model beside each provider is what new conversations use when that provider is selected.

### Changed

- Global search placeholder reads “Search everything…”, with tighter scope buttons and a clearer hover state on unselected scopes.
- Delete project confirmation states that all project conversations will be removed, with a separate count when saved conversations exist.

### Fixed

- Wide code blocks in the transcript scroll horizontally instead of clipping.

## [0.1.7] - 2026-08-26

### Added

- Deck layout: a second window layout, opt-in and off by default. Switch between Classic and Deck under Layout in the appearance menu. Deck puts a project rail down the left edge with every project you have opened, and scopes the title-bar tabs to the selected project instead of mixing all of them together. `⌘B` shows and hides the rail.
- Project rail cards show live state: an animated pixel mascot per project, a spinner and a shimmering name while a turn is running, and `+n -n` for uncommitted changes. Pick a different mascot for a project from its context menu.
- Project terminal dock (deck layout): terminals belong to the project rather than to one tab, and dock to the top, left, right, or bottom edge. `⌘J` hides and shows the dock, and the layout survives tab switches and restarts.
- Changes is a sidebar tab in deck layout, next to Sessions and Explorer, with the working-tree diff stats on the tab itself.
- Global search with `⌘K`: one field across files, projects, and past conversations, including the text of messages inside them.
- Settings page with `⌘,`: general, appearance, keybindings, providers, and archived sessions in one place.
- Sessions can start without a project in deck layout. The session opens with a project picker and you choose the folder when you are ready.
- Projects can be removed from the rail, with an option to also delete their saved chats and appearance settings. The folder on disk is left alone either way.
- Session archive: right-click a session in the sidebar to archive or unarchive it. Archived sessions are hidden by default and stay archived across restarts.
- Session sidebar filters: filter by provider, status (working, needs approval, done), and time (today, last 7 days, last 30 days). Toggle archived sessions from the filter menu. Filter choices persist across restarts.

Thanks [@Queaxtra](https://github.com/Queaxtra) for the filter and archive ideas.

### Changed

- A paused turn shows “Waiting for approval” in place of the timer instead of dropping the row, so the transcript no longer shifts while you decide.
- The changes view can be opened from the file tree header as well as the title bar. The title-bar control shows a diff icon when there are no uncommitted changes yet, and the close button was removed from the changes pane — use either toggle to show or hide it.
- Composer placeholder mentions `@` for file references.

## [0.1.6] - 2026-08-25

### Added

- Handoff: switching providers mid-session continues the chat on the next send. The new message goes to the incoming provider with a short recap of what happened and any files this chat edited. The divider shows a spinner and “Preparing a handoff” until that provider starts, then its logo and name.

### Fixed

- Read and Find rows show the file or search query next to the verb, instead of a bare Read/Find. Every provider uses the same nested-arg extraction; Cursor also recovers Glob/Grep from its session store when ACP sends empty input.
- Provider CLIs installed through a Node version manager (nvm, fnm, mise, Volta) no longer show as unavailable when MonoCode is launched from Finder. Detection reads PATH from an interactive login shell, so anything set up in `.zshrc` is found, and a disabled provider now says its CLI was not found instead of implying it needs to be authenticated.
- Codex works when only the Codex desktop app is installed. MonoCode falls back to the CLI bundled inside `Codex.app` when no standalone `codex` is on PATH, preferring a real install whenever one exists.

## [0.1.5] - 2026-08-23

### Fixed

- Updater archives now use immutable, versioned URLs so Cloudflare cannot pair a cached previous release with the latest signature.

## [0.1.4] - 2026-08-23

### Added

- Project files now show their Git status with color in the file tree.

### Fixed

- fx sessions no longer stall after the first turn or when starting another session; fast ACP responses are registered before they can be delivered, and failed transports are recycled cleanly.
- fx now exposes the model selected by its TUI even when `fx models --json` omits it, including GLM 5.2.
- fx tool activity shows useful file, search, command, output, and failure details instead of empty or misleading rows.
- Finder-launched builds pass the user environment and available Gateway credentials to fx instead of hanging on an invisible Keychain prompt.
- The access-mode control is hidden for fx because fx always runs in its automatic mode.

## [0.1.3] - 2026-08-23

### Added

- fx as a harness: if `fx` is installed and logged in, it shows up next to Claude Code, Codex, Cursor, OpenCode, and Pi. Live sessions spawn `fx acp` and talk Agent Client Protocol. fx does not accept image or audio attachments, so the attach button is disabled with a tooltip. Follow-up messages while a turn is running are not steered - wait for the turn to finish.
- Model picker shortcuts: `⌘.` (`Ctrl+.`) opens or closes it, and left/right arrows move between provider tabs.

### Fixed

- Closing a title-bar tab no longer flashes the sidebar session list. The cards stay on screen while history refreshes instead of disappearing and popping back.
- Git diff gutter and the Changes sidebar update live when files are modified externally, including after discarding a change, without closing and reopening the tab.
- The title-bar `+n -n` badge clears when the Changes sidebar shows no uncommitted files, instead of keeping stale addition/deletion counts.
- Launch no longer flashes a fully clear window: the boot splash uses the same `background-base` / glass tint as the loaded app.

## [0.1.2] - 2026-08-22

### Added

- Editor diff hunks show a centered gutter pill with revert and stage. Plus stages that hunk (or the selected lines) so you can commit some changes and leave the rest unstaged.
- Pi Coding Agent as a harness: if `pi` is installed, it shows up next to Claude Code, Codex, Cursor, and OpenCode. Live sessions spawn `pi --mode rpc` with the user's existing config and extensions loaded, so globally installed Pi packages (todos, subagents, custom tools) still run. Project-local `.pi` resources follow Pi's saved trust file. TUI-only widgets do not appear in MonoCode; extension confirm/select dialogs use the existing approval UI. MonoCode's runtime-mode control does not gate Pi tools - Pi has no native permission prompts.
- Closing the window no longer kills a running chat: MonoCode hides instead, and reopening the app brings the same window back mid-turn.
- Quit (⌘Q) asks first if chats are still running, then restores those sessions the next time you open the app and continues the turn.
- Reopening the app restores the last window: tabs, splits, and open file or terminal panes, instead of always starting on a blank homepage.

### Fixed

- Quitting during a later turn still resumes: a previous interrupt note no longer blocks Continue on the next quit.
- Opening a file scrolls its tab into view when the pane's tab strip overflows.
- Editor syntax lint no longer underlines valid TypeScript (arrow type predicates, typed `catch`, JSX comments, `typeof import()`) or Tailwind `@source` rules. Rust files are still highlighted but are not linted - the highlighter grammar was marking real code as errors.

## [0.1.1] - 2026-08-21

### Added

- Light mode: toggle Dark/Light in the appearance panel. Terminal, editor, markdown (including Mermaid), and sidebar all follow the scheme; preference persists across restarts.
- Editor syntax linting for supported source files (JavaScript, TypeScript, JSON, CSS, HTML, Rust, and Python): lightweight diagnostics straight from the Lezer parse tree, with wavy red underlines and hover tooltips. Catches unclosed brackets, stray quotes, and other typo-class mistakes - not a type checker or language server.
- File tabs show syntax problems: the label turns red and the tooltip appends a problem count.
- Context meter in the composer: a ring showing how much of the model context window the session is using, with exact token counts on hover. It turns amber at 75% and red at 90%.
- Context usage is read from each CLI rather than estimated, so the window matches whatever model the session actually runs. Claude Code, Codex, and OpenCode report it; Cursor does not expose token usage over ACP, so no meter is shown for Cursor sessions.
- The last context reading is stored with the session, so reopening a closed session shows its meter right away instead of waiting for the next turn.
- Tab back/forward, like a browser: ⌘[ and ⌘] walk the tabs you actually visited, not the order they sit in the strip. Buttons live in the sidebar header, or in the title bar when the sidebar is closed. View menu: Go Back / Go Forward. Closed tabs drop out of the stack; visiting a different tab after going back clears forward.
- Empty terminal panes grow a tiny snake on the grid. It hunts provider logos and pops a pixel speech bubble when it catches one.

### Fixed

- A tab is removed from its group when its session's project no longer matches the other tabs in that group.

## [0.1.0] - 2026-08-20

First public release. macOS (Apple Silicon) only.

### Added

- Desktop UI for the coding agent CLIs already installed on your machine: Claude Code, Codex, Cursor, and OpenCode. Tabs are sessions, the composer is the input.
- Project file tree, editor with diff view, and full-text search.
- Git surface: staged and unstaged diffs, commit, push, pull, branch switching, and pull request creation.
- Session checkpoints with undo.
- Embedded terminal panes.
- In-app updater.

### Security

- `harness_exec` only runs resolver-produced harness CLIs with a fixed argument allowlist.
- Content Security Policy enabled on the webview. Production CSP excludes the Vite dev server; `devCsp` covers `tauri dev`.
- Agent markdown does not load remote images (`data:` images still work).
- Updater endpoint and minisign public key are injected at release time rather than committed, so forks do not inherit the maintainer's update channel.
- macOS release builds sign with `APPLE_SIGNING_IDENTITY` via a config overlay; the committed default remains ad-hoc `-` for community builds.

[Unreleased]: https://github.com/incordai/Watchman/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/incordai/Watchman/compare/v1.0.9...v2.0.0
[1.0.9]: https://github.com/incordai/Watchman/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/incordai/Watchman/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/incordai/Watchman/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/incordai/Watchman/releases/tag/v1.0.6
[0.4.0]: https://github.com/hardbeat920/monocode/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/hardbeat920/monocode/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/hardbeat920/monocode/compare/v0.1.56...v0.2.0
[0.1.56]: https://github.com/hardbeat920/monocode/compare/v0.1.55...v0.1.56
[0.1.55]: https://github.com/hardbeat920/monocode/compare/v0.1.54...v0.1.55
[0.1.54]: https://github.com/hardbeat920/monocode/compare/v0.1.53...v0.1.54
[0.1.53]: https://github.com/hardbeat920/monocode/compare/v0.1.52...v0.1.53
[0.1.52]: https://github.com/hardbeat920/monocode/compare/v0.1.51...v0.1.52
[0.1.51]: https://github.com/hardbeat920/monocode/compare/v0.1.50...v0.1.51
[0.1.50]: https://github.com/hardbeat920/monocode/compare/v0.1.49...v0.1.50
[0.1.49]: https://github.com/hardbeat920/monocode/compare/v0.1.48...v0.1.49
[0.1.48]: https://github.com/hardbeat920/monocode/compare/v0.1.47...v0.1.48
[0.1.47]: https://github.com/hardbeat920/monocode/compare/v0.1.46...v0.1.47
[0.1.46]: https://github.com/hardbeat920/monocode/compare/v0.1.45...v0.1.46
[0.1.45]: https://github.com/hardbeat920/monocode/compare/v0.1.44...v0.1.45
[0.1.44]: https://github.com/hardbeat920/monocode/compare/v0.1.43...v0.1.44
[0.1.43]: https://github.com/hardbeat920/monocode/compare/v0.1.42...v0.1.43
[0.1.42]: https://github.com/hardbeat920/monocode/compare/v0.1.41...v0.1.42
[0.1.41]: https://github.com/hardbeat920/monocode/compare/v0.1.40...v0.1.41
[0.1.40]: https://github.com/hardbeat920/monocode/compare/v0.1.39...v0.1.40
[0.1.39]: https://github.com/hardbeat920/monocode/compare/v0.1.38...v0.1.39
[0.1.38]: https://github.com/hardbeat920/monocode/compare/v0.1.37...v0.1.38
[0.1.37]: https://github.com/hardbeat920/monocode/compare/v0.1.36...v0.1.37
[0.1.36]: https://github.com/hardbeat920/monocode/compare/v0.1.35...v0.1.36
[0.1.35]: https://github.com/hardbeat920/monocode/compare/v0.1.34...v0.1.35
[0.1.34]: https://github.com/hardbeat920/monocode/compare/v0.1.33...v0.1.34
[0.1.33]: https://github.com/hardbeat920/monocode/compare/v0.1.32...v0.1.33
[0.1.32]: https://github.com/hardbeat920/monocode/compare/v0.1.31...v0.1.32
[0.1.31]: https://github.com/hardbeat920/monocode/compare/v0.1.30...v0.1.31
[0.1.30]: https://github.com/hardbeat920/monocode/compare/v0.1.29...v0.1.30
[0.1.29]: https://github.com/hardbeat920/monocode/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/hardbeat920/monocode/compare/v0.1.27...v0.1.28
[0.1.27]: https://github.com/hardbeat920/monocode/compare/v0.1.26...v0.1.27
[0.1.26]: https://github.com/hardbeat920/monocode/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/hardbeat920/monocode/compare/v0.1.24...v0.1.25
[0.1.24]: https://github.com/hardbeat920/monocode/compare/v0.1.23...v0.1.24
[0.1.23]: https://github.com/hardbeat920/monocode/compare/v0.1.22...v0.1.23
[0.1.22]: https://github.com/hardbeat920/monocode/compare/v0.1.21...v0.1.22
[0.1.21]: https://github.com/hardbeat920/monocode/compare/v0.1.20...v0.1.21
[0.1.20]: https://github.com/hardbeat920/monocode/compare/v0.1.19...v0.1.20
[0.1.19]: https://github.com/hardbeat920/monocode/compare/v0.1.18...v0.1.19
[0.1.18]: https://github.com/hardbeat920/monocode/compare/v0.1.17...v0.1.18
[0.1.17]: https://github.com/hardbeat920/monocode/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/hardbeat920/monocode/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/hardbeat920/monocode/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/hardbeat920/monocode/compare/v0.1.13...v0.1.14
[0.1.13]: https://github.com/hardbeat920/monocode/compare/v0.1.12...v0.1.13
[0.1.12]: https://github.com/hardbeat920/monocode/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/hardbeat920/monocode/compare/v0.1.10...v0.1.11
[0.1.10]: https://github.com/hardbeat920/monocode/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/hardbeat920/monocode/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/hardbeat920/monocode/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/hardbeat920/monocode/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/hardbeat920/monocode/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/hardbeat920/monocode/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/hardbeat920/monocode/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/hardbeat920/monocode/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/hardbeat920/monocode/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/hardbeat920/monocode/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/hardbeat920/monocode/releases/tag/v0.1.0
