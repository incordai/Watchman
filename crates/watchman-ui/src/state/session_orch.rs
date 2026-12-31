//! Full Session Orchestrator runtime, Stage Jobs (Planning PRD / Research / Drafting),
//! Plan Approve & Build, Saved Drafts, Stop/Cancel, Native Upload Picker, and Git Branch Checkout.
//!
//! Keeps `session.rs` modular and well under the 2,000-line workspace guardrail.

#![forbid(unsafe_code)]

use std::collections::HashMap;

use rune::TextEdit;
use watchman_engine::{
    HarnessStreamEvent, HarnessTurnRequest, ORCH_TALK_MORE_PROMPT, OrchChoice,
    OrchHostCatalogEntry, OrchHostInfo, OrchStageJob, RepoEnsureOutcome, app_log_line,
    build_guided_repo_fix_prompt, build_plan_prompt, cancel_active_harness_turn,
    checkout_git_branch, drafting_stage_request, ensure_project_repository, extract_plan_title,
    orch_approve_proposal_host, orch_edit_proposal, orch_fail_proposal, orch_fetch_run_view,
    orch_folder_kind, orch_repo_blocker, orch_research_more_note, orch_respond_proposal,
    orch_roadmap_setup_done, orch_run_pause_cwd,
    pick_session_upload_dialog, post_proxy_prd_stage,
    proxy_research_with_proof, read_attachment_info, run_harness_turn, save_plan_decision_memory,
    send_engine_chat, should_use_incode_chat,
};
use watchman_engine::agents::orchestrator::{
    build_orch_roles_settings, orch_open_proposal_with_roles,
};
use watchman_kit::NoticeKind;

use super::session_orch_loops::{spawn_orch_host_loops, tasks_to_subagents};
use super::{
    MessageMode, SessionDraftItem, SessionOrchProposal, SessionOrchRun, SessionTurn, WatchmanState,
};

/// Parameters for dispatching an orchestration proposal turn (fresh or in-place retry).
/// Topic: orchestration turns
pub(crate) struct OrchProposalDispatch {
    pub(crate) sess_idx: usize,
    pub(crate) display_prompt: String,
    pub(crate) agent_prompt: String,
    pub(crate) attachments: Vec<super::ComposerAttachment>,
    pub(crate) agent: String,
    pub(crate) model: String,
    pub(crate) docs_only: bool,
    pub(crate) reuse_last_turn: bool,
}

/// Augments a Session turn's prompt for active standalone modes (Plan, Operator, Research, Whiteboard).
/// Returns `(augmented_prompt, optional_research_error)` and invokes `on_status` with live proxy
/// research progress matching `proxyResearch.ts::proxyResearchForTurn`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn augment_session_prompt<F: FnMut(String)>(
    base_prompt: &str,
    cwd: &str,
    raw_user_prompt: &str,
    planning: bool,
    operator_enabled: bool,
    research_on: bool,
    whiteboard_on: bool,
    live_narration: bool,
    mut on_status: F,
) -> (String, Option<String>) {
    let mut out = if planning {
        let plan_mem = watchman_engine::orch_plan_context(cwd, raw_user_prompt).unwrap_or_default();
        watchman_engine::plan_turn_prompt(base_prompt, &plan_mem)
    } else {
        base_prompt.to_string()
    };
    if operator_enabled {
        out.push_str(&watchman_engine::build_operator_app_block(None));
    }
    let mut research_err: Option<String> = None;
    if research_on {
        on_status("Research: the proxy is reading pages and comparing their quality…".into());
        match proxy_research_with_proof(cwd, raw_user_prompt) {
            Ok(res_r) => {
                if res_r.has_proven_findings() {
                    on_status(format!(
                        "Research done: {} finding{}, saved to project memory.",
                        res_r.findings_count,
                        if res_r.findings_count == 1 { "" } else { "s" }
                    ));
                    out.push_str(&watchman_engine::format_research_findings_tail(&res_r));
                } else {
                    on_status(
                        "Research: nothing could be proven with cited sources; sending without findings."
                            .into(),
                    );
                }
            }
            Err(err) => {
                app_log_line("session.research.err", &format!("cwd={cwd} err={err}"));
                on_status(format!("Research failed, sending without it: {err}"));
                research_err = Some(err);
            }
        }
    }
    if whiteboard_on {
        out.push_str(&format!(
            "\n\n{}\n\n{}",
            watchman_engine::whiteboard_mode_instructions(),
            watchman_engine::whiteboard_api_protocol_hint(true),
        ));
    } else if live_narration {
        out.push_str(super::session_fallback::live_narration_prompt_block());
    }
    (out, research_err)
}

/// Applies executed Whiteboard HTTP API visual cards / board tab to UI state.
pub(crate) fn apply_wb_run_result(
    s: &mut WatchmanState,
    wb_run: Option<watchman_engine::WhiteboardRunResult>,
) {
    if let Some(run) = wb_run {
        if !run.visual_cards.is_empty() {
            s.studio.wb_visual_cards = run.visual_cards;
        }
        if let Some(url) = run.board_url {
            s.open_or_reuse_board_tab(url);
        }
    }
}

impl WatchmanState {
    /// Builds the engine `OrchHostInfo` payload describing this desktop & active session.
    pub(crate) fn build_orch_host_info(
        &self,
        sess_id: &str,
        cwd: &str,
        max_workers: usize,
    ) -> OrchHostInfo {
        let branch = self
            .current_project()
            .map(|p| p.branch.clone())
            .filter(|b| !b.is_empty() && b != "—");
        let catalog: Vec<OrchHostCatalogEntry> = self
            .engine
            .agents
            .iter()
            .filter(|a| {
                // Report every installed, available harness in `host.catalog` so a single account
                // temporarily hitting 98% quota never causes `POST /orch/runs/{id}/resume` to
                // fail with `HTTP 400: Choose installed worker harnesses`.
                a.installed && self.provider_unavailable_reason(&a.name).is_none()
            })
            .map(|a| {
                let norm = Self::normalize_provider_id(&a.name);
                let models = self
                    .models_for_agent(&a.name)
                    .into_iter()
                    .take(12)
                    .map(|m| (m.value, m.label))
                    .collect();
                OrchHostCatalogEntry {
                    harness: norm,
                    models,
                }
            })
            .collect();
        let lead_busy = self
            .sessions
            .iter()
            .find(|s| s.id == sess_id)
            .is_some_and(|s| s.busy);
        let busy_sessions: Vec<serde_json::Value> = self
            .sessions
            .iter()
            .filter(|s| s.busy && s.id != sess_id)
            .map(|s| {
                serde_json::json!({
                    "session_id": s.id,
                    "title": s.title,
                    "checkout_cwd": s.project_path,
                })
            })
            .collect();
        let cli_cmd = watchman_engine::resolve_watchman_control_cli_path()
            .map(|p| watchman_engine::format_orch_control_cli(&p));
        let unlimited_budget = self.agent_sec.agent_prefs.coding_max_tokens.trim() == "0"
            || self
                .agent_sec
                .agent_prefs
                .coding_max_tokens
                .eq_ignore_ascii_case("max");
        OrchHostInfo {
            cwd: cwd.to_string(),
            host_id: self.orch_host_id.clone(),
            lead_session_id: sess_id.to_string(),
            lead_cwd: cwd.to_string(),
            lead_checkout_cwd: cwd.to_string(),
            branch,
            catalog,
            max_workers: max_workers.clamp(1, self.agent_sec.agent_engine.subagent_limit.clamp(1, 8) as usize),
            cli: cli_cmd,
            unlimited_budget,
            lead_busy,
            busy_sessions,
        }
    }

    /// Builds the rated choice catalog for `POST /v1/orch/proposals`.
    pub(crate) fn build_orch_choices(&self, primary_agent: &str, primary_model: &str) -> Vec<OrchChoice> {
        let mut out = Vec::new();
        for a in &self.engine.agents {
            let norm = Self::normalize_provider_id(&a.name);
            let active_acct = self.active_account_id_for(&norm);
            if !a.installed
                || self.provider_unavailable_reason(&a.name).is_some()
                || !self.is_account_in_credit(&norm, &active_acct, None)
            {
                continue;
            }
            for m in self.models_for_agent(&a.name) {
                if self.model_disabled_reason(&a.name, Some(&m.value)).is_none()
                    && self.is_account_in_credit(&norm, &active_acct, Some(&m.value))
                {
                    let label = if m.label.trim().is_empty() {
                        m.value.clone()
                    } else {
                        m.label
                    };
                    out.push(OrchChoice {
                        harness: norm.clone(),
                        model: m.value.clone(),
                        name: Some(label),
                        near_limit: self.account_headroom_percent(&norm, &active_acct, &m.value)
                            .is_some_and(|rem| rem <= 15),
                    });
                }
            }
        }
        if out.is_empty() {
            let clean_model = if primary_model.trim().is_empty() {
                "auto".to_string()
            } else {
                primary_model.trim().to_string()
            };
            out.push(OrchChoice {
                harness: Self::normalize_provider_id(primary_agent),
                model: clean_model.clone(),
                name: Some(clean_model),
                near_limit: false,
            });
        }
        out
    }

    /// Stops an in-flight Session turn (kills its live CLI process tree and pauses any active Orchestration run).
    pub fn stop_active_session_turn(&mut self) {
        if self.sessions.is_empty() {
            return;
        }
        let idx = self.active_session.min(self.sessions.len().saturating_sub(1));
        let mut pause_run: Option<(String, String)> = None;
        let mut sid_to_kill = String::new();
        let fallback_cwd = self.active_workspace_cwd();
        if let Some(sess) = self.sessions.get_mut(idx) {
            sid_to_kill = sess.id.clone();
            sess.turn_gen = sess.turn_gen.wrapping_add(1);
            sess.busy = false;
            sess.active_activity.clear();
            for t in &mut sess.turns {
                if t.pending {
                    t.pending = false;
                    t.work_open = false;
                    t.work_summary = "Stopped by owner".into();
                    t.duration = "stopped".into();
                }
            }
            if let Some(ref mut run) = sess.orch_run
                && run.status == "active"
            {
                run.status = "paused".into();
                run.stop_requested = true;
                let cwd = if sess.project_path.is_empty() {
                    fallback_cwd
                } else {
                    sess.project_path.clone()
                };
                pause_run = Some((run.run_id.clone(), cwd));
            }
        }
        if !sid_to_kill.is_empty() && self.app_handle.is_some() {
            let killed = cancel_active_harness_turn(&sid_to_kill);
            app_log_line("session.stop", &format!("sid={sid_to_kill} killed_cli={killed}"));
        }
        if let Some(pos) = self.sessions.iter().position(|s| s.id == sid_to_kill) {
            self.settle_session_owner_cards(pos, "");
        }
        if let Some((run_id, cwd)) = pause_run
            && self.app_handle.is_some()
        {
            // B11: Do NOT kill the intent loop before sending pause/stop so engine cleanup intents drain!
            let _ = rune::task::spawn("watchman-orch-stop-pause", move || {
                let _ = orch_run_pause_cwd(&run_id, &cwd, "Stopped by owner");
            });
        }
        self.push_notice(NoticeKind::Info, "Turn stopped", Some("Stopped active Session turn.".into()), Some("session"));
        // Deliver any owner follow-up queued while the stopped turn was running so it is never stranded.
        if !sid_to_kill.is_empty() {
            super::chat_prompt::drain_session_followup_queue(self, &sid_to_kill);
        }
    }

    /// Opens the OS file dialog (`file` | `image` | `video` | `audio` | `pdf`) and attaches
    /// the chosen file directly into the Session composer, reading real metadata/text via
    /// `read_attachment_info` for non-image documents & media!
    pub fn session_pick_and_attach_upload(&mut self, kind: &'static str) {
        self.close_popovers();
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-session-upload-picker", move || {
            if let Some(path) = pick_session_upload_dialog(kind) {
                let p = std::path::Path::new(&path);
                let fname = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("attachment")
                    .to_string();
                let is_image = kind == "image";
                let info_res = (!is_image).then(|| read_attachment_info(p));
                let (label, err_note) = match info_res {
                    Some(Ok(info)) => {
                        let kb = info.byte_len.div_ceil(1024).max(1);
                        let tag = match kind {
                            "pdf" => "PDF",
                            "audio" => "Audio",
                            "video" => "Video",
                            _ => "File",
                        };
                        let extra = if info.text_preview.is_some() {
                            format!("{tag}: {} ({kb} KB · text)", info.name)
                        } else {
                            format!("{tag}: {} ({} · {kb} KB)", info.name, info.mime)
                        };
                        (extra, None)
                    }
                    Some(Err(err)) => (fname, Some(err)),
                    None => (fname, None),
                };
                handle.update_if(move |s, _| {
                    if let Some(err) = err_note {
                        s.push_notice(
                            NoticeKind::Warning,
                            "Could not read attachment",
                            Some(err),
                            Some("session"),
                        );
                        return true;
                    }
                    if is_image {
                        s.attach_session_image(label, path);
                    } else if !s.session_attachments.iter().any(|a| a.path == path) {
                        let id = format!("att-{}", s.next_id);
                        s.next_id += 1;
                        s.session_attachments.push(super::ComposerAttachment {
                            id,
                            label,
                            path,
                        });
                    }
                    true
                });
            }
        });
    }

    /// Switches the active project's Git branch (`git checkout <branch>`) from ComposerTopBar.
    pub fn session_switch_git_branch(&mut self, branch: String) {
        self.close_popovers();
        let cwd = self.active_workspace_cwd();
        if cwd.is_empty() || branch.trim().is_empty() || branch == "—" {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            if let Some(proj) = self.engine.projects.get_mut(self.active_project) {
                proj.branch = branch;
            }
            return;
        };
        let b_clone = branch.clone();
        let _ = rune::task::spawn("watchman-git-checkout", move || {
            let res = checkout_git_branch(&cwd, &b_clone);
            handle.update_if(move |s, _| {
                match res {
                    Ok(switched) => {
                        if let Some(proj) = s.engine.projects.get_mut(s.active_project) {
                            proj.branch = switched.clone();
                        }
                        if let Some(sess) = s.sessions.get_mut(s.active_session) {
                            sess.branch = switched.clone();
                        }
                        s.push_notice(
                            NoticeKind::Success,
                            format!("Switched branch to {switched}"),
                            None,
                            Some("git"),
                        );
                        s.refresh_engines();
                        s.refresh_workspace_sidebar();
                    }
                    Err(err) => {
                        s.push_notice(
                            NoticeKind::Error,
                            "Git checkout failed",
                            Some(err),
                            Some("git"),
                        );
                    }
                }
                true
            });
        });
    }

    // ── Draft Mode (Save without starting agent) ─────────────────────────────

    pub fn save_session_draft(&mut self, prompt: String) {
        if self.sessions.is_empty() {
            self.new_session();
        }
        let idx = self.active_session.min(self.sessions.len().saturating_sub(1));
        let draft_id = format!("draft-{}", self.next_id);
        self.next_id += 1;
        if let Some(sess) = self.sessions.get_mut(idx) {
            sess.saved_drafts.push(SessionDraftItem {
                id: draft_id,
                text: prompt,
                created_at: "saved draft".into(),
            });
        }
        // Clear standalone Draft toggle after saving
        self.active_modes.retain(|m| *m != MessageMode::Draft);
        self.push_notice(
            NoticeKind::Info,
            "Draft saved",
            Some("Saved in this session without starting an agent.".into()),
            Some("session"),
        );
    }

    pub fn load_session_draft_to_composer(&mut self, sess_idx: usize, draft_id: &str) {
        let mut text_out = None;
        if let Some(sess) = self.sessions.get_mut(sess_idx)
            && let Some(pos) = sess.saved_drafts.iter().position(|d| d.id == draft_id)
        {
            text_out = Some(sess.saved_drafts.remove(pos).text);
        }
        if let Some(txt) = text_out {
            self.session_input = TextEdit::new(&txt);
        }
    }

    pub fn send_session_draft_now(&mut self, sess_idx: usize, draft_id: &str) {
        if sess_idx < self.sessions.len() {
            self.active_session = sess_idx;
        }
        self.load_session_draft_to_composer(sess_idx, draft_id);
        self.active_modes.retain(|m| *m != MessageMode::Draft);
        self.send_session_turn();
    }

    pub fn discard_session_draft(&mut self, sess_idx: usize, draft_id: &str) {
        if let Some(sess) = self.sessions.get_mut(sess_idx) {
            sess.saved_drafts.retain(|d| d.id != draft_id);
        }
    }

    // ── Plan Mode Approve & Build (`usePlanActions.ts` + `planMemory.ts`) ────

    pub fn approve_and_build_session_plan(&mut self, sess_idx: usize) {
        let Some((plan_md, cwd, sid)) = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let plan = sess.pending_plan.as_mut()?;
            plan.approved = true;
            Some((plan.markdown.clone(), sess.project_path.clone(), sess.id.clone()))
        }) else {
            return;
        };
        let eff_cwd = if cwd.is_empty() {
            self.active_workspace_cwd()
        } else {
            cwd
        };
        if self.app_handle.is_some() {
            let md_c = plan_md.clone();
            let cwd_c = eff_cwd.clone();
            let sid_c = sid.clone();
            let _ = rune::task::spawn("watchman-save-plan-decision", move || {
                save_plan_decision_memory(&md_c, &cwd_c, &sid_c);
            });
        }
        // Switch out of Plan/Orchestrator so the approved plan builds directly on the active agent
        self.active_modes
            .retain(|m| !matches!(m, MessageMode::Plan | MessageMode::Orchestrator));
        self.orchestration_stage = None;
        self.active_session = sess_idx;
        self.session_input = TextEdit::new(build_plan_prompt(&plan_md));
        self.send_session_turn();
    }

    pub fn dismiss_session_plan(&mut self, sess_idx: usize) {
        if let Some(sess) = self.sessions.get_mut(sess_idx) {
            sess.pending_plan = None;
        }
    }

    // ── Orchestrator Stage Jobs (Planning PRD / Research — `stageJobs.ts`) ───

    /// Allocates a strictly unique turn ID for `sess_idx` that can never collide with
    /// turns restored from disk or `inmem`, even if `next_id` started below an older turn's ID.
    pub(crate) fn alloc_session_turn_id(&mut self, sess_idx: usize) -> u64 {
        let max_existing = self
            .sessions
            .get(sess_idx)
            .and_then(|s| s.turns.iter().map(|t| t.id).max())
            .unwrap_or(0);
        let turn_id = self.next_id.max(max_existing.saturating_add(1));
        self.next_id = turn_id.saturating_add(10);
        turn_id
    }

    /// Deduplicates any colliding turn IDs in restored sessions and advances `self.next_id`
    /// strictly past the highest existing turn ID across all sessions.
    pub(crate) fn reconcile_restored_turn_ids(&mut self) {
        let mut global_max = self.next_id.saturating_sub(1);
        for sess in &self.sessions {
            for t in &sess.turns {
                if t.id > global_max {
                    global_max = t.id;
                }
            }
        }
        let mut next_free = global_max.saturating_add(1);
        for sess in &mut self.sessions {
            let mut seen = std::collections::HashSet::with_capacity(sess.turns.len());
            for t in &mut sess.turns {
                if t.id == 0 || !seen.insert(t.id) {
                    t.id = next_free;
                    next_free = next_free.saturating_add(1);
                    seen.insert(t.id);
                }
            }
        }
        self.next_id = self.next_id.max(next_free.saturating_add(1));
    }

    /// Dispatches a Planning, Research, or Drafting orchestration stage job for the active session
    /// and updates the session turn with real local timestamps and elapsed duration on completion.
    /// Topic: orchestrator
    pub(crate) fn dispatch_orch_stage_job(
        &mut self,
        sess_idx: usize,
        stage: OrchStageJob,
        prompt: String,
        attachments: Vec<super::ComposerAttachment>,
    ) {
        let turn_id = self.alloc_session_turn_id(sess_idx);
        let cwd = self
            .sessions
            .get(sess_idx)
            .map(|s| s.project_path.clone())
            .unwrap_or_default();
        if cwd.trim().is_empty() || !std::path::Path::new(cwd.trim()).is_dir() {
            app_log_line("orch.proposal.blocked_no_folder", &format!("cwd={cwd}"));
            self.push_notice(
                NoticeKind::Error,
                "Project folder required before orchestration",
                Some("Create or select a valid project folder first.".into()),
                Some("orchestrator"),
            );
            return;
        }
        let stage_label = stage.stage_label();
        let (session_id, turn_gen) = if let Some(sess) = self.sessions.get_mut(sess_idx) {
            if sess.project_path.is_empty() {
                sess.project_path = cwd.clone();
            }
            if matches!(sess.title.as_str(), "New session" | "New project") {
                sess.title = prompt.chars().take(44).collect();
            }
            sess.turn_gen = sess.turn_gen.wrapping_add(1);
            // Record real local date+time on orchestration stage jobs instead of `"now"`.
            sess.updated = watchman_engine::format_local_datetime_now();
            sess.turns.push(SessionTurn {
                id: turn_id,
                agent: "orchestrator".into(),
                model: stage_label.into(),
                user_prompt: prompt.clone(),
                attachments,
                work_summary: match stage {
                    OrchStageJob::Planning => {
                        "Planning: asking the proxy to research and plan the PRD with you…".into()
                    }
                    OrchStageJob::Research => {
                        "Research: proxy reading pages and comparing source quality…".into()
                    }
                    OrchStageJob::Drafting => "Drafting documents-only orchestration plan…".into(),
                },
                work_open: true,
                phases: Vec::new(),
                subagents: Vec::new(),
                assistant_markdown: String::new(),
                pending: true,
                // Record real local date+time for this orchestration stage turn.
                timestamp: watchman_engine::format_local_datetime_now(),
                duration: String::new(),
                metrics_tooltip: format!("Orchestrator · {stage_label}"),
                copied: false,
            });
            (sess.id.clone(), sess.turn_gen)
        } else {
            return;
        };

        // Return stage selection to Full after one message (exact `orchestrationStage.ts`)
        self.orchestration_stage = None;

        let Some(handle) = self.app_handle.clone() else {
            if let Some(sess) = self.sessions.get_mut(sess_idx)
                && let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id)
            {
                tr.pending = false;
                tr.work_open = false;
                tr.assistant_markdown = match stage {
                    OrchStageJob::Planning => {
                        "Sent PRD planning request to the project's proxy (Planning stage).".into()
                    }
                    OrchStageJob::Research => {
                        "Proxy research stage queued for this session.".into()
                    }
                    OrchStageJob::Drafting => "Drafting stage queued.".into(),
                };
            }
            return;
        };

        let started = std::time::Instant::now();
        let _ = rune::task::spawn("watchman-orch-stage-job", move || {
            let reply_res: Result<String, String> = match stage {
                OrchStageJob::Planning => post_proxy_prd_stage(&cwd, &prompt).map(|_| {
                    "The proxy has the PRD request. It reads real sources first, drafts the product \
                     document and roadmap, and asks you one question at a time.\n\n\
                     Follow and answer it in **Automations › Proxy**, and review the result under \
                     **Proxy › Documents**. Nothing was built and no agent was started."
                        .to_string()
                }),
                OrchStageJob::Research => proxy_research_with_proof(&cwd, &prompt).map(|proven| {
                    if !proven.has_proven_findings() {
                        "Nothing could be proven with cited sources, so nothing was filed in \
                         the project's memory."
                            .to_string()
                    } else if proven.filed > 0 {
                        format!(
                            "{}\n\n*Filed in project memory: {} finding{}, each with sources & quotes.*",
                            proven.markdown,
                            proven.filed,
                            if proven.filed == 1 { "" } else { "s" }
                        )
                    } else {
                        proven.markdown
                    }
                }),
                OrchStageJob::Drafting => Ok(String::new()),
            };
            let elapsed = started.elapsed().as_secs_f32();
            handle.update_if(move |s, _| {
                let mut err_notice: Option<String> = None;
                if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == session_id) {
                    if sess.turn_gen != turn_gen {
                        return false;
                    }
                    if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                        tr.pending = false;
                        tr.work_open = false;
                        tr.duration = format!("{elapsed:.1}s");
                        match reply_res {
                            Ok(md) => {
                                tr.assistant_markdown = md;
                                tr.work_summary = format!("{stage_label} finished in {elapsed:.1}s");
                            }
                            Err(err) => {
                                tr.work_summary = format!("{stage_label} failed");
                                tr.assistant_markdown =
                                    format!("**{stage_label} could not run:** {err}");
                                err_notice = Some(err);
                            }
                        }
                        super::session::persist_session_local(sess);
                    }
                }
                if let Some(err) = err_notice {
                    s.push_notice(
                        NoticeKind::Error,
                        format!("{stage_label} failed"),
                        Some(err),
                        Some("orchestrator"),
                    );
                }
                true
            });
        });
    }

    // ── Orchestrator Full & Drafting Proposal Flow (`engineProposal.ts`) ─────

    /// Exact `submitMode.ts` + `newProject.ts` routing rule:
    /// Default Orchestrator mode steps aside cleanly (zero warning toast!) for conversational
    /// greetings/questions/talk, active runs/pending proposals, or blank 0-project sessions.
    pub(crate) fn should_dispatch_orch_proposal(
        &self,
        sess_idx: usize,
        orch_active: bool,
        leading_cmd: Option<watchman_engine::LeadingSessionCommand>,
        orch_stage: Option<OrchStageJob>,
        display_prompt: &str,
    ) -> bool {
        if !orch_active {
            return false;
        }
        // HARD STOP BEFORE FOLDER: NEVER hijack a blank/projectless session into Orchestrator!
        if self.sessions.get(sess_idx).is_some_and(|s| {
            s.is_new_project
                || s.project_path.trim().is_empty()
                || !std::path::Path::new(s.project_path.trim()).is_dir()
        }) {
            app_log_line("orch.dispatch.skip", "reason=blank_or_missing_project_folder");
            return false;
        }
        // Never open a proposal while an orchestration run is already active/paused.
        let in_active_run = self.sessions.get(sess_idx).is_some_and(|sess| {
            sess.orch_run
                .as_ref()
                .is_some_and(|r| matches!(r.status.as_str(), "active" | "paused"))
        });
        if in_active_run {
            app_log_line("orch.dispatch.skip", "reason=in_active_run");
            return false;
        }
        let explicit_orch = leading_cmd == Some(watchman_engine::LeadingSessionCommand::Orchestrator)
            || orch_stage.is_some();
        if explicit_orch {
            app_log_line("orch.dispatch.ok", "reason=explicit_orch");
            return true;
        }
        let has_pending_prop = self.sessions.get(sess_idx).is_some_and(|sess| {
            sess.orch_proposal
                .as_ref()
                .is_some_and(|p| matches!(p.status.as_str(), "planning" | "ready"))
        });
        if has_pending_prop {
            app_log_line("orch.dispatch.skip", "reason=pending_proposal");
            return false;
        }
        let sess_cwd = self
            .sessions
            .get(sess_idx)
            .map(|s| s.project_path.as_str())
            .filter(|p| !p.trim().is_empty())
            .unwrap_or("");
        if sess_cwd.is_empty() {
            app_log_line("orch.dispatch.skip", "reason=empty_cwd");
            return false;
        }
        // Step aside when a Plan card or a live interactive question card awaits the owner's answer.
        let awaits_owner = self.sessions.get(sess_idx).is_some_and(|sess| {
            sess.pending_plan.as_ref().is_some_and(|p| !p.approved)
                || self.terminal_question_card_for_session(sess).is_some()
        });
        if awaits_owner {
            app_log_line("orch.dispatch.skip", &format!("reason=awaits_owner cwd={sess_cwd}"));
            return false;
        }
        let is_talk = watchman_engine::is_lead_talk_or_research(display_prompt);
        if is_talk {
            app_log_line("orch.dispatch.skip", &format!("reason=lead_talk_or_research cwd={sess_cwd}"));
        }
        !is_talk
    }

    /// Dispatches an orchestration proposal turn, optionally reusing the last matching user turn
    /// in place when retrying (`reuse_last_turn = true`) so clicking "Try again" never spams the
    /// session window with duplicate user message bubbles.
    /// Topic: orchestration turns
    pub(crate) fn dispatch_orch_proposal_turn(&mut self, args: OrchProposalDispatch) {
        let OrchProposalDispatch {
            sess_idx,
            display_prompt,
            agent_prompt,
            attachments,
            agent,
            model,
            docs_only,
            reuse_last_turn,
        } = args;
        let reused_turn_id = if reuse_last_turn {
            self.sessions.get(sess_idx).and_then(|sess| {
                sess.turns
                    .last()
                    .filter(|t| t.user_prompt.trim() == display_prompt.trim())
                    .map(|t| t.id)
            })
        } else {
            None
        };
        let turn_id = reused_turn_id.unwrap_or_else(|| self.alloc_session_turn_id(sess_idx));
        let norm_agent = Self::normalize_provider_id(&agent);
        let account_id = self.active_account_id_for(&norm_agent);
        // Resolve effort against the actual dispatched `model` (never `self.selected_model`),
        // so user-chosen models without effort variants do not inherit another model's effort.
        let effort = self
            .effective_effort_for(&agent, Some(&model))
            .map(|e| e.as_key().to_string());
        let proxy_lv = self.proxy_level.as_u8();
        let cwd = self
            .sessions
            .get(sess_idx)
            .map(|s| s.project_path.clone())
            .unwrap_or_default();
        if cwd.trim().is_empty() || !std::path::Path::new(cwd.trim()).is_dir() {
            app_log_line("orch.proposal.blocked_no_folder", &format!("cwd={cwd}"));
            self.push_notice(
                NoticeKind::Error,
                "Project folder required before orchestration",
                Some("Create or select a valid project folder first.".into()),
                Some("orchestrator"),
            );
            return;
        }
        let max_workers = self.agents_full.sub_limit.value.clamp(1, 3) as usize;
        let orch_roles_json = build_orch_roles_settings(&self.agents_full.prefs.orch_roles, &norm_agent);
        let choices = self.build_orch_choices(&agent, &model);
        let author_name = self
            .models_for_agent(&agent)
            .into_iter()
            .find(|m| m.value == model)
            .map(|m| m.label)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                if model.trim().is_empty() {
                    "auto".to_string()
                } else {
                    model.clone()
                }
            });
        let author = OrchChoice {
            harness: norm_agent.clone(),
            model: if model.trim().is_empty() {
                "auto".to_string()
            } else {
                model.clone()
            },
            name: Some(author_name),
            near_limit: false,
        };
        let use_incode_chat = should_use_incode_chat(&agent, &model);
        let request_text = if docs_only {
            drafting_stage_request(&agent_prompt)
        } else {
            agent_prompt.clone()
        };

        // Record whether this proposal came from "Research more" or follows a finished milestone run.
        let is_research_more = self.sessions.get(sess_idx).and_then(|s| s.orch_proposal.as_ref()).is_some_and(|p| p.status == "replaced");
        let had_finished_prior_run = self.sessions.get(sess_idx).and_then(|s| s.orch_run.as_ref()).is_some_and(|r| r.status == "finished");
        let (session_id, turn_gen, initial_psid) = if let Some(sess) = self.sessions.get_mut(sess_idx) {
            if sess.project_path.is_empty() {
                sess.project_path = cwd.clone();
            }
            if matches!(sess.title.as_str(), "New session" | "New project") {
                sess.title = display_prompt.chars().take(44).collect();
            }
            if !sess.agent.is_empty() && Self::normalize_provider_id(&sess.agent) != norm_agent {
                sess.provider_session_id = None;
            }
            sess.turn_gen = sess.turn_gen.wrapping_add(1);
            sess.agent = agent.clone();
            sess.model = model.clone();
            sess.busy = true;
            sess.status_done = false;
            // Record real local date+time on orchestration stage jobs instead of `"now"`.
            sess.updated = watchman_engine::format_local_datetime_now();
            sess.active_activity = if docs_only {
                "Drafting document plan…".into()
            } else {
                "Incord is creating your Go card…".into()
            };
            // `AgentTranscript.tsx` line 1094: a `planning` draft stays hidden until settled!
            sess.orch_proposal = Some(SessionOrchProposal {
                proposal_id: String::new(),
                status: "planning".into(),
                title: if docs_only {
                    "Drafting documents".into()
                } else {
                    "Orchestration plan".into()
                },
                summary: String::new(),
                explanation: None,
                tasks: Vec::new(),
                max_workers,
                worker_limit: max_workers.clamp(1, 3),
                error: None,
                docs_only,
                rating_changes: Vec::new(),
                approving: false,
                request: display_prompt.clone(),
                author_harness: norm_agent.clone(),
                author_name: author.name.clone().unwrap_or_else(|| model.clone()),
                expanded_task_ids: Vec::new(),
                show_all_tasks: false,
            });
            // On "Try again", reset the existing matching user turn in place instead of appending
            // a duplicate user message bubble to the conversation window.
            let next_work_summary = if docs_only {
                "Drafting document plan…".to_string()
            } else {
                "Planning assignments…".to_string()
            };
            if reused_turn_id.is_some()
                && let Some(last_turn) = sess.turns.last_mut()
                && last_turn.id == turn_id
            {
                last_turn.agent = agent.clone();
                last_turn.model = model.clone();
                last_turn.work_summary = next_work_summary;
                last_turn.work_open = true;
                last_turn.phases.clear();
                last_turn.subagents.clear();
                last_turn.assistant_markdown.clear();
                last_turn.pending = true;
                // Record real local date+time on proposal retry turn instead of `"now"`.
                last_turn.timestamp = watchman_engine::format_local_datetime_now();
                last_turn.duration = String::new();
                last_turn.metrics_tooltip = format!("Orchestrator · {agent}");
                last_turn.copied = false;
            } else {
                sess.turns.push(SessionTurn {
                    id: turn_id,
                    agent: agent.clone(),
                    model: model.clone(),
                    user_prompt: display_prompt.clone(),
                    attachments,
                    work_summary: next_work_summary,
                    work_open: true,
                    phases: Vec::new(),
                    subagents: Vec::new(),
                    assistant_markdown: String::new(),
                    pending: true,
                    // Record real local date+time on new proposal turn instead of `"now"`.
                    timestamp: watchman_engine::format_local_datetime_now(),
                    duration: String::new(),
                    metrics_tooltip: format!("Orchestrator · {agent}"),
                    copied: false,
                });
            }
            (sess.id.clone(), sess.turn_gen, sess.provider_session_id.clone())
        } else {
            return;
        };

        // Reset one-shot Drafting stage back to Full
        if docs_only {
            self.orchestration_stage = None;
        }

        let Some(handle) = self.app_handle.clone() else {
            if let Some(sess) = self.sessions.get_mut(sess_idx) {
                sess.busy = false;
                if let Some(ref mut prop) = sess.orch_proposal {
                    prop.proposal_id = format!("prop-{turn_id}");
                    prop.status = "ready".into();
                    prop.title = extract_plan_title(&display_prompt);
                    prop.summary = "Ready for owner Go (headless preview).".into();
                }
                if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                    tr.pending = false;
                    tr.work_open = false;
                }
            }
            return;
        };

        let author_harness_for_card = norm_agent.clone();
        let author_name_for_card = author.name.clone().unwrap_or_else(|| model.clone());
        let orig_request_for_card = display_prompt.clone();
        let roadmap_on = self.agents_full.roadmap_on;
        app_log_line(
            "orch.proposal.start",
            &format!("sid={session_id} turn={turn_id} agent={norm_agent} model={model} docs_only={docs_only} cwd={cwd}"),
        );
        let started = std::time::Instant::now();
        let _ = rune::task::spawn("watchman-orch-propose", move || {
            // Exact `submitSessionMemoryAndPlan.ts::openEnginePlanForTurn` pre-plan checks:
            // 1. New folder without completed roadmap setup -> drop proposal draft & run normal interactive setup turn.
            // 2. Ensure git repository has its initial/baseline commit BEFORE proposing workers -> if blocked,
            //    drop proposal draft & run a writable `guided_repo_fix` Lead turn instead of failing!
            let direct_override_prompt: Option<(String, &'static str)> = if !docs_only
                && orch_folder_kind(&cwd) == "new"
                && !orch_roadmap_setup_done(&cwd)
            {
                app_log_line("orch.preplan.interactive_setup", &format!("sid={session_id} cwd={cwd}"));
                Some((agent_prompt.clone(), "Setting up new project with lead…"))
            } else {
                let repo_outcome = ensure_project_repository(&cwd, true);
                match &repo_outcome {
                    RepoEnsureOutcome::Committed { .. } => {
                        app_log_line("orch.preplan.baseline_committed", &format!("sid={session_id} cwd={cwd}"));
                        handle.update_if(|s, _| {
                            s.refresh_workspace_sidebar();
                            true
                        });
                        None
                    }
                    _ => orch_repo_blocker(&repo_outcome).map(|blocker| {
                        app_log_line("orch.preplan.guided_repo_fix", &format!("sid={session_id} cwd={cwd} blocker={blocker}"));
                        (
                            build_guided_repo_fix_prompt(&agent_prompt, &blocker),
                            "Baseline commit needs cleanup — guiding lead to fix and commit first…",
                        )
                    }),
                }
            };

            let run_direct_turn = |direct_prompt: String, status_label: &'static str, warn_notice: Option<String>| {
                let h_notice = handle.clone();
                let sid_fb = session_id.clone();
                h_notice.update_if(move |s, _| {
                    if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_fb) {
                        sess.orch_proposal = None;
                        sess.active_activity = status_label.into();
                        if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                            tr.work_summary = status_label.into();
                        }
                    }
                    if let Some(err_for_ui) = warn_notice {
                        s.push_notice(
                            NoticeKind::Warning,
                            "Orchestrator fell back to direct agent turn",
                            Some(err_for_ui),
                            Some("orchestrator"),
                        );
                    }
                    true
                });
                let cb_h = handle.clone();
                let cb_sid = session_id.clone();
                let prompt_for_hooks = direct_prompt.clone();
                let is_interactive_setup = watchman_engine::orch_folder_kind(&cwd) == "new"
                    && !watchman_engine::orch_roadmap_setup_done(&cwd);
                if watchman_engine::resolve_project_cwd(&cwd).is_err() {
                    let _ = watchman_engine::register_project_folder(&cwd, None);
                }
                let _ = watchman_engine::register_session_app_grant(&session_id, &cwd);
                let mut setup_blocks: Vec<String> = Vec::new();
                // 1:1 with Old Watchman (`submitSessionMemoryAndPlan.ts:109-121` +
                // `submitSessionPromptTails.ts:44-125`): NEVER inject a custom `<new_project_docs_gate>`
                // block that conflicts with `Inmem`'s own `new_project.rs` hook! `Inmem`'s prompt hook
                // is the single source of truth (Step 1 product questions first; Step 4 Design ONLY
                // when the project has a screen). Watchman attaches only `<incord_memory>` (for
                // existing projects) and `<watchman_tools>`.
                if !is_interactive_setup {
                    let mem_pkt = watchman_engine::fetch_session_memory_with_context(
                        &cwd,
                        &direct_prompt,
                        Some(&session_id),
                        initial_psid.as_deref(),
                        &[],
                        &norm_agent,
                    );
                    if !mem_pkt.text.trim().is_empty() {
                        setup_blocks.push(mem_pkt.text.trim().to_string());
                    }
                }
                if let Some(cli_exe) = watchman_engine::resolve_watchman_control_cli_path() {
                    setup_blocks.push(watchman_engine::watchman_tools_instructions(&cli_exe, &norm_agent));
                }
                let direct_mem_block = (!setup_blocks.is_empty()).then(|| setup_blocks.join("\n\n"));
                let direct_res = if use_incode_chat {
                    let full_direct = match direct_mem_block {
                        Some(ref m) => format!("{m}\n\n{direct_prompt}"),
                        None => direct_prompt,
                    };
                    send_engine_chat(&agent, &model, &[("user".into(), full_direct)])
                        .map(|r| (r.text, None))
                } else {
                    let req = HarnessTurnRequest {
                        session_id: session_id.clone(),
                        agent: agent.clone(),
                        model: model.clone(),
                        effort: effort.clone(),
                        account_id: account_id.clone(),
                        cwd: cwd.clone(),
                        prompt: direct_prompt,
                        memory_block: direct_mem_block,
                        proxy_level: proxy_lv,
                        planning: false,
                        provider_session_id: initial_psid.clone(),
                        skip_memory_record: false,
                    };
                    run_harness_turn(&req, move |ev| {
                        let sid_ev = cb_sid.clone();
                        cb_h.update_if(move |s, _| {
                            super::session::apply_harness_event(s, &sid_ev, turn_gen, turn_id, ev);
                            true
                        });
                    })
                    .map(|r| (r.text, r.conversation_id))
                };
                let elapsed = started.elapsed().as_secs_f32();
                match &direct_res {
                    Ok((txt, _)) => app_log_line(
                        "orch.direct.done",
                        &format!("sid={session_id} turn={turn_id} secs={elapsed:.2} chars={} cwd={cwd}", txt.len()),
                    ),
                    Err(e) => app_log_line(
                        "orch.direct.err",
                        &format!("sid={session_id} turn={turn_id} secs={elapsed:.2} cwd={cwd} err={e}"),
                    ),
                }
                let sid_end = session_id.clone();
                let cwd_end = cwd.clone();
                handle.update_if(move |s, _| {
                    let mut err_notice: Option<String> = None;
                    let mut reply_to_settle: Option<String> = None;
                    let mut settled_files: Vec<String> = Vec::new();
                    let mut should_refresh_ws = false;
                    if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_end) {
                        if sess.turn_gen != turn_gen {
                            return false;
                        }
                        sess.busy = false;
                        sess.active_activity.clear();
                        if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                            tr.pending = false;
                            tr.work_open = false;
                            tr.duration = format!("{elapsed:.1}s");
                            match direct_res {
                                Ok((txt, cid)) => {
                                    sess.cache_warm = true;
                                    sess.cache_last_used_ms = watchman_engine::current_unix_ms();
                                    sess.cache_spell_acted = false;
                                    if let Some(c) = cid {
                                        sess.provider_session_id = Some(c);
                                    }
                                    if tr.assistant_markdown.is_empty() && !txt.is_empty() {
                                        tr.assistant_markdown = txt;
                                    }
                                    tr.work_summary = format!("Worked for {elapsed:.1}s");
                                    should_refresh_ws = !sess.edited_files.is_empty();
                                    reply_to_settle = Some(tr.assistant_markdown.clone());
                                    settled_files = sess.edited_files.clone();
                                }
                                Err(e) => {
                                    tr.work_summary = "Turn failed".into();
                                    if tr.assistant_markdown.trim().is_empty() {
                                        tr.assistant_markdown = format!("**Turn failed:** {e}");
                                    }
                                    err_notice = Some(e);
                                }
                            }
                        }
                        super::session::persist_session_local(sess);
                    }
                    if should_refresh_ws {
                        s.refresh_workspace_sidebar();
                    }
                    if let Some(txt) = reply_to_settle {
                        s.run_post_turn_desktop_hooks(
                            sid_end.clone(),
                            turn_id,
                            cwd_end.clone(),
                            prompt_for_hooks.clone(),
                            txt.clone(),
                        );
                        super::chat_prompt::spawn_session_compact_state_sync(
                            sid_end.clone(),
                            cwd_end.clone(),
                            txt.clone(),
                            settled_files,
                        );
                        if let Some(h) = s.app_handle.clone() {
                            let ag = s.sessions.iter().find(|x| x.id == sid_end).map(|x| x.agent.clone()).unwrap_or_default();
                            if is_interactive_setup {
                                super::orch_recovery::maybe_continue_stalled_setup_turn(
                                    h.clone(),
                                    cwd_end.clone(),
                                    sid_end.clone(),
                                    txt.clone(),
                                );
                            }
                            super::session_fallback::spawn_roadmap_turn_end_check(
                                h,
                                cwd_end.clone(),
                                sid_end.clone(),
                                ag,
                                txt.clone(),
                                is_interactive_setup,
                                roadmap_on,
                            );
                        }
                        let spoken = watchman_engine::without_reply_topic(&txt, false);
                        if let Some(rem) =
                            super::session_fallback::flush_live_tts_remainder(&sid_end, turn_id, &spoken)
                        {
                            s.speak_reply_if_enabled_for(
                                super::VoiceScope::Session(sid_end.clone()),
                                &rem,
                            );
                        }
                    }
                    if let Some(e) = err_notice {
                        s.push_notice(
                            NoticeKind::Error,
                            "Session turn failed",
                            Some(e),
                            Some("orchestrator"),
                        );
                    }
                    // Always drain any follow-up queued during the direct turn (e.g.
                    // `watchman-cli app orchestration.propose` fired after writing docs!).
                    super::chat_prompt::drain_session_followup_queue(s, &sid_end);
                    true
                });
            };

            if let Some((direct_prompt, status_label)) = direct_override_prompt {
                run_direct_turn(direct_prompt, status_label, None);
                return;
            }

            let opened = orch_open_proposal_with_roles(
                &cwd,
                &session_id,
                &request_text,
                &author,
                max_workers,
                &choices,
                Some(&cwd),
                docs_only,
                orch_roles_json,
            );
            let opened = match opened {
                Ok(o) => o,
                Err(err) => {
                    // ZERO SILENT FALLBACK TO SOLO CODING (`engineProposal.ts:20-26` 1:1):
                    // Never bypass the Go card into writable direct lead coding when proposal open fails!
                    app_log_line("orch.proposal.open_err", &format!("sid={session_id} err={err}"));
                    let elapsed_err = started.elapsed().as_secs_f32();
                    let sid_err = session_id.clone();
                    handle.update_if(move |s, _| {
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_err)
                            && sess.turn_gen == turn_gen
                        {
                            sess.busy = false;
                            sess.active_activity.clear();
                            if let Some(ref mut prop) = sess.orch_proposal {
                                prop.status = "invalid".into();
                                prop.error = Some(err.clone());
                            }
                            if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                tr.pending = false;
                                tr.work_open = false;
                                tr.duration = format!("{elapsed_err:.1}s");
                                tr.work_summary = "Proposal blocked".into();
                            }
                            super::session::persist_session_local(sess);
                        }
                        s.push_notice(
                            NoticeKind::Error,
                            "Orchestrator proposal failed (will not code solo)",
                            Some(err),
                            Some("orchestrator"),
                        );
                        true
                    });
                    return;
                }
            };

            let prop_id = opened.proposal_id.clone();
            let rating_changes = opened.rating_changes.clone();
            // Exact `submitSessionTurnExecution.ts::routePlanOrProposalEvent`:
            // while planning a proposal card, capture lead `TextDelta` silently (do NOT dump raw
            // JSON into `turn.assistant_markdown`), forwarding only live tool/subagent/metric events.
            let run_lead = |prompt_in: String, psid: Option<String>| -> Result<(String, Option<String>), String> {
                if use_incode_chat {
                    send_engine_chat(&agent, &model, &[("user".into(), prompt_in)])
                        .map(|r| (r.text, psid))
                } else {
                    let cb_h = handle.clone();
                    let cb_sid = session_id.clone();
                    let req = HarnessTurnRequest {
                        session_id: session_id.clone(),
                        agent: agent.clone(),
                        model: model.clone(),
                        effort: effort.clone(),
                        account_id: account_id.clone(),
                        cwd: cwd.clone(),
                        prompt: prompt_in,
                        memory_block: None,
                        proxy_level: 0,
                        planning: true,
                        provider_session_id: psid,
                        skip_memory_record: false,
                    };
                    run_harness_turn(&req, move |ev| {
                        if matches!(ev, HarnessStreamEvent::TextDelta(_)) {
                            return;
                        }
                        let sid_ev = cb_sid.clone();
                        cb_h.update_if(move |s, _| {
                            super::session::apply_harness_event(s, &sid_ev, turn_gen, turn_id, ev);
                            true
                        });
                    })
                    .map(|r| (r.text, r.conversation_id))
                }
            };

            let lead_first = run_lead(opened.prompt, initial_psid.clone());
            let mut final_psid = initial_psid.clone();
            let mut last_lead_prose = String::new();
            let final_card = match lead_first {
                Ok((mut resp_text, mut psid)) => {
                    last_lead_prose = resp_text.clone();
                    if psid.is_some() {
                        final_psid = psid.clone();
                    }
                    app_log_line(
                        "orch.proposal.lead_done",
                        &format!("proposal_id={prop_id} chars={}", resp_text.len()),
                    );
                    let mut answer = orch_respond_proposal(
                        &prop_id,
                        &cwd,
                        true,
                        Some(&resp_text),
                        None,
                        docs_only,
                    );
                    let mut repairs = 0usize;
                    while let Ok(ref rep) = answer
                        && let Some(ref repair_prompt) = rep.repair_prompt
                        && repairs < 3
                    {
                        repairs += 1;
                        let h_rep = handle.clone();
                        let sid_rep = session_id.clone();
                        h_rep.update_if(move |s, _| {
                            if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_rep) {
                                sess.active_activity = format!("Refining plan ({repairs}/3)…");
                            }
                            true
                        });
                        match run_lead(repair_prompt.clone(), psid.clone()) {
                            Ok((next_txt, next_psid)) => {
                                resp_text = next_txt;
                                psid = next_psid;
                                if psid.is_some() {
                                    final_psid = psid.clone();
                                }
                                answer = orch_respond_proposal(
                                    &prop_id,
                                    &cwd,
                                    repairs < 3,
                                    Some(&resp_text),
                                    None,
                                    docs_only,
                                );
                            }
                            Err(e) => {
                                let _ = orch_respond_proposal(
                                    &prop_id,
                                    &cwd,
                                    false,
                                    None,
                                    Some(&e),
                                    docs_only,
                                );
                                answer = Err(e);
                                break;
                            }
                        }
                    }
                    answer.map(|r| r.proposal)
                }
                Err(e) => {
                    let _ = orch_respond_proposal(&prop_id, &cwd, false, None, Some(&e), docs_only);
                    Err(e)
                }
            };

            let elapsed = started.elapsed().as_secs_f32();
            let sid_done = session_id.clone();
            handle.update_if(move |s, _| {
                // Track error notice and whether Proxy 3 / milestone continuation should auto-start.
                let proxy_now = s.proxy_level.as_u8();
                let mut err_notice: Option<String> = None;
                let mut auto_start_title: Option<String> = None;
                if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_done) {
                    if sess.turn_gen != turn_gen {
                        return false;
                    }
                    sess.busy = false;
                    sess.active_activity.clear();
                    if let Some(c) = final_psid {
                        sess.provider_session_id = Some(c);
                    }
                    match final_card {
                        Ok(card) => {
                            let asked_instead = card.status != "ready"
                                && !last_lead_prose.trim().is_empty()
                                && !last_lead_prose.trim_start().starts_with('{')
                                && !last_lead_prose.trim_start().starts_with("```json");
                            if asked_instead {
                                // Exact `submitSessionSettlement.ts:104-118`: lead asked a clarifying
                                // question instead of emitting JSON — drop invalid card & surface question!
                                sess.orch_proposal = None;
                                if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                    tr.pending = false;
                                    tr.work_open = false;
                                    tr.duration = format!("{elapsed:.1}s");
                                    tr.work_summary = format!("Worked for {elapsed:.1}s");
                                    tr.assistant_markdown = last_lead_prose;
                                }
                            } else {
                                // Auto-approve ready proposals on Proxy 3 or follow-up milestones in the same run.
                                let prior_done = had_finished_prior_run || sess.orch_run.as_ref().is_some_and(|r| r.status == "finished");
                                if super::orch_recovery::should_auto_approve_orch_proposal(&card.status, !card.tasks.is_empty(), card.error.is_some(), proxy_now, prior_done, is_research_more) {
                                    auto_start_title = Some(card.title.clone());
                                }
                                sess.orch_proposal = Some(SessionOrchProposal {
                                    proposal_id: card.proposal_id,
                                    status: card.status.clone(),
                                    title: card.title,
                                    summary: card.summary,
                                    explanation: card.explanation,
                                    tasks: card.tasks,
                                    max_workers,
                                    worker_limit: max_workers.clamp(1, 3),
                                    error: card.error,
                                    docs_only: card.docs_only,
                                    rating_changes: if card.rating_changes.is_empty() {
                                        rating_changes
                                    } else {
                                        card.rating_changes
                                    },
                                    approving: false,
                                    request: orig_request_for_card,
                                    author_harness: author_harness_for_card,
                                    author_name: author_name_for_card,
                                    expanded_task_ids: Vec::new(),
                                    show_all_tasks: false,
                                });
                                if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                    tr.pending = false;
                                    tr.work_open = false;
                                    tr.duration = format!("{elapsed:.1}s");
                                    tr.work_summary = format!("Worked for {elapsed:.1}s");
                                    tr.assistant_markdown.clear();
                                }
                            }
                        }
                        Err(err) => {
                            if let Some(ref mut prop) = sess.orch_proposal {
                                prop.status = "invalid".into();
                                prop.error = Some(err.clone());
                            }
                            if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                tr.pending = false;
                                tr.work_open = false;
                                tr.duration = format!("{elapsed:.1}s");
                                tr.work_summary = format!("Worked for {elapsed:.1}s");
                                tr.assistant_markdown.clear();
                            }
                            err_notice = Some(err);
                        }
                    }
                    super::session::persist_session_local(sess);
                }
                // Immediately start auto-approved milestones without requiring a manual Go click.
                if let Some(title) = auto_start_title
                    && let Some(idx) = s.sessions.iter().position(|x| x.id == sid_done)
                {
                    let msg = if had_finished_prior_run { "Continuing next milestone automatically" } else { "Proxy 3 auto-starting orchestration" };
                    app_log_line("orch.proposal.auto_approve", &format!("sid={sid_done} proxy={proxy_now} prior_finished={had_finished_prior_run}"));
                    s.push_notice(NoticeKind::Info, msg, Some(title), Some("orchestrator"));
                    s.orch_proposal_approve_and_start(idx);
                }
                if let Some(err) = err_notice {
                    s.push_notice(
                        NoticeKind::Error,
                        "Orchestrator proposal failed",
                        Some(err),
                        Some("orchestrator"),
                    );
                }
                true
            });
        });
    }

    // ── Proposal Card Actions (Edit Workers / Expand / Retry / Talk More / Research More / Go) ──

    pub fn orch_proposal_set_workers(&mut self, sess_idx: usize, workers: usize) {
        let Some((prop_id, cwd, tasks, next_max, docs_only)) =
            self.sessions.get_mut(sess_idx).and_then(|sess| {
                let p = sess.orch_proposal.as_mut()?;
                let next = workers.clamp(1, p.worker_limit.clamp(1, 3));
                p.max_workers = next;
                Some((
                    p.proposal_id.clone(),
                    sess.project_path.clone(),
                    p.tasks.clone(),
                    next,
                    p.docs_only,
                ))
            })
        else {
            return;
        };
        if !prop_id.is_empty() && self.app_handle.is_some() {
            let _ = rune::task::spawn("watchman-orch-edit-proposal", move || {
                let _ = orch_edit_proposal(&prop_id, &cwd, &tasks, next_max, docs_only);
            });
        }
    }

    pub fn orch_proposal_adjust_workers(&mut self, sess_idx: usize, delta: i32) {
        let current = self
            .sessions
            .get(sess_idx)
            .and_then(|s| s.orch_proposal.as_ref().map(|p| p.max_workers))
            .unwrap_or(1);
        let next = (current as i32 + delta).max(1) as usize;
        self.orch_proposal_set_workers(sess_idx, next);
    }

    pub fn orch_proposal_toggle_task(&mut self, sess_idx: usize, task_id: String) {
        if let Some(sess) = self.sessions.get_mut(sess_idx)
            && let Some(ref mut p) = sess.orch_proposal
        {
            if let Some(pos) = p.expanded_task_ids.iter().position(|x| x == &task_id) {
                p.expanded_task_ids.remove(pos);
            } else {
                p.expanded_task_ids.push(task_id);
            }
        }
    }

    pub fn orch_proposal_toggle_show_all(&mut self, sess_idx: usize) {
        if let Some(sess) = self.sessions.get_mut(sess_idx)
            && let Some(ref mut p) = sess.orch_proposal
        {
            p.show_all_tasks = !p.show_all_tasks;
        }
    }

    /// Exact `orchestrationProposalActions.ts::retry` ("Try again" on an invalid proposal card).
    pub fn orch_proposal_retry(&mut self, sess_idx: usize) {
        let Some((req, docs_only, agent, model)) = self.sessions.get(sess_idx).and_then(|s| {
            if s.busy {
                return None;
            }
            let p = s.orch_proposal.as_ref()?;
            let r = if p.request.trim().is_empty() {
                s.turns.last().map(|t| t.user_prompt.clone()).unwrap_or_default()
            } else {
                p.request.clone()
            };
            if r.trim().is_empty() {
                return None;
            }
            Some((r, p.docs_only, s.agent.clone(), s.model.clone()))
        }) else {
            return;
        };
        let eff_agent = if agent.is_empty() {
            self.selected_agent.clone()
        } else {
            agent
        };
        let eff_model = self.resolved_dispatch_model(&eff_agent, &model);
        // Reuse the existing user turn in place so retrying never duplicates the user prompt bubble.
        self.dispatch_orch_proposal_turn(OrchProposalDispatch {
            sess_idx,
            display_prompt: req.clone(),
            agent_prompt: req,
            attachments: Vec::new(),
            agent: eff_agent,
            model: eff_model,
            docs_only,
            reuse_last_turn: true,
        });
    }

    /// Exact `orchestrationProposalActions.ts::talkMore` ("Talk more" on a ready proposal card).
    pub fn orch_proposal_talk_more(&mut self, sess_idx: usize) {
        if self.sessions.get(sess_idx).is_none_or(|s| {
            s.busy
                || s.orch_proposal
                    .as_ref()
                    .is_none_or(|p| p.status != "ready")
        }) {
            return;
        }
        self.active_session = sess_idx;
        self.session_input = TextEdit::new(ORCH_TALK_MORE_PROMPT);
        self.send_session_turn();
    }

    /// Exact `orchestrationProposalActions.ts::researchMore` ("Research more" on a ready card).
    pub fn orch_proposal_research_more(&mut self, sess_idx: usize) {
        let Some((req, note, docs_only, agent, model)) =
            self.sessions.get_mut(sess_idx).and_then(|s| {
                if s.busy {
                    return None;
                }
                let p = s.orch_proposal.as_mut()?;
                if p.status != "ready" {
                    return None;
                }
                p.status = "replaced".into();
                let r = if p.request.trim().is_empty() {
                    s.turns.last().map(|t| t.user_prompt.clone()).unwrap_or_default()
                } else {
                    p.request.clone()
                };
                if r.trim().is_empty() {
                    return None;
                }
                let note = orch_research_more_note(&p.title, &p.summary, &p.tasks);
                Some((r, note, p.docs_only, s.agent.clone(), s.model.clone()))
            })
        else {
            return;
        };
        let eff_agent = if agent.is_empty() {
            self.selected_agent.clone()
        } else {
            agent
        };
        let eff_model = self.resolved_dispatch_model(&eff_agent, &model);
        let agent_prompt = format!("{req}\n\n{note}");
        // Dispatch Research-more proposal turn using the structured dispatch payload.
        self.dispatch_orch_proposal_turn(OrchProposalDispatch {
            sess_idx,
            display_prompt: req,
            agent_prompt,
            attachments: Vec::new(),
            agent: eff_agent,
            model: eff_model,
            docs_only,
            reuse_last_turn: false,
        });
    }

    pub fn orch_proposal_discard(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let discarded = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let p = sess.orch_proposal.take()?;
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            Some((p.proposal_id, cwd))
        });
        if let Some((pid, cwd)) = discarded
            && !pid.is_empty()
            && self.app_handle.is_some()
        {
            let _ = rune::task::spawn("watchman-orch-discard", move || {
                let _ = orch_fail_proposal(&pid, &cwd, "Discarded by owner");
            });
        }
    }

    /// Owner pressed **Go** on an Orchestration Proposal Card!
    /// Syncs proposal edits (`PATCH`), calls `POST /v1/orch/proposals/{id}/approve`, saves run
    /// state, and launches the live `/intents` + `/wait` host executor loops to run parallel workers!
    pub fn orch_proposal_approve_and_start(&mut self, sess_idx: usize) {
        let Some((
            prop_id,
            sess_id,
            cwd,
            max_workers,
            prop_tasks,
            docs_only,
            lead_agent,
            lead_model,
            lead_psid,
        )) = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let p = sess.orch_proposal.as_mut()?;
            if p.approving || p.proposal_id.is_empty() {
                return None;
            }
            p.approving = true;
            Some((
                p.proposal_id.clone(),
                sess.id.clone(),
                sess.project_path.clone(),
                p.max_workers,
                p.tasks.clone(),
                p.docs_only,
                sess.agent.clone(),
                sess.model.clone(),
                sess.provider_session_id.clone(),
            ))
        }) else {
            return;
        };
        let eff_cwd = if cwd.is_empty() {
            self.active_workspace_cwd()
        } else {
            cwd
        };
        let lead_norm = Self::normalize_provider_id(&lead_agent);
        let lead_account = self.active_account_id_for(&lead_norm);
        let lead_effort = self
            .effective_effort_for(&lead_agent, Some(&lead_model))
            .map(|e| e.as_key().to_string());
        let worker_role_prefs = self.agents_full.prefs.orch_roles.clone();
        let active_accounts: HashMap<String, String> = ["claude", "codex", "antigravity", "grok", "opencode", "copilot", "incode"]
            .into_iter()
            .map(|p| (p.to_string(), self.active_account_id_for(p)))
            .collect();
        let host_info = self.build_orch_host_info(&sess_id, &eff_cwd, max_workers);
        let Some(handle) = self.app_handle.clone() else {
            // Headless unit test mode: transition cleanly to active run state
            if let Some(sess) = self.sessions.get_mut(sess_idx) {
                let tasks = sess
                    .orch_proposal
                    .as_ref()
                    .map(|p| {
                        p.tasks
                            .iter()
                            .map(|t| watchman_engine::OrchTaskSnapshot {
                                task_id: t.id.clone(),
                                session_id: format!("worker-{}", t.id),
                                title: t.title.clone(),
                                harness: t.harness.clone(),
                                model: t.model.clone(),
                                files: t.files.clone(),
                                status: "running".into(),
                                accepted: false,
                                result: String::new(),
                                error: None,
                                workspace: Some(eff_cwd.clone()),
                                active_dispatch_id: None,
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                sess.orch_proposal = None;
                sess.orch_run = Some(SessionOrchRun {
                    run_id: format!("run-{prop_id}"),
                    run_token: String::new(),
                    status: "active".into(),
                    max_workers,
                    checkout: eff_cwd,
                    error: None,
                    last_pause_reason: None,
                    awaiting_lead_prompt: None,
                    // Local test-mode run has no engine awaiting-lead dedup key yet.
                    awaiting_lead_key: None,
                    lead_envelope: None,
                    budget_hold: false,
                    tasks,
                    rev: 1,
                    stop_requested: false,
                });
            }
            return;
        };

        let host_id = self.orch_host_id.clone();
        let plan_decision_md = format!(
            "# Approved Orchestration Plan\n{}",
            prop_tasks
                .iter()
                .map(|t| format!("- [{}] {} ({})", t.harness, t.title, t.files.join(", ")))
                .collect::<Vec<_>>()
                .join("\n")
        );
        let _ = rune::task::spawn("watchman-orch-approve", move || {
            // B9 (`projectRepository.ts` + `OrchestrationPreview.tsx:660-663`):
            // Block Go if repository baseline check refuses (secret found) or fails!
            match watchman_engine::ensure_project_repository(&eff_cwd, true) {
                watchman_engine::RepoEnsureOutcome::Refused { message, .. }
                | watchman_engine::RepoEnsureOutcome::Failed(message) => {
                    let sid_err = sess_id.clone();
                    handle.update_if(move |s, _| {
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_err)
                            && let Some(ref mut prop) = sess.orch_proposal
                        {
                            prop.approving = false;
                            prop.error = Some(message.clone());
                        }
                        s.push_notice(
                            NoticeKind::Error,
                            "Repository check blocked Go",
                            Some(message),
                            Some("orchestrator"),
                        );
                        true
                    });
                    return;
                }
                _ => {}
            }
            // B6 (`engineOrchestrator.ts:490-503`): preflight-verify control host BEFORE approve!
            let _ = watchman_engine::ensure_control_host_started();
            let _ = orch_edit_proposal(&prop_id, &eff_cwd, &prop_tasks, max_workers, docs_only);
            match orch_approve_proposal_host(&prop_id, &host_info) {
                Ok(approved) => {
                    save_plan_decision_memory(&plan_decision_md, &eff_cwd, &sess_id);
                    watchman_engine::record_orch_action_metric("approve", 0, true);
                    let initial_view = orch_fetch_run_view(&approved.run_id, &eff_cwd).ok();
                    let run_id_loop = approved.run_id.clone();
                    let run_tok_loop = approved.run_token.clone();
                    let cwd_loop = eff_cwd.clone();
                    let host_id_loop = host_id.clone();
                    let handle_loop = handle.clone();
                    let sid_ui = sess_id.clone();
                    if !run_tok_loop.is_empty() {
                        let _ = watchman_engine::orch_run_token_save(&run_id_loop, &run_tok_loop);
                    }
                    let _ = watchman_engine::control_save(watchman_engine::SavedControlState {
                        session_id: sess_id.clone(), run_id: run_id_loop.clone(), cwd: cwd_loop.clone(),
                        status: "active".into(), updated_at_ms: watchman_engine::current_unix_ms(), snapshot: serde_json::json!({ "max_workers": max_workers }),
                    });
                    if watchman_engine::register_lead_control_grant(
                        &sess_id,
                        &run_id_loop,
                        &run_tok_loop,
                        &cwd_loop,
                    )
                    .is_none()
                    {
                        app_log_line(
                            "orch.control.warn",
                            &format!("control grant unavailable for sid={sess_id} run={run_id_loop}"),
                        );
                    }
                    let lead_env = watchman_engine::extract_lead_orchestration_envelope(&approved.lead_prompt);
                    handle.update_if(move |s, _| {
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_ui) {
                            sess.orch_proposal = None;
                            let (tasks, rev) = initial_view
                                .as_ref()
                                .map(|v| (v.tasks.clone(), v.rev))
                                .unwrap_or_default();
                            sess.subagents = tasks_to_subagents(&tasks);
                            sess.orch_run = Some(SessionOrchRun {
                                run_id: approved.run_id.clone(),
                                run_token: approved.run_token.clone(),
                                status: "active".into(),
                                max_workers,
                                checkout: eff_cwd.clone(),
                                error: None,
                                last_pause_reason: None,
                                awaiting_lead_prompt: if approved.lead_prompt.is_empty() {
                                    None
                                } else {
                                    Some(approved.lead_prompt.clone())
                                },
                                // Hydrate engine's awaiting-lead dedup key so heartbeat/idle-watch never double-wakes.
                                awaiting_lead_key: initial_view.as_ref().and_then(|v| v.awaiting_lead_key.clone()),
                                lead_envelope: lead_env,
                                budget_hold: initial_view.as_ref().is_some_and(|v| v.budget_hold),
                                tasks,
                                rev,
                                stop_requested: false,
                            });
                        }
                        s.push_notice(
                            NoticeKind::Success,
                            "Orchestration started",
                            Some("Parallel workers are running under engine supervision.".into()),
                            Some("orchestrator"),
                        );
                        true
                    });
                    spawn_orch_host_loops(
                        handle_loop,
                        sess_id,
                        run_id_loop,
                        cwd_loop,
                        host_id_loop,
                        (lead_agent, lead_model, lead_account, lead_effort),
                        lead_psid,
                        worker_role_prefs,
                        active_accounts,
                    );
                }
                Err(err) => {
                    watchman_engine::revoke_lead_control_grant(&sess_id);
                    // Only ask the lead to rewrite the proposal on genuine validation refusals —
                    // never bounce a run-state conflict ("Stop the current run before starting another proposal")
                    // back to Codex as a huge automated prompt.
                    let is_run_conflict = err
                        .to_ascii_lowercase()
                        .contains("stop the current run before starting another proposal");
                    let is_refusal = !is_run_conflict
                        && (err.contains("400") || err.contains("409") || err.contains("422"));
                    let sid_err = sess_id.clone();
                    handle.update_if(move |s, _| {
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_err)
                            && let Some(ref mut prop) = sess.orch_proposal
                        {
                            prop.approving = false;
                            prop.error = Some(err.clone());
                        }
                        // M10 (`goRefusal.ts`): on proposal validation refusal, hand back to lead to repair.
                        if is_refusal {
                            let fix_prompt = watchman_engine::go_refused_prompt(&err);
                            s.submit_automated_session_prompt(&sid_err, fix_prompt);
                        }
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not start orchestration",
                            Some(err),
                            Some("orchestrator"),
                        );
                        true
                    });
                }
            }
        });
    }
}

#[cfg(test)]
mod orch_wake_tests {
    use super::*;
    use crate::state::{SessionOrchRun, SessionRecord};

    #[test]
    fn orch_run_wake_active_pushes_notice_when_run_exists() {
        let mut s = WatchmanState::default();
        s.sessions.push(SessionRecord {
            id: "s-orch".into(),
            orch_run: Some(SessionOrchRun {
                run_id: "run-wake".into(),
                status: "active".into(),
                ..SessionOrchRun::default()
            }),
            ..SessionRecord::default()
        });
        s.orch_run_wake_active(0);
        assert!(s.notices.iter().any(|n| n.title.contains("Woke orchestration lead")));
    }

    /// Retrying a failed orchestration proposal must reuse the existing user turn in place
    /// instead of duplicating the user prompt bubble in the session transcript.
    /// Topic: tests
    #[test]
    fn orch_proposal_retry_reuses_existing_user_turn_without_duplicating() {
        let cwd = std::env::temp_dir().to_string_lossy().into_owned();
        let mut s = WatchmanState::default();
        s.sessions.push(SessionRecord {
            id: "s-retry".into(),
            project_path: cwd,
            agent: "antigravity".into(),
            model: "gemini-pro-orchestrator".into(),
            turns: vec![SessionTurn {
                id: 7,
                agent: "antigravity".into(),
                model: "gemini-pro-orchestrator".into(),
                user_prompt: "Build milestone 1".into(),
                assistant_markdown: "old failed output".into(),
                pending: false,
                ..SessionTurn::default()
            }],
            orch_proposal: Some(SessionOrchProposal {
                proposal_id: "p1".into(),
                status: "invalid".into(),
                title: "Orchestration plan".into(),
                request: "Build milestone 1".into(),
                error: Some("previous error".into()),
                max_workers: 2,
                worker_limit: 3,
                ..SessionOrchProposal::default()
            }),
            ..SessionRecord::default()
        });
        s.orch_proposal_retry(0);
        assert_eq!(
            s.sessions[0].turns.len(),
            1,
            "Try again must reuse the existing user turn instead of appending a duplicate"
        );
        assert_eq!(s.sessions[0].turns[0].id, 7);
        assert_eq!(s.sessions[0].turns[0].user_prompt, "Build milestone 1");
    }
}
