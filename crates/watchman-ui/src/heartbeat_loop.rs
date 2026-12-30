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

// Heartbeat & idle-watch runtime helpers including the configurable sliding-window wake limiter.
use watchman_engine::agents::heartbeat_runtime::{
    HEARTBEAT_CARD_SOURCE, HEARTBEAT_COMMIT_CARD_SOURCE, HeartbeatDecision, LEAD_IDLE_MS,
    SILENT_MS, SILENT_WAITING_MS, SessionHeartbeatInput, SessionHeartbeatState, WakeBudgetConfig,
    WakeBudgetOutcome, check_roadmap_turn_end, check_wake_budget, describe_wake_basis,
    enqueue_heartbeat_owner_card, evaluate_session_heartbeat, harness_has_engine_stop_hook,
    is_agent_death_error, is_auto_resumable_pause_reason, summarize_uncommitted_code,
    trigger_central_inagent_heartbeat,
};
use watchman_engine::{
    ProxyConfig, app_log_line, current_unix_ms, fetch_proxy_config_live, fetch_wag_full_snapshot,
    orch_fetch_run_view, run_bi_delta_refresh_if_due, same_project_ref,
};
use watchman_kit::NoticeKind;

use crate::state::{AgentsFullTab, SessionRecord, SettingsSection, WatchmanState};

const CONTINUE_PROMPT: &str = "Continue from where you left off.";
const ORIGIN_HEARTBEAT: &str = "automated:heartbeat";
const ORIGIN_IDLE_WATCH: &str = "automated:idle-watch";
/// Active auto-refresh cadence for provider + per-account AI usage meters while any session or
/// orchestration run is active (60s so 95%/98% proactive fallback never runs on stale 10m caches).
const USAGE_ACTIVE_REFRESH_SECS: f64 = 60.0;
/// Idle auto-refresh cadence when no sessions or orchestration runs are active (5m).
const USAGE_IDLE_REFRESH_SECS: f64 = 300.0;
/// Periodic check interval for `prospect_graph.redb` incremental delta watch (30m; inner 6h cursor guard).
const BI_DELTA_CHECK_SECS: f64 = 1800.0;
/// Periodic check interval for `inmem` + `inagent` daemon liveness supervisor (20s).
const SERVICE_WATCHDOG_CHECK_SECS: f64 = 20.0;
/// Minimum interval between automatic `inmem` / `inagent` restart attempts (30s) so a bad binary never fork-loops.
const SERVICE_MIN_RESTART_INTERVAL_MS: i64 = 30_000;

/// Process-local scheduler state for heartbeat, idle-watch, WAG identity, BI graph watch,
/// `inmem` + `inagent` service supervisor, and provider usage refresh timers.
/// Topic: heartbeat loop
#[derive(Default)]
struct LoopRuntime {
    last_hb_secs: Option<f64>,
    last_idle_secs: Option<f64>,
    last_wag_secs: Option<f64>,
    last_usage_secs: Option<f64>,
    last_bi_delta_secs: Option<f64>,
    last_service_check_secs: Option<f64>,
    last_inmem_restart_ms: i64,
    last_inagent_restart_ms: i64,
    hb_in_flight: bool,
    idle_in_flight: bool,
    wag_in_flight: bool,
    bi_delta_in_flight: bool,
    service_check_in_flight: bool,
    hb_states: HashMap<String, SessionHeartbeatState>,
    silent_progress: HashMap<String, (String, i64, bool, String)>,
    // Per-session sliding-window wake timestamps and last observed progress mark (`check_wake_budget`).
    wake_windows: HashMap<String, (Vec<i64>, String, bool)>,
    resumed_turn_ids: HashMap<String, u64>,
    roadmap_nudged: HashSet<String>,
}

static LOOP_RUNTIME: OnceLock<Mutex<LoopRuntime>> = OnceLock::new();

fn runtime() -> &'static Mutex<LoopRuntime> {
    LOOP_RUNTIME.get_or_init(|| Mutex::new(LoopRuntime::default()))
}

/// Lightweight snapshot of a live session inspected by the background heartbeat and idle-watch loops.
/// Topic: heartbeat auto-wake
#[derive(Clone)]
struct WatchableSessionSnap {
    id: String,
    title: String,
    agent: String,
    cwd: String,
    busy: bool,
    progress_mark: String,
    has_active_orch_run: bool,
    // True when an orchestration run paused on a recoverable/transient error (never owner-paused).
    has_resumable_paused_run: bool,
    paused_run_reason: Option<String>,
    // Active orchestration run ID used to refresh `awaitingLead` directly from `inmem`.
    orch_run_id: Option<String>,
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
/// or sessions the owner explicitly stopped). Active orchestration leads remain watchable even if
/// `provider_session_id` has not been recorded yet after a mid-turn exit or restart.
/// Topic: heartbeat loop
fn is_heartbeat_live(sess: &SessionRecord) -> bool {
    // Allow live active runs AND non-owner-paused runs (checking both `last_pause_reason` and `error`,
    // never budget holds or owner stops) to remain watchable so transient pauses auto-resume.
    let has_active_or_resumable_run = sess.orch_run.as_ref().is_some_and(|r| {
        r.status == "active"
            || (r.status == "paused"
                && !r.budget_hold
                && !r.stop_requested
                && is_auto_resumable_pause_reason(
                    r.last_pause_reason.as_deref().or(r.error.as_deref()),
                ))
    });
    if sess.provider_session_id.is_none() && !has_active_or_resumable_run {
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
    // Match `has_active_or_resumable_run` computed above so non-owner-paused runs stay watchable.
    sess.busy
        || sess.turn_gen > 0
        || sess.cache_last_used_ms > 0
        || has_active_or_resumable_run
}

/// Collects live watchable sessions from UI state for heartbeat, cache-guard, and idle-lead recovery checks.
/// Topic: heartbeat auto-wake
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
            // Track non-owner-paused orchestration runs (both `last_pause_reason` and `error`) so
            // bounded heartbeat wake can auto-resume them without overriding budget holds or stops.
            let paused_run = sess.orch_run.as_ref().filter(|r| {
                r.status == "paused"
                    && !r.budget_hold
                    && !r.stop_requested
                    && is_auto_resumable_pause_reason(
                        r.last_pause_reason.as_deref().or(r.error.as_deref()),
                    )
            });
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
            // Preserve the engine's real `awaitingLead.key` (and `run_id` for fresh polling) instead of only `rev`.
            let awaiting_lead_prompt = active_run.and_then(|r| r.awaiting_lead_prompt.clone());
            let awaiting_lead_key = active_run.and_then(|r| {
                r.awaiting_lead_key
                    .clone()
                    .or_else(|| Some(format!("{}:rev-{}", r.run_id, r.rev)))
            });
            let orch_run_id = active_run
                .or(paused_run)
                .map(|r| r.run_id.clone());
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
                has_resumable_paused_run: paused_run.is_some(),
                paused_run_reason: paused_run
                    .and_then(|r| r.last_pause_reason.clone().or_else(|| r.error.clone())),
                // Carry run ID so background heartbeat/idle watch can poll fresh `awaitingLead`.
                orch_run_id,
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

/// True when the project's proxy brief enables `watch_agent` (`paused` only pauses brief doc
/// refreshes in `inmem`, so it must not disable idle-watch agent recovery).
/// Topic: heartbeat loop
fn project_watches_agent(cfg: &ProxyConfig, cwd: &str) -> bool {
    if cwd.trim().is_empty() {
        return false;
    }
    cfg.briefs
        .iter()
        .any(|b| b.watch_agent && same_project_ref(&b.project, cwd))
}

/// Pure selector deciding whether an idle orchestration lead has a live `awaitingLead` prompt.
/// When a session is tied to an orchestration run (`has_orch_run_id == true`), NEVER falls back to
/// stale cached UI prompts if `inmem` is unreachable (`None`), paused, or has running workers.
///
/// Topic: heartbeat loop
// Use `OrchRunSnapshot` (returned by `orch_fetch_run_view`) instead of the non-existent `OrchRunView`.
fn select_fresh_awaiting_lead(
    has_orch_run_id: bool,
    live_view: Option<&watchman_engine::OrchRunSnapshot>,
    cached_prompt: Option<&str>,
    cached_key: Option<&str>,
) -> (Option<String>, Option<String>) {
    if has_orch_run_id {
        let Some(view) = live_view else {
            return (None, None);
        };
        if view.status != "active" {
            return (None, None);
        }
        let workers_running = view
            .tasks
            .iter()
            .any(|t| matches!(t.status.as_str(), "running" | "starting"));
        if workers_running {
            return (None, None);
        }
        if view
            .awaiting_lead_prompt
            .as_deref()
            .is_some_and(|p| !p.trim().is_empty())
        {
            return (
                view.awaiting_lead_prompt.clone(),
                view.awaiting_lead_key
                    .clone()
                    .or_else(|| Some(format!("{}:rev-{}", view.run_id, view.rev))),
            );
        }
        return (None, None);
    }
    (
        cached_prompt.map(String::from),
        cached_key.map(String::from),
    )
}

/// True when the local `inmem` memory engine should be automatically restarted: it is offline
/// and at least `SERVICE_MIN_RESTART_INTERVAL_MS` has elapsed since the last restart attempt.
///
/// Topic: heartbeat loop
fn should_auto_restart_inmem(inmem_online: bool, last_restart_ms: i64, now_ms: i64) -> bool {
    !inmem_online
        && (last_restart_ms <= 0
            || now_ms.saturating_sub(last_restart_ms) >= SERVICE_MIN_RESTART_INTERVAL_MS)
}

/// True when the companion `inagent` daemon should be automatically restarted: `inmem` is healthy,
/// `inagent` is offline, and at least `SERVICE_MIN_RESTART_INTERVAL_MS` has elapsed since the last attempt.
///
/// Topic: heartbeat loop
fn should_auto_restart_inagent(
    inmem_online: bool,
    inagent_online: bool,
    last_restart_ms: i64,
    now_ms: i64,
) -> bool {
    inmem_online
        && !inagent_online
        && (last_restart_ms <= 0
            || now_ms.saturating_sub(last_restart_ms) >= SERVICE_MIN_RESTART_INTERVAL_MS)
}

/// Fetches fresh `awaitingLead` prompt/key from `inmem` for an idle orchestration lead so stale
/// UI state never hides completed worker results or fires stale wakes while `inmem` is offline.
///
/// Topic: heartbeat loop
fn resolve_fresh_awaiting_lead(snap: &WatchableSessionSnap) -> (Option<String>, Option<String>) {
    if snap.busy || snap.has_active_workers {
        return (None, None);
    }
    if let Some(ref run_id) = snap.orch_run_id {
        let live = orch_fetch_run_view(run_id, &snap.cwd).ok();
        return select_fresh_awaiting_lead(
            true,
            live.as_ref(),
            snap.awaiting_lead_prompt.as_deref(),
            snap.awaiting_lead_key.as_deref(),
        );
    }
    select_fresh_awaiting_lead(
        false,
        None,
        snap.awaiting_lead_prompt.as_deref(),
        snap.awaiting_lead_key.as_deref(),
    )
}

/// Return type for [`try_consume_wake_budget`] (`Ok((attempt, max))` or `Err(Some((title, body, escalate_to_proxy)))`).
///
/// Topic: heartbeat loop
type WakeBudgetResult = Result<(usize, usize), Option<(String, String, bool)>>;

/// Evaluates the per-session sliding-window wake cap (`max_attempts` wakes per `window_mins`),
/// resetting on progress and returning `Ok((attempt, max))` or `Err(escalation_message)` once hit.
///
/// Topic: heartbeat loop
fn try_consume_wake_budget(
    rt: &mut LoopRuntime,
    sid: &str,
    progress_mark: &str,
    basis: &str,
    now_ms: i64,
    cfg: WakeBudgetConfig,
) -> WakeBudgetResult {
    let entry = rt
        .wake_windows
        .entry(sid.to_string())
        .or_insert_with(|| (Vec::new(), String::new(), false));
    if !progress_mark.is_empty() && entry.1 != progress_mark {
        entry.2 = false;
    }
    match check_wake_budget(&mut entry.0, progress_mark, &mut entry.1, now_ms, cfg) {
        WakeBudgetOutcome::Allow { attempt, max } => Ok((attempt, max)),
        WakeBudgetOutcome::Exhausted {
            attempts_in_window,
            window_mins,
            escalate_to_proxy,
        } => {
            if entry.2 {
                // Already escalated once for this stalled state — do not spam notifications either.
                return Err(None);
            }
            entry.2 = true;
            let title = format!("Wake paused after {attempts_in_window} attempts in {window_mins}m");
            let body = format!(
                "Basis: {basis}.\nSent {attempts_in_window} wake attempt(s) in the last {window_mins} minutes with no progress, so Watchman stopped waking to avoid spam. Please inspect this session."
            );
            Err(Some((title, body, escalate_to_proxy)))
        }
    }
}

/// Sends an automated heartbeat/resume nudge to `session_id` only if still live and idle,
/// tagged with `origin` (`"automated:heartbeat"` / `"automated:idle-watch"`),
/// without disturbing the owner's current tab, modes, or composer draft.
/// Topic: heartbeat loop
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
    let ok = s.submit_automated_session_prompt_with_origin(session_id, prompt, origin);
    if ok {
        app_log_line("automated.nudge", &format!("sid={session_id} origin={origin}"));
    }
    ok
}

/// Runs periodic Heartbeat (`heartbeat_mins`), automatic provider usage refresh,
/// 60s Idle Watch (`useIdleWatch`), and 15s live WAG Identity refresh.
/// Topic: heartbeat loop
pub fn tick_heartbeat_and_idle_watch(s: &mut WatchmanState, now: f64) -> bool {
    let Some(handle) = s.app_handle.clone() else {
        return false;
    };

    // 0. Periodic provider + per-account AI usage refresh (60s while active, 5m when idle)
    // so the footer meter AND 95%/98% proactive fallback always see real live quota remaining.
    let any_active_work = s.sessions.iter().any(|sess| {
        sess.busy
            || sess
                .orch_run
                .as_ref()
                .is_some_and(|r| r.status == "active")
    });
    let base_usage_secs = if any_active_work {
        USAGE_ACTIVE_REFRESH_SECS
    } else {
        USAGE_IDLE_REFRESH_SECS
    };
    let usage_interval_secs = if s.agents_full.prefs.heartbeat_mins > 0 {
        ((s.agents_full.prefs.heartbeat_mins as f64) * 60.0).min(base_usage_secs)
    } else {
        base_usage_secs
    };
    let due_usage = runtime().lock().ok().is_some_and(|mut rt| match rt.last_usage_secs {
        None => {
            rt.last_usage_secs = Some(now);
            false
        }
        Some(prev) if now - prev >= usage_interval_secs => {
            rt.last_usage_secs = Some(now);
            true
        }
        _ => false,
    });
    if due_usage {
        s.refresh_usage();
    }

    // 0b. Periodic incremental delta watch for `prospect_graph.redb` (checks every 30m; inner 6h cursor guard).
    let due_bi_delta = runtime().lock().ok().is_some_and(|mut rt| {
        let elapsed_ok = match rt.last_bi_delta_secs {
            None => {
                rt.last_bi_delta_secs = Some(now);
                false
            }
            Some(prev) => now - prev >= BI_DELTA_CHECK_SECS,
        };
        if elapsed_ok && !rt.bi_delta_in_flight {
            rt.last_bi_delta_secs = Some(now);
            rt.bi_delta_in_flight = true;
            true
        } else {
            false
        }
    });
    if due_bi_delta {
        let h_bi = handle.clone();
        let _ = rune::task::spawn("watchman-bi-delta-watch", move || {
            let res = run_bi_delta_refresh_if_due();
            if let Ok(mut rt) = runtime().lock() {
                rt.bi_delta_in_flight = false;
            }
            if let Ok(Some(rep)) = res {
                // Log incremental delta counts using exact `BiStats` fields (`investors`, `organizations`).
                app_log_line(
                    "bi_graph.delta_watch",
                    &format!(
                        "orgs=+{} inv=+{} opps=+{} total_inv={} total_orgs={}",
                        rep.added_or_updated_orgs,
                        rep.added_or_updated_investors,
                        rep.added_or_updated_opps,
                        rep.stats.investors,
                        rep.stats.organizations
                    ),
                );
                let stats = rep.stats;
                h_bi.update_if(move |st, _| {
                    st.dna.bi_stats = stats;
                    true
                });
            }
        });
    }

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
    // Snapshot configurable wake sliding-window cap (default: 3 wakes per 10 mins).
    let wake_cfg = WakeBudgetConfig {
        max_attempts: s.agents_full.prefs.wake_max_attempts,
        window_mins: s.agents_full.prefs.wake_window_mins,
        escalate_to_proxy: s.agents_full.prefs.wake_escalate_to_proxy,
    };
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
                let mut ui_resumes: Vec<String> = Vec::new();

                for snap in snaps {
                    // Auto-resume non-owner-paused orchestration runs bounded by the wake cap.
                    if snap.has_resumable_paused_run && !snap.busy {
                        let basis = snap
                            .paused_run_reason
                            .as_deref()
                            .unwrap_or("paused orchestration run with unfinished tasks");
                        let budget = runtime().lock().ok().map(|mut rt| {
                            try_consume_wake_budget(
                                &mut rt,
                                &snap.id,
                                &snap.progress_mark,
                                basis,
                                now_ms,
                                wake_cfg,
                            )
                        });
                        match budget {
                            Some(Ok((attempt, max))) => {
                                app_log_line(
                                    "heartbeat.orch_auto_resume",
                                    &format!("sid={} attempt={attempt}/{max} basis={basis}", snap.id),
                                );
                                ui_resumes.push(snap.id.clone());
                            }
                            Some(Err(Some((title, body, escalate)))) => {
                                app_log_line("heartbeat.wake_exhausted", &format!("sid={} title={title}", snap.id));
                                let detail = format!(
                                    "project: {}\n{body}\n{}",
                                    snap.cwd,
                                    if escalate {
                                        "Proxy may inspect and resolve if enabled; otherwise owner action is required."
                                    } else {
                                        "Owner inspection requested."
                                    }
                                );
                                let _ = enqueue_heartbeat_owner_card(
                                    &snap.cwd,
                                    HEARTBEAT_CARD_SOURCE,
                                    3,
                                    &title,
                                    &detail,
                                    &format!("wake-exhausted:{}:{}", snap.id, snap.progress_mark),
                                );
                                ui_infos.push((title, body));
                            }
                            _ => {}
                        }
                        continue;
                    }
                    let uncommitted = if !snap.busy && !snap.has_active_orch_run {
                        summarize_uncommitted_code(&snap.cwd)
                    } else {
                        Default::default()
                    };
                    // Refresh `awaitingLead` directly from `inmem` so idle leads wake reliably even if `/wait` lagged.
                    let (fresh_lead_prompt, fresh_lead_key) = resolve_fresh_awaiting_lead(&snap);
                    let input = SessionHeartbeatInput {
                        session_id: snap.id.clone(),
                        title: snap.title.clone(),
                        cwd: snap.cwd.clone(),
                        busy: snap.busy,
                        progress_mark: snap.progress_mark.clone(),
                        has_active_workers: snap.has_active_workers,
                        awaiting_lead_prompt: fresh_lead_prompt,
                        awaiting_lead_key: fresh_lead_key,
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
                                // Enforce configurable sliding-window wake cap before nudging idle lead.
                                let basis = describe_wake_basis(true, uncommitted.code_lines, false)
                                    .unwrap_or("pending orchestration tasks");
                                let allowed = runtime().lock().ok().map(|mut rt| {
                                    try_consume_wake_budget(
                                        &mut rt,
                                        &snap.id,
                                        &snap.progress_mark,
                                        basis,
                                        now_ms,
                                        wake_cfg,
                                    )
                                });
                                match allowed {
                                    Some(Ok(_)) => ui_nudges.push((snap.id.clone(), prompt)),
                                    Some(Err(Some((title, body, _)))) => {
                                        let _ = enqueue_heartbeat_owner_card(
                                            &snap.cwd,
                                            HEARTBEAT_CARD_SOURCE,
                                            3,
                                            &title,
                                            &format!("project: {}\n{body}", snap.cwd),
                                            &format!("wake-exhausted:{}:{}", snap.id, snap.progress_mark),
                                        );
                                        ui_infos.push((title, body));
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }

                    // Codex CLI runs under Watchman via `codex exec` and does not auto-resume itself
                    // on early yield, so allow roadmap continuation for Codex as well (guarded by
                    // `inmem`'s loop guard and `roadmap_nudged`).
                    let allow_roadmap_nudge = !harness_has_engine_stop_hook(&snap.agent)
                        || snap.agent.trim().eq_ignore_ascii_case("codex");
                    if !snap.busy
                        && !snap.has_active_orch_run
                        && roadmap_on
                        && allow_roadmap_nudge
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
                            // Gate roadmap continuation nudge by the same sliding-window wake cap.
                            let basis = describe_wake_basis(false, uncommitted.code_lines, false)
                                .unwrap_or("uncommitted roadmap work");
                            let allowed = runtime().lock().ok().map(|mut rt| {
                                rt.roadmap_nudged.insert(rkey);
                                try_consume_wake_budget(
                                    &mut rt,
                                    &snap.id,
                                    &snap.progress_mark,
                                    basis,
                                    now_ms,
                                    wake_cfg,
                                )
                            });
                            if matches!(allowed, Some(Ok(_))) {
                                ui_nudges.push((
                                    snap.id.clone(),
                                    format!(
                                        "Heartbeat check (automated, from Watchman, not the owner):\n{reason}"
                                    ),
                                ));
                            } else if let Some(Err(Some((title, body, _)))) = allowed {
                                let _ = enqueue_heartbeat_owner_card(
                                    &snap.cwd,
                                    HEARTBEAT_CARD_SOURCE,
                                    3,
                                    &title,
                                    &format!("project: {}\n{body}", snap.cwd),
                                    &format!("wake-exhausted:{}:{}", snap.id, snap.progress_mark),
                                );
                                ui_infos.push((title, body));
                            }
                        }
                    }
                }

                if let Ok(mut rt) = runtime().lock() {
                    rt.hb_in_flight = false;
                }
                if !ui_nudges.is_empty() || !ui_infos.is_empty() || !ui_resumes.is_empty() {
                    h_hb.update_if(move |st, _| {
                        for (title, body) in ui_infos {
                            st.push_notice(NoticeKind::Warning, title, Some(body), Some("heartbeat"));
                        }
                        for sid in ui_resumes {
                            if let Some(idx) = st.sessions.iter().position(|x| x.id == sid) {
                                st.orch_run_resume_active(idx);
                            }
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
        // Run cache expiry sweep (`cacheGuard.ts`) on the same 60-second idle watch cadence.
        s.sweep_cache_guard(current_unix_ms());
        let snaps = snapshot_watchable_sessions(s);
        let hb_enabled = hb_mins > 0;
        let h_idle = handle.clone();
        let _ = rune::task::spawn("watchman-idle-watch", move || {
            let now_ms = current_unix_ms();
            let proxy_cfg = fetch_proxy_config_live().ok();
            // Pre-fetch fresh `awaitingLead` state outside the mutex so network calls never hold locks.
            let fresh_leads: HashMap<String, (Option<String>, Option<String>)> = snaps
                .iter()
                .filter(|x| !x.busy && x.has_active_orch_run && !x.has_active_workers)
                .map(|x| (x.id.clone(), resolve_fresh_awaiting_lead(x)))
                .collect();
            let mut silent_notices: Vec<(String, String)> = Vec::new();
            let mut recovered_silent_titles: Vec<String> = Vec::new();
            /// Queued idle-watch resume/wake action dispatched on the UI thread after releasing the mutex.
            /// Topic: heartbeat loop
            struct IdleNudge {
                sid: String,
                prompt: String,
                notice: Option<(NoticeKind, String, String)>,
            }
            let mut resume_nudges: Vec<IdleNudge> = Vec::new();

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
                    // Wake crashed agents and idle leads whenever heartbeat is enabled OR proxy `watch_agent` is on.
                    let watched = hb_enabled
                        || proxy_cfg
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
                            // Apply the unified sliding-window wake cap to mid-turn crash restarts too.
                            rt.resumed_turn_ids.insert(snap.id.clone(), snap.last_turn_id);
                            let basis = describe_wake_basis(snap.has_active_orch_run, 0, true)
                                .unwrap_or("agent stopped mid-turn");
                            match try_consume_wake_budget(
                                &mut rt,
                                &snap.id,
                                &snap.progress_mark,
                                basis,
                                now_ms,
                                wake_cfg,
                            ) {
                                Ok((attempt, max)) => {
                                    resume_nudges.push(IdleNudge {
                                        sid: snap.id.clone(),
                                        prompt: CONTINUE_PROMPT.into(),
                                        notice: Some((
                                            NoticeKind::Info,
                                            format!(
                                                "Resuming \"{}\" (attempt {attempt} of {max})",
                                                snap.title
                                            ),
                                            "The agent process stopped mid-turn; idle watch resumed it."
                                                .into(),
                                        )),
                                    });
                                }
                                Err(Some((title, body, _))) => {
                                    let _ = enqueue_heartbeat_owner_card(
                                        &snap.cwd,
                                        HEARTBEAT_CARD_SOURCE,
                                        3,
                                        &title,
                                        &format!("project: {}\n{body}", snap.cwd),
                                        &format!("wake-exhausted:{}:{}", snap.id, snap.progress_mark),
                                    );
                                    resume_nudges.push(IdleNudge {
                                        sid: snap.id.clone(),
                                        prompt: String::new(),
                                        notice: Some((NoticeKind::Warning, title, body)),
                                    });
                                }
                                Err(None) => {}
                            }
                        }
                    }

                    // Prefer freshly polled `awaitingLead` over cached UI state when checking idle leads.
                    let (lead_prompt_opt, lead_key_opt) = fresh_leads
                        .get(&snap.id)
                        .cloned()
                        .unwrap_or_else(|| {
                            (
                                snap.awaiting_lead_prompt.clone(),
                                snap.awaiting_lead_key.clone(),
                            )
                        });
                    if watched
                        && !snap.has_active_workers
                        && let Some(ref lead_prompt) = lead_prompt_opt
                        && !lead_prompt.trim().is_empty()
                    {
                        let key = lead_key_opt
                            .unwrap_or_else(|| lead_prompt.trim().to_string());
                        let st = rt.hb_states.entry(snap.id.clone()).or_default();
                        if st.lead_idle_key != key {
                            st.lead_idle_key = key.clone();
                            st.lead_idle_since_ms = Some(now_ms);
                        }
                        let since = *st.lead_idle_since_ms.get_or_insert(now_ms);
                        if now_ms.saturating_sub(since) >= LEAD_IDLE_MS && st.lead_woken_key != key
                        {
                            // Bound idle-lead wakes by the same configurable sliding-window cap.
                            st.lead_woken_key = key;
                            let basis = describe_wake_basis(true, 0, false)
                                .unwrap_or("pending orchestration lead work");
                            match try_consume_wake_budget(
                                &mut rt,
                                &snap.id,
                                &snap.progress_mark,
                                basis,
                                now_ms,
                                wake_cfg,
                            ) {
                                Ok(_) => {
                                    resume_nudges.push(IdleNudge {
                                        sid: snap.id.clone(),
                                        prompt: lead_prompt.clone(),
                                        notice: None,
                                    });
                                }
                                Err(Some((title, body, _))) => {
                                    let _ = enqueue_heartbeat_owner_card(
                                        &snap.cwd,
                                        HEARTBEAT_CARD_SOURCE,
                                        3,
                                        &title,
                                        &format!("project: {}\n{body}", snap.cwd),
                                        &format!("wake-exhausted:{}:{}", snap.id, snap.progress_mark),
                                    );
                                    resume_nudges.push(IdleNudge {
                                        sid: snap.id.clone(),
                                        prompt: String::new(),
                                        notice: Some((NoticeKind::Warning, title, body)),
                                    });
                                }
                                Err(None) => {}
                            }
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
                    for nudge in resume_nudges {
                        if let Some((kind, title, body)) = nudge.notice {
                            st.push_notice(kind, title, Some(body), Some("idle-watch"));
                        }
                        if !nudge.prompt.is_empty() {
                            app_log_line(
                                "idle_watch.resume",
                                &format!("sid={} origin={ORIGIN_IDLE_WATCH}", nudge.sid),
                            );
                            dispatch_automated_session_nudge(
                                st,
                                &nudge.sid,
                                nudge.prompt,
                                ORIGIN_IDLE_WATCH,
                            );
                        }
                    }
                    true
                });
            }
        });
    }

    // 4. 20-second `inmem` + `inagent` Service Liveness Supervisor: previously `ensure_inmem_running`
    //    only ran once at boot, so if `inmem` exited mid-session Watchman stayed offline until restart.
    //    Automatically restart `inmem` first (and then `inagent`) whenever either daemon goes down.
    let due_services = runtime().lock().ok().is_some_and(|mut rt| match rt.last_service_check_secs {
        None => {
            rt.last_service_check_secs = Some(now);
            false
        }
        Some(prev) if now - prev >= SERVICE_WATCHDOG_CHECK_SECS && !rt.service_check_in_flight => {
            rt.last_service_check_secs = Some(now);
            rt.service_check_in_flight = true;
            true
        }
        _ => false,
    });
    if due_services {
        let h_svc = handle.clone();
        let _ = rune::task::spawn("watchman-service-supervisor", move || {
            let svcs = watchman_engine::discover_local_services();
            // Match `LocalServiceInfo.name` (the service identifier field) for inmem and inagent liveness.
            let mut inmem_up = svcs
                .iter()
                .any(|svc| svc.name.eq_ignore_ascii_case("inmem") && svc.online);
            let inagent_up = svcs
                .iter()
                .any(|svc| svc.name.eq_ignore_ascii_case("inagent") && svc.online);
            let now_ms = current_unix_ms();

            let respawn_inmem = runtime().lock().ok().is_some_and(|mut rt| {
                if should_auto_restart_inmem(inmem_up, rt.last_inmem_restart_ms, now_ms) {
                    rt.last_inmem_restart_ms = now_ms;
                    true
                } else {
                    false
                }
            });
            if respawn_inmem {
                app_log_line(
                    "svc.inmem.auto_restart",
                    "inmem (:9180) is offline while Watchman is running; restarting inmem",
                );
                if watchman_engine::ensure_inmem_running() {
                    inmem_up = true;
                    app_log_line("svc.inmem.auto_restart_ok", "inmem (:9180) recovered");
                    h_svc.update_if(|st, _| {
                        st.engine.inmem.online = true;
                        true
                    });
                } else {
                    app_log_line("svc.inmem.auto_restart_err", "ensure_inmem_running returned false");
                }
            }

            let respawn_inagent = runtime().lock().ok().is_some_and(|mut rt| {
                if should_auto_restart_inagent(
                    inmem_up,
                    inagent_up,
                    rt.last_inagent_restart_ms,
                    now_ms,
                ) {
                    rt.last_inagent_restart_ms = now_ms;
                    true
                } else {
                    false
                }
            });
            if respawn_inagent {
                app_log_line(
                    "svc.inagent.auto_restart",
                    "inmem is online while inagent (:9186) is offline; restarting inagent",
                );
                match watchman_engine::ensure_inagent_running() {
                    Ok(()) => {
                        app_log_line("svc.inagent.auto_restart_ok", "inagent (:9186) recovered");
                        h_svc.update_if(|st, _| {
                            st.engine.inagent.online = true;
                            true
                        });
                    }
                    Err(e) => {
                        app_log_line("svc.inagent.auto_restart_err", &format!("err={e}"));
                    }
                }
            }
            if let Ok(mut rt) = runtime().lock() {
                rt.service_check_in_flight = false;
            }
        });
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that heartbeat/idle-watch automated wake dispatches a turn to a non-focused
    /// background Codex session instead of being swallowed by `sync_active_session_context()`,
    /// while preserving the active tab's composer draft and selected model untouched.
    /// Topic: tests
    #[test]
    fn heartbeat_wake_dispatches_to_background_codex_without_losing_active_draft() {
        let mut s = WatchmanState::default();
        s.sessions.push(SessionRecord {
            id: "sess-active".into(),
            title: "Active Tab".into(),
            agent: "agy".into(),
            model: "gemini-4-neon".into(),
            project_path: "D:/Projects/Watchman-RUST".into(),
            provider_session_id: Some("ps-active".into()),
            turn_gen: 1,
            ..SessionRecord::default()
        });
        s.sessions.push(SessionRecord {
            id: "sess-codex".into(),
            title: "Niyam Codex".into(),
            agent: "codex".into(),
            model: "gpt-6.2-sol".into(),
            project_path: "D:/Projects/niyam".into(),
            provider_session_id: Some("ps-codex".into()),
            turn_gen: 2,
            ..SessionRecord::default()
        });
        s.active_session = 0;
        s.session_input_owner_id = "sess-active".into();
        s.session_input = rune::TextEdit::new("owner typing in active tab");
        s.selected_agent = "agy".into();
        s.selected_model = "gemini-4-neon".into();

        let ok = dispatch_automated_session_nudge(
            &mut s,
            "sess-codex",
            "Heartbeat check (automated, from Watchman, not the owner):\nContinue.".into(),
            ORIGIN_HEARTBEAT,
        );
        assert!(ok, "background Codex session must receive automated wake turn");
        // Cold-cache session (`cache_last_used_ms == 0`) must insert a visible handoff divider
        // and archive the stale provider window before running the fresh wake turn.
        assert_eq!(s.sessions[1].turns.len(), 2);
        assert_eq!(s.sessions[1].turns[0].agent, "divider");
        assert!(s.sessions[1].turns[1].user_prompt.contains("Heartbeat check"));
        assert!(s.sessions[1].turns[1].metrics_tooltip.contains(ORIGIN_HEARTBEAT));
        assert!(s.sessions[1].provider_session_id.is_none());
        assert!(s.sessions[1].memory_session_ids.iter().any(|id| id == "ps-codex"));
        assert_eq!(s.active_session, 0);
        assert_eq!(s.session_input_owner_id, "sess-active");
        assert_eq!(s.session_input.text, "owner typing in active tab");
        assert_eq!(s.selected_agent, "agy");
        assert_eq!(s.selected_model, "gemini-4-neon");
    }

    /// Verifies that `select_fresh_awaiting_lead` never falls back to stale cached UI prompts
    /// when `inmem` is unreachable (`None`), paused, or running workers, and returns the fresh
    /// prompt only when the live orchestration run is `active` with idle workers.
    ///
    /// Topic: tests
    #[test]
    fn awaiting_lead_never_uses_stale_cache_when_inmem_unreachable_or_paused() {
        let cached = Some("Worker results are ready. Stale prompt");
        let cached_k = Some("run-1:rev-10");
        // Unreachable inmem -> must suppress wake, never fire stale cached prompt.
        assert_eq!(
            select_fresh_awaiting_lead(true, None, cached, cached_k),
            (None, None)
        );
        // Paused run -> must suppress wake even if awaiting_lead_prompt is populated.
        // Build a paused `OrchRunSnapshot` to confirm paused runs never wake the lead.
        let mut view = watchman_engine::OrchRunSnapshot {
            run_id: "run-1".into(),
            status: "paused".into(),
            rev: 12,
            awaiting_lead_prompt: Some("Worker results are ready.".into()),
            awaiting_lead_key: Some("run-1:rev-12".into()),
            ..Default::default()
        };
        assert_eq!(
            select_fresh_awaiting_lead(true, Some(&view), cached, cached_k),
            (None, None)
        );
        // Active run with idle workers -> returns fresh live prompt.
        view.status = "active".into();
        assert_eq!(
            select_fresh_awaiting_lead(true, Some(&view), cached, cached_k),
            (
                Some("Worker results are ready.".into()),
                Some("run-1:rev-12".into())
            )
        );
    }

    /// Verifies transient `inmem`-restart pause auto-resume rules and `inagent` watchdog cooldowns:
    /// transient engine restarts auto-resume up to the cap, owner pauses and budget holds do not,
    /// and `inagent` respawns only when `inmem` is online and cooldown elapsed.
    ///
    /// Topic: tests
    #[test]
    fn transient_restart_auto_resume_and_inagent_watchdog_respect_guards() {
        use crate::state::session_orch_loops::should_auto_resume_transient_restart_pause;

        // Transient inmem restart pause auto-resumes up to max_attempts.
        assert!(should_auto_resume_transient_restart_pause(
            "paused",
            false,
            false,
            Some("Watchman stopped while the orchestration run was active."),
            None,
            0,
            3,
        ));
        // Exhausted attempts, owner pause, stop_requested, and budget_hold must NEVER auto-resume.
        assert!(!should_auto_resume_transient_restart_pause(
            "paused",
            false,
            false,
            Some("Watchman stopped while the orchestration run was active."),
            None,
            3,
            3,
        ));
        assert!(!should_auto_resume_transient_restart_pause(
            "paused",
            false,
            false,
            Some("Paused by owner"),
            None,
            0,
            3,
        ));
        assert!(!should_auto_resume_transient_restart_pause(
            "paused",
            true,
            false,
            Some("Watchman stopped while the orchestration run was active."),
            None,
            0,
            3,
        ));
        assert!(!should_auto_resume_transient_restart_pause(
            "paused",
            false,
            true,
            Some("Watchman stopped while the orchestration run was active."),
            None,
            0,
            3,
        ));

        // `inmem` + companion `inagent` service supervisor guards (30s minimum restart interval).
        assert!(should_auto_restart_inmem(false, 0, 100_000));
        assert!(!should_auto_restart_inmem(true, 0, 100_000));
        assert!(!should_auto_restart_inmem(false, 85_000, 100_000));
        assert!(should_auto_restart_inmem(false, 65_000, 100_000));

        assert!(should_auto_restart_inagent(true, false, 0, 100_000));
        assert!(!should_auto_restart_inagent(false, false, 0, 100_000));
        assert!(!should_auto_restart_inagent(true, true, 0, 100_000));
        assert!(!should_auto_restart_inagent(true, false, 85_000, 100_000));
        assert!(should_auto_restart_inagent(true, false, 65_000, 100_000));
    }
}
