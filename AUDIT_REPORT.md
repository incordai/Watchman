# Watchman 1:1 Independent Audit Report

## Audit Protocol
- Independent verification agents (`research` / `reviewer` subagents with zero write tools) read `D:\Projects\watchman` (source of truth) and `D:\Projects\Watchman-RUST` (target) independently without trusting prior implementation summaries.
- Every finding is classified as:
  - **`VERIFIED`** — Confirmed 1:1 parity with reproducible code inspection + test evidence.
  - **`IMPROVED (PRESERVE)`** — Confirmed deliberate improvement over OLD Watchman; protected from regression.
  - **`FAILED / REGRESSION`** — Missing feature, broken test, security flaw, or incompatible data format; requires corrective implementation + re-audit.
  - **`APPROVED EXCEPTION / OWNER DECISION`** — Explicitly decided and approved by the owner.

---

## Audit Pass 0 — Comprehensive Baseline Audit (2026-12-24)
Conducted by 4 independent read-only research auditors + automated full-repo inventory + live workspace test & security scan execution.
- **Verdict**: **FAILED** (11 failing baseline tests, 77 clippy errors, plaintext `vault-secrets.json` security regression, 11 unwired `browser.*` tools, unwired orchestrator token/control recovery, un-unified notifications drawer, fake QR codes, broken chat alerts filter, 18 pill-radius violations, 161ms main-thread IO jank).

---

## Audit Passes 1–3 — Wave 1 & Wave 2 Core Platform Verification (2026-12-24)
- **Pass 1**: Audited 8 P0/P1 areas; caught 12 blocking defects (`agent_guard`, `agent_command_digest`, `email.delete`, `secret.hide`, `browser.*`, `terminal.run_admin`/`read`, `control_save`, `orch_run_token_load`/`forget`, LAN `is_full` tier, Windows `capture-queue.json` overwrite). All 12 fixed.
- **Pass 2**: Verified 6/8 areas; caught 2 remaining defects (fail-open paths in `agent_guard_in`, `browser.pick` DOM `querySelector` + leading `/` in `validate_plugin_spec`). Both fixed.
- **Pass 3**: **100% VERIFIED (8/8)** across Wave 1 + Wave 2 core platform (AES-256-GCM Master Vault, Orchestrator, Confirmation/Notification Cards, all 35 Agent Tools, LAN Phone Server/RPCs, Capture Queue, Inmetric Ed25519, QR, Chat Alerts, Keybindings, Claude Plugin CLI).

---

## Audit Pass 4 — Waves 3A, 3B, 3C, 3D Independent Parity & Security Audit (2026-12-24)
Conducted by two independent read-only `reviewer` subagents (`Wave 3A Re-Audit Reviewer` after fixing 16 initial Wave 3A findings, and `Wave 3BCD Parity Auditor`):

| Wave | Scope | Pass 4 Verdict | Concrete Defects Caught |
|---|---|---|---|
| **Wave 3A (Area 1)** | Legacy SQLite `watchman.db` importer (`sqlite_import.rs`, `memory.rs`) | **PASS** | 0 (`session_reminders` JOIN + fallback, zero host leak, `#[cfg(not(test))]`, WAL sidecar `ImportMarker`, `has_user_message = 1` + `orchestration_workers` filter verified) |
| **Wave 3A (Area 4)** | CLI probes & harness resolution (`clis.rs`, `accounts.rs`, `cursor_store.rs`, `copilot_models.rs`) | **PASS** | 0 (full `--help` probe, full-file chunked markers, `resolve_all_on_path`, unified `resolve_validated_harness_binary`, sibling-only `agy` verified) |
| **Wave 3A (Area 2 & 3)** | `agent_tools.rs` (`email.new`/`wait` `via:"internet"`) & `protocol_opencode.rs` | **FAIL** | 2: `email.new` omitted `mailtm_token` & `email.wait` spun on empty token; `run_opencode_turn` fell back to `opencode run` even on mid-stream SSE drop after `prompt_async` |
| **Wave 3B** | `checkpoint.rs`, `search.rs`, `tracker_ops.rs`, `workspace_tabs.rs`, `viewer.rs`, `inbox_ext.rs` | **FAIL** | 6: broken diff lookahead + `is_too_large` silent empty base; UTF-8 panic on `whole_word` `abs+1`; regex/1000-cap in `replace_in_project_files`; silent Linear GraphQL HTTP 200 errors + `valid_github_repo`; truncated-file save data loss + single-edit dirty bug + stale Find count; silent Inbox detail errors |
| **Wave 3C** | `watchman-cli`, `single_app.rs`, `worktree_setup.rs`, `project_sites.rs`, `quick_composer.rs`, `pasteboard.rs` | **FAIL** | 5: `watchman-cli` `run` compile errors; unregistered `app.handoff` RPC; Windows `cmd.exe /C mklink` `&`/`%VAR%` injection; `start_site_tunnel` stdout deadlock + stderr early break; `QuickGitPopup` file list mismatch + macOS AppleScript escaping |
| **Wave 3D** | `settings_voice.rs`, `notes/editor.rs`, `shell_phase7.rs`, `moq_wire.rs`, `docs/SECURITY.md` | **FAIL** | 3: `tab.close()` compile error; untrusted widget HTML in authenticated browser daemon + broken Unix `file://` URL; `moq_wire.rs` silent truncation on `count > 32/64` & 32-bit length math (`settings_voice.rs` & `docs/SECURITY.md` PASSED) |

All 16 Pass 4 findings across Waves 3A, 3B, 3C, and 3D were fixed immediately and submitted to Pass 5.

---

## Audit Pass 5 — Independent Re-Audit of All Wave 3A/3B/3C/3D Fixes (2026-12-24)
Conducted independently by `Pass 5 Parity Re-Auditor`:

| Wave | Pass 5 Verdict | Verified / Remaining Micro-Defects |
|---|---|---|
| **Wave 3A** | **PASS (0 defects)** | `email.new`/`wait` (`id` + `token` + immediate empty-token error) and `OpenCodeServeError::BootUnavailable` vs `TurnFailed` verified 100% |
| **Wave 3B** | **FAIL (2 micro-defects)** | LCS diff, `is_too_large`, UTF-8 stepping, `foo.*$`/`a.*b$`, Linear GraphQL + `valid_github_repo`, truncated-file read-only guard, dirty preservation, Explorer `open_file_at_line`, Inbox credential errors all PASSED. Caught: `replace_in_line_regex` empty-tail double match on `.*` & `^a|b` early stop; `start_session_from_inbox_item` omitted `item.body` (dropping `repair_inbox_pr_checks` check-run list) |
| **Wave 3C** | **FAIL (2 micro-defects)** | `app.handoff` owner-only RPC, env-var Windows junctions, deadlock-free `cloudflared` tunnel, consistent `QuickGitPopup`, AppleScript escaping all PASSED. Caught: `os_hooks.rs` passed raw absolute path into `open_workspace_file` (rejected by `validate_rel_subpath`); `watchman-cli setup`/`install-connectors --sync` called detached background setup |
| **Wave 3D** | **FAIL (2 micro-defects)** | `moq_wire.rs` count limits & `checked_add` PASSED. Caught: non-ASCII UTF-8 bytes in `file:///` URL encoding & same-ms `profile_dir` collision in `render_note_widget_via_cdp` |

All 6 Pass 5 micro-defects were fixed immediately and submitted to Pass 6.

---

## Audit Pass 6 & Pass 7 — Final Targeted Independent Verification (2026-12-24)
- **Pass 6 (`Pass 6 Final Re-Auditor`)**:
  - **PASS (3/5)**: `search.rs` (`replace_in_line_regex` `.*` & `^a|b`), `inbox_ext.rs` (`start_session_from_inbox_item` preserves `item.body`), `shell_phase7.rs` (UTF-8 `%XX` encoding, monotonic `AtomicU64` `profile_dir`, case-insensitive `<script` stripping, `--blink-settings=scriptEnabled=false`, `default-src 'none'` CSP). -> **Wave 3B and Wave 3D: 100% PASS.**
  - **Caught 2 edge cases in Wave 3C**: `os_hooks.rs` needed `!cwd.trim().is_empty()` / `!proj.path.trim().is_empty()` before `Path::strip_prefix` (in Rust `strip_prefix("")` always succeeds); `host.rs` `execute_inmem_setup` needed error propagation + `INMEM_SETUP_LOCK`/`SETUP_DISPATCHED` race protection + CLI non-zero exit codes & valid `BackendBootReport`/`CloudOverview` fields. Fixed immediately.
- **Pass 7 (`Pass 7 Final Re-Auditor`)**:
  - **Item 1 (`apps/watchman-desktop/src/os_hooks.rs:91-114`)**: **PASS** — empty/whitespace `cwd` and `proj.path` guarded prior to `strip_prefix`.
  - **Item 2 (`crates/watchman-engine/src/memory_engine/host.rs:217-285` & `apps/watchman-cli/src/main.rs:272-418`)**: **PASS** — spawn errors & non-zero exit codes propagated, `INMEM_SETUP_LOCK` + `SETUP_DISPATCHED` serialize sync/background setup, CLI exits `1` on setup/sync failure, and all `BackendBootReport` / `CloudOverview` / `disconnect_and_uninstall_report` signatures match 1:1. -> **Wave 3C: 100% PASS.**

---

## Audit Passes 8–10 — Waves 4, 5 & 6 Independent Parity & Security Audit (2026-12-24)
- **Pass 8 (`Wave 4 Independent Auditor`)**: Audited `capture.rs` HTTP 409 sequence reconciliation, `pasteboard.rs` clipboard PNG hardening, Explorer sidebar Replace-All UI, main composer & Quick Composer non-blocking clipboard image paste, per-file Checkpoint `Diff`/`Undo` buttons in `session_review_strip`, and `/` & `@` keyboard picker navigation. Caught 7 concrete defects (canonical `inmem` `sessions[]` 409 response schema, PowerShell `$ErrorActionPreference='Stop'` & empty-byte guards, non-blocking off-thread clipboard paste, monotonic filenames, slash-normalized checkpoint undo + `persist_session_local`, headless Replace-All error notice). All 7 fixed.
- **Pass 9 (`Wave 5-6 Independent Parity Auditor`)**: Independently audited Claude Plugins integrity/marketplace (`GAP-P1-10`), Diff Viewer single-hunk stage/revert (`GAP-P1-08`), OS Permissions 3-key Windows consent & `PermissionSetup` modal (`GAP-P1-04`), clean editor auto-reload (`GAP-P1-08`), and standalone floating Quick Composer OS window (`GAP-P1-13`). Caught 14 concrete correctness/parity bugs:
  1. Scoped `InstalledClaudePlugin` (`scope`, `project_path`, `enabled`), `--scope`/`current_dir` CLI calls, unique `(idx, scope, id)` Rune widget keys, single Enable/Disable toggle, Repair button with registry backup, empty `install_path` rejection, `claude plugin list --json --available` fallback, and official marketplace refresh on uninstall/update/repair.
  2. Unified diff `parse_hunk_counts` + pre-hunk header preservation (preventing `--- comment` / `+++ count` content lines from truncating hunks or corrupting headers), multi-tab `update_open_unstaged_diff`, and `"No textual diff for "` normalization.
  3. Windows microphone consent consistency (`granted == matches!(state, "granted" | "not_needed")`, `"unknown"` on unset/no-mic so headless VMs never deadlock in `PermissionSetup`), Linux `"not_needed"`, and 1.5s live background `poll_permissions_live`.
  4. Editor auto-reload checking BOTH `file.dirty` AND `file.edit_buf.text != preview.content` (protecting unflagged first-keystroke edits) + Explorer re-open dirty preservation & `edit_buf`/`disk_mtime` sync.
  5. `Escape` / `quick-composer` shortcut calling `close_quick_composer()`, scrollable standalone Quick Composer body preventing footer clipping, `send_quick_composer_to_session` draft/attachment restoration when turn is gated, and `cycle_quick_composer_project` skipping archived projects via `!self.is_project_archived(&p.path)`.
  All 14 Pass 9 defects were fixed immediately.
- **Pass 10 (`Pass 10 Independent Re-Auditor`)**: Re-verified all 5 Wave 5 & Wave 6 areas line-by-line after Pass 9 remediation -> **5/5 PASS (0 remaining defects)**.

---

## Audit Passes 11–15 — Waves 7 & 8 Independent Parity & Security Audit (2026-12-24)
- **Pass 11 (`Pass 11 Wave 7 Independent Auditor`)**: Independently audited Inline `SKILL.md` Editor (`GAP-P2-04`, **PASS**), Notes Clipboard Image Paste & Inline Local Previews (`GAP-P2-04`), and Design Studio Live History Gallery & Reference Images (`GAP-P2-02`). Caught 7 defects: cross-note async paste race (`expected_note_id`), early `break` in `extract_local_markdown_images` on `#![allow]`/`![broken`, missing image preload on Preview tab / revision restore / surgical edit, remote/`data:` Design Studio gallery thumbnails needing local cache (`cache_studio_media_preview`), `design-generate-btn`/`Enter` still calling `trigger_coming_soon`, `studio_auto_direct_action` concurrent overwrite race + omitted `refs_note`, `paste_design_ref_image_action` 6-ref cap race/orphan PNG leak, and `DesignCategory::Other` / `select_design_history_card` modality sync. All 7 fixed.
- **Pass 12 (`Pass 12 Wave 7 Fix Auditor`)**: Re-verified all Wave 7 fixes: Notes `editor.rs` (**PASS**), `memory_notes.rs` (**PASS**), `studio_browser.rs`/`studio.rs` (**PASS**), and caught 2 real security/HTTP bugs in `service_bridges.rs::cache_studio_media_preview` (origin-boundary prefix confusion before attaching owner bearer token + missing `resp.status().is_success()` and `image/*` content-type check under `http_status_as_error(false)`) plus 2 minor guards (pre-decode base64 size cap, `design_busy` notice separation, local file fast-path before `resolve_studio_file_url`). All fixed immediately with unit tests (`url_matches_origin_enforces_exact_host_boundary`).
- **Pass 13 (`Pass 13 Wave 7 Re-Auditor`)**: Re-verified `service_bridges.rs` and `studio_browser.rs` -> **2/2 PASS (Wave 7 100% PASS)**.
- **Pass 14 (`Pass 14 Wave 8 Independent Auditor`)**: Independently audited Design Studio Composition Sketch Modal (`GAP-P2-02`, **PASS**), Team Chat Panel (`GAP-P2-04`), MiniBar `bar_pos.json` Screen Anchor Persistence (`GAP-P2-04`, **PASS** — verified `rune-host/close.rs:88-93` runs `on_close` before HWND teardown), and Terminal Dock Split Pane (`GAP-P2-03`, **PASS**). Caught 1 real cross-team race in `workplace_pages.rs::send_team_chat_message_action` (`team_detail_chat_busy = false` ran before team/generation guard) plus 3 minor polish items (UTF-8 `.chars().take(10)` truncation in `settings_team.rs`, `saturating_add` in `plot_disc`, `.min_w(80.0)` on narrow Left/Right split terminal panes). All fixed immediately.
- **Pass 15 (`Pass 15 Wave 8 Re-Auditor`)**: Re-verified all 4 Pass 14 fixes -> **4/4 PASS (Wave 8 100% PASS)**.

---

## Audit Passes 16–18 — Wave 9 (`BLK-03` Native QUIC `moq-lite-07` Dialer + TLS WebSocket Fallback) (2026-12-25)
- **Pass 16 (`Pass 16 BLK-03 Independent Auditor`)**: Independently audited `Cargo.toml`, `live/moq_quic.rs`, and `live/transport.rs`. Caught 4 real defects: `tungstenite` missing `rustls-tls-webpki-roots` TLS feature for `wss://`, blocking `MaybeTlsStream::Rustls` socket reads stalling outbound/stop loop, unbounded QUIC handshakes/reads blocking `disconnect()`, and unbracketed IPv6 / multi-colon authority acceptance. All 4 fixed (`rustls-tls-webpki-roots`, `set_nonblocking(true)` on both `Plain` and `Rustls`, `run_bounded` `tokio::select!` with `stop` + overall deadlines, `break 'session` on uni write error, strict IPv6 bracket & port validation).
- **Pass 17 (`Pass 17 BLK-03 Re-Auditor`)**: Re-verified Pass 16 fixes and caught 2 remaining reliability issues: `socket.send()` treating transient `WouldBlock | TimedOut` on non-blocking TCP/TLS streams as fatal disconnect (fixed via blocking 3s-timeout `hello` before non-blocking switch + `socket.write(...)`/`socket.flush()` treating `WouldBlock | TimedOut` as transient backpressure), and `tokio::runtime::Runtime` drop waiting indefinitely on cancelled `lookup_host` blocking DNS thread (fixed via `rt.shutdown_background()`).
- **Pass 18 (`Pass 18 BLK-03 Final Re-Auditor`)**: Re-verified `moq_quic.rs` and `transport.rs` line-by-line -> **2/2 PASS (Wave 9 `BLK-03` 100% PASS; ALL 5/5 owner-resolved browser blockers VERIFIED; 0 new Trivy CVEs)**.

---

## Audit Passes 19–20 — Wave 10 (Top-Bar Tab Context Menu, `RoadmapProgress` Strip, End-to-End `memory.explain` Bridge) (2026-12-25)
- **Pass 19 (`Independent Auditor Pass 19`)**: Independently audited Wave 10 against `TitleBar.tsx`, `titleTabModel.ts`, `RoadmapProgress.tsx`, `roadmapFlow.ts`, and `explainTool.ts`.
  - **`RoadmapProgress` (`GAP-P2-04`)**: **PASS** (0 defects — non-blocking off-thread fetch, generation + `cwd` + `inflight` reset, exact `roadmapSummary` text & hover tooltip, hidden on blank/unregistered projects).
  - **Top-Bar Tab Context Menu (`GAP-P2-03`)**: Caught 2 defects — `Ctrl+Shift+W` advertised in menu but unwired in `lib.rs::dispatch_bound_shortcut`, and stale `tab_context_menu` not cleared on `open_settings`, `navigate`, or 1-tab `close_workspace_tab` early return (plus `Escape` consumption outside Workspace).
  - **Agent `memory.explain` (`GAP-P2-04`)**: Caught 3 defects — false-positive `ends_with("__explain")` accepting `mcp__other__explain`, missing live harness input emission (`protocol_{claude,agy,codex,opencode,acp}.rs`) & `apply_harness_event` markdown-fence stripping, and unintended prose fallback on incomplete/non-JSON tool details.
  - All 5 Pass 19 defects fixed immediately across `harness/mod.rs`, all 5 live harness parsers, `session_hooks.rs`, `transcript.rs`, `lib.rs`, `state/mod.rs`, and `workspace_tabs.rs`.
- **Pass 20 (`Independent Re-Auditor Pass 20`)**: Re-verified every Pass 19 fix line-by-line -> **100% PASS**. Also added a proactive 2-line `session_hooks.rs` preservation guard noted in Pass 20's observation so stateless ACP/Codex completion updates omitting `rawInput`/`arguments` never overwrite earlier `explain` JSON (verified by end-to-end test in `transcript.rs`).

---

## Audit Passes 21–22 — Wave 11 (Standalone Floating OS `GameWindow` via `SharedWindowSpec`) (2026-12-25)
- **Pass 21 (`Independent Auditor Pass 21`)**: Independently audited `arcade/mod.rs` and `arcade_strip/mod.rs` against `src-tauri/src/app/game_window.rs`, `GameWindow.tsx`, and Rune's `rune-host`/`rune-runtime` window poll internals. Verified standalone window geometry (`520×420`, min `360×300`, borderless, resizable), 32px header (`Keep on top` pin, Minimize, Close), and deadlock-free `on_close` teardown; caught 2 critical bugs:
  1. `standalone_game_poll` did not call `tx.request_poll()`, which would freeze the standalone game window after 1 frame once the main window leaves EmptySession.
  2. `lib.rs::on_key` (`line 382`) and `lib.rs::poll` (`line 308`) still fired when `s.arcade.game_window.is_some()`, hijacking main-window `Escape`/WASD/Space keys and double-ticking `s.arcade.tick(now)`.
  Both bugs were fixed immediately (`tx.request_poll()` in `standalone_game_poll` & modal fallback; `s.arcade.game_window.is_none()` guards in `lib.rs::poll` and `lib.rs::on_key`), and `game_window_tests` was expanded to mount `standalone_game_view` in `rune::Runtime`.
- **Pass 22 (`Independent Re-Auditor Pass 22`)**: Re-verified both Pass 21 fixes line-by-line -> **2/2 OVERALL PASS (Wave 11 & `GAP-P2-04` 100% VERIFIED)**.

---

## Audit Passes 23–24 — Wave 12 (`GAP-P2-03` Top-Bar Tab Groups + Multi-Window Workspace Spawn) (2026-12-25)
- **Pass 23 (`Wave 12 Independent Auditor`)**: Independently audited `workspace_tab_groups.rs`, `workspace_tabs.rs`, `state/mod.rs`, `shell_phase7.rs`, `titlebar.rs`, `shell/mod.rs`, and `lib.rs` against `tabGroups.ts`, `TabGroupMenu.tsx`, and `src-tauri/src/app/window.rs`. Verified secondary-window Close (`×`) / Minimize (`_`) safety via `cx.window_key()`, non-double-ticking `SharedWindowSpec`, corner radii `<= 9.0`, `#![forbid(unsafe_code)]`, and `< 2,000` line ceiling; caught 6 concrete edge-case defects:
  1. `reorder_workspace_tab` & `detach_file_to_top_bar` could split tab groups non-contiguously and emit duplicate Rune keys `ws-tab-group-{gid}`.
  2. `dock_top_tab_side_by_side`, `purge_project_sessions_and_tabs_locally`, and `complete_antigravity_login_redirect` removed tabs without calling `prune_empty_tab_groups()`.
  3. `close_all_workspace_tabs()` could leave a sole blank tab still assigned to its group.
  4. `new_tab_in_group()` called `new_workspace_session_tab()`, which could steal an existing empty session tab from another group.
  5. `Key::Enter` for `group_menu` lacked higher-priority modal/overlay exclusion guards and modal shortcuts did not clear open tab/group menus.
  6. `open_new_workspace_window(None)` did not navigate to `Page::Workspace` when invoked from Settings or another page.
  All 6 defects were fixed immediately (ported `applyGroupedReorder` + contiguous file-detach inheritance + run-indexed `ws-tab-group-{id}-{run_start}` chip keys, added `prune_empty_tab_groups()` to all 3 removal paths, cleared `group_id`/`group_menu` in `close_all_workspace_tabs()`, isolated `new_tab_in_group()` with group-project inheritance, added full modal exclusion guards & shortcut menu clearing in `lib.rs`, and added `navigate(Page::Workspace)` in `open_new_workspace_window(None)`) with 3 unit tests in `tab_group_tests`.
- **Pass 24 (`Pass 24 Wave 12 Re-Auditor`)**: Independently re-verified all 6 Pass 23 fixes line-by-line -> **6/6 PASS (Wave 12 & `GAP-P2-03` 100% VERIFIED)**.

---

## Audit Passes 25–27 — Unified Dynamic Per-Milestone + Per-Part Roadmap & Proxy Auto-Sync (`GAP-LIVE-16`) (2026-12-25)
- **Pass 25 (`Roadmap & Proxy Sync Auditor`, Pass 1)**: Independently audited all 10 modified/added files across `D:\Projects\Inmem` (`owner_web.rs`, `registry_setup.rs`, `cli/roadmap.rs`, `cli/roadmap_cmd.rs`, `proxy_prd.rs`, `roadmap_api.rs`, `proxy.rs`) and `D:\Projects\Watchman-RUST` (`memory_engine/roadmap.rs`, `automations_full.rs`, `state/project_board.rs`, `pages/workspace/project_board.rs`). Verified zero infinite ping loops, backward-compatible `#[serde(default)]` schemas, `< 2,000` line ceiling, and zero pill radii; caught 7 concrete edge cases:
  1. `automations_full.rs` `parse_proxy_config` / `RoadmapItem` dropped `milestone_id`, `body`, and `parts` on Watchman Proxy saves.
  2. `proxy.rs::answer_ask` filtered briefs with `eq_ignore_ascii_case` instead of `same_project` (dropping PRD + roadmap when `ask.project` was a Windows folder path vs named brief) and only synced `watched_names.first()` synchronously on the async thread.
  3. `Ask::PartDone` & `Ask::ProxyDone` bypassed `SETUP_DONE` and `.incord/watch.toml` checks; misspelled `part_id` was silently inserted instead of refused.
  4. `extract_roadmap_done_tag` matched negated/quoted mid-sentence `[ROADMAP_DONE: ...]` tags and dropped multiple tags.
  5. `state/project_board.rs` & `pages/workspace/project_board.rs` used loose basename `same_project_ref` instead of cryptographic `project_board_id` (allowing same-basename cross-project bleed) and lacked `still_same` guards in async roadmap mutation callbacks.
  6. `cli/roadmap.rs` `parse_parts` matched non-`Parts:` bold bullets, `append_milestone_to_file` fell back on non-`NotFound` errors and duplicated slug in `## Index`, `AddPart` allowed appending onto `done`/`committed` milestones, and duplicate slug suffixing could collide.
  7. `proxy_prd.rs::sync_from_roadmap_view` had a one-way `"done"` latch, `mark_done` could silently return empty on `SetupRecord`-only transitions, and `Ask::Committed` sent a redundant second verification ping.
- **Pass 26 (`Roadmap & Proxy Sync Auditor`, Pass 2 Re-Audit)**: Verified 5 of 7 findings 100% fixed; caught 2 remaining edge cases in `Inmem`:
  1. In-process `proxy.rs` (`[ROADMAP_DONE: mN]` and `Verdict.roadmap_done`) still bypassed `roadmap_api::run_checks` and mutated `proxy.json` before `SetupRecord` could refuse `SETUP_PENDING`.
  2. `append_part_to_file` appended below a trailing `### ` subheading after `Parts:`, making the added part invisible to `parse_parts`.
  Both fixed immediately via `proxy_prd::verify_and_mark_done` (async `run_checks` gate + `SetupRecord`-first mutation) and inserting before trailing `### ` headings in `append_part_to_file`.
- **Pass 27 (`Roadmap & Proxy Sync Auditor`, Pass 3 Final Re-Audit)**: Independently verified both Pass 26 fixes across all 5 markdown structures and both Proxy completion call sites -> **7/7 OVERALL PASS**.

---

## Audit Passes 28–29 — Session Composer, Liquid Water Shaders, Reminder Notification Wiring & Roadmap Strip (`GAP-LIVE-17`) (2026-12-25)
- **Pass 28 (`Deliverable B Auditor`, Pass 1)**: Independently audited `crates/watchman-kit/src/badge.rs` (`CACHE_WATER_WGSL`, `NEU_RING_WGSL`, `NEU_DOME_WGSL`, `NEU_CLOCK_WGSL`, `WATER_TUBE_WGSL`), `composer.rs`, `session_polish.rs`, `notices.rs`, `notifications_drawer.rs`, `workspace_tabs.rs`, and `workspace/mod.rs`. Verified uniform counts & `.with_clock()` wiring, zero disk I/O in `view()`, corner radii `<= 12.0`, empty-session gating of Reminder / Hot Cache / Context controls, integrated top-of-composer Roadmap water-tube strip vanishing on completion, and +20% Watchman helmet mascot (`184.0` -> `221.0`); caught 6 concrete defects:
  1. WGSL UB / `NaN` on Windows DX12/HLSL from negative-base `pow(d, 2.0)` across all 5 WGSL shaders in `badge.rs`.
  2. Inverted `smoothstep(0.025, -0.005, p.y)` & `smoothstep(0.02, -0.01, p.y)` (`low > high`) in `NEU_DOME_WGSL`.
  3. Duplicate `notification_history` entry insertion in `poll_due_reminders()` (`push_notice` already records the canonical entry).
  4. Fired reminders were only tracked in memory (`fired_reminder_ids`) and would re-fire on app restart without persisting `completed = true`.
  5. `ws.reminder_menu_open` was not cleared across `toggle_popover`, `open_settings`, and `navigate` (allowing popover leak across tabs/pages).
  6. Right-endcap gradient seam at 100% fill (`p.y > 0.0 && p.x > 0.0`) in `NEU_DOME_WGSL`.
  All 6 defects were fixed immediately (`d * d` / `exp(-(d * d))` everywhere, `1.0 - smoothstep(low, high, p.y)`, `select` endcap `theta`, removed duplicate history insert, persisted `completed = true` on live fires, and cleared `ws.reminder_menu_open` across all popover/page/tab transitions), verified with 2 new unit tests (`composer_hides_session_controls_when_empty_and_vanishes_finished_roadmap` & `reminder_due_label_formats_countdowns_and_poll_fires_once_into_notices_and_history`).
- **Pass 29 (`Deliverable B Auditor`, Pass 2 Final Re-Audit)**: Independently re-read `badge.rs`, `notices.rs`, and `state/mod.rs` and verified all 6 fixes -> **6/6 OVERALL PASS**.

---

## Audit Pass 30 — Project Board Cleanup, Single-Line Approval Cards, Popup Clipping & 1:1 Composer Runner (`GAP-LIVE-18`) (2026-12-25)
- **Pass 30 (Adversarial Review + Screenshot Verification)**: Audited `project_board.rs`, `state/project_board.rs`, `pages/automations/proxy.rs`, `state/automations.rs`, `state/composer_voice.rs`, `shell/notices.rs`, `badge.rs`, `composer.rs`, `session_polish.rs`, `state/arcade/runner.rs`, `shell/composer_runner.rs`, `pages/workspace/mod.rs`, `pages/chat/thread.rs`, and `lib.rs` against `ComposerRunner.tsx`, `composerRunner.ts`, `runnerGame.ts`, and live owner screenshots (`175530.png`, `175757.png`, `174824.png`, `183443.png`, `185112.png`). Caught and fixed 9 concrete issues:
  1. `load_proxy_draft` matched `b.project == project` strictly instead of `same_project_ref`, risking empty Proxy drafts when jumping from `roadmap-progress-strip` / `Proxy & Roadmap` with Windows paths; added `refresh_automations()` on jump and empty `cwd` guard.
  2. `proj-board-open-auditor` opened Automations root instead of `BuiltinSelection::Auditor(Some(proj))` (`AuditorViewTab::Settings`); fixed.
  3. `composer_voice.rs` routed Project Board voice dictation/send to hidden `session_input`; added `Page::Workspace if self.project_board.open` routing across all 5 read/clear/append/send paths.
  4. `proj-board-tag-chip` sat outside `proj-board-tag-pop` anchor (re-open race) and board popovers didn't mutually exclude `SessionPopover::Model`/`VoiceOptions`; unified anchor and mutual clearing in `state/mod.rs::toggle_popover`.
  5. `menu_header` (`.w_full()`) inside `row()` pushed `CONTEXT WINDOW` `0%` and `SESSION REMINDER` toggle off the right edge; replaced with inline `text(...).font(typo::section_title())`.
  6. `neu_dome_meter` placed text directly on `el().shader(...)` without flex `col()` layering, hiding `0 / 1M`; layered WGSL shader behind centered `col()` text.
  7. `HANDS-FREE VOICE (UMA)` `voice_toggle_row` lacked `.min_w(0.0).truncate()` & `.shrink_by(0.0)`, shoving `vf-haru` toggle outside the right border; fixed both helpers, widened popover to `328px`, and padded bottom guide.
  8. `ComposerRunner` overlay used `.pin(None, Some(0.0), Some(0.0), Some(0.0))` (pinning `top=0` instead of `left=0, top=None`) and `composer-runner-hud`/`play-hint` used `.pin(None, Some(10), None, Some(3))`; fixed all `.pin(left, top, right, bottom)` arguments.
  9. Rebuilt `runner.rs` + `composer_runner.rs` 1:1 with `ComposerRunner.tsx`/`runnerGame.ts` (full composer width, 8×8 pixel-art beetles/cacti/coins/stars/puffs, capture-first `Space`/`ArrowUp`/`Esc`/typing-exit in Workspace & Chat textareas, idle coin collection/pop + takeoff smoke + 560ms exit hop behind rim, scoped pet tap target). Verified with headless Rune layout & interaction tests (`watchman-ui` `59/59`, `watchman-kit` `6/6`, `watchman-desktop` `46/46`, `0` Clippy warnings).

---

## Audit Pass 31 — Inmem `BLOCKED:` Owner Popup Escalation, Opaque Unclipped MiniBar Popups, Global All-Page Notifications & No-Duplicate OS Toast (`GAP-LIVE-19`) (2026-12-25)
- **Pass 31 (`Pass 31 Popup & Escalation Auditor`)**: Independently reviewed `Inmem` (`src/cli/roadmap.rs`, `src/api/roadmap_api.rs`) and `Watchman-RUST` (`window_ops.rs`, `state/notices.rs`, `state/session_channels.rs`, `shell/mod.rs`, `shell/notices.rs`, `shell/minibar.rs`, `state/shell_phase7.rs`). Caught 6 concrete edge-case findings:
  1. `opaque_popup_surface` placed `.clip_rounded(radius)` outside `glass_floating(...)`, clipping its outer elevation shadow; fixed by placing the solid `t.window_bg.alpha(0.96/0.98)` fill inside `glass_floating(t, radius, backed)`.
  2. MiniBar `max_popup_h = (target_h - base_chrome_h).max(200.0)` could exceed actual available window height when `popups_h < 200.0`, disabling scroll and clipping the bottom; fixed by setting `max_popup_h = (target_h - base_chrome_h).max(0.0)` and flooring `popups_h.max(120.0)` inside `minibar_target_size()`.
  3. MiniBar `max_work_h` `.clamp(540.0, 860.0)` could clamp upward past `work_h - 32.0` on high-DPI compact monitors (`1080p@200%`); fixed via `.clamp(240.0, 860.0)`.
  4. `is_card_claimed_inline` returned `true` if `active_workspace_tab()` was `None` while `current_session()` matched; tightened to require `Some(tab)`, `!tab.is_file_only()`, and `tab.session_id == Some(sess.id)`.
  5. Non-Windows `is_current_process_foreground()` returned `true`, risking suppressed background OS notifications on macOS/Linux; changed to `false` on `#[cfg(not(windows))]`, and wired `card_error_note` to trigger `sync_minibar_window_geometry()`.
  6. `Inmem` `roadmap_api.rs` `orchestration_at_work` branch for leads ending with `BLOCKED:` / `OWNER DECISION NEEDED:` noted for escalation parity alongside `!switch.on_for(cwd)`.

---

## Cumulative Audit Status (Passes 1–31)
- **Waves 1–12**: **100% INDEPENDENTLY VERIFIED PASS** — **10/10 P0**, **13/13 P1**, **5/5 owner-resolved browser-only blockers (`BLK-01`..`BLK-05`)**, and **4/4 P2 (`GAP-P2-01`..`GAP-P2-04`)** are ALL `VERIFIED` (per owner's 2026-12-25 scope decision keeping clean 2-pane splits).
- **Zero Prohibited Practices Verified**: 0 WebView dependencies, 0 JS/TS/HTML files in `crates/`/`apps/` (`444` pure `.rs` files), 0 `unsafe` across all `#![forbid(unsafe_code)]` crates/apps (only 14 scoped Win32 OS FFI calls inside `watchman-engine`'s `#![deny(unsafe_code)]` `oauth.rs`, `reaper.rs`, and `window_ops.rs`), max file `1,985` lines (`< 2,000` ceiling), 0 Clippy warnings under `-D warnings`, 0 leaked secrets (`gitleaks`), 0 Trivy vulns (`trivy fs` exit `0` with Proxy-authorized single-CVE `.trivyignore` for owner-approved `GAP-P0-06`), **17/17** `.incord/watch.toml` checks PASS, and **0 modified files** in `D:\Projects\watchman`.
- **Transparent External / Host-Specific Notes (Not Claimed Done)**:
  - macOS-hosted native TCC FFI probing (cross-platform safe non-FFI implemented; requires macOS host build/test to verify).
  - Side-by-side cold-start / visual screenshot diff against a freshly built original `D:\Projects\watchman` release binary (original binary intentionally not built per owner decision `2026-12-25`).
