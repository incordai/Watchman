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

/// Human-readable mentor explanation for live tool steps (`workNarration.ts::explainCommandDetail` 1:1).
fn explain_tool_step(
    kind: super::ActivityKind,
    verb: &str,
    target: &str,
    detail: Option<&str>,
    done: bool,
    failed: bool,
) -> String {
    let short_target = target
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(target)
        .trim();
    let low = format!("{target} {}", detail.unwrap_or("")).to_ascii_lowercase();
    if failed {
        return if short_target.is_empty() {
            format!("{verb} hit an error — inspecting failure")
        } else {
            format!("{verb} {short_target} hit an error — checking what needs fixing")
        };
    }
    match kind {
        super::ActivityKind::Run => {
            if low.contains("test") || low.contains("vitest") || low.contains("pytest") {
                if done {
                    "Tests finished — reviewing results".into()
                } else {
                    format!("Running tests ({short_target}) to verify behavior")
                }
            } else if low.contains("build") || low.contains("cargo check") || low.contains("tsc") {
                format!("Checking build ({short_target}) to catch compile or type errors")
            } else if !short_target.is_empty() {
                format!("Running {short_target}")
            } else {
                format!("{verb} command")
            }
        }
        super::ActivityKind::Edit => {
            if !short_target.is_empty() {
                format!("Updating {short_target} to wire this change")
            } else {
                "Updating project files".into()
            }
        }
        super::ActivityKind::Research => {
            if !short_target.is_empty() {
                format!("Reading {short_target} to see how the parts connect")
            } else {
                "Reading codebase to check how pieces connect".into()
            }
        }
        super::ActivityKind::Agent => {
            if !short_target.is_empty() {
                format!("Coordinating subagent on {short_target}")
            } else {
                "Running helper subagent in parallel".into()
            }
        }
        super::ActivityKind::Other => {
            if !short_target.is_empty() {
                format!("{verb} {short_target}")
            } else {
                verb.to_string()
            }
        }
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

    /// Minute-timer sweep matching `cacheGuard.ts` `expirySweep`: triggers auto-handoff-and-clear
    /// or auto-compact 5 minutes before the 1-hour cache expires on large contexts (>= 50k tokens).
    /// Topic: session cache
    pub fn sweep_cache_guard(&mut self, now_ms: i64) {
        let mut clears = Vec::new();
        let mut compacts = Vec::new();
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
                None => {}
            }
        }
        for idx in clears {
            self.compact_or_clear_session(idx, true);
        }
        for idx in compacts {
            self.compact_or_clear_session(idx, false);
        }
    }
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
}
