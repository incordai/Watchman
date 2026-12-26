//! UI-side Heartbeat Loop, 60s Idle Watch (`useIdleWatch`), and 15s WAG Identity Live Refresh.
//!
//! 1:1 counterpart to:
//! - `D:\Projects\watchman\src\app\hooks\useHeartbeat.ts`
//! - `D:\Projects\watchman\src\app\hooks\useIdleWatch.ts`
//!
//! Invoked from `crates/watchman-ui/src/lib.rs` `poll()`.

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use rune::TextEdit;
use watchman_engine::agents::heartbeat_runtime::{
    HEARTBEAT_CARD_SOURCE, HEARTBEAT_COMMIT_CARD_SOURCE, HeartbeatDecision, LEAD_IDLE_MS,
    MAX_RESUMES, SILENT_MS, SILENT_WAITING_MS, SessionHeartbeatInput, SessionHeartbeatState,
    check_auto_resume, check_roadmap_turn_end, enqueue_heartbeat_owner_card,
    evaluate_session_heartbeat, harness_has_engine_stop_hook, is_agent_death_error,
    summarize_uncommitted_code, trigger_central_inagent_heartbeat,
};
use watchman_engine::{
    ProxyConfig, app_log_line, current_unix_ms, fetch_proxy_config_live, fetch_wag_full_snapshot,
    same_project_ref,
};
use watchman_kit::NoticeKind;

use crate::state::{AgentsFullTab, MessageMode, SessionRecord, SettingsSection, WatchmanState};

const CONTINUE_PROMPT: &str = "Continue from where you left off.";
const ORIGIN_HEARTBEAT: &str = "automated:heartbeat";
const ORIGIN_IDLE_WATCH: &str = "automated:idle-watch";

#[derive(Default)]
struct LoopRuntime {
    last_hb_secs: Option<f64>,
    last_idle_secs: Option<f64>,
    last_wag_secs: Option<f64>,
    hb_in_flight: bool,
    idle_in_flight: bool,
    wag_in_flight: bool,
    hb_states: HashMap<String, SessionHeartbeatState>,
    silent_progress: HashMap<String, (String, i64, bool, String)>,
    resume_log: HashMap<String, Vec<i64>>,
    resumed_turn_ids: HashMap<String, u64>,
    roadmap_nudged: HashSet<String>,
}

static LOOP_RUNTIME: OnceLock<Mutex<LoopRuntime>> = OnceLock::new();

fn runtime() -> &'static Mutex<LoopRuntime> {
    LOOP_RUNTIME.get_or_init(|| Mutex::new(LoopRuntime::default()))
}

#[derive(Clone)]
struct WatchableSessionSnap {
    id: String,
    title: String,
    agent: String,
    cwd: String,
    busy: bool,
    progress_mark: String,
    has_active_orch_run: bool,
    has_active_workers: bool,
    has_background_work: bool,
    awaiting_lead_prompt: Option<String>,
    awaiting_lead_key: Option<String>,
    last_turn_id: u64,
    last_assistant: String,
    last_turn_failed_death: bool,
}

fn session_progress_mark(sess: &SessionRecord) -> String {
    let Some(last) = sess.turns.last() else {
        return "0:0:0:0".into();
    };
    let steps: usize = last.phases.iter().map(|p| p.steps.len()).sum();
    format!(
        "{}:{}:{}:{}",
        sess.turns.len(),
        last.id,
        last.assistant_markdown.len(),
        steps
    )
}

/// True ONLY for sessions that are live in this Watchman run (never stale restored history
/// or sessions the owner explicitly stopped).
fn is_heartbeat_live(sess: &SessionRecord) -> bool {
    if sess.provider_session_id.is_none() {
        return false;
    }
    if sess
        .orch_proposal
        .as_ref()
        .is_some_and(|p| matches!(p.status.as_str(), "planning" | "ready" | "invalid"))
    {
        return false;
    }
    // Leave owner-stopped sessions alone until the owner speaks again (`heartbeat.ts`).
    if !sess.busy
        && sess.turns.last().is_some_and(|t| {
            t.duration == "stopped" || t.work_summary == "Stopped by owner"
        })
    {
        return false;
    }
    // Exclude stale restored sessions from previous launches that have never run in this session.
    
    sess.busy
        || sess.turn_gen > 0
        || sess.cache_last_used_ms > 0
        || sess
            .orch_run
            .as_ref()
            .is_some_and(|r| r.status == "active")
}

fn snapshot_watchable_sessions(s: &WatchmanState) -> Vec<WatchableSessionSnap> {
    let fallback_cwd = s.active_workspace_cwd();
    s.sessions
        .iter()
        .filter(|sess| is_heartbeat_live(sess))
        .map(|sess| {
            let cwd = if sess.project_path.trim().is_empty() {
                fallback_cwd.clone()
            } else {
                sess.project_path.clone()
            };
            let active_run = sess
                .orch_run
                .as_ref()
                .filter(|r| r.status == "active");
            let has_active_workers = active_run.is_some_and(|r| {
                r.tasks
                    .iter()
                    .any(|t| matches!(t.status.as_str(), "running" | "starting"))
            });
            let has_background_work = has_active_workers
                || sess.subagents.iter().any(|sub| sub.active)
                || sess
                    .turns
                    .last()
                    .is_some_and(|t| t.subagents.iter().any(|sub| sub.active));
            let awaiting_lead_prompt = active_run.and_then(|r| r.awaiting_lead_prompt.clone());
            let awaiting_lead_key = active_run.map(|r| format!("{}:rev-{}", r.run_id, r.rev));
            let last_turn = sess.turns.last();
            let last_assistant = last_turn
                .map(|t| t.assistant_markdown.clone())
                .unwrap_or_default();
            let last_turn_id = last_turn.map(|t| t.id).unwrap_or(0);
            let last_turn_failed_death = !sess.busy
                && last_turn.is_some_and(|t| {
                    !t.pending
                        && (is_agent_death_error(&t.assistant_markdown)
                            || is_agent_death_error(&t.work_summary))
                });
            WatchableSessionSnap {
                id: sess.id.clone(),
                title: sess.title.clone(),
                agent: sess.agent.clone(),
                cwd,
                busy: sess.busy,
                progress_mark: session_progress_mark(sess),
                has_active_orch_run: active_run.is_some(),
                has_active_workers,
                has_background_work,
                awaiting_lead_prompt,
                awaiting_lead_key,
                last_turn_id,
                last_assistant,
                last_turn_failed_death,
            }
        })
        .collect()
}

fn project_watches_agent(cfg: &ProxyConfig, cwd: &str) -> bool {
    if cwd.trim().is_empty() {
        return false;
    }
    cfg.briefs.iter().any(|b| {
        b.watch_agent
            && b.paused != Some(true)
            && same_project_ref(&b.project, cwd)
    })
}

/// Sends an automated heartbeat/resume nudge to `session_id` only if still live and idle,
/// tagged with `origin` (`"automated:heartbeat"` / `"automated:idle-watch"`),
/// without disturbing the owner's current tab, modes, or composer draft.
fn dispatch_automated_session_nudge(
    s: &mut WatchmanState,
    session_id: &str,
    prompt: String,
    origin: &'static str,
) -> bool {
    let Some(sess_idx) = s.sessions.iter().position(|x| x.id == session_id) else {
        return false;
    };
    if s.sessions[sess_idx].busy || !is_heartbeat_live(&s.sessions[sess_idx]) {
        return false;
    }
    let prev_active = s.active_session;
    let prev_input = std::mem::replace(&mut s.session_input, TextEdit::new(&prompt));
    let prev_attachments = std::mem::take(&mut s.session_attachments);
    let prev_modes = std::mem::take(&mut s.active_modes);
    let prev_stage = s.orchestration_stage.take();

    s.active_session = sess_idx;
    s.active_modes.retain(|m| {
        !matches!(
            m,
            MessageMode::Orchestrator | MessageMode::Plan | MessageMode::Draft
        )
    });
    s.send_session_turn();
    if let Some(turn) = s.sessions.get_mut(sess_idx).and_then(|x| x.turns.last_mut()) {
        turn.metrics_tooltip = format!("{} · origin={origin}", turn.metrics_tooltip);
    }

    s.active_session = prev_active;
    s.session_input = prev_input;
    s.session_attachments = prev_attachments;
    s.active_modes = prev_modes;
    s.orchestration_stage = prev_stage;
    app_log_line("automated.nudge", &format!("sid={session_id} origin={origin}"));
    true
}

/// Runs periodic Heartbeat (`heartbeat_mins`), 60s Idle Watch (`useIdleWatch`),
/// and 15s live WAG Identity refresh when viewing Settings -> Agents -> Identity.
pub fn tick_heartbeat_and_idle_watch(s: &mut WatchmanState, now: f64) -> bool {
    let Some(handle) = s.app_handle.clone() else {
        return false;
    };

    // 1. 15-second live refresh of WAG Identity snapshot when viewing Settings › Agents › Identity
    let viewing_wag_identity = s.settings_open
        && s.settings_section == SettingsSection::Agents
        && s.agents_full.tab == AgentsFullTab::Identity;
    if viewing_wag_identity {
        let should_refresh = runtime().lock().ok().is_some_and(|mut rt| {
            let elapsed_ok = rt.last_wag_secs.is_none_or(|t| now - t >= 15.0);
            if elapsed_ok && !rt.wag_in_flight {
                rt.last_wag_secs = Some(now);
                rt.wag_in_flight = true;
                true
            } else {
                false
            }
        });
        if should_refresh {
            let h_wag = handle.clone();
            let _ = rune::task::spawn("watchman-wag-live-refresh", move || {
                let snap = fetch_wag_full_snapshot();
                if let Ok(mut rt) = runtime().lock() {
                    rt.wag_in_flight = false;
                }
                h_wag.update_if(move |st, _| {
                    st.agents_full.wag = snap;
                    true
                });
            });
        }
    }

    // 2. Heartbeat timer (respects `s.agents_full.prefs.heartbeat_mins`; 0 = off)
    let hb_mins = s.agents_full.prefs.heartbeat_mins;
    if hb_mins > 0 {
        let interval_secs = (hb_mins as f64) * 60.0;
        let due_hb = runtime().lock().ok().is_some_and(|mut rt| match rt.last_hb_secs {
            None => {
                rt.last_hb_secs = Some(now);
                false
            }
            Some(prev) if now - prev >= interval_secs && !rt.hb_in_flight => {
                rt.last_hb_secs = Some(now);
                rt.hb_in_flight = true;
                true
            }
            _ => false,
        });
        if due_hb {
            let snaps = snapshot_watchable_sessions(s);
            let roadmap_on = s.agents_full.roadmap_on;
            let h_hb = handle.clone();
            let _ = rune::task::spawn("watchman-heartbeat-beat", move || {
                let _ = trigger_central_inagent_heartbeat();
                let now_ms = current_unix_ms();
                let mut ui_nudges: Vec<(String, String)> = Vec::new();
                let mut ui_infos: Vec<(String, String)> = Vec::new();

                for snap in snaps {
                    let uncommitted = if !snap.busy && !snap.has_active_orch_run {
                        summarize_uncommitted_code(&snap.cwd)
                    } else {
                        Default::default()
                    };
                    let input = SessionHeartbeatInput {
                        session_id: snap.id.clone(),
                        title: snap.title.clone(),
                        cwd: snap.cwd.clone(),
                        busy: snap.busy,
                        progress_mark: snap.progress_mark.clone(),
                        has_active_workers: snap.has_active_workers,
                        awaiting_lead_prompt: snap.awaiting_lead_prompt.clone(),
                        awaiting_lead_key: snap.awaiting_lead_key.clone(),
                        uncommitted_code_files: uncommitted.code_files,
                        uncommitted_code_lines: uncommitted.code_lines,
                        uncommitted_sample_files: uncommitted.sample_files,
                        now_ms,
                        heartbeat_mins: hb_mins,
                    };
                    let decisions = runtime()
                        .lock()
                        .ok()
                        .map(|mut rt| {
                            let entry = rt.hb_states.entry(snap.id.clone()).or_default();
                            evaluate_session_heartbeat(&input, entry)
                        })
                        .unwrap_or_default();

                    for d in decisions {
                        match d {
                            HeartbeatDecision::RaiseStallCard {
                                title,
                                body,
                                dedup_key,
                            } => {
                                if enqueue_heartbeat_owner_card(
                                    &snap.cwd,
                                    HEARTBEAT_CARD_SOURCE,
                                    3,
                                    &title,
                                    &body,
                                    &dedup_key,
                                )
                                .is_err()
                                {
                                    ui_infos.push((title, body));
                                }
                            }
                            HeartbeatDecision::RaiseCommitCard {
                                title,
                                body,
                                dedup_key,
                            } => {
                                let _ = enqueue_heartbeat_owner_card(
                                    &snap.cwd,
                                    HEARTBEAT_COMMIT_CARD_SOURCE,
                                    2,
                                    &title,
                                    &body,
                                    &dedup_key,
                                );
                            }
                            HeartbeatDecision::NudgeLead { prompt, .. } => {
                                ui_nudges.push((snap.id.clone(), prompt));
                            }
                        }
                    }

                    if !snap.busy
                        && !snap.has_active_orch_run
                        && roadmap_on
                        && !harness_has_engine_stop_hook(&snap.agent)
                        && uncommitted.code_lines >= 5
                    {
                        let rkey = format!("{}|{}", snap.id, snap.progress_mark);
                        let already = runtime()
                            .lock()
                            .ok()
                            .is_some_and(|rt| rt.roadmap_nudged.contains(&rkey));
                        if !already
                            && let Some(reason) = check_roadmap_turn_end(
                                &snap.cwd,
                                &snap.id,
                                &snap.last_assistant,
                                false,
                            )
                        {
                            if let Ok(mut rt) = runtime().lock() {
                                rt.roadmap_nudged.insert(rkey);
                            }
                            ui_nudges.push((
                                snap.id.clone(),
                                format!(
                                    "Heartbeat check (automated, from Watchman, not the owner):\n{reason}"
                                ),
                            ));
                        }
                    }
                }

                if let Ok(mut rt) = runtime().lock() {
                    rt.hb_in_flight = false;
                }
                if !ui_nudges.is_empty() || !ui_infos.is_empty() {
                    h_hb.update_if(move |st, _| {
                        for (title, body) in ui_infos {
                            st.push_notice(NoticeKind::Info, title, Some(body), Some("heartbeat"));
                        }
                        for (sid, prompt) in ui_nudges {
                            app_log_line("heartbeat.nudge", &format!("sid={sid} origin={ORIGIN_HEARTBEAT}"));
                            dispatch_automated_session_nudge(st, &sid, prompt, ORIGIN_HEARTBEAT);
                        }
                        true
                    });
                }
            });
        }
    }

    // 3. 60-second Idle Watch (`useIdleWatch`): silent turns (>= 15m), crashed auto-resume, idle leads
    let due_idle = runtime().lock().ok().is_some_and(|mut rt| match rt.last_idle_secs {
        None => {
            rt.last_idle_secs = Some(now);
            false
        }
        Some(prev) if now - prev >= 60.0 && !rt.idle_in_flight => {
            rt.last_idle_secs = Some(now);
            rt.idle_in_flight = true;
            true
        }
        _ => false,
    });
    if due_idle {
        let snaps = snapshot_watchable_sessions(s);
        let h_idle = handle.clone();
        let _ = rune::task::spawn("watchman-idle-watch", move || {
            let now_ms = current_unix_ms();
            let proxy_cfg = fetch_proxy_config_live().ok();
            let mut silent_notices: Vec<(String, String)> = Vec::new();
            let mut recovered_silent_titles: Vec<String> = Vec::new();
            #[allow(clippy::type_complexity)]
            let mut resume_nudges: Vec<(String, String, Option<(NoticeKind, String, String)>)> =
                Vec::new();

            if let Ok(mut rt) = runtime().lock() {
                let busy_ids: HashSet<String> = snaps
                    .iter()
                    .filter(|x| x.busy)
                    .map(|x| x.id.clone())
                    .collect();
                rt.silent_progress.retain(|id, entry| {
                    if busy_ids.contains(id) {
                        true
                    } else {
                        if entry.2 && !entry.3.is_empty() {
                            recovered_silent_titles.push(entry.3.clone());
                        }
                        false
                    }
                });

                for snap in &snaps {
                    let watched = proxy_cfg
                        .as_ref()
                        .is_some_and(|cfg| project_watches_agent(cfg, &snap.cwd));
                    if snap.busy {
                        let threshold_ms = if snap.has_background_work {
                            SILENT_WAITING_MS
                        } else {
                            SILENT_MS
                        };
                        let entry = rt
                            .silent_progress
                            .entry(snap.id.clone())
                            .or_insert_with(|| {
                                (snap.progress_mark.clone(), now_ms, false, String::new())
                            });
                        if entry.0 != snap.progress_mark {
                            if entry.2 && !entry.3.is_empty() {
                                recovered_silent_titles.push(entry.3.clone());
                            }
                            *entry = (snap.progress_mark.clone(), now_ms, false, String::new());
                        } else if !entry.2 && now_ms.saturating_sub(entry.1) >= threshold_ms {
                            entry.2 = true;
                            let notice_title = format!(
                                "\"{}\" has been quiet for {} minutes",
                                snap.title,
                                threshold_ms / 60_000
                            );
                            entry.3 = notice_title.clone();
                            if watched {
                                let detail = if snap.has_background_work {
                                    "Its turn is waiting on active background workers/subagents."
                                        .into()
                                } else {
                                    "Its turn is still running, but nothing new has arrived.".into()
                                };
                                silent_notices.push((notice_title, detail));
                            }
                        }
                        continue;
                    }

                    if watched && snap.last_turn_failed_death && snap.last_turn_id > 0 {
                        let already_handled = rt
                            .resumed_turn_ids
                            .get(&snap.id)
                            .copied()
                            == Some(snap.last_turn_id);
                        if !already_handled {
                            rt.resumed_turn_ids.insert(snap.id.clone(), snap.last_turn_id);
                            let log = rt.resume_log.entry(snap.id.clone()).or_default();
                            match check_auto_resume(log, now_ms) {
                                Some(attempt) => {
                                    resume_nudges.push((
                                        snap.id.clone(),
                                        CONTINUE_PROMPT.into(),
                                        Some((
                                            NoticeKind::Info,
                                            format!(
                                                "Resuming \"{}\" (attempt {attempt} of {MAX_RESUMES})",
                                                snap.title
                                            ),
                                            "The agent process stopped mid-turn; idle watch resumed it."
                                                .into(),
                                        )),
                                    ));
                                }
                                None => {
                                    resume_nudges.push((
                                        snap.id.clone(),
                                        String::new(),
                                        Some((
                                            NoticeKind::Error,
                                            "An agent keeps stopping mid-turn".into(),
                                            format!(
                                                "\"{}\" stopped again after {MAX_RESUMES} restarts in 30 minutes, so Watchman left it stopped.",
                                                snap.title
                                            ),
                                        )),
                                    ));
                                }
                            }
                        }
                    }

                    if watched
                        && !snap.has_active_workers
                        && let Some(ref lead_prompt) = snap.awaiting_lead_prompt
                        && !lead_prompt.trim().is_empty()
                    {
                        let key = snap
                            .awaiting_lead_key
                            .clone()
                            .unwrap_or_else(|| lead_prompt.trim().to_string());
                        let st = rt.hb_states.entry(snap.id.clone()).or_default();
                        if st.lead_idle_key != key {
                            st.lead_idle_key = key.clone();
                            st.lead_idle_since_ms = Some(now_ms);
                        }
                        let since = *st.lead_idle_since_ms.get_or_insert(now_ms);
                        if now_ms.saturating_sub(since) >= LEAD_IDLE_MS && st.lead_woken_key != key
                        {
                            st.lead_woken_key = key;
                            resume_nudges.push((snap.id.clone(), lead_prompt.clone(), None));
                        }
                    }
                }
                rt.idle_in_flight = false;
            }

            if !silent_notices.is_empty()
                || !recovered_silent_titles.is_empty()
                || !resume_nudges.is_empty()
            {
                h_idle.update_if(move |st, _| {
                    if !recovered_silent_titles.is_empty() {
                        st.notices.retain(|n| {
                            !(n.source.as_deref() == Some("idle-watch")
                                && recovered_silent_titles.iter().any(|t| t == &n.title))
                        });
                    }
                    for (title, body) in silent_notices {
                        st.push_notice(NoticeKind::Info, title, Some(body), Some("idle-watch"));
                    }
                    for (sid, prompt, notice) in resume_nudges {
                        if let Some((kind, title, body)) = notice {
                            st.push_notice(kind, title, Some(body), Some("idle-watch"));
                        }
                        if !prompt.is_empty() {
                            app_log_line("idle_watch.resume", &format!("sid={sid} origin={ORIGIN_IDLE_WATCH}"));
                            dispatch_automated_session_nudge(st, &sid, prompt, ORIGIN_IDLE_WATCH);
                        }
                    }
                    true
                });
            }
        });
    }

    false
}
