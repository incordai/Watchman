//! Desktop background hooks (`useSessionTitles.ts`, `useUsageLimitResume.ts`, `replyAsks.ts`,
//! `updateNotice.ts`, and desktop `/v1/link/local` relay bridge startup).

#![forbid(unsafe_code)]

use std::sync::atomic::{AtomicBool, Ordering};

use watchman_engine::{
    check_watchman_release_update, detect_reply_question, generate_local_session_title,
    raise_reply_ask_card, start_link_local_bridge,
};
use watchman_kit::NoticeKind;

use super::WatchmanState;

static STARTUP_HOOKS_STARTED: AtomicBool = AtomicBool::new(false);

impl WatchmanState {
    /// Runs once on desktop startup (`on_ready`):
    /// 1. Starts the loopback `/v1/link/local` WebSocket bridge to `inmem` so remote paired phones work.
    /// 2. Checks GitHub Releases once off-thread (`updateNotice.ts`) and notifies when a newer version is out.
    pub fn start_desktop_background_hooks_once(&mut self) {
        if STARTUP_HOOKS_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        start_link_local_bridge();
        let _ = watchman_engine::ensure_control_host_started();
        // Warm loopback memory/provider connection pools asynchronously on boot (Wave 6).
        watchman_engine::prewarm_provider_endpoints_async();

        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        super::session_channels::install_desktop_app_tool_dispatcher(handle.clone());
        let _ = rune::task::spawn("watchman-startup-update-check", move || {
            if let Ok(res) = check_watchman_release_update(env!("CARGO_PKG_VERSION"))
                && res.update_available
                && let Some(latest) = res.latest_version.clone()
            {
                handle.update_if(move |s, _| {
                    s.general.update_result = Some(res);
                    s.push_notice(
                        NoticeKind::Info,
                        format!("Watchman {latest} is available"),
                        Some("Open Settings › General › About to review What's New and update.".into()),
                        Some("update"),
                    );
                    true
                });
            }
        });
    }

    /// Switches a provider's active account from `UsageLimitAccountPicker` AND immediately
    /// retries the interrupted turn (`useUsageLimitResume.ts` 1:1).
    pub fn switch_account_and_resume_session(&mut self, provider: &str, account_id: &str) {
        self.providers_set_default_account(provider, account_id);
        let prompt_to_retry = self.current_session().and_then(|sess| {
            if sess.busy {
                return None;
            }
            sess.turns.last().map(|t| t.user_prompt.clone())
        });
        if let Some(prompt) = prompt_to_retry
            && !prompt.trim().is_empty()
        {
            self.session_input = rune::TextEdit::new(prompt);
            self.send_session_turn();
        }
    }

    /// Post-turn desktop hooks (`replyAsks.ts` + `useSessionTitles.ts`):
    /// 1. If the finished reply ends with a prose decision question, raises a `continuation` owner
    ///    decision card so the proxy or paired phone can answer it.
    /// 2. If this was the first turn and the session still has a raw/placeholder title, generates a
    ///    crisp 3–8 word title off-thread via Incord Mini (`generate_local_session_title`).
    pub fn run_post_turn_desktop_hooks(
        &mut self,
        session_id: String,
        turn_id: u64,
        cwd: String,
        user_prompt: String,
        assistant_reply: String,
    ) {
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        let (is_first_turn, prov_sid, popups_on, is_blank_new) = self
            .sessions
            .iter()
            .find(|x| x.id == session_id)
            .map(|sess| {
                (
                    sess.turns.len() <= 1,
                    sess.provider_session_id.clone().unwrap_or_default(),
                    self.agents_full.prefs.question_popups,
                    sess.is_new_project,
                )
            })
            .unwrap_or((false, String::new(), true, false));

        // 0. Blank New Project proposal (`[CREATE_PROJECT: name | summary]`) -> open 1:1 NewProjectDialog
        let create_prop = if is_blank_new && self.proj.new_project_dialog.is_none() {
            watchman_engine::extract_project_create_proposal(&assistant_reply)
        } else {
            None
        };
        watchman_engine::app_log_line(
            "hooks.post_turn",
            &format!(
                "sid={session_id} turn={turn_id} blank_new={is_blank_new} create_prop={} cwd={cwd}",
                create_prop.as_ref().map(|p| p.name.as_str()).unwrap_or("-")
            ),
        );
        if let Some(prop) = create_prop {
            self.open_new_project_dialog(session_id.clone(), prop.name, prop.summary);
        }

        // 1. Reply Asks (`replyAsks.ts` + `replyQuestion.ts`) — NEVER raise with parent `~/Projects`
        //    on a blank New Project session (that would auto-register `Projects` in `inmem`!).
        if !is_blank_new
            && popups_on
            && let Some(ask) = detect_reply_question(&assistant_reply)
        {
            let sid_q = session_id.clone();
            let cwd_q = cwd.clone();
            let block_id = format!("turn-{turn_id}");
            let h_ask = handle.clone();
            let _ = rune::task::spawn("watchman-reply-ask", move || {
                if let Ok(Some(token)) =
                    raise_reply_ask_card(&sid_q, &prov_sid, &cwd_q, &block_id, &ask)
                {
                    let sid_rec = sid_q.clone();
                    h_ask.update_if(move |s, _| {
                        s.session_channels.reply_ask_cards.insert(
                            token,
                            super::session_channels::PendingReplyAsk {
                                session_id: sid_rec,
                                turn_id,
                            },
                        );
                        false
                    });
                }
            });
        }

        // 2. Auto Session Title Generation (`useSessionTitles.ts` + `localJobs.ts`)
        if is_first_turn && user_prompt.trim().len() >= 12 {
            let sid_t = session_id;
            let _ = rune::task::spawn("watchman-auto-title", move || {
                if let Ok(Some(generated)) = generate_local_session_title(&user_prompt)
                    && !generated.title.trim().is_empty()
                {
                    let new_title = generated.title;
                    handle.update_if(move |s, _| {
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_t) {
                            sess.title = new_title;
                            return true;
                        }
                        false
                    });
                }
            });
        }
    }
}

fn map_tool_kind(k: watchman_engine::HarnessToolKind) -> super::ActivityKind {
    match k {
        watchman_engine::HarnessToolKind::Research => super::ActivityKind::Research,
        watchman_engine::HarnessToolKind::Edit => super::ActivityKind::Edit,
        watchman_engine::HarnessToolKind::Run => super::ActivityKind::Run,
        watchman_engine::HarnessToolKind::Agent => super::ActivityKind::Agent,
        watchman_engine::HarnessToolKind::Other => super::ActivityKind::Other,
    }
}

fn phase_title_for(kind: super::ActivityKind) -> &'static str {
    match kind {
        super::ActivityKind::Research => "Reading & searching",
        super::ActivityKind::Edit => "Editing files",
        super::ActivityKind::Run => "Running commands",
        super::ActivityKind::Agent => "Delegating",
        super::ActivityKind::Other => "Tools",
    }
}

/// Returns true when a tool step represents hidden model reasoning rather than an external tool.
/// Topic: session hooks
fn is_internal_reasoning(verb: &str, short_target: &str) -> bool {
    let v = verb.trim();
    ["think", "thinking", "reasoning"]
        .iter()
        .any(|k| v.eq_ignore_ascii_case(k))
        || ["reasoning", "thinking"]
            .iter()
            .any(|k| short_target.eq_ignore_ascii_case(k))
}

/// Formats human-readable narration for a shell/test/build command step.
/// Topic: session hooks
fn explain_run_step(verb: &str, short_target: &str, low: &str, done: bool) -> String {
    let is_test = ["test", "vitest", "pytest"].iter().any(|k| low.contains(k));
    if is_test {
        return if done {
            "Tests finished — reviewing results".into()
        } else {
            format!("Running tests ({short_target}) to verify behavior")
        };
    }
    let is_build = ["build", "cargo check", "tsc"]
        .iter()
        .any(|k| low.contains(k));
    if is_build {
        return format!("Checking build ({short_target}) to catch compile or type errors");
    }
    if !short_target.is_empty() {
        format!("Running {short_target}")
    } else {
        format!("{verb} command")
    }
}

/// Human-readable mentor explanation for live tool steps (`workNarration.ts::explainCommandDetail` 1:1).
/// Topic: session hooks
fn explain_tool_step(
    kind: super::ActivityKind,
    verb: &str,
    target: &str,
    detail: Option<&str>,
    done: bool,
    failed: bool,
) -> String {
    let short_target = target.rsplit(['/', '\\']).next().unwrap_or(target).trim();
    if is_internal_reasoning(verb, short_target) {
        return "Working…".into();
    }
    if failed {
        return if short_target.is_empty() {
            format!("{verb} hit an error — inspecting failure")
        } else {
            format!("{verb} {short_target} hit an error — checking what needs fixing")
        };
    }
    let has_target = !short_target.is_empty();
    match kind {
        super::ActivityKind::Run => {
            let low = format!("{target} {}", detail.unwrap_or("")).to_ascii_lowercase();
            explain_run_step(verb, short_target, &low, done)
        }
        super::ActivityKind::Edit if has_target => format!("Updating {short_target} to wire this change"),
        super::ActivityKind::Edit => "Updating project files".into(),
        super::ActivityKind::Research if has_target => format!("Reading {short_target} to see how the parts connect"),
        super::ActivityKind::Research => "Reading codebase to check how pieces connect".into(),
        super::ActivityKind::Agent if has_target => format!("Coordinating subagent on {short_target}"),
        super::ActivityKind::Agent => "Running helper subagent in parallel".into(),
        super::ActivityKind::Other if has_target => format!("{verb} {short_target}"),
        super::ActivityKind::Other => verb.to_string(),
    }
}

/// Applies one live harness stream event to session turns, edited files, cache state, and context usage.
/// Topic: session hooks
pub(crate) fn apply_harness_event(
    s: &mut WatchmanState,
    session_id: &str,
    turn_gen: u64,
    turn_id: u64,
    ev: watchman_engine::HarnessStreamEvent,
) {
    use watchman_engine::HarnessStreamEvent;
    let next_id = s.next_id;
    s.next_id += 1;
    let stream_tts = s.voice.hands_free || s.agent_sec.voice_prefs.read_aloud;
    let mut live_sentences: Vec<String> = Vec::new();
    {
        let Some(sess) = s.sessions.iter_mut().find(|x| x.id == session_id) else {
            return;
        };
        if sess.turn_gen != turn_gen {
            return;
        }
        let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) else {
            return;
        };
        match ev {
            HarnessStreamEvent::ConversationId(cid) => {
                sess.provider_session_id = Some(cid);
            }
            HarnessStreamEvent::TextDelta(delta) => {
                sess.cache_warm = true;
                sess.cache_last_used_ms = watchman_engine::current_unix_ms();
                sess.cache_spell_acted = false;
                turn.assistant_markdown.push_str(&delta);
                if stream_tts {
                    live_sentences =
                        super::session_fallback::push_live_tts_delta(session_id, turn_id, &delta);
                }
            }
            HarnessStreamEvent::ToolStep {
                call_id,
                kind,
                verb,
                target,
                detail,
                done,
                failed,
            } => {
                sess.cache_warm = true;
                sess.cache_last_used_ms = watchman_engine::current_unix_ms();
                sess.cache_spell_acted = false;
                let akind = map_tool_kind(kind);
                let live_explain = explain_tool_step(akind, &verb, &target, detail.as_deref(), done, failed);
                sess.active_activity = live_explain.clone();
                turn.work_summary = live_explain;
                let target_edit = done && !failed && akind == super::ActivityKind::Edit;
                if target_edit && !target.trim().is_empty()
                    && !sess.edited_files.iter().any(|p| p == &target) {
                        sess.edited_files.push(target.clone());
                    }
                let step_key = call_id
                    .bytes()
                    .fold(0u64, |acc, b| acc.wrapping_mul(31).wrapping_add(b as u64));
                let phase = if let Some(p) = turn.phases.last_mut().filter(|p| p.kind == akind) {
                    p
                } else {
                    for p in &mut turn.phases {
                        p.active = false;
                    }
                    turn.phases.push(super::ActivityPhase {
                        id: next_id,
                        kind: akind,
                        title: phase_title_for(akind).into(),
                        open: true,
                        active: true,
                        steps: Vec::new(),
                    });
                    turn.phases.last_mut().expect("just pushed")
                };
                if let Some(existing) = phase.steps.iter_mut().find(|st| st.id == step_key) {
                    existing.succeeded = !failed;
                    if let Some(d) = detail {
                        let preserve_explain = existing.verb.eq_ignore_ascii_case("explain")
                            && existing.detail_markdown.is_some()
                            && !verb.eq_ignore_ascii_case("explain");
                        if !preserve_explain {
                            existing.detail_markdown = Some(format!("```\n{d}\n```"));
                        }
                    }
                } else {
                    phase.steps.push(super::ActivityStep {
                        id: step_key,
                        kind: akind,
                        verb,
                        target,
                        stat: (!done).then(|| "…".into()),
                        detail_markdown: detail.map(|d| format!("```\n{d}\n```")),
                        expanded: false,
                        succeeded: !failed,
                    });
                }
                if done
                    && let Some(existing) = phase.steps.iter_mut().find(|st| st.id == step_key)
                    && existing.stat.as_deref() == Some("…")
                {
                    existing.stat = None;
                }
            }
            HarnessStreamEvent::FileWrite { path, done, failed } => {
                if done && !failed && !path.trim().is_empty()
                    && !sess.edited_files.iter().any(|p| p == &path)
                {
                    sess.edited_files.push(path);
                }
            }
            HarnessStreamEvent::Subagent(sub) => {
                sess.active_activity = format!("{} working", sub.name);
                if let Some(existing) = turn.subagents.iter_mut().find(|x| x.id == sub.id) {
                    existing.active = !sub.done;
                    existing.failed = sub.failed;
                    if sub.failed {
                        existing.open = true;
                    }
                } else {
                    turn.subagents.push(super::SubagentRun {
                        id: sub.id,
                        name: sub.name,
                        type_name: sub.type_name,
                        model: turn.model.clone(),
                        brief: sub.brief,
                        active: !sub.done,
                        failed: sub.failed,
                        open: sub.failed,
                        steps: Vec::new(),
                        report: None,
                    });
                }
                sess.subagents = turn.subagents.clone();
            }
            HarnessStreamEvent::Metrics {
                input_tokens,
                output_tokens,
                context_used,
            } => {
                sess.cache_warm = true;
                sess.cache_last_used_ms = watchman_engine::current_unix_ms();
                sess.cache_spell_acted = false;
                if let Some(ctx) = context_used {
                    let win_u64 = super::session_fallback::context_window_for_model(
                        &sess.agent,
                        &turn.model,
                    );
                    // Guard against cumulative multi-step billing totals leaking into single-step
                    // context occupancy (`11M / 1M` bug): only accept plausible single-step usage.
                    let clamped_ctx = if win_u64 > 0 && ctx > win_u64.saturating_mul(2) {
                        sess.context_tokens.max(win_u64)
                    } else {
                        ctx
                    };
                    sess.context_tokens = clamped_ctx;
                    let win = win_u64.max(1) as f64;
                    sess.context_pct =
                        ((clamped_ctx as f64 / win) * 100.0).round().clamp(0.0, 100.0) as u8;
                }
                turn.metrics_tooltip = format!("{input_tokens} in / {output_tokens} out · {}", turn.model);
            }
        }
    }
    for sentence in live_sentences {
        s.speak_reply_if_enabled_for(
            super::VoiceScope::Session(session_id.to_string()),
            &sentence,
        );
    }
}

impl WatchmanState {
    /// Automatically compacts (or clears with verified handoff) when a settled session crosses
    /// the high context-window watermark (>= 85% and >= 50k tokens) so Lead never hits context overflow.
    /// Topic: session cache
    pub fn maybe_auto_compact_on_turn_end(&mut self, session_id: &str) {
        if self.cache_expiry_setting == watchman_engine::CacheExpirySetting::Off {
            return;
        }
        let Some(idx) = self.sessions.iter().position(|x| x.id == session_id) else {
            return;
        };
        let should = self.sessions.get(idx).is_some_and(|sess| {
            !sess.busy
                && sess.context_tokens >= watchman_engine::LARGE_CONTEXT_TOKENS
                && sess.context_pct >= 85
        });
        if should {
            let is_clear =
                self.cache_expiry_setting == watchman_engine::CacheExpirySetting::Handoff;
            self.compact_or_clear_session(idx, is_clear);
        }
    }

    /// Evaluates prompt-cache prefix stability before sending a session turn, logging a diagnostic
    /// warning whenever the static system/tool prefix or model changes mid-session and busts cache.
    /// Topic: session cache
    pub fn record_turn_prefix_stability(
        &mut self,
        session_id: &str,
        system_prefix: &str,
        tool_defs: &str,
    ) -> Option<watchman_engine::CachePrefixStatus> {
        let sess = self.sessions.iter_mut().find(|x| x.id == session_id)?;
        // Pass provider, model, and combined static prefix to match `evaluate_prefix_stability`'s 4-arg API.
        let combined_prefix = format!("{system_prefix}\0{tool_defs}");
        let status = watchman_engine::evaluate_prefix_stability(
            &mut sess.prefix_stability,
            &sess.agent,
            &sess.model,
            &combined_prefix,
        );
        sess.last_prefix_status = Some(status.clone());
        if let watchman_engine::CachePrefixStatus::Busted { reason } = status {
            watchman_engine::app_log_line(
                "cache.prefix_bust",
                &format!(
                    "sid={} agent={} model={} reason={} busts={}",
                    sess.id, sess.agent, sess.model, reason, sess.prefix_stability.busts
                ),
            );
        }
        Some(status)
    }

    /// Minute-timer sweep matching `cacheGuard.ts` `expirySweep`: triggers auto-handoff-and-clear
    /// or auto-compact 5 minutes before the 1-hour cache expires on large contexts (>= 50k tokens),
    /// and hibernates idle sessions (>= 30 min idle with no active subagents) so their next turn
    /// resumes cleanly from Incord's compact `session/packet` instead of a cold provider transcript.
    /// Topic: session cache
    pub fn sweep_cache_guard(&mut self, now_ms: i64) {
        let mut clears = Vec::new();
        let mut compacts = Vec::new();
        let mut hibernates = Vec::new();
        for (idx, sess) in self.sessions.iter().enumerate() {
            match watchman_engine::evaluate_expiry_action(
                sess.cache_last_used_ms,
                now_ms,
                sess.context_tokens,
                sess.busy,
                self.cache_expiry_setting,
                sess.cache_spell_acted,
            ) {
                Some(watchman_engine::ExpiryActionKind::ClearWithHandoff) => clears.push(idx),
                Some(watchman_engine::ExpiryActionKind::Compact) => compacts.push(idx),
                None => {
                    let has_active_subagents = sess.subagents.iter().any(|sa| sa.active)
                        || sess.orch_run.as_ref().is_some_and(|r| r.status == "active");
                    if sess.provider_session_id.is_some()
                        && watchman_engine::should_hibernate_idle_session(
                            sess.busy,
                            has_active_subagents,
                            sess.cache_last_used_ms,
                            now_ms,
                            watchman_engine::IDLE_HIBERNATION_TTL_MS,
                        )
                    {
                        hibernates.push(idx);
                    }
                }
            }
        }
        for idx in clears {
            self.compact_or_clear_session(idx, true);
        }
        for idx in compacts {
            self.compact_or_clear_session(idx, false);
        }
        for idx in hibernates {
            if let Some(sess) = self.sessions.get_mut(idx) {
                let prev_psid = sess.provider_session_id.take();
                if let Some(ref cid) = prev_psid
                    && !cid.trim().is_empty()
                    && !sess.memory_session_ids.iter().any(|x| x == cid)
                {
                    sess.memory_session_ids.push(cid.clone());
                }
                sess.cache_warm = false;
                sess.memory_primed_agent = None;
                watchman_engine::app_log_line(
                    "session.hibernated",
                    &format!(
                        "sid={} prev_provider_sid={}",
                        sess.id,
                        prev_psid.as_deref().unwrap_or("-")
                    ),
                );
                super::session::persist_session_local(sess);
            }
        }
    }

    /// Topic: engine snapshot polling
    /// Reconciles a freshly polled engine snapshot into Watchman state, agent defaults, startup
    /// tab binding, notices, and workspace sidebar in single-responsibility phases.
    pub(crate) fn apply_engine_snapshot_poll(&mut self, snap: watchman_engine::EngineSnapshot) {
        self.engine_polling = false;
        let was_online = self.engine.inmem.online;
        let prev_agents = std::mem::take(&mut self.engine.agents);
        let prev_active = self
            .current_project()
            .map(|p| p.path.clone())
            .filter(|p| !p.trim().is_empty())
            .or_else(|| {
                // On initial launch before `engine.projects` arrives, derive the active project
                // from the restored open tab or active session so rail & session stay atomically synced.
                self.active_workspace_tab()
                    .map(|t| t.project_path.clone())
                    .filter(|p| !p.trim().is_empty())
                    .or_else(|| {
                        self.current_session()
                            .map(|s| s.project_path.clone())
                            .filter(|p| !p.trim().is_empty())
                    })
            });
        self.engine = snap;
        self.reconcile_live_projects(prev_active.as_deref());
        if self.engine.inmem.online && self.engine.agents.is_empty() && !prev_agents.is_empty() {
            self.engine.agents = prev_agents;
        }
        if let Some(lv) = self.engine.proxy_level {
            self.proxy_level = super::ProxyLevel::from_u8(lv);
        }
        self.sync_default_agent_and_model();
        self.autobind_initial_startup_tab();
        self.sync_engine_notices(was_online);
        let target_cwd = self.active_workspace_cwd();
        if !target_cwd.is_empty() && self.ws.loaded_cwd != target_cwd && !self.ws.loading {
            self.refresh_workspace_sidebar();
        }
        // Automatically hydrate Project Board findings/Insi/feed for the active project as soon
        // as `engine.projects` arrives so the sidebar badge is live on launch without opening Board.
        if !target_cwd.is_empty()
            && !self.project_board.loading
            && !watchman_engine::same_project_ref(
                &self.project_board.last_loaded_project,
                &target_cwd,
            )
        {
            self.refresh_project_board_live();
        }
    }

    /// Topic: engine snapshot polling
    /// Auto-selects the user's preferred available CLI/model when unset or unavailable.
    fn sync_default_agent_and_model(&mut self) {
        let def_pref = self.providers.snapshot.prefs.default_harness.trim().to_string();
        let should_auto_pick = self.selected_agent.is_empty()
            || self.provider_unavailable_reason(&self.selected_agent).is_some()
            || (Self::normalize_provider_id(&self.selected_agent) == "incode"
                && !def_pref.is_empty()
                && Self::normalize_provider_id(&def_pref) != "incode"
                && self.provider_unavailable_reason(&def_pref).is_none());
        if should_auto_pick {
            if !def_pref.is_empty() && self.provider_unavailable_reason(&def_pref).is_none() {
                self.selected_agent = def_pref;
                self.selected_model.clear();
            } else if let Some(cli) = self.engine.active_cli.clone()
                && self.provider_unavailable_reason(&cli).is_none()
            {
                self.selected_agent = cli;
            } else if let Some(first) = self
                .engine
                .agents
                .iter()
                .find(|a| {
                    a.installed
                        && Self::normalize_provider_id(&a.name) != "incode"
                        && self.provider_unavailable_reason(&a.name).is_none()
                })
                .or_else(|| {
                    self.engine
                        .agents
                        .iter()
                        .find(|a| a.installed && self.provider_unavailable_reason(&a.name).is_none())
                })
            {
                self.selected_agent = first.name.clone();
                self.selected_model.clear();
            }
        }
        if self.selected_model.is_empty()
            || self
                .model_disabled_reason(&self.selected_agent, Some(&self.selected_model))
                .is_some()
        {
            let sel_norm = Self::normalize_provider_id(&self.selected_agent);
            if let Some(prov_name) = self
                .engine
                .agents
                .iter()
                .find(|a| {
                    a.name == self.selected_agent
                        || Self::normalize_provider_id(&a.name) == sel_norm
                })
                .filter(|a| self.provider_unavailable_reason(&a.name).is_none())
                .map(|a| a.name.clone())
                && let Some(m) = self.default_model_for_provider(&prov_name)
            {
                self.selected_model = m;
            }
            if self.is_orchestration_active() && !self.selected_agent.is_empty() {
                let ag = self.selected_agent.clone();
                self.apply_orch_planner_default_for_agent(&ag);
            }
        }
    }

    /// Topic: engine snapshot polling
    /// Binds an initial empty unbound startup tab to the active live project once hydrated,
    /// preferring any existing saved session for that project so launch never mismatches
    /// the highlighted project rail against the displayed session window.
    fn autobind_initial_startup_tab(&mut self) {
        let Some(proj) = self.current_project().cloned() else {
            return;
        };
        if proj.path.trim().is_empty() {
            return;
        }
        // If startup still shows an unbound blank single tab, attach an existing restored session
        // for `proj` (when present) or bind the blank tab cleanly to `proj`.
        if self.ws_tabs.tabs.len() == 1
            && self.ws_tabs.tabs[0].project_path.trim().is_empty()
            && self.is_blank_session_tab(&self.ws_tabs.tabs[0])
        {
            let proj_name = self.project_display_name(&proj);
            if let Some(spos) = self.sessions.iter().position(|s| {
                !s.is_new_project
                    && !self.ws.archived_session_ids.contains(&s.id)
                    && !s.project_path.trim().is_empty()
                    && watchman_engine::same_project_ref(&s.project_path, &proj.path)
            }) {
                self.active_session = spos;
                self.ws_tabs.tabs[0].session_id = Some(self.sessions[spos].id.clone());
                self.ws_tabs.tabs[0].project_path = proj.path.clone();
                self.ws_tabs.tabs[0].project_name = proj_name;
                self.sync_active_session_context();
                return;
            }
            self.ws_tabs.tabs[0].project_path = proj.path.clone();
            self.ws_tabs.tabs[0].project_name = proj_name;
            if let Some(sid) = self.ws_tabs.tabs[0].session_id.clone()
                && let Some(sess) = self.sessions.iter_mut().find(|x| x.id == sid)
            {
                sess.project_path = proj.path.clone();
                if sess.branch.is_empty() {
                    sess.branch = proj.branch.clone();
                }
            }
            return;
        }
        // Guard against any startup mismatch where `active_project` points to project A while
        // the active session/tab belongs to project B: align `active_project` atomically to the
        // displayed tab's project so the first click on any other project works immediately.
        let shown_path = self
            .active_workspace_tab()
            .map(|t| t.project_path.clone())
            .filter(|p| !p.trim().is_empty())
            .or_else(|| {
                self.current_session()
                    .filter(|s| !s.is_new_project)
                    .map(|s| s.project_path.clone())
                    .filter(|p| !p.trim().is_empty())
            });
        if let Some(ref sp) = shown_path
            && !watchman_engine::same_project_ref(sp, &proj.path)
            && let Some(pidx) = self
                .engine
                .projects
                .iter()
                .position(|p| watchman_engine::same_project_ref(&p.path, sp))
        {
            self.active_project = pidx;
        }
    }

    /// Topic: engine snapshot polling
    /// Reconciles offline transitions and deduplicated engine approval notices in `NoticeStack`.
    fn sync_engine_notices(&mut self, was_online: bool) {
        if !self.engine.inmem.online && !self.offline_notified {
            self.offline_notified = true;
            self.push_notice(
                NoticeKind::Offline,
                "Local inmem engine offline",
                self.engine.inmem.error.clone(),
                Some("inmem :9180"),
            );
        } else if self.engine.inmem.online && !was_online {
            self.offline_notified = false;
            self.notices.retain(|n| n.kind != NoticeKind::Offline);
        }
        for card in self.engine.pending_approvals.clone() {
            if !self.notices.iter().any(|n| n.title == card.title) {
                self.push_notice(
                    NoticeKind::Approval,
                    card.title,
                    Some(card.detail),
                    Some("guard"),
                );
            }
        }
    }
}

/// Records a provider/engine session ID in a sidebar session's Incord memory link list
/// (deduped, capped to the 8 newest, excluding synthetic `wsession-` IDs).
/// Topic: session memory linking
pub(crate) fn record_linked_memory_session(ids: &mut Vec<String>, engine_sid: &str) {
    let trimmed = engine_sid.trim();
    if trimmed.is_empty() || trimmed.starts_with("wsession-") {
        return;
    }
    ids.retain(|x| x != trimmed);
    ids.push(trimmed.to_string());
    if ids.len() > 8 {
        let drop_n = ids.len() - 8;
        ids.drain(0..drop_n);
    }
}

/// Persists a sidebar session locally along with its linked Incord engine session IDs.
/// Topic: session persistence
pub(crate) fn persist_session_local(sess: &super::SessionRecord) {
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
        memory_session_ids: sess.memory_session_ids.clone(),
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

/// Applies freshly polled footer + multi-account usage snapshots directly onto
/// `WatchmanState::providers.snapshot.account_usage` (the single source of truth for headroom).
/// Root cause fixed: previously `refresh_usage` only polled the footer summary every 10 minutes
/// and left `providers.snapshot.account_usage` stale; overwriting `account_usage` directly from
/// live per-account polls keeps both exhaustion and quota recovery immediately accurate with no
/// shadow cooldown map.
/// Topic: usage refresh
pub(crate) fn apply_polled_usage_snapshot(
    s: &mut WatchmanState,
    snap: watchman_engine::FooterUsageSnapshot,
    acct_usages: std::collections::BTreeMap<String, watchman_engine::ProviderUsageItem>,
) {
    // End in-flight polling flag and publish the live footer snapshot.
    s.usage_polling = false;
    s.footer_usage = snap.clone();

    // Mirror default-account footer items for single-account providers not covered by acct_usages.
    for item in &snap.providers {
        let norm = WatchmanState::normalize_provider_id(&item.provider);
        let key = format!("{norm}:default");
        if !acct_usages.contains_key(&key) {
            s.providers.snapshot.account_usage.insert(key, item.clone());
        }
    }

    // Overwrite `account_usage` directly with every freshly polled per-account usage snapshot so
    // recovered quotas immediately restore headroom without any cooldown workaround.
    for (key, item) in acct_usages {
        s.providers.snapshot.account_usage.insert(key, item);
    }
}

/// Appends a visible terminal divider turn (`agent = "divider"`) onto `sess` whenever a session
/// clears, compacts, or restarts cold so the owner sees the exact handoff boundary in the thread.
/// Topic: session cache
pub(crate) fn push_handoff_divider(sess: &mut super::SessionRecord, label: impl Into<String>) {
    let div_id = sess.turns.last().map(|t| t.id + 1).unwrap_or(1);
    // Stamp handoff divider with real local date+time instead of hardcoded `"now"`.
    sess.turns.push(super::SessionTurn {
        id: div_id,
        agent: "divider".into(),
        work_summary: label.into(),
        pending: false,
        timestamp: watchman_engine::format_local_datetime_now(),
        ..super::SessionTurn::default()
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{SessionRecord, SessionTurn};

    #[test]
    fn apply_harness_event_warms_cache_clamps_cumulative_context_and_auto_compacts() {
        let mut s = WatchmanState::default();
        let sess = SessionRecord {
            id: "s-test".into(),
            agent: "agy".into(),
            model: "gemini-4-neon".into(),
            turn_gen: 1,
            turns: vec![SessionTurn {
                id: 1,
                agent: "agy".into(),
                model: "gemini-4-neon".into(),
                user_prompt: "hi".into(),
                attachments: Vec::new(),
                work_summary: String::new(),
                work_open: true,
                phases: Vec::new(),
                subagents: Vec::new(),
                assistant_markdown: String::new(),
                pending: true,
                timestamp: "now".into(),
                duration: "…".into(),
                metrics_tooltip: String::new(),
                copied: false,
            }],
            ..SessionRecord::default()
        };
        s.sessions.push(sess);

        apply_harness_event(
            &mut s,
            "s-test",
            1,
            1,
            watchman_engine::HarnessStreamEvent::Metrics {
                input_tokens: 11_000_000,
                output_tokens: 2_000,
                context_used: Some(11_000_000),
            },
        );
        assert!(s.sessions[0].cache_warm);
        assert!(s.sessions[0].cache_last_used_ms > 0);
        assert_eq!(s.sessions[0].context_tokens, 1_000_000);
        assert_eq!(s.sessions[0].context_pct, 100);

        s.sessions[0].busy = false;
        s.maybe_auto_compact_on_turn_end("s-test");
        assert_eq!(s.sessions[0].context_tokens, 0);
        assert!(!s.sessions[0].cache_warm);
    }

    /// Verifies compact/clear resets cache warmth and context counters so the next turn re-primes memory.
    /// Topic: tests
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

    /// Verifies engine session linking deduplicates IDs, ignores synthetic `wsession-` IDs, and caps at 8.
    /// Topic: tests
    #[test]
    fn linked_memory_sessions_dedup_ignore_wsession_and_cap_eight() {
        let mut sess = SessionRecord::default();
        record_linked_memory_session(&mut sess.memory_session_ids, "wsession-fake");
        assert!(sess.memory_session_ids.is_empty());
        for i in 1..=10 {
            record_linked_memory_session(&mut sess.memory_session_ids, &format!("eng-{i}"));
        }
        assert_eq!(sess.memory_session_ids.len(), 8);
        assert_eq!(sess.memory_session_ids.first().map(String::as_str), Some("eng-3"));
        assert_eq!(sess.memory_session_ids.last().map(String::as_str), Some("eng-10"));
    }

    /// Verifies Codex account-wide exhaustion skips sibling models on the same dead account and
    /// any account at or above 95% usage, selecting Antigravity's separate Claude/GPT bucket even
    /// when Gemini is 100%, proactively hands off at 98%, and immediately restores headroom when a
    /// fresh poll recovers.
    /// Topic: tests
    #[test]
    fn codex_account_limit_skips_same_account_and_99pct_to_use_antigravity_gpt_bucket() {
        use std::collections::BTreeMap;
        use watchman_engine::{
            AccountIdentity, AgentModelInfo, AgentProviderInfo, FooterUsageSnapshot,
            ProviderAccountRecord, ProviderUsageItem, UsageGroup, UsageWindow,
        };

        let mut st = WatchmanState::default();
        let mk_model = |v: &str, l: &str| AgentModelInfo {
            value: v.into(),
            label: l.into(),
            ..Default::default()
        };
        st.engine.agents = vec![
            AgentProviderInfo {
                name: "codex".into(),
                label: "Codex".into(),
                installed: true,
                is_api: false,
                models: vec![
                    mk_model("gpt-6.2-sol", "GPT-6.2 Sol"),
                    mk_model("gpt-6-luna", "GPT-6 Luna"),
                ],
            },
            AgentProviderInfo {
                name: "claude".into(),
                label: "Claude".into(),
                installed: true,
                is_api: false,
                models: vec![mk_model("claude-sonnet-5-5", "Claude Sonnet 5.5")],
            },
            AgentProviderInfo {
                name: "agy".into(),
                label: "Antigravity".into(),
                installed: true,
                is_api: false,
                models: vec![
                    mk_model("gemini-4-neon", "Gemini 4 Neon"),
                    mk_model("gpt-oss-120b-medium", "GPT OSS 120B"),
                ],
            },
        ];
        // Configure signed-in accounts across Codex, Claude, and Antigravity.
        for (prov, acct) in [
            ("codex", "default"),
            ("claude", "default"),
            ("antigravity", "default"),
        ] {
            st.providers.snapshot.accounts.accounts.insert(
                prov.into(),
                vec![ProviderAccountRecord {
                    id: acct.into(),
                    provider: prov.into(),
                    label: "Default".into(),
                    auth: None,
                }],
            );
            st.providers.snapshot.identities.insert(
                format!("{prov}:{acct}"),
                AccountIdentity {
                    signed_in: true,
                    ..Default::default()
                },
            );
        }

        // Seed live multi-account usage via apply_polled_usage_snapshot:
        // Codex default at 98% (proactive handoff), Claude default at 99% (must skip!),
        // Antigravity default Gemini bucket at 100%, Claude/GPT bucket at 20% (healthy!).
        let mut usages = BTreeMap::new();
        usages.insert(
            "codex:default".into(),
            ProviderUsageItem {
                provider: "codex".into(),
                label: "Codex".into(),
                status: "ok".into(),
                session: Some(UsageWindow {
                    label: "5h".into(),
                    used_percent: 98,
                    resets_at: None,
                }),
                weekly: None,
                monthly: None,
                groups: Vec::new(),
                error: None,
            },
        );
        usages.insert(
            "claude:default".into(),
            ProviderUsageItem {
                provider: "claude".into(),
                label: "Claude".into(),
                status: "ok".into(),
                session: Some(UsageWindow {
                    label: "5h".into(),
                    used_percent: 99,
                    resets_at: None,
                }),
                weekly: None,
                monthly: None,
                groups: Vec::new(),
                error: None,
            },
        );
        usages.insert(
            "antigravity:default".into(),
            ProviderUsageItem {
                provider: "antigravity".into(),
                label: "Antigravity".into(),
                status: "ok".into(),
                session: None,
                weekly: None,
                monthly: None,
                groups: vec![
                    UsageGroup {
                        label: "Gemini Models".into(),
                        session: Some(UsageWindow {
                            label: "5h".into(),
                            used_percent: 100,
                            resets_at: None,
                        }),
                        weekly: None,
                    },
                    UsageGroup {
                        label: "Claude and GPT models".into(),
                        session: Some(UsageWindow {
                            label: "5h".into(),
                            used_percent: 20,
                            resets_at: None,
                        }),
                        weekly: None,
                    },
                ],
                error: None,
            },
        );
        apply_polled_usage_snapshot(&mut st, FooterUsageSnapshot::default(), usages);

        // 1. Proactive 98% check must immediately hand off to Antigravity's Claude/GPT bucket.
        let proactive = st
            .proactive_fallback_at_98("codex", "gpt-6.2-sol", "default")
            .expect("98%-used codex should proactively fall back");
        assert_eq!(
            WatchmanState::normalize_provider_id(&proactive.agent),
            "antigravity"
        );
        assert_eq!(proactive.model, "gpt-oss-120b-medium");

        // 2. Reactive account-wide limit must NOT retry another Codex model on the same dead
        //    account and must NOT fall into the 99%-used Claude account.
        let err = "You've hit your usage limit. Try again in 3 hours.";
        let reactive = st
            .next_fallback_target_for_failure("codex", "gpt-6.2-sol", "default", err, &[])
            .expect("should fall back across providers to Antigravity GPT bucket");
        assert_eq!(
            WatchmanState::normalize_provider_id(&reactive.agent),
            "antigravity"
        );
        assert_eq!(reactive.model, "gpt-oss-120b-medium");

        // 3. When a fresh live poll shows Codex quota has reset to 10%, headroom recovers immediately
        //    with zero cooldown lockout.
        let mut recovered = BTreeMap::new();
        recovered.insert(
            "codex:default".into(),
            ProviderUsageItem {
                provider: "codex".into(),
                label: "Codex".into(),
                status: "ok".into(),
                session: Some(UsageWindow {
                    label: "5h".into(),
                    used_percent: 10,
                    resets_at: None,
                }),
                weekly: None,
                monthly: None,
                groups: Vec::new(),
                error: None,
            },
        );
        apply_polled_usage_snapshot(&mut st, FooterUsageSnapshot::default(), recovered);
        assert_eq!(st.account_headroom_percent("codex", "default", "gpt-6.2-sol"), Some(90));
        assert!(st.proactive_fallback_at_98("codex", "gpt-6.2-sol", "default").is_none());
    }

    /// Verifies Wave 6 live wiring: `record_turn_prefix_stability` transitions Cold -> Stable -> Busted
    /// and `sweep_cache_guard` hibernates idle sessions past `IDLE_HIBERNATION_TTL_MS` while archiving
    /// their provider session id into `memory_session_ids`.
    /// Topic: tests
    #[test]
    fn prefix_stability_and_idle_session_hibernation_wire_into_session_state() {
        let mut st = WatchmanState::default();
        let sid = "sess-wave6-test".to_string();
        let now = 10_000_000_000i64;
        st.sessions.push(crate::state::SessionRecord {
            id: sid.clone(),
            agent: "codex".into(),
            model: "gpt-6.2-sol".into(),
            provider_session_id: Some("prov-conv-42".into()),
            cache_warm: true,
            cache_last_used_ms: now - watchman_engine::IDLE_HIBERNATION_TTL_MS - 5_000,
            ..crate::state::SessionRecord::default()
        });
        // Verify FirstTurn -> Hit -> Busted { reason } transitions and `busts` counter increment.
        assert_eq!(
            st.record_turn_prefix_stability(&sid, "sys-v1", "tools-v1"),
            Some(watchman_engine::CachePrefixStatus::FirstTurn)
        );
        assert_eq!(
            st.record_turn_prefix_stability(&sid, "sys-v1", "tools-v1"),
            Some(watchman_engine::CachePrefixStatus::Hit)
        );
        assert_eq!(
            st.record_turn_prefix_stability(&sid, "sys-v2-changed", "tools-v1"),
            Some(watchman_engine::CachePrefixStatus::Busted {
                reason: "prefix_mutated"
            })
        );
        let sess_before = st.sessions.iter().find(|x| x.id == sid).unwrap();
        assert_eq!(sess_before.prefix_stability.busts, 1);

        st.sweep_cache_guard(now);
        let sess_after = st.sessions.iter().find(|x| x.id == sid).unwrap();
        assert!(sess_after.provider_session_id.is_none());
        assert!(!sess_after.cache_warm);
        assert!(sess_after.memory_session_ids.iter().any(|x| x == "prov-conv-42"));
    }

    /// Verifies that on initial app launch when saved sessions exist for a project (e.g. Niyam),
    /// hydrating `engine.projects` atomically aligns `active_project` with the active session's
    /// project instead of defaulting to index 0 (a different project).
    /// Topic: tests
    #[test]
    fn startup_engine_poll_aligns_active_project_atomically_with_open_session() {
        let mut st = WatchmanState::default();
        st.engine.projects.clear();
        let niyam = r"D:\Projects\niyam";
        let watchman = r"D:\Projects\Watchman-RUST";
        st.sessions = vec![crate::state::SessionRecord {
            id: "session-5".into(),
            title: "Niyam Lead".into(),
            project_path: niyam.into(),
            ..crate::state::SessionRecord::default()
        }];
        st.active_session = 0;
        st.ws_tabs.tabs = vec![crate::state::WorkspaceTabEntry {
            id: "wtab-1".into(),
            project_path: niyam.into(),
            project_name: "niyam".into(),
            session_id: Some("session-5".into()),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        }];
        st.ws_tabs.active_tab_id = "wtab-1".into();

        let snap = watchman_engine::EngineSnapshot {
            projects: vec![
                watchman_engine::ProjectItem {
                    id: "watchman".into(),
                    name: "Watchman-RUST".into(),
                    path: watchman.into(),
                    branch: "main".into(),
                    branches: vec!["main".into()],
                    pinned: false,
                    additions: 0,
                    deletions: 0,
                },
                watchman_engine::ProjectItem {
                    id: "niyam".into(),
                    name: "niyam".into(),
                    path: niyam.into(),
                    branch: "main".into(),
                    branches: vec!["main".into()],
                    pinned: false,
                    additions: 0,
                    deletions: 0,
                },
            ],
            ..watchman_engine::EngineSnapshot::default()
        };
        st.apply_engine_snapshot_poll(snap);
        assert_eq!(st.active_project, 1, "active_project must align atomically to Niyam on launch");
        assert_eq!(
            st.current_project().map(|p| p.path.as_str()),
            Some(niyam)
        );
    }
}
