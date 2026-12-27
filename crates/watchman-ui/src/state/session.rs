//! Session & Chat turn dispatch, engine bootstrap/polling, model selection, and proxy control.

#![forbid(unsafe_code)]

use rune::TextEdit;
use watchman_kit::NoticeKind;

use super::{
    ChatThread, ComposerAttachment, Page, ProxyLevel, ReasoningEffort, SessionRecord, SessionTurn,
    WatchmanState,
};

pub(crate) fn parse_effort_key(raw: &str) -> Option<ReasoningEffort> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "low" => Some(ReasoningEffort::Low),
        "medium" | "med" => Some(ReasoningEffort::Medium),
        "high" => Some(ReasoningEffort::High),
        "xhigh" | "extra_high" | "extra-high" | "extra high" => Some(ReasoningEffort::XHigh),
        "max" => Some(ReasoningEffort::Max),
        _ => None,
    }
}

fn canonical_effort_list(raw: impl IntoIterator<Item = ReasoningEffort>) -> Vec<ReasoningEffort> {
    let mut set = [false; 5];
    for e in raw {
        let idx = match e {
            ReasoningEffort::Low => 0,
            ReasoningEffort::Medium => 1,
            ReasoningEffort::High => 2,
            ReasoningEffort::XHigh => 3,
            ReasoningEffort::Max => 4,
        };
        set[idx] = true;
    }
    let mut out = Vec::with_capacity(5);
    for (idx, e) in ReasoningEffort::ALL.into_iter().enumerate() {
        if set[idx] {
            out.push(e);
        }
    }
    out
}

impl WatchmanState {
    /// Returns the exact reasoning effort levels supported by `(provider, model)`:
    /// 1. Active model's collapsed `effort_variants` (e.g. Antigravity `(Low|Med|High|XHigh)` -> NO `Max`!)
    /// 2. Active model's explicit backend `supported_efforts` from `/memory/agents`
    /// 3. Union of all models' `effort_variants` / `supported_efforts` on that provider
    /// 4. Per-provider fallback when a CLI exposes no per-model setting metadata
    pub fn supported_efforts_for(
        &self,
        provider: &str,
        model: Option<&str>,
    ) -> Vec<ReasoningEffort> {
        let norm = Self::normalize_provider_id(provider);
        if norm.is_empty() || norm == "all" || norm == "favorites" {
            return Vec::new();
        }
        // Look up active account's live models first (important for multi-account Antigravity!)
        let models = self.models_for_agent(provider);
        if let Some(mid) = model
            && !mid.is_empty()
            && let Some(m) = models.iter().find(|m| m.value == mid)
        {
            if !m.effort_variants.is_empty() {
                return canonical_effort_list(
                    m.effort_variants
                        .iter()
                        .filter_map(|(lvl, _)| parse_effort_key(lvl)),
                );
            }
            if !m.supported_efforts.is_empty() {
                return canonical_effort_list(
                    m.supported_efforts
                        .iter()
                        .filter_map(|lvl| parse_effort_key(lvl)),
                );
            }
        }
        // Union across all models reported for this provider/account (so e.g. Antigravity never shows `Max`!)
        let mut union = Vec::new();
        for m in &models {
            for (lvl, _) in &m.effort_variants {
                if let Some(e) = parse_effort_key(lvl) {
                    union.push(e);
                }
            }
            for lvl in &m.supported_efforts {
                if let Some(e) = parse_effort_key(lvl) {
                    union.push(e);
                }
            }
        }
        let dedup = canonical_effort_list(union);
        if !dedup.is_empty() {
            return dedup;
        }
        match norm.as_str() {
            "claude" => vec![
                ReasoningEffort::Low,
                ReasoningEffort::Medium,
                ReasoningEffort::High,
                ReasoningEffort::XHigh,
                ReasoningEffort::Max,
            ],
            "codex" | "antigravity" | "opencode" | "incode" => vec![
                ReasoningEffort::Low,
                ReasoningEffort::Medium,
                ReasoningEffort::High,
                ReasoningEffort::XHigh,
            ],
            "grok" => vec![
                ReasoningEffort::Low,
                ReasoningEffort::Medium,
                ReasoningEffort::High,
            ],
            _ => Vec::new(),
        }
    }

    /// Clamps `desired` into `supported` (nearest lower/fallback level) so stale `Max` never leaks
    /// onto providers that do not offer it.
    pub fn effective_effort_for(
        &self,
        provider: &str,
        model: Option<&str>,
    ) -> Option<ReasoningEffort> {
        let supported = self.supported_efforts_for(provider, model);
        if supported.is_empty() {
            return None;
        }
        if supported.contains(&self.reasoning_effort) {
            return Some(self.reasoning_effort);
        }
        let rank = |e: ReasoningEffort| match e {
            ReasoningEffort::Low => 0i32,
            ReasoningEffort::Medium => 1,
            ReasoningEffort::High => 2,
            ReasoningEffort::XHigh => 3,
            ReasoningEffort::Max => 4,
        };
        let want = rank(self.reasoning_effort);
        // Prefer nearest lower effort, else lowest available.
        supported
            .iter()
            .copied()
            .filter(|&e| rank(e) <= want)
            .max_by_key(|&e| rank(e))
            .or_else(|| supported.first().copied())
    }

    pub fn supports_fast_for(&self, provider: &str, model: Option<&str>) -> bool {
        let norm = Self::normalize_provider_id(provider);
        if let Some(prov) = self
            .engine
            .agents
            .iter()
            .find(|a| a.name == provider || Self::normalize_provider_id(&a.name) == norm)
            && let Some(mid) = model
            && !mid.is_empty()
            && let Some(m) = prov.models.iter().find(|m| m.value == mid)
            && m.supports_fast
        {
            return true;
        }
        matches!(norm.as_str(), "claude" | "codex")
    }

    pub fn clamp_effort_to(&mut self, provider: &str, model: Option<&str>) {
        if let Some(eff) = self.effective_effort_for(provider, model) {
            self.reasoning_effort = eff;
        }
        if !self.supports_fast_for(provider, model) {
            self.fast_mode = false;
        }
    }

    /// Resolves the concrete CLI model id by folding the selected top-bar effort level
    /// (`low|medium|high|xhigh|max`) into any collapsed effort-variant model (e.g. Antigravity).
    pub fn resolved_dispatch_model(&self, agent: &str, model: &str) -> String {
        let eff = self
            .effective_effort_for(agent, Some(model))
            .unwrap_or(self.reasoning_effort);
        let models = self.models_for_agent(agent);
        if let Some(m) = models.iter().find(|m| m.value == model) {
            return m.resolve_for_effort(eff.as_key());
        }
        model.to_string()
    }

    pub fn select_model(&mut self, agent: String, model: String) {
        if self.model_disabled_reason(&agent, Some(&model)).is_some() {
            return;
        }
        self.selected_agent = agent.clone();
        self.selected_model = model.clone();
        self.clamp_effort_to(&agent, Some(&model));
        self.active_popover = None;
        if self.page == super::Page::Automations
            && matches!(self.auto.selection, Some(super::BuiltinSelection::Proxy(_)))
        {
            self.auto.proxy_draft.harness = agent.clone();
            self.auto.proxy_draft.model = model.clone();
            self.auto.proxy_draft.dirty = true;
        }
        // Keep Background Jobs, Research, Subagents, Btw, and Orch Lead tabs in sync with the new CLI.
        self.sync_default_agent_tabs();

        // Guard `isCli` (`activeCli.ts:34-35`): never persist `local` or `api`/`api:*` as active CLI.
        let norm_agent = Self::normalize_provider_id(&agent);
        let is_cli = !matches!(norm_agent.as_str(), "local" | "api") && !agent.starts_with("api:");
        if is_cli && let Some(handle) = self.app_handle.clone() {
            let cli = self
                .engine
                .agents
                .iter()
                .find(|a| {
                    a.name == agent
                        || Self::normalize_provider_id(&a.name) == norm_agent
                })
                .map(|a| a.name.clone())
                .unwrap_or(agent);
            let model_sync = model;
            let _ = rune::task::spawn("watchman-set-cli", move || {
                let model_opt = (!model_sync.trim().is_empty()).then_some(model_sync.as_str());
                if let Err(e) = watchman_engine::set_active_cli_with_model(&cli, model_opt) {
                    handle.update_if(move |s, _| {
                        s.push_notice(
                            NoticeKind::Warning,
                            "Could not save active CLI to inmem",
                            Some(e),
                            Some("inmem"),
                        );
                        true
                    });
                }
            });
        }
    }

    /// Topic: proxy authority sync — persists bottom-bar Proxy level and refreshes Automations draft.
    pub fn set_proxy_level(&mut self, level: ProxyLevel) {
        self.proxy_level = level;
        self.active_popover = None;
        let project = self.current_project().map(|p| p.path.clone()).unwrap_or_default();
        if project.is_empty() {
            return;
        }
        if let Some(handle) = self.app_handle.clone() {
            let lv = level.as_u8();
            let _ = rune::task::spawn("watchman-set-proxy", move || {
                match watchman_engine::set_proxy_authority(&project, lv) {
                    Ok(saved) => {
                        handle.update_if(move |s, _| {
                            // Keep Automations -> Proxy draft in sync so saving rules/model never reverts Proxy level.
                            s.proxy_level = ProxyLevel::from_u8(saved);
                            s.refresh_automations();
                            true
                        });
                    }
                    Err(e) => {
                        handle.update_if(move |s, _| {
                            s.push_notice(
                                NoticeKind::Error,
                                "Proxy level not persisted (inmem offline)",
                                Some(e),
                                Some("proxy"),
                            );
                            true
                        });
                    }
                }
            });
        }
    }

    pub fn select_project(&mut self, idx: usize) {
        if idx < self.engine.projects.len() {
            self.active_project = idx;
            self.active_popover = None;
            self.ws.reset_for_project();
            if self.project_board.open {
                self.refresh_project_board_live();
            }
            let proj_path = self.engine.projects[idx].path.clone();
            let proj_name = self.project_display_name(&self.engine.projects[idx]);
            // 1:1 `projectReturn.ts::planProjectReturn`:
            // 1. Focus an existing Top-Bar tab belonging to this project.
            // 2. Else open an existing session belonging to this project in its own tab
            //    (NEVER overwrite another project's live tab!).
            // 3. Else reuse a single blank unbound startup tab.
            // 4. Else open a clean `New session` tab bound to this project so another
            //    project's conversation never stays on screen under the new project.
            if let Some(tid) = self
                .ws_tabs
                .tabs
                .iter()
                .find(|t| {
                    !t.project_path.trim().is_empty()
                        && watchman_engine::same_project_ref(&t.project_path, &proj_path)
                })
                .map(|t| t.id.clone())
            {
                self.select_workspace_tab(&tid);
            } else if let Some(spos) = self.sessions.iter().position(|s| {
                !s.is_new_project
                    && !self.ws.archived_session_ids.contains(&s.id)
                    && !s.project_path.trim().is_empty()
                    && watchman_engine::same_project_ref(&s.project_path, &proj_path)
            }) {
                self.active_session = spos;
                let sid = self.sessions[spos].id.clone();
                let current_tab_is_blank = self
                    .active_workspace_tab()
                    .is_some_and(|t| {
                        t.editor_files.is_empty()
                            && t.terminal_id.is_none()
                            && t.browser_tab_id.is_none()
                            && t.session_id
                                .as_deref()
                                .and_then(|cur_sid| self.sessions.iter().find(|s| s.id == cur_sid))
                                .is_none_or(|s| s.turns.is_empty() && !s.busy && !s.is_new_project)
                    });
                if current_tab_is_blank
                    && let Some(tab) = self.active_workspace_tab_mut()
                {
                    tab.session_id = Some(sid);
                    tab.project_path = proj_path;
                    tab.project_name = proj_name;
                    tab.browser_tab_id = None;
                } else {
                    let tab_id = format!("wtab-{}", self.ws_tabs.next_tab_seq);
                    self.ws_tabs.next_tab_seq += 1;
                    self.ws_tabs.tabs.push(super::WorkspaceTabEntry {
                        id: tab_id.clone(),
                        project_path: proj_path,
                        project_name: proj_name,
                        session_id: Some(sid),
                        terminal_id: None,
                        browser_tab_id: None,
                        group_id: None,
                        editor_files: Vec::new(),
                        active_file_id: None,
                        split_ratio: 0.5,
                    });
                    self.ws_tabs.active_tab_id = tab_id;
                }
            } else if self.ws_tabs.tabs.len() == 1
                && self.ws_tabs.tabs[0].project_path.trim().is_empty()
                && self.ws_tabs.tabs[0].editor_files.is_empty()
                && self.ws_tabs.tabs[0].terminal_id.is_none()
                && self.ws_tabs.tabs[0].browser_tab_id.is_none()
                && self.ws_tabs.tabs[0]
                    .session_id
                    .as_deref()
                    .and_then(|sid| self.sessions.iter().find(|s| s.id == sid))
                    .is_some_and(|s| s.turns.is_empty() && !s.busy && !s.is_new_project)
            {
                self.ws_tabs.tabs[0].project_path = proj_path.clone();
                self.ws_tabs.tabs[0].project_name = proj_name;
                if let Some(sid) = self.ws_tabs.tabs[0].session_id.clone()
                    && let Some(sess) = self.sessions.iter_mut().find(|s| s.id == sid)
                {
                    sess.project_path = proj_path;
                }
            } else {
                self.new_workspace_session_tab();
            }
            self.refresh_engines();
            self.refresh_workspace_sidebar();
            self.sync_voice_surface();
        }
    }

    pub fn start_inmem_engine(&mut self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-start-inmem", move || {
            match watchman_engine::start_inmem_service() {
                Ok(path) => {
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    handle.update_if(move |s, _| {
                        s.push_notice(
                            NoticeKind::Success,
                            "Started local inmem engine",
                            Some(path),
                            Some("inmem"),
                        );
                        s.refresh_engines();
                        true
                    });
                }
                Err(err) => {
                    handle.update_if(move |s, _| {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not start inmem",
                            Some(err),
                            Some("inmem"),
                        );
                        true
                    });
                }
            }
        });
    }


    pub fn new_session(&mut self) {
        self.new_workspace_session_tab();
    }

    /// Returns `Some(sync_percent)` when cloud sync is active and has not yet reached 100%,
    /// preventing desktop work from starting (or closing without syncing to mobile) out of sync.
    /// Returns `None` in pure local mode or once synced to 100%.
    pub fn cloud_sync_blocking_work(&self) -> Option<u8> {
        let st = self.account.snapshot.sync_status.as_ref()?;
        if st.linked && !st.ready_for_work() {
            Some(st.sync_percent)
        } else {
            None
        }
    }

    /// Sends a real prompt via `inmem`'s incode chat endpoint.
    /// Zero fabricated mock replies: errors surface cleanly in the unified `NoticeStack`.
    /// Attaches a real image (screenshot, picked element crop, or iOS/Android responsive shot)
    /// straight into the Session Window composer with a live GPU thumbnail!
    pub fn attach_session_image(&mut self, label: impl Into<String>, path: impl Into<String>) {
        let path_str = path.into();
        if path_str.trim().is_empty() {
            return;
        }
        if self.session_attachments.iter().any(|a| a.path == path_str) {
            return;
        }
        self.ensure_media_image(&path_str);
        let id = format!("att-{}", self.next_id);
        self.next_id += 1;
        self.session_attachments.push(ComposerAttachment {
            id,
            label: label.into(),
            path: path_str,
        });
    }

    pub fn remove_session_attachment(&mut self, id: &str) {
        self.session_attachments.retain(|a| a.id != id);
    }

    /// Dispatches the active session composer input to the configured harness or orchestrator.
    /// Topic: session turns
    pub fn send_session_turn(&mut self) {
        if let Some(pct) = self.cloud_sync_blocking_work() {
            self.push_notice(
                NoticeKind::Warning,
                format!("Syncing with Incord Cloud ({pct}%) — wait for 100% before starting work"),
                Some("Pulling latest cloud/mobile state so desktop work stays in sync.".into()),
                Some("account"),
            );
            self.refresh_account();
            return;
        }
        let raw_prompt = self.session_input.text.trim().to_string();
        if raw_prompt.is_empty() && self.session_attachments.is_empty() {
            return;
        }
        // Standalone `/compact` (`compact.ts`): saves handoff to `inmem` & resets primed memory so next turn continues cleanly.
        if watchman_engine::is_compact_command(&raw_prompt) {
            self.session_input = TextEdit::default();
            if !self.sessions.is_empty() {
                let idx = self.active_session.min(self.sessions.len().saturating_sub(1));
                self.compact_or_clear_session(idx, false);
            }
            return;
        }
        // Parse leading slash commands (`/plan`, `/operator`, `/orchestrator`, `/draft`, `/research`, `/whiteboard`)
        let (leading_cmd, prompt) = watchman_engine::parse_leading_session_mode(&raw_prompt);
        let attached = std::mem::take(&mut self.session_attachments);
        self.session_input = TextEdit::default();
        let (display_prompt, agent_prompt) =
            super::session_fallback::format_session_attachments(&prompt, &attached);
        if self.sessions.is_empty() {
            self.new_session();
        }
        let sess_idx = self.active_session.min(self.sessions.len().saturating_sub(1));
        // Atomic close across desktop, MiniBar, and mobile: answering in the session closes any
        // open `continuation`/`agent` decision card for this session immediately (`IncordCardToasts.tsx`).
        self.settle_session_owner_cards(sess_idx, &display_prompt);

        // Resolve active Session modes (with leading slash command override)
        use watchman_engine::{LeadingSessionCommand, OrchStageJob};
        let orch_active = leading_cmd == Some(LeadingSessionCommand::Orchestrator)
            || (self.is_orchestration_active()
                && !matches!(
                    leading_cmd,
                    Some(
                        LeadingSessionCommand::Plan
                            | LeadingSessionCommand::Operator
                            | LeadingSessionCommand::Draft
                            | LeadingSessionCommand::Research
                    )
                ));
        let orch_stage = if orch_active {
            self.orchestration_stage
        } else {
            None
        };
        let standalone_draft = !orch_active
            && (leading_cmd == Some(LeadingSessionCommand::Draft)
                || self.active_modes.contains(&super::MessageMode::Draft));
        if standalone_draft {
            self.save_session_draft(agent_prompt);
            return;
        }
        if let Some(stage @ (OrchStageJob::Planning | OrchStageJob::Research)) = orch_stage {
            let sid = self
                .sessions
                .get(sess_idx)
                .map(|s| s.id.clone())
                .unwrap_or_else(|| "default".into());
            let ack = if stage == OrchStageJob::Research {
                watchman_engine::VoiceAckKind::Research
            } else {
                watchman_engine::VoiceAckKind::Plan
            };
            self.acknowledge_hands_free_send(super::VoiceScope::Session(sid), ack);
            self.dispatch_orch_stage_job(sess_idx, stage, display_prompt, attached);
            return;
        }

        let agent = if !self.selected_agent.is_empty() {
            self.selected_agent.clone()
        } else {
            self.engine
                .agents
                .iter()
                .find(|a| a.installed)
                .map(|a| a.name.clone())
                .unwrap_or_else(|| "incode".into())
        };
        let model = self.resolved_dispatch_model(&agent, &self.selected_model);

        if self.should_dispatch_orch_proposal(sess_idx, orch_active, leading_cmd, orch_stage, &display_prompt) {
            let sid = self
                .sessions
                .get(sess_idx)
                .map(|s| s.id.clone())
                .unwrap_or_else(|| "default".into());
            self.acknowledge_hands_free_send(
                super::VoiceScope::Session(sid),
                watchman_engine::VoiceAckKind::Plan,
            );
            let docs_only = orch_stage == Some(OrchStageJob::Drafting);
            self.dispatch_orch_proposal_turn(
                sess_idx,
                display_prompt,
                agent_prompt,
                attached,
                agent,
                model,
                docs_only,
            );
            return;
        }

        if self.sessions.get(sess_idx).is_some_and(|s| s.busy) {
            super::chat_prompt::enqueue_busy_session_followup(self, sess_idx, raw_prompt, attached);
            return;
        }
        let ack_sid = self
            .sessions
            .get(sess_idx)
            .map(|s| s.id.clone())
            .unwrap_or_else(|| "default".into());
        let ack_kind = if self.active_modes.contains(&super::MessageMode::Plan)
            || leading_cmd == Some(LeadingSessionCommand::Plan)
        {
            watchman_engine::VoiceAckKind::Plan
        } else if self.active_modes.contains(&super::MessageMode::Research)
            || leading_cmd == Some(LeadingSessionCommand::Research)
        {
            watchman_engine::VoiceAckKind::Research
        } else {
            watchman_engine::VoiceAckKind::Agent
        };
        self.acknowledge_hands_free_send(super::VoiceScope::Session(ack_sid), ack_kind);
        let turn_id = self.alloc_session_turn_id(sess_idx);
        let last_reply_topic = self
            .sessions
            .get(sess_idx)
            .and_then(super::chat_prompt::last_session_reply_topic);
        let norm_agent = Self::normalize_provider_id(&agent);
        let account_id = self.active_account_id_for(&norm_agent);
        let needs_project_folder = self.sessions.get(sess_idx).is_some_and(|s| {
            s.is_new_project
                || s.project_path.trim().is_empty()
                || !std::path::Path::new(s.project_path.trim()).is_dir()
        });
        if needs_project_folder {
            // HARD STOP — ZERO FALLBACK & NEVER GUESS/SUGGEST A PATH OR NAME FOR THE USER:
            // Open the Create Project Folder modal directly so the user chooses the exact folder
            // location and folder name themselves.
            let sid = self
                .sessions
                .get(sess_idx)
                .map(|s| s.id.clone())
                .unwrap_or_else(|| "default".into());
            if let Some(sess) = self.sessions.get_mut(sess_idx) {
                if matches!(sess.title.as_str(), "New session" | "New project") {
                    sess.title = display_prompt.chars().take(44).collect();
                }
                sess.turns.push(SessionTurn {
                    id: turn_id,
                    agent: agent.clone(),
                    model: model.clone(),
                    user_prompt: display_prompt.clone(),
                    attachments: attached,
                    work_summary: "Choose project folder".into(),
                    work_open: false,
                    phases: Vec::new(),
                    subagents: Vec::new(),
                    assistant_markdown: "Choose where to create this project folder and what to name it in the popup — Watchman will start inside your chosen folder as soon as you create it.".into(),
                    pending: false,
                    timestamp: "now".into(),
                    duration: "0.0s".into(),
                    metrics_tooltip: String::new(),
                    copied: false,
                });
            }
            self.open_new_project_dialog(sid, String::new(), display_prompt);
            return;
        }
        let is_blank_new_project = false;
        let cwd = self
            .sessions
            .get(sess_idx)
            .map(|s| s.project_path.clone())
            .unwrap_or_default();
        let mut agent_prompt = agent_prompt;
        if self.agents_full.roadmap_on && !cwd.trim().is_empty() {
            let cwd_rm = cwd.clone();
            let txt_rm = display_prompt.clone();
            let sid_rm = self.sessions.get(sess_idx).map(|s| s.id.clone());
            std::thread::spawn(move || {
                let _ = watchman_engine::notify_project_roadmap_owner_message(
                    &cwd_rm,
                    &txt_rm,
                    sid_rm.as_deref(),
                );
            });
        }
        let proxy_lv = self.proxy_level.as_u8();
        let planning = leading_cmd == Some(LeadingSessionCommand::Plan)
            || self.active_modes.contains(&super::MessageMode::Plan);
        let operator_now = leading_cmd == Some(LeadingSessionCommand::Operator)
            || self.active_modes.contains(&super::MessageMode::Operator);
        let research_on = leading_cmd == Some(LeadingSessionCommand::Research)
            || self.active_modes.contains(&super::MessageMode::Research);
        let whiteboard_on = leading_cmd == Some(LeadingSessionCommand::Whiteboard)
            || self.active_modes.contains(&super::MessageMode::Whiteboard);
        let live_narration =
            (self.voice.live_narration || self.agent_sec.voice_prefs.live_narration)
                && !whiteboard_on;
        let fallback_hops = self.build_fallback_candidates(&agent, &model, &account_id, 2);
        let effort = self
            .effective_effort_for(&agent, Some(&self.selected_model))
            .map(|e| e.as_key().to_string());
        let use_incode_chat = watchman_engine::should_use_incode_chat(&agent, &model);

        let mut history_msgs: Vec<(String, String)> = Vec::new();
        let mut session_id = String::new();
        let mut provider_session_id: Option<String> = None;
        let mut needs_memory_prime = false;
        let mut linked_topics: Vec<String> = Vec::new();
        let mut capture_seq = 0u64;
        let mut turn_gen = 0u64;
        #[allow(clippy::type_complexity)]
        let mut switch_handoff: Option<(String, Option<String>, String, String, String, Vec<String>, Vec<String>)> = None;
        if let Some(sess) = self.sessions.get_mut(sess_idx) {
            if operator_now {
                sess.operator_enabled = true;
            }
            // B8 (`engineOrchestrator.ts:1333-1337`): append `<watchman_orchestration>` envelope
            // to every owner turn sent to an active orchestration lead!
            if let Some(ref run) = sess.orch_run
                && run.status == "active"
                && let Some(ref env) = run.lead_envelope
                && !agent_prompt.contains("<watchman_orchestration>")
            {
                agent_prompt = format!("{agent_prompt}\n\n{env}");
            }
            // Write & verify handoff BEFORE clearing provider_session_id when switching CLI providers.
            if !sess.agent.is_empty() && Self::normalize_provider_id(&sess.agent) != norm_agent {
                if let Some(last_t) = sess.turns.iter().rev().find(|t| !t.assistant_markdown.trim().is_empty()) {
                    switch_handoff = Some((
                        sess.id.clone(),
                        sess.provider_session_id.clone(),
                        sess.title.clone(),
                        last_t.user_prompt.clone(),
                        last_t.assistant_markdown.clone(),
                        sess.edited_files.clone(),
                        sess.memory_topics.clone(),
                    ));
                }
                sess.provider_session_id = None;
                sess.memory_primed_agent = None;
            }
            sess.turn_gen = sess.turn_gen.wrapping_add(1);
            turn_gen = sess.turn_gen;
            session_id = sess.id.clone();
            watchman_engine::clear_session_cancelled(&session_id);
            provider_session_id = sess.provider_session_id.clone();
            needs_memory_prime = !is_blank_new_project
                && !planning
                && sess.memory_primed_agent.as_deref() != Some(norm_agent.as_str());
            linked_topics = sess.memory_topics.clone();
            capture_seq = sess.capture_seq;
            sess.agent = agent.clone();
            sess.model = model.clone();
            if !is_blank_new_project && sess.project_path.is_empty() {
                sess.project_path = cwd.clone();
            }
            if matches!(sess.title.as_str(), "New session" | "New project") {
                sess.title = display_prompt.chars().take(44).collect();
            }
            for t in &sess.turns {
                history_msgs.push(("user".into(), t.user_prompt.clone()));
                if !t.assistant_markdown.is_empty() {
                    history_msgs.push(("assistant".into(), t.assistant_markdown.clone()));
                }
            }
            history_msgs.push(("user".into(), agent_prompt.clone()));
            sess.busy = true;
            sess.status_done = false;
            sess.updated = "now".into();
            sess.active_activity = format!("Running via {}...", watchman_engine::harness_title(&norm_agent));
            sess.turns.push(SessionTurn {
                id: turn_id,
                agent: agent.clone(),
                model: model.clone(),
                user_prompt: display_prompt.clone(),
                attachments: attached.clone(),
                work_summary: if use_incode_chat {
                    "Thinking via Incode API...".into()
                } else {
                    format!("Working via {}...", watchman_engine::harness_title(&norm_agent))
                },
                work_open: true,
                phases: Vec::new(),
                subagents: Vec::new(),
                assistant_markdown: String::new(),
                pending: true,
                timestamp: "now".into(),
                duration: "…".into(),
                metrics_tooltip: format!("{agent} · {}", self.proxy_level.short_label()),
                copied: false,
            });
        }

        let roadmap_on = self.agents_full.roadmap_on;
        if let Some(handle) = self.app_handle.clone() {
            if let Some((h_sid, h_psid, h_title, h_prompt, h_reply, h_files, h_topics)) = switch_handoff {
                super::session_fallback::spawn_verified_handoff_for_session(
                    handle.clone(), cwd.clone(), h_sid, h_psid, "switched to another agent",
                    h_title, h_prompt, h_reply, h_files, h_topics,
                );
            }
            watchman_engine::app_log_line(
                "session.send",
                &format!(
                    "sid={session_id} turn={turn_id} gen={turn_gen} agent={norm_agent} model={model} incode={use_incode_chat} plan={planning} op={operator_now} res={research_on} wb={whiteboard_on} cwd={cwd}"
                ),
            );
            watchman_engine::wire_agents_before_start_debounced();
            watchman_engine::emit_coding_live_event(&session_id, &cwd, "prompt", &agent_prompt);
            let started = std::time::Instant::now();
            let sid_for_save = session_id.clone();
            let cwd_for_mem = cwd.clone();
            let prompt_for_mem = agent_prompt.clone();
            if use_incode_chat {
                let psid_for_mem = provider_session_id.clone();
                let _ = rune::task::spawn("watchman-session-incode-chat", move || {
                    let is_new_project_setup = is_blank_new_project
                        || (watchman_engine::orch_folder_kind(&cwd_for_mem) == "new"
                            && !watchman_engine::orch_roadmap_setup_done(&cwd_for_mem));
                    let intake = if is_new_project_setup {
                        watchman_engine::app_log_line(
                            "session.new_project.zero_memory",
                            &format!("sid={sid_for_save} cwd={cwd_for_mem}"),
                        );
                        super::chat_prompt::SessionIntakeOutcome::Envelope(None)
                    } else {
                        let _ = watchman_engine::inmem_run_begin(&sid_for_save, &cwd_for_mem);
                        super::chat_prompt::run_session_haru_intake(
                            &sid_for_save,
                            &cwd_for_mem,
                            &prompt_for_mem,
                            planning,
                            research_on,
                        )
                    };
                    if let super::chat_prompt::SessionIntakeOutcome::DirectAnswer {
                        text: direct_text,
                        model: direct_model,
                    } = intake
                    {
                        let elapsed = started.elapsed().as_secs_f32();
                        let now_s = watchman_engine::current_unix_ms() / 1000;
                        let _ = watchman_engine::save_session_messages_batch(
                            &sid_for_save,
                            &cwd_for_mem,
                            None,
                            &[
                                watchman_engine::BatchMessage { id: format!("{turn_id}-u"), role: "user".into(), content: prompt_for_mem.clone(), timestamp: now_s },
                                watchman_engine::BatchMessage { id: format!("{turn_id}-a"), role: "assistant".into(), content: direct_text.clone(), timestamp: now_s },
                            ],
                        );
                        super::chat_prompt::spawn_session_compact_state_sync(
                            sid_for_save.clone(),
                            cwd_for_mem.clone(),
                            direct_text.clone(),
                            Vec::new(),
                        );
                        handle.update_if(move |s, _| {
                            let active_id = s.sessions.get(s.active_session).map(|x| x.id.clone());
                            if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_for_save) {
                                if sess.turn_gen != turn_gen { return false; }
                                sess.busy = false;
                                sess.active_activity.clear();
                                sess.status_done = active_id.as_deref() != Some(sess.id.as_str());
                                if let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                    turn.pending = false;
                                    turn.work_open = false;
                                    turn.duration = format!("{elapsed:.1}s");
                                    turn.work_summary = format!("Haru direct answer ({elapsed:.1}s)");
                                    turn.metrics_tooltip = format!("Haru direct · {direct_model}");
                                    turn.assistant_markdown = direct_text.clone();
                                    persist_session_local(sess);
                                }
                            }
                            let spoken = watchman_engine::without_reply_topic(&direct_text, false);
                            s.speak_reply_if_enabled_for(super::VoiceScope::Session(sid_for_save.clone()), &spoken);
                            super::chat_prompt::drain_session_followup_queue(s, &sid_for_save);
                            true
                        });
                        return;
                    }
                    let intake_env = match intake {
                        super::chat_prompt::SessionIntakeOutcome::Envelope(env) => env,
                        super::chat_prompt::SessionIntakeOutcome::DirectAnswer { .. } => None,
                    };
                    // 0 memory calls on brand-new projects (nothing in memory yet):
                    let mem_pkt = (!is_new_project_setup && needs_memory_prime).then(|| {
                        watchman_engine::fetch_session_memory_with_context(
                            &cwd_for_mem,
                            &prompt_for_mem,
                            Some(&sid_for_save),
                            psid_for_mem.as_deref(),
                            &linked_topics,
                            &norm_agent,
                        )
                    });
                    let mem_primed_ok = mem_pkt.as_ref().is_some_and(|p| !p.text.trim().is_empty());
                    let mut combined_mem = mem_pkt
                        .as_ref()
                        .map(|p| p.text.trim().to_string())
                        .filter(|s| !s.is_empty());
                    if !is_blank_new_project
                        && needs_memory_prime
                        && let Some(cli_exe) = watchman_engine::resolve_watchman_control_cli_path()
                    {
                        let tools_blk = watchman_engine::watchman_tools_instructions(&cli_exe, &norm_agent);
                        combined_mem = Some(match combined_mem {
                            Some(m) => format!("{m}\n\n{tools_blk}"),
                            None => tools_blk,
                        });
                    }
                    // New-project setup uses Inmem's native `new_project.rs` hook (0 memory calls).
                    if !is_new_project_setup
                        && let Some(tb_blk) = watchman_engine::build_active_task_blackboard_prompt(&cwd_for_mem)
                    {
                        combined_mem = Some(match combined_mem {
                            Some(m) => format!("{m}\n\n{tb_blk}"),
                            None => tb_blk,
                        });
                    }
                    // Prepend `REPLY FORMAT` rule on non-hooked Incode session turns so they also emit `Topic: ...`
                    history_msgs.insert(
                        0,
                        (
                            "system".into(),
                            watchman_engine::topic_rule_line(last_reply_topic.as_deref()),
                        ),
                    );
                    if let Some(last) = history_msgs.last_mut() {
                        let h_res = handle.clone();
                        let sid_res = sid_for_save.clone();
                        let (aug, research_err) = super::session_orch::augment_session_prompt(
                            &last.1,
                            &cwd_for_mem,
                            &prompt_for_mem,
                            planning,
                            operator_now,
                            research_on,
                            whiteboard_on,
                            live_narration,
                            move |status| {
                                let sid_s = sid_res.clone();
                                h_res.update_if(move |s, _| {
                                    if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_s)
                                        && sess.turn_gen == turn_gen
                                    {
                                        sess.active_activity = status;
                                        return true;
                                    }
                                    false
                                });
                            },
                        );
                        if let Some(err_txt) = research_err {
                            handle.update_if(move |s, _| {
                                s.push_notice(
                                    NoticeKind::Warning,
                                    "Research failed, sending without it",
                                    Some(err_txt),
                                    Some("research"),
                                );
                                true
                            });
                        }
                        last.1 = aug;
                        if let Some(ref env) = intake_env {
                            last.1.push_str(env);
                        }
                        if let Some(ref mem_txt) = combined_mem {
                            last.1 = watchman_engine::wrap_with_session_memory(&last.1, mem_txt);
                        }
                    }
                    let (res, _used_fb) = super::session_fallback::run_incode_turn_with_fallback(
                        &agent,
                        &model,
                        &history_msgs,
                        &fallback_hops,
                        &cwd_for_mem,
                        proxy_lv,
                        planning,
                        &handle,
                        &sid_for_save,
                        turn_gen,
                        turn_id,
                    );
                    let mut wb_run: Option<watchman_engine::WhiteboardRunResult> = None;
                    let res = res.map(|mut reply| {
                        let (wb_calls, cleaned) = watchman_engine::extract_whiteboard_calls(&reply.text);
                        if !wb_calls.is_empty() {
                            wb_run = Some(watchman_engine::run_whiteboard_calls(&wb_calls));
                            reply.text = if cleaned.trim().is_empty() { "Drawn on the Whiteboard.".into() } else { cleaned };
                        }
                        reply
                    });
                    let elapsed = started.elapsed().as_secs_f32();
                    let mem_proj = mem_pkt.as_ref().and_then(|p| p.project.clone());
                    let mem_topics = mem_pkt.as_ref().map(|p| p.topics.clone());
                    match &res {
                        Ok(reply) => {
                            watchman_engine::app_log_line("session.done", &format!("sid={sid_for_save} turn={turn_id} agent={norm_agent} secs={elapsed:.2} chars={}", reply.text.len()));
                            let now_s = watchman_engine::current_unix_ms() / 1000;
                            let _ = watchman_engine::inmem_run_close(
                                &sid_for_save,
                                &norm_agent,
                                &[
                                    watchman_engine::RunEvent::Request { id: format!("{turn_id}-u"), at: now_s, text: prompt_for_mem.clone() },
                                    watchman_engine::RunEvent::Said { id: format!("{turn_id}-a"), at: now_s, text: reply.text.clone() },
                                ],
                            );
                            let _ = watchman_engine::save_session_messages_batch(
                                &sid_for_save,
                                &cwd_for_mem,
                                mem_proj.as_deref(),
                                &[
                                    watchman_engine::BatchMessage { id: format!("{turn_id}-u"), role: "user".into(), content: prompt_for_mem.clone(), timestamp: now_s },
                                    watchman_engine::BatchMessage { id: format!("{turn_id}-a"), role: "assistant".into(), content: reply.text.clone(), timestamp: now_s },
                                ],
                            );
                        }
                        Err(e) => {
                            watchman_engine::app_log_line("session.err", &format!("sid={sid_for_save} turn={turn_id} agent={norm_agent} secs={elapsed:.2} err={e}"));
                            let _ = watchman_engine::inmem_run_close(&sid_for_save, &norm_agent, &[]);
                        }
                    }
                    handle.update_if(move |s, _| {
                        super::session_orch::apply_wb_run_result(s, wb_run);
                        let active_id = s.sessions.get(s.active_session).map(|x| x.id.clone());
                        let mut reply_to_speak: Option<String> = None;
                        let mut settled_files: Vec<String> = Vec::new();
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_for_save) {
                            if sess.turn_gen != turn_gen { return false; }
                            sess.busy = false;
                            sess.active_activity.clear();
                            if let Some(p) = mem_proj { sess.memory_project = Some(p); }
                            if let Some(t) = mem_topics { sess.memory_topics = t; }
                            if mem_primed_ok && res.is_ok() { sess.memory_primed_agent = Some(norm_agent.clone()); }
                            if let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                turn.pending = false;
                                turn.duration = format!("{elapsed:.1}s");
                                match res {
                                    Ok(reply) => {
                                        sess.cache_warm = true;
                                        sess.cache_last_used_ms = watchman_engine::current_unix_ms();
                                        sess.cache_spell_acted = false;
                                        sess.status_done = active_id.as_deref() != Some(sess.id.as_str());
                                        turn.work_open = false;
                                        if planning && watchman_engine::is_reviewable_plan(&reply.text) {
                                            sess.pending_plan = Some(super::SessionPlanPreview {
                                                id: format!("plan-{turn_id}"),
                                                title: watchman_engine::extract_plan_title(&reply.text),
                                                markdown: reply.text.clone(),
                                                approved: false,
                                            });
                                        }
                                        turn.assistant_markdown = reply.text;
                                        turn.work_summary = format!("Worked for {elapsed:.1}s");
                                        turn.metrics_tooltip = format!("{} in / {} out tokens · {}", reply.input_tokens, reply.output_tokens, reply.model);
                                        reply_to_speak = Some(turn.assistant_markdown.clone());
                                        settled_files = sess.edited_files.clone();
                                        persist_session_local(sess);
                                    }
                                    Err(err) => {
                                        super::session_fallback::clear_live_tts_buffer(&sid_for_save, turn_id);
                                        turn.work_open = false;
                                        let (ntitle, ndetail) = super::chat_prompt::chat_failure_message("inmem", &err);
                                        turn.work_summary = ntitle.clone();
                                        turn.assistant_markdown = format!("**{ntitle}:** {ndetail}");
                                        persist_session_local(sess);
                                        s.push_notice(NoticeKind::Error, ntitle, Some(ndetail), Some("inmem"));
                                    }
                                }
                            }
                        }
                        if let Some(txt) = reply_to_speak {
                            s.run_post_turn_desktop_hooks(
                                sid_for_save.clone(),
                                turn_id,
                                cwd_for_mem.clone(),
                                prompt_for_mem.clone(),
                                txt.clone(),
                            );
                            super::chat_prompt::spawn_session_compact_state_sync(
                                sid_for_save.clone(),
                                cwd_for_mem.clone(),
                                txt.clone(),
                                settled_files,
                            );
                            if let Some(h) = s.app_handle.clone() {
                                let ag = s.sessions.iter().find(|x| x.id == sid_for_save).map(|x| x.agent.clone()).unwrap_or_default();
                                super::session_fallback::spawn_roadmap_turn_end_check(
                                    h, cwd_for_mem.clone(), sid_for_save.clone(), ag, txt.clone(), false, roadmap_on,
                                );
                            }
                            let spoken = watchman_engine::without_reply_topic(&txt, false);
                            if let Some(rem) = super::session_fallback::flush_live_tts_remainder(&sid_for_save, turn_id, &spoken) {
                                s.speak_reply_if_enabled_for(super::VoiceScope::Session(sid_for_save.clone()), &rem);
                            }
                        }
                        super::chat_prompt::drain_session_followup_queue(s, &sid_for_save);
                        s.maybe_auto_compact_on_turn_end(&sid_for_save);
                        true
                    });
                });
            } else {
                let _ = watchman_engine::register_session_app_grant(&session_id, &cwd);
                let mut req = watchman_engine::HarnessTurnRequest {
                    session_id: session_id.clone(),
                    agent: agent.clone(),
                    model: model.clone(),
                    effort,
                    account_id,
                    cwd,
                    prompt: agent_prompt,
                    memory_block: None,
                    proxy_level: proxy_lv,
                    planning,
                    provider_session_id,
                    skip_memory_record: is_blank_new_project,
                };
                let src_label = norm_agent.clone();
                let _ = rune::task::spawn("watchman-session-cli", move || {
                    let is_new_project_setup = is_blank_new_project
                        || (watchman_engine::orch_folder_kind(&cwd_for_mem) == "new"
                            && !watchman_engine::orch_roadmap_setup_done(&cwd_for_mem));
                    let intake = if is_new_project_setup {
                        watchman_engine::app_log_line(
                            "session.new_project.zero_memory",
                            &format!("sid={sid_for_save} cwd={cwd_for_mem}"),
                        );
                        super::chat_prompt::SessionIntakeOutcome::Envelope(None)
                    } else {
                        let _ = watchman_engine::inmem_run_begin(&sid_for_save, &cwd_for_mem);
                        super::chat_prompt::run_session_haru_intake(
                            &sid_for_save,
                            &cwd_for_mem,
                            &prompt_for_mem,
                            planning,
                            research_on,
                        )
                    };
                    if let super::chat_prompt::SessionIntakeOutcome::DirectAnswer {
                        text: direct_text,
                        model: direct_model,
                    } = intake
                    {
                        let elapsed = started.elapsed().as_secs_f32();
                        let now_s = watchman_engine::current_unix_ms() / 1000;
                        let _ = watchman_engine::save_session_messages_batch(
                            &sid_for_save,
                            &cwd_for_mem,
                            None,
                            &[
                                watchman_engine::BatchMessage { id: format!("{turn_id}-u"), role: "user".into(), content: prompt_for_mem.clone(), timestamp: now_s },
                                watchman_engine::BatchMessage { id: format!("{turn_id}-a"), role: "assistant".into(), content: direct_text.clone(), timestamp: now_s },
                            ],
                        );
                        super::chat_prompt::spawn_session_compact_state_sync(
                            sid_for_save.clone(),
                            cwd_for_mem.clone(),
                            direct_text.clone(),
                            Vec::new(),
                        );
                        handle.update_if(move |s, _| {
                            let active_id = s.sessions.get(s.active_session).map(|x| x.id.clone());
                            if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_for_save) {
                                if sess.turn_gen != turn_gen { return false; }
                                sess.busy = false;
                                sess.active_activity.clear();
                                sess.status_done = active_id.as_deref() != Some(sess.id.as_str());
                                if let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                    turn.pending = false;
                                    turn.work_open = false;
                                    turn.duration = format!("{elapsed:.1}s");
                                    turn.work_summary = format!("Haru direct answer ({elapsed:.1}s)");
                                    turn.metrics_tooltip = format!("Haru direct · {direct_model}");
                                    turn.assistant_markdown = direct_text.clone();
                                    persist_session_local(sess);
                                }
                            }
                            let spoken = watchman_engine::without_reply_topic(&direct_text, false);
                            s.speak_reply_if_enabled_for(super::VoiceScope::Session(sid_for_save.clone()), &spoken);
                            super::chat_prompt::drain_session_followup_queue(s, &sid_for_save);
                            true
                        });
                        return;
                    }
                    let intake_env = match intake {
                        super::chat_prompt::SessionIntakeOutcome::Envelope(env) => env,
                        super::chat_prompt::SessionIntakeOutcome::DirectAnswer { .. } => None,
                    };
                    // 0 memory calls on brand-new projects (nothing in memory yet):
                    let mem_pkt = (!is_new_project_setup && needs_memory_prime).then(|| {
                        watchman_engine::fetch_session_memory_with_context(
                            &cwd_for_mem,
                            &prompt_for_mem,
                            Some(&sid_for_save),
                            req.provider_session_id.as_deref(),
                            &linked_topics,
                            &src_label,
                        )
                    });
                    let mem_primed_ok = mem_pkt.as_ref().is_some_and(|p| !p.text.trim().is_empty());
                    let mut combined_mem = mem_pkt
                        .as_ref()
                        .map(|p| p.text.trim().to_string())
                        .filter(|s| !s.is_empty());
                    if !is_blank_new_project
                        && needs_memory_prime
                        && let Some(cli_exe) = watchman_engine::resolve_watchman_control_cli_path()
                    {
                        let tools_blk = watchman_engine::watchman_tools_instructions(&cli_exe, &norm_agent);
                        combined_mem = Some(match combined_mem {
                            Some(m) => format!("{m}\n\n{tools_blk}"),
                            None => tools_blk,
                        });
                    }
                    // New-project setup uses Inmem's native `new_project.rs` hook (0 memory calls).
                    if !is_new_project_setup
                        && let Some(tb_blk) = watchman_engine::build_active_task_blackboard_prompt(&cwd_for_mem)
                    {
                        combined_mem = Some(match combined_mem {
                            Some(m) => format!("{m}\n\n{tb_blk}"),
                            None => tb_blk,
                        });
                    }
                    let h_res = handle.clone();
                    let sid_res = sid_for_save.clone();
                    let (aug, research_err) = super::session_orch::augment_session_prompt(
                        &req.prompt,
                        &cwd_for_mem,
                        &prompt_for_mem,
                        planning,
                        operator_now,
                        research_on,
                        whiteboard_on,
                        live_narration,
                        move |status| {
                            let sid_s = sid_res.clone();
                            h_res.update_if(move |s, _| {
                                if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_s)
                                    && sess.turn_gen == turn_gen
                                {
                                    sess.active_activity = status;
                                    return true;
                                }
                                false
                            });
                        },
                    );
                    if let Some(err_txt) = research_err {
                        handle.update_if(move |s, _| {
                            s.push_notice(
                                NoticeKind::Warning,
                                "Research failed, sending without it",
                                Some(err_txt),
                                Some("research"),
                            );
                            true
                        });
                    }
                    req.prompt = aug;
                    if let Some(ref env) = intake_env {
                        req.prompt.push_str(env);
                    }
                    req.memory_block = combined_mem;
                    let mem_proj = mem_pkt.as_ref().and_then(|p| p.project.clone());
                    let mem_topics = mem_pkt.as_ref().map(|p| p.topics.clone());
                    let cb_handle = handle.clone();
                    let cb_sid = sid_for_save.clone();
                    let prev_psid_cap = req.provider_session_id.clone();
                    let run_events_acc = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
                    let tool_caps_acc = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
                    let re_cb = std::sync::Arc::clone(&run_events_acc);
                    let tc_cb = std::sync::Arc::clone(&tool_caps_acc);
                    let model_cb = req.model.clone();
                    let (res, used_fb) = super::session_fallback::run_cli_turn_with_fallback(
                        &req,
                        &fallback_hops,
                        &handle,
                        &sid_for_save,
                        turn_gen,
                        turn_id,
                        move |ev| {
                            super::session_fallback::record_cli_stream_memory_event(&ev, &re_cb, &tc_cb, &model_cb);
                            let sid_ev = cb_sid.clone();
                            cb_handle.update_if(move |s, _| {
                                apply_harness_event(s, &sid_ev, turn_gen, turn_id, ev);
                                true
                            });
                        },
                    );
                    let crossed_provider = used_fb.as_ref().is_some_and(|fb| !fb.same_provider);
                    let mut wb_run: Option<watchman_engine::WhiteboardRunResult> = None;
                    let mut wb_stripped = false;
                    let res = res.map(|mut out| {
                        let (wb_calls, cleaned) = watchman_engine::extract_whiteboard_calls(&out.text);
                        if !wb_calls.is_empty() {
                            wb_stripped = true;
                            wb_run = Some(watchman_engine::run_whiteboard_calls(&wb_calls));
                            out.text = if cleaned.trim().is_empty() { "Drawn on the Whiteboard.".into() } else { cleaned };
                        }
                        out
                    });
                    let elapsed = started.elapsed().as_secs_f32();
                    let collected_re = run_events_acc.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default();
                    let collected_tc = tool_caps_acc.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default();
                    let cap_accepted = match &res {
                        Ok(out) => {
                            watchman_engine::app_log_line("session.done", &format!("sid={sid_for_save} turn={turn_id} agent={src_label} secs={elapsed:.2} chars={}", out.text.len()));
                            if is_blank_new_project {
                                None
                            } else {
                                super::session_fallback::settle_cli_turn_memory(
                                    &sid_for_save, &src_label, &cwd_for_mem, mem_proj.as_deref(),
                                    turn_id, &prompt_for_mem, &out.text, &out.model,
                                    out.conversation_id.as_deref(), prev_psid_cap.as_deref(),
                                    capture_seq, collected_re, collected_tc,
                                )
                            }
                        }
                        Err(e) => {
                            watchman_engine::app_log_line("session.err", &format!("sid={sid_for_save} turn={turn_id} agent={src_label} secs={elapsed:.2} err={e}"));
                            if !is_blank_new_project {
                                let _ = watchman_engine::inmem_run_close(&sid_for_save, &src_label, &collected_re);
                            }
                            None
                        }
                    };
                    handle.update_if(move |s, _| {
                        super::session_orch::apply_wb_run_result(s, wb_run);
                        let active_id = s.sessions.get(s.active_session).map(|x| x.id.clone());
                        let mut should_refresh_ws = false;
                        let mut reply_to_speak: Option<String> = None;
                        let mut settled_files: Vec<String> = Vec::new();
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_for_save) {
                            if sess.turn_gen != turn_gen { return false; }
                            sess.busy = false;
                            sess.active_activity.clear();
                            if let Some(p) = mem_proj { sess.memory_project = Some(p); }
                            if let Some(t) = mem_topics { sess.memory_topics = t; }
                            if mem_primed_ok && res.is_ok() { sess.memory_primed_agent = Some(src_label.clone()); }
                            if let Some(acc) = cap_accepted && acc > sess.capture_seq { sess.capture_seq = acc; }
                            if let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                                turn.pending = false;
                                turn.duration = format!("{elapsed:.1}s");
                                match res {
                                    Ok(out) => {
                                        should_refresh_ws = !sess.edited_files.is_empty();
                                        sess.cache_warm = true;
                                        sess.cache_last_used_ms = watchman_engine::current_unix_ms();
                                        sess.cache_spell_acted = false;
                                        sess.status_done = active_id.as_deref() != Some(sess.id.as_str());
                                        if !crossed_provider
                                            && let Some(cid) = out.conversation_id
                                        {
                                            sess.provider_session_id = Some(cid);
                                        }
                                        if wb_stripped || (turn.assistant_markdown.is_empty() && !out.text.is_empty()) {
                                            turn.assistant_markdown = out.text;
                                        }
                                        if planning && watchman_engine::is_reviewable_plan(&turn.assistant_markdown) {
                                            sess.pending_plan = Some(super::SessionPlanPreview {
                                                id: format!("plan-{turn_id}"),
                                                title: watchman_engine::extract_plan_title(&turn.assistant_markdown),
                                                markdown: turn.assistant_markdown.clone(),
                                                approved: false,
                                            });
                                        }
                                        for sub in &mut turn.subagents { sub.active = false; }
                                        sess.subagents = turn.subagents.clone();
                                        for ph in &mut turn.phases { ph.active = false; }
                                        turn.work_open = false;
                                        turn.work_summary = format!("Worked for {elapsed:.1}s");
                                        if out.input_tokens > 0 || out.output_tokens > 0 {
                                            turn.metrics_tooltip = format!("{} in / {} out tokens · {}", out.input_tokens, out.output_tokens, out.model);
                                        }
                                        reply_to_speak = Some(turn.assistant_markdown.clone());
                                        settled_files = sess.edited_files.clone();
                                        persist_session_local(sess);
                                    }
                                    Err(err) => {
                                        super::session_fallback::clear_live_tts_buffer(&sid_for_save, turn_id);
                                        for sub in &mut turn.subagents {
                                            if sub.active { sub.active = false; sub.failed = true; sub.open = true; }
                                        }
                                        sess.subagents = turn.subagents.clone();
                                        turn.work_open = false;
                                        let (ntitle, ndetail) = super::chat_prompt::chat_failure_message(&src_label, &err);
                                        turn.work_summary = ntitle.clone();
                                        if turn.assistant_markdown.trim().is_empty() {
                                            turn.assistant_markdown = format!("**{ntitle}:** {ndetail}");
                                        }
                                        persist_session_local(sess);
                                        s.push_notice(NoticeKind::Error, ntitle, Some(ndetail), Some(src_label.as_str()));
                                    }
                                }
                            }
                        }
                        if should_refresh_ws { s.refresh_workspace_sidebar(); }
                        if let Some(txt) = reply_to_speak {
                            s.run_post_turn_desktop_hooks(
                                sid_for_save.clone(),
                                turn_id,
                                cwd_for_mem.clone(),
                                prompt_for_mem.clone(),
                                txt.clone(),
                            );
                            super::chat_prompt::spawn_session_compact_state_sync(
                                sid_for_save.clone(),
                                cwd_for_mem.clone(),
                                txt.clone(),
                                settled_files,
                            );
                            if let Some(h) = s.app_handle.clone() {
                                let ag = s.sessions.iter().find(|x| x.id == sid_for_save).map(|x| x.agent.clone()).unwrap_or_default();
                                super::session_fallback::spawn_roadmap_turn_end_check(
                                    h, cwd_for_mem.clone(), sid_for_save.clone(), ag, txt.clone(), false, roadmap_on,
                                );
                            }
                            let spoken = watchman_engine::without_reply_topic(&txt, false);
                            if let Some(rem) = super::session_fallback::flush_live_tts_remainder(&sid_for_save, turn_id, &spoken) {
                                s.speak_reply_if_enabled_for(super::VoiceScope::Session(sid_for_save.clone()), &rem);
                            }
                        }
                        super::chat_prompt::drain_session_followup_queue(s, &sid_for_save);
                        s.maybe_auto_compact_on_turn_end(&sid_for_save);
                        true
                    });
                });
            }
        } else if let Some(sess) = self.sessions.get_mut(sess_idx) {
            sess.busy = false;
        }
    }

    /// Saves & verifies a structured session handoff (`POST /v1/memory/handoff` + readback)
    /// BEFORE clearing/compacting context so the next turn re-primes fresh `<incord_memory>`.
    pub fn compact_or_clear_session(&mut self, sess_idx: usize, is_clear: bool) {
        let fallback_cwd = self.active_workspace_cwd();
        let has_app = self.app_handle.is_some();
        let Some(sess) = self.sessions.get_mut(sess_idx) else {
            return;
        };
        let cwd = if sess.project_path.is_empty() { fallback_cwd } else { sess.project_path.clone() };
        let sid = sess.id.clone();
        let psid = sess.provider_session_id.clone();
        let title = sess.title.clone();
        let files = sess.edited_files.clone();
        let topics = sess.memory_topics.clone();
        let (last_prompt, last_reply) = sess
            .turns
            .iter()
            .rev()
            .find(|t| !t.assistant_markdown.trim().is_empty())
            .map(|t| (t.user_prompt.clone(), t.assistant_markdown.clone()))
            .unwrap_or_default();
        let occasion = if is_clear { "cleared" } else { "compacted" };
        sess.memory_primed_agent = None;
        sess.cache_warm = false;
        sess.cache_last_used_ms = 0;
        sess.cache_spell_acted = true;
        sess.context_tokens = 0;
        sess.context_pct = 0;
        if is_clear {
            sess.provider_session_id = None;
        }
        if has_app {
            persist_session_local(sess);
        }
        self.push_notice(
            NoticeKind::Info,
            if is_clear { "Session context cleared (verifying handoff)" } else { "Session compacted (verifying handoff)" },
            Some("Next turn will continue fresh from Inmem session memory.".into()),
            Some("inmem"),
        );
        if let Some(handle) = self.app_handle.clone() {
            let sid_clr = sid.clone();
            let cwd_clr = cwd.clone();
            std::thread::spawn(move || {
                let _ = watchman_engine::clear_station_ram_state(&sid_clr, &cwd_clr);
            });
            super::session_fallback::spawn_verified_handoff_for_session(
                handle, cwd, sid, psid, occasion, title, last_prompt, last_reply, files, topics,
            );
        }
    }

    /// Restores every undoable file edited by `sess_idx` back to its pre-edit checkpoint snapshot.
    pub fn undo_session_changes(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((sid, cwd)) = self.sessions.get(sess_idx).map(|sess| {
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            (sess.id.clone(), cwd)
        }) else {
            return;
        };
        match watchman_engine::checkpoint_undo_all(&sid, &cwd) {
            Ok(restored) => {
                if let Some(sess) = self.sessions.get_mut(sess_idx) {
                    sess.edited_files.clear();
                    sess.review_open = false;
                    if self.app_handle.is_some() {
                        persist_session_local(sess);
                    }
                }
                self.push_notice(
                    NoticeKind::Success,
                    format!(
                        "Undid {restored} {}",
                        if restored == 1 { "file" } else { "files" }
                    ),
                    Some("Restored files from the session checkpoint.".into()),
                    Some("checkpoint"),
                );
                self.refresh_engines();
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Undo unavailable",
                    Some(err),
                    Some("checkpoint"),
                );
            }
        }
    }

    /// Keeps/accepts all file edits recorded for `sess_idx` and clears its checkpoint snapshots.
    pub fn keep_session_changes(&mut self, sess_idx: usize) {
        let Some(sid) = self.sessions.get(sess_idx).map(|sess| sess.id.clone()) else {
            return;
        };
        match watchman_engine::checkpoint_keep_all(&sid) {
            Ok(()) => {
                if let Some(sess) = self.sessions.get_mut(sess_idx) {
                    sess.edited_files.clear();
                    sess.review_open = false;
                    if self.app_handle.is_some() {
                        persist_session_local(sess);
                    }
                }
                self.push_notice(
                    NoticeKind::Info,
                    "Kept session changes",
                    Some("Temporary checkpoint snapshots were cleared.".into()),
                    Some("checkpoint"),
                );
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Could not clear checkpoint",
                    Some(err),
                    Some("checkpoint"),
                );
            }
        }
    }

    // Cache guard & threshold auto-compact methods live in `session_hooks.rs` to keep file size < 2000 lines.

    pub fn new_chat(&mut self) {
        let id = format!("chat-{}", self.next_id);
        self.next_id += 1;
        let (today, _) = watchman_engine::current_date_and_slot();
        let now_unix = watchman_engine::current_unix_ms() / 1000;
        let ws_id = self.uma.active_workspace_id.clone();
        self.chat_threads.insert(
            0,
            ChatThread {
                id,
                title: "New chat".into(),
                subtitle: "UMA Assistant".into(),
                workspace_id: ws_id,
                day_key: today,
                is_daily: false,
                updated_at_unix: now_unix,
                messages: Vec::new(),
            },
        );
        self.active_chat = 0;
        self.navigate(Page::Chat);
    }

    pub fn send_chat(&mut self) {
        super::chat_prompt::send_chat_impl(self);
    }

    /// Auto-starts local `inmem :9180` in the background on launch, restores saved local
    /// sessions, then pulls live snapshot + usage.
    pub fn bootstrap_engines(&mut self) {
        for saved in watchman_engine::load_local_sessions() {
            if self.sessions.iter().any(|s| s.id == saved.id) {
                continue;
            }
            let turns = saved
                .turns
                .into_iter()
                .map(|t| SessionTurn {
                    id: t.id,
                    agent: t.agent,
                    model: t.model,
                    user_prompt: t.user_prompt,
                    attachments: Vec::new(),
                    work_summary: t.work_summary,
                    work_open: false,
                    phases: Vec::new(),
                    subagents: Vec::new(),
                    assistant_markdown: t.assistant_markdown,
                    pending: false,
                    timestamp: t.timestamp,
                    duration: t.duration,
                    metrics_tooltip: String::new(),
                    copied: false,
                })
                .collect();
            self.sessions.push(SessionRecord {
                id: saved.id,
                title: saved.title,
                agent: saved.agent,
                model: saved.model,
                project_path: saved.project_path,
                branch: saved.branch,
                updated: saved.updated,
                busy: false,
                status_done: false,
                active_activity: String::new(),
                provider_session_id: saved.provider_session_id,
                memory_primed_agent: None,
                memory_project: saved.memory_project,
                memory_topics: saved.memory_topics,
                capture_seq: saved.capture_seq,
                context_pct: 0,
                context_tokens: 0,
                cache_last_used_ms: 0,
                cache_spell_acted: false,
                cache_warm: false,
                review_open: false,
                edited_files: saved.edited_files,
                subagents: Vec::new(),
                turns,
                operator_enabled: false,
                saved_drafts: Vec::new(),
                pending_plan: None,
                orch_proposal: None,
                orch_run: None,
                turn_gen: 0,
                is_new_project: false,
            });
        }
        self.reconcile_restored_turn_ids();
        if self.app_handle.is_none() {
            return;
        }
        self.start_boot_gate();
    }

    pub fn refresh_usage(&mut self) {
        if self.usage_polling {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        self.usage_polling = true;
        let _ = rune::task::spawn("watchman-usage-poll", move || {
            let snap = watchman_engine::poll_footer_usage();
            handle.update_if(move |s, _| {
                s.usage_polling = false;
                s.footer_usage = snap;
                true
            });
        });
    }

    /// Starts the real 4-second OS CPU / GPU / RAM background sampler (exact `SystemResourceMeter.tsx` cadence).
    pub fn start_resource_monitor(&self) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let _ = rune::task::spawn("watchman-sys-resources", move || {
            loop {
                let sample = watchman_engine::sample_system_resources();
                handle.update_if(move |s, _| {
                    s.resources = Some(sample);
                    true
                });
                std::thread::sleep(std::time::Duration::from_secs(4));
            }
        });
    }

    pub fn refresh_engines(&mut self) {
        if self.engine_polling {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let active_cwd = self.current_project().map(|p| p.path.clone());
        self.engine_polling = true;
        let _ = rune::task::spawn("watchman-engine-poll", move || {
            let snap = watchman_engine::poll_snapshot(active_cwd.as_deref());
            handle.update_if(move |s, _| {
                s.engine_polling = false;
                let was_online = s.engine.inmem.online;
                let prev_agents = std::mem::take(&mut s.engine.agents);
                let prev_active = s.current_project().map(|p| p.path.clone());
                s.engine = snap;
                s.reconcile_live_projects(prev_active.as_deref());
                if s.engine.inmem.online && s.engine.agents.is_empty() && !prev_agents.is_empty() {
                    s.engine.agents = prev_agents;
                }

                if let Some(lv) = s.engine.proxy_level {
                    s.proxy_level = ProxyLevel::from_u8(lv);
                }

                // Auto-select the user's configured default CLI first (never silently falling into
                // `incode` or another CLI when the user's default CLI is installed & signed in).
                let def_pref = s.providers.snapshot.prefs.default_harness.trim().to_string();
                let should_auto_pick = s.selected_agent.is_empty()
                    || s.provider_unavailable_reason(&s.selected_agent).is_some()
                    || (Self::normalize_provider_id(&s.selected_agent) == "incode"
                        && !def_pref.is_empty()
                        && Self::normalize_provider_id(&def_pref) != "incode"
                        && s.provider_unavailable_reason(&def_pref).is_none());
                if should_auto_pick {
                    if !def_pref.is_empty() && s.provider_unavailable_reason(&def_pref).is_none() {
                        s.selected_agent = def_pref;
                        s.selected_model.clear();
                    } else if let Some(cli) = s.engine.active_cli.clone()
                        && s.provider_unavailable_reason(&cli).is_none()
                    {
                        s.selected_agent = cli;
                    } else if let Some(first) = s
                        .engine
                        .agents
                        .iter()
                        .find(|a| {
                            a.installed
                                && Self::normalize_provider_id(&a.name) != "incode"
                                && s.provider_unavailable_reason(&a.name).is_none()
                        })
                        .or_else(|| {
                            s.engine
                                .agents
                                .iter()
                                .find(|a| a.installed && s.provider_unavailable_reason(&a.name).is_none())
                        })
                    {
                        s.selected_agent = first.name.clone();
                        s.selected_model.clear();
                    }
                }
                if s.selected_model.is_empty()
                    || s.model_disabled_reason(&s.selected_agent, Some(&s.selected_model))
                        .is_some()
                {
                    let sel_norm = Self::normalize_provider_id(&s.selected_agent);
                    if let Some(prov_name) = s
                        .engine
                        .agents
                        .iter()
                        .find(|a| {
                            a.name == s.selected_agent
                                || Self::normalize_provider_id(&a.name) == sel_norm
                        })
                        .filter(|a| s.provider_unavailable_reason(&a.name).is_none())
                        .map(|a| a.name.clone())
                        && let Some(m) = s.default_model_for_provider(&prov_name)
                    {
                        s.selected_model = m;
                    }
                    if s.is_orchestration_active() && !s.selected_agent.is_empty() {
                        let ag = s.selected_agent.clone();
                        s.apply_orch_planner_default_for_agent(&ag);
                    }
                }

                // Note: Do NOT inject `s.engine.sessions` (`GET /v1/memory/sessions` background CLI /
                // agent memory records) into `s.sessions`! Watchman's Workspace sidebar strictly
                // owns Watchman chat sessions (`sessions/*.json` + created sessions), matching
                // original `D:\Projects\watchman` 1:1. Injecting `inmem` memory-log sessions here
                // resurrected deleted sessions on every poll and leaked external CLI sessions into
                // the Workspace sidebar.

                // Auto-bind an initial empty unbound startup tab/session (`session-0`) to the
                // first live project once projects hydrate so it belongs to that project cleanly.
                if let Some(proj) = s.current_project().cloned()
                    && !proj.path.trim().is_empty()
                    && s.ws_tabs.tabs.len() == 1
                    && s.ws_tabs.tabs[0].project_path.trim().is_empty()
                    && s.ws_tabs.tabs[0]
                        .session_id
                        .as_deref()
                        .and_then(|sid| s.sessions.iter().find(|x| x.id == sid))
                        .is_some_and(|x| x.turns.is_empty() && !x.busy && !x.is_new_project)
                {
                    let proj_name = s.project_display_name(&proj);
                    s.ws_tabs.tabs[0].project_path = proj.path.clone();
                    s.ws_tabs.tabs[0].project_name = proj_name;
                    if let Some(sid) = s.ws_tabs.tabs[0].session_id.clone()
                        && let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid)
                    {
                        sess.project_path = proj.path.clone();
                        if sess.branch.is_empty() {
                            sess.branch = proj.branch.clone();
                        }
                    }
                }

                // Surface single offline notification in unified NoticeStack (never inline text walls!)
                if !s.engine.inmem.online && !s.offline_notified {
                    s.offline_notified = true;
                    s.push_notice(
                        NoticeKind::Offline,
                        "Local inmem engine offline",
                        s.engine.inmem.error.clone(),
                        Some("inmem :9180"),
                    );
                } else if s.engine.inmem.online && !was_online {
                    s.offline_notified = false;
                    s.notices.retain(|n| n.kind != NoticeKind::Offline);
                }

                // Surface any real pending owner approval cards in NoticeStack
                for card in s.engine.pending_approvals.clone() {
                    let already = s.notices.iter().any(|n| n.title == card.title);
                    if !already {
                        s.push_notice(
                            NoticeKind::Approval,
                            card.title,
                            Some(card.detail),
                            Some("guard"),
                        );
                    }
                }

                let target_cwd = s.active_workspace_cwd();
                if !target_cwd.is_empty() && s.ws.loaded_cwd != target_cwd && !s.ws.loading {
                    s.refresh_workspace_sidebar();
                }

                true
            });
        });
    }

    /// Copies a Session turn's assistant markdown to the OS clipboard and marks `copied = true`.
    pub fn copy_session_turn_response(&mut self, sess_idx: usize, turn_idx: usize) {
        let Some(sess) = self.sessions.get_mut(sess_idx) else {
            return;
        };
        let Some(tr) = sess.turns.get_mut(turn_idx) else {
            return;
        };
        let cleaned_reply = watchman_engine::without_reply_topic(&tr.assistant_markdown, false);
        let payload = if !cleaned_reply.trim().is_empty() {
            cleaned_reply
        } else if !tr.work_summary.trim().is_empty() {
            tr.work_summary.clone()
        } else {
            tr.user_prompt.clone()
        };
        tr.copied = true;
        let len = payload.len();
        std::thread::spawn(move || {
            let _ = watchman_engine::write_clipboard_text(&payload);
        });
        self.push_notice(
            NoticeKind::Success,
            "Copied response",
            Some(format!("{len} chars copied to clipboard.")),
            Some("session"),
        );
    }

    /// Saves a Session turn's prompt + assistant response into persistent Notes (`notes.json`).
    pub fn save_session_turn_to_notes(&mut self, sess_idx: usize, turn_idx: usize) {
        let Some(sess) = self.sessions.get(sess_idx) else {
            return;
        };
        let Some(tr) = sess.turns.get(turn_idx) else {
            return;
        };
        let prompt_clean = tr.user_prompt.trim();
        let title_raw = if prompt_clean.is_empty() {
            format!("Session Note · {}", sess.title)
        } else {
            prompt_clean.chars().take(64).collect::<String>()
        };
        let title = title_raw.replace('\n', " ");
        let cleaned_reply = watchman_engine::without_reply_topic(&tr.assistant_markdown, false);
        let body = format!(
            "# {}\n\n> Session: `{}` · Model: `{}`\n\n## Prompt\n\n{}\n\n## Response\n\n{}\n",
            title,
            sess.title,
            if tr.model.is_empty() {
                tr.agent.as_str()
            } else {
                tr.model.as_str()
            },
            tr.user_prompt.trim(),
            cleaned_reply.trim(),
        );
        let project = if !sess.project_path.trim().is_empty() {
            sess.project_path.clone()
        } else {
            self.active_workspace_cwd()
        };
        let tags = vec!["session".to_string(), "response".to_string()];
        match watchman_engine::save_note_full(None, &title, &body, false, &project, &tags, false) {
            Ok(saved) => {
                self.host.notes = watchman_engine::load_notes();
                self.mem.selected_note_id = Some(saved.id);
                self.push_notice(
                    NoticeKind::Success,
                    "Saved to Notes",
                    Some(format!("Created note \"{}\" in Notes.", saved.title)),
                    Some("notes"),
                );
            }
            Err(err) => {
                self.push_notice(
                    NoticeKind::Error,
                    "Save to Notes failed",
                    Some(err),
                    Some("notes"),
                );
            }
        }
    }

    /// Loads a structured second-opinion review prompt for a Session turn into the composer
    /// and opens the Model Picker so the user can choose a different model to review it.
    pub fn ask_second_opinion_for_turn(&mut self, sess_idx: usize, turn_idx: usize) {
        let Some(sess) = self.sessions.get(sess_idx) else {
            return;
        };
        let Some(tr) = sess.turns.get(turn_idx) else {
            return;
        };
        let prev_model = if tr.model.is_empty() {
            tr.agent.as_str()
        } else {
            tr.model.as_str()
        };
        let cleaned_reply = watchman_engine::without_reply_topic(&tr.assistant_markdown, false);
        let excerpt: String = cleaned_reply.trim().chars().take(1_600).collect();
        let review_prompt = format!(
            "Second opinion request — please independently verify and critique the answer below from {prev_model}.\n\nOriginal question:\n{}\n\nPrevious answer:\n{}\n\nPoint out any bugs, missing edge cases, or better approaches.",
            tr.user_prompt.trim(),
            excerpt,
        );
        self.session_input = TextEdit::new(&review_prompt);
        self.active_popover = Some(super::SessionPopover::Model);
        self.push_notice(
            NoticeKind::Info,
            "Second opinion ready",
            Some(format!(
                "Pick another model to review {prev_model}'s response, then press Send."
            )),
            Some("session"),
        );
    }
}

pub(crate) fn persist_session_local(sess: &SessionRecord) {
    let rec = watchman_engine::SavedSessionRecord {
        id: sess.id.clone(),
        title: sess.title.clone(),
        agent: sess.agent.clone(),
        model: sess.model.clone(),
        project_path: sess.project_path.clone(),
        branch: sess.branch.clone(),
        updated: sess.updated.clone(),
        provider_session_id: sess.provider_session_id.clone(),
        memory_project: sess.memory_project.clone(),
        memory_topics: sess.memory_topics.clone(),
        edited_files: sess.edited_files.clone(),
        updated_at_secs: 0,
        capture_seq: sess.capture_seq,
        turns: sess
            .turns
            .iter()
            .map(|t| watchman_engine::SavedSessionTurn {
                id: t.id,
                agent: t.agent.clone(),
                model: t.model.clone(),
                user_prompt: t.user_prompt.clone(),
                work_summary: t.work_summary.clone(),
                assistant_markdown: t.assistant_markdown.clone(),
                timestamp: t.timestamp.clone(),
                duration: t.duration.clone(),
            })
            .collect(),
    };
    let _ = watchman_engine::save_local_session(rec.clone());
    super::session_fallback::index_persisted_session(&rec);
}

pub(crate) use super::session_hooks::apply_harness_event;

#[cfg(test)]
mod compact_reset_tests {
    use super::*;

    #[test]
    fn compact_or_clear_resets_cache_and_context_counters() {
        let mut s = WatchmanState::default();
        s.sessions.push(SessionRecord {
            id: "s-cmp".into(),
            cache_warm: true,
            cache_last_used_ms: 123_456,
            context_tokens: 120_000,
            context_pct: 90,
            ..SessionRecord::default()
        });
        s.compact_or_clear_session(0, false);
        assert!(!s.sessions[0].cache_warm);
        assert_eq!(s.sessions[0].context_tokens, 0);
        assert_eq!(s.sessions[0].context_pct, 0);
    }
}
