//! Live Engine Orchestration Host Loops (`/wait` view mirror + `/intents` executor).
//!
//! Extracted from `session_orch.rs` to keep every file well under the 2,000-line workspace guardrail.
//! Mirrors `D:\Projects\watchman\src\features\orchestration\engine\engineOrchestrator.ts`.

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::sync::{
    Arc, Mutex, OnceLock,
    atomic::{AtomicBool, Ordering},
};

use rune::TextEdit;
// Engine harness & orchestration turn-execution imports used by `spawn_orch_turn_thread`.
// Import WAG helpers via crate root `watchman_engine` to reduce distinct-module fan-out.
use watchman_engine::{
    HarnessStreamEvent, HarnessToolKind, HarnessTurnRequest, app_log_line,
    cancel_active_harness_turn, create_git_worktree, mint_and_bind_worker_wag, orch_ack_intent,
    orch_fetch_run_view, orch_git_head_sha, orch_poll_intents, orch_report_fact_retry,
    orch_report_verification_observed, orch_report_write_observed, orch_run_pause_cwd,
    orch_run_resume_host, orch_wait_run_view, orch_wake_run, revoke_worker_wag, run_harness_turn,
    send_engine_chat, should_use_incode_chat,
};
use watchman_kit::NoticeKind;
use watchman_engine::agents::os_sandbox::{
    cleanup_worker_scratch_dir, prepare_worker_scratch_dir_in_project,
};
use watchman_engine::harness::runner::set_worker_sandbox_required;

// Orchestration turn fallback & approval helpers shared with `session_fallback`.
use super::session_fallback::{
    FallbackTarget, OrchWorkerSlot, classify_turn_failure, handle_orch_answer_question,
    handle_orch_respond_approval, resolve_orch_slot, resolve_worker_sid_for_key,
};
use super::{MessageMode, ReasoningEffort, SessionTurn, SubagentRun, WatchmanState};

static ORCH_LOOP_STOPS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
/// Per-worker compact `<2K` checkpoint handoffs populated when a worker crosses the token budget (T1.3).
/// Topic: orchestrator efficiency
static WORKER_CHECKPOINT_HANDOFFS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

pub(crate) fn register_orch_loop_stop(run_id: &str) -> Arc<AtomicBool> {
    let map = ORCH_LOOP_STOPS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut g = map.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = g.insert(run_id.to_string(), Arc::new(AtomicBool::new(false))) {
        prev.store(true, Ordering::SeqCst);
    }
    Arc::clone(g.get(run_id).expect("just inserted"))
}

/// Returns true only if `flag` is still the active loop instance registered for `run_id`,
/// preventing a superseded loop from revoking a newly resumed run's Lead control token.
/// Topic: orchestration host loops
fn is_current_orch_loop(run_id: &str, flag: &Arc<AtomicBool>) -> bool {
    let Some(map) = ORCH_LOOP_STOPS.get() else {
        return false;
    };
    map.lock()
        .ok()
        .and_then(|g| g.get(run_id).map(|cur| Arc::ptr_eq(cur, flag)))
        .unwrap_or(false)
}

pub(crate) fn cancel_orch_loop(run_id: &str) {
    let Some(map) = ORCH_LOOP_STOPS.get() else {
        return;
    };
    if let Ok(mut g) = map.lock()
        && let Some(flag) = g.remove(run_id)
    {
        flag.store(true, Ordering::SeqCst);
    }
}

/// Projects orchestration task snapshots into sidebar `SubagentRun` rows, marking only
/// actively running/starting tasks as `active` so queued and failed workers stay static.
/// Topic: orchestration ui
pub(crate) fn tasks_to_subagents(tasks: &[watchman_engine::OrchTaskSnapshot]) -> Vec<SubagentRun> {
    tasks
        .iter()
        .map(|t| SubagentRun {
            id: if t.task_id.is_empty() {
                t.session_id.clone()
            } else {
                t.task_id.clone()
            },
            name: t.title.clone(),
            type_name: t.harness.clone(),
            model: t.model.clone(),
            brief: t.files.join(", "),
            // Only actively running/starting workers animate; queued tasks stay calm and static.
            active: matches!(t.status.as_str(), "running" | "starting" | "in_progress"),
            failed: matches!(t.status.as_str(), "failed" | "error"),
            open: t.error.is_some(),
            steps: Vec::new(),
            report: if !t.result.trim().is_empty() {
                Some(t.result.clone())
            } else {
                t.error.clone()
            },
        })
        .collect()
}

/// True when an active Watchman host loop sees a `paused` snapshot caused solely by a transient
/// `inmem` restart / lease lapse (never an owner pause, stop request, or budget hold) and is
/// still within its bounded auto-resume budget (`max_attempts`).
///
/// Topic: orchestration host loops
pub(crate) fn should_auto_resume_transient_restart_pause(
    status: &str,
    budget_hold: bool,
    stop_requested: bool,
    last_pause_reason: Option<&str>,
    error: Option<&str>,
    attempts: usize,
    max_attempts: usize,
) -> bool {
    if status != "paused" || budget_hold || stop_requested || attempts >= max_attempts {
        return false;
    }
    let reason = last_pause_reason
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| error.map(str::trim).filter(|s| !s.is_empty()));
    if !watchman_engine::agents::heartbeat_runtime::is_auto_resumable_pause_reason(reason) {
        return false;
    }
    let low = reason.unwrap_or("").to_ascii_lowercase();
    low.contains("watchman stopped while the orchestration run was active")
        || low.contains("while watchman was not running")
        || low.contains("engine restarted")
}

/// Spawns the two live engine orchestration loops matching `engineOrchestrator.ts`:
/// 1. View long-poll (`GET /v1/orch/runs/{id}/wait`) updating worker cards in real time.
/// 2. Intent executor (`GET /v1/orch/runs/{id}/intents`) handling all 8 intent kinds with
///    real Git worktrees (with real HEAD commit SHA `base`), per-worker WAG mint/revoke,
///    scratch isolation, and 404 cleanup.
///
/// Topic: orchestration host loops
#[allow(clippy::too_many_arguments)]
pub(crate) fn spawn_orch_host_loops(
    handle: rune::AppHandle<WatchmanState>,
    lead_session_id: String,
    run_id: String,
    cwd: String,
    host_id: String,
    lead_cfg: (String, String, String, Option<String>),
    initial_lead_psid: Option<String>,
    orch_roles: std::collections::BTreeMap<String, watchman_engine::OrchRoleChoice>,
    active_accounts: HashMap<String, String>,
) {
    let stop_flag = register_orch_loop_stop(&run_id);

    // Loop 1: Live view mirror (`/wait`)
    let h_view = handle.clone();
    let rid_v = run_id.clone();
    let cwd_v = cwd.clone();
    let sid_v = lead_session_id.clone();
    let stop_v = Arc::clone(&stop_flag);
    let _ = rune::task::spawn("watchman-orch-view-loop", move || {
        let mut rev = 0u64;
        let mut auto_resume_attempts = 0usize;
        let mut last_auto_resume: Option<std::time::Instant> = None;
        while !stop_v.load(Ordering::SeqCst) {
            match orch_wait_run_view(&rid_v, &cwd_v, rev, 20) {
                Ok(snap) => {
                    rev = snap.rev;
                    let term_status = snap.status.clone();
                    let term_rev = snap.rev;
                    let terminal = matches!(term_status.as_str(), "finished" | "stopped");
                    // Auto-resume when `inmem` restarted while this Watchman host stayed alive
                    // (bounded to 3 attempts, >= 25s apart, never overriding owner pause or budget hold).
                    let cooldown_ok = last_auto_resume
                        .is_none_or(|t| t.elapsed() >= std::time::Duration::from_secs(25));
                    let should_auto_resume = cooldown_ok
                        && should_auto_resume_transient_restart_pause(
                            &snap.status,
                            snap.budget_hold,
                            false,
                            snap.last_pause_reason.as_deref(),
                            snap.error.as_deref(),
                            auto_resume_attempts,
                            3,
                        );
                    if should_auto_resume {
                        auto_resume_attempts += 1;
                        last_auto_resume = Some(std::time::Instant::now());
                        app_log_line(
                            "orch.auto_resume_inmem_restart",
                            &format!(
                                "run={rid_v} attempt={auto_resume_attempts}/3 reason={}",
                                snap.last_pause_reason
                                    .as_deref()
                                    .or(snap.error.as_deref())
                                    .unwrap_or("transient pause")
                            ),
                        );
                    }
                    let sid_u = sid_v.clone();
                    h_view.update_if(move |s, _| {
                        let mut resume_idx: Option<usize> = None;
                        if let Some((idx, sess)) = s
                            .sessions
                            .iter_mut()
                            .enumerate()
                            .find(|(_, x)| x.id == sid_u)
                            && let Some(ref mut run) = sess.orch_run
                            && run.run_id == snap.run_id
                        {
                            run.status = snap.status.clone();
                            run.error = snap.error.clone();
                            run.last_pause_reason = snap.last_pause_reason.clone();
                            run.awaiting_lead_prompt = snap.awaiting_lead_prompt.clone();
                            run.awaiting_lead_key = snap.awaiting_lead_key.clone();
                            run.budget_hold = snap.budget_hold;
                            run.tasks = snap.tasks.clone();
                            run.rev = snap.rev;
                            sess.subagents = tasks_to_subagents(&snap.tasks);
                            if should_auto_resume && !run.stop_requested && !run.budget_hold {
                                resume_idx = Some(idx);
                            }
                        }
                        if let Some(idx) = resume_idx {
                            s.orch_run_resume_active(idx);
                        }
                        true
                    });
                    if terminal {
                        // Only revoke the lead control grant if this loop is still the active instance.
                        if is_current_orch_loop(&rid_v, &stop_v) {
                            watchman_engine::revoke_lead_control_grant(&sid_v);
                        }
                        let _ = watchman_engine::orch_run_token_forget(&rid_v);
                        let _ = watchman_engine::control_save(watchman_engine::SavedControlState {
                            session_id: sid_v.clone(),
                            run_id: rid_v.clone(),
                            cwd: cwd_v.clone(),
                            status: term_status,
                            updated_at_ms: watchman_engine::current_unix_ms(),
                            snapshot: serde_json::json!({ "rev": term_rev }),
                        });
                        stop_v.store(true, Ordering::SeqCst);
                        break;
                    }
                }
                Err(err) => {
                    app_log_line("orch.view.err", &format!("run={rid_v} err={err}"));
                    if err.contains("HTTP 404") || err.contains("not found") {
                        stop_v.store(true, Ordering::SeqCst);
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_secs(3));
                }
            }
        }
    });

    // Loop 2: Host intent executor (`/intents` -> all 8 intent kinds -> `/done` + `/facts`)
    let stop_i = Arc::clone(&stop_flag);
    let h_intent = handle.clone();
    let _ = rune::task::spawn("watchman-orch-intent-loop", move || {
        let mut after_seq = 0u64;
        let workers: Arc<Mutex<HashMap<String, OrchWorkerSlot>>> = Arc::new(Mutex::new(HashMap::new()));
        let task_to_session: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));
        let lead_psid: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(initial_lead_psid));
        let active_turns: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
        let pending_steers: Arc<Mutex<HashMap<String, Vec<String>>>> = Arc::new(Mutex::new(HashMap::new()));
        while !stop_i.load(Ordering::SeqCst) {
            let intents = match orch_poll_intents(&run_id, &cwd, &host_id, after_seq, 20) {
                Ok(list) => list,
                Err(err) => {
                    app_log_line("orch.intents.err", &format!("run={run_id} err={err}"));
                    if err.contains("HTTP 404") || err.contains("not found") {
                        stop_i.store(true, Ordering::SeqCst);
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    continue;
                }
            };
            for intent in intents {
                if intent.seq > after_seq {
                    after_seq = intent.seq;
                }
                app_log_line(
                    "orch.intent",
                    &format!("run={run_id} seq={} kind={} id={}", intent.seq, intent.kind, intent.intent_id),
                );
                match intent.kind.as_str() {
                    "start_worker" => {
                        let sid = intent.payload.get("session_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        // Clear any prior cancellation mark on this worker session id before starting
                        // or retrying a worker so it never falsely exits with "Stopped by owner".
                        watchman_engine::clear_session_cancelled(&sid);
                        let harness = intent.payload.get("harness").and_then(|v| v.as_str()).unwrap_or("incode").to_string();
                        let raw_model = intent.payload.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let task_title_hint = intent
                            .payload
                            .get("title")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let attempt_num = intent
                            .payload
                            .get("attempt")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(1) as u32;
                        let task_files: Vec<String> = intent
                            .payload
                            .get("files")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|x| x.as_str().map(String::from))
                                    .collect()
                            })
                            .unwrap_or_default();
                        let requested_effort = intent
                            .payload
                            .pointer("/model_settings/effort")
                            .or_else(|| intent.payload.get("effort"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        // Apply adaptive worker tiering (T3.7): start routine/docs tasks on fast/medium
                        // tier and escalate automatically to the heavy model + high effort on retries.
                        let adaptive = watchman_engine::select_adaptive_worker_tier(
                            task_title_hint,
                            &task_files,
                            attempt_num,
                            &raw_model,
                            requested_effort,
                        );
                        let model = adaptive.model;
                        let adaptive_effort_override = if adaptive.escalated
                            || (!adaptive.effort.is_empty() && adaptive.effort != requested_effort)
                        {
                            Some(adaptive.effort.clone())
                        } else {
                            None
                        };
                        if adaptive.escalated || model != raw_model || adaptive_effort_override.is_some() {
                            app_log_line(
                                "orch.start_worker.adaptive_tier",
                                &format!("sid={sid} raw={raw_model} picked={model} effort={} {}", adaptive.effort, adaptive.reason),
                            );
                        }
                        let policy = intent.payload.get("workspace_policy").and_then(|v| v.as_str()).unwrap_or("worktree");
                        let sandbox_req = intent
                            .payload
                            .get("sandbox_required")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(policy == "sandboxed");
                        let task_id = intent.payload.get("task_id").and_then(|v| v.as_str()).unwrap_or("").trim();
                        if task_id.is_empty() {
                            let _ = orch_ack_intent(
                                &intent.intent_id,
                                &cwd,
                                false,
                                None,
                                Some("Refused start_worker: missing task_id."),
                            );
                            continue;
                        }
                        // Use lightweight `?summary=1` run view for fast existence validation (T2.6a).
                        if let Ok(view) = watchman_engine::orch_fetch_run_summary(&run_id, &cwd)
                            && !view.tasks.is_empty()
                            && !view.tasks.iter().any(|t| t.task_id == task_id)
                        {
                            let msg = format!("Refused start_worker: task_id `{task_id}` does not exist in run `{run_id}`.");
                            app_log_line("orch.start_worker.reject", &msg);
                            let _ = orch_ack_intent(&intent.intent_id, &cwd, false, None, Some(&msg));
                            continue;
                        }
                        let base_sha = orch_git_head_sha(&cwd);
                        // B13 (`orchestrationHostLifecycle.ts:99-118`): reuse `retained_workspace` if
                        // present on disk instead of creating a fresh worktree and orphaning prior work!
                        let retained_cwd = intent
                            .payload
                            .pointer("/retained_workspace/checkout_cwd")
                            .or_else(|| intent.payload.pointer("/retained_workspace/cwd"))
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|p| !p.is_empty() && std::path::Path::new(p).is_dir())
                            .map(String::from);
                        let retained_branch = intent
                            .payload
                            .pointer("/retained_workspace/branch")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from);
                        let (work_cwd, ws_kind, branch) = if let Some(rcwd) = retained_cwd {
                            (rcwd, "worktree", retained_branch)
                        } else if policy != "shared" {
                            let branch_name = format!("mc/orch-{task_id}-{}", intent.seq);
                            match create_git_worktree(&cwd, &branch_name, "HEAD", false) {
                                Ok(wt) => {
                                    // Propagate accepted uncommitted files from `main` (e.g. Task 0
                                    // onboarding docs) into newly spawned downstream worktrees.
                                    if let Ok(synced) = watchman_engine::sync_dirty_main_files_to_worktree(
                                        std::path::Path::new(&cwd),
                                        std::path::Path::new(&wt.path),
                                    ) && synced > 0
                                    {
                                        app_log_line(
                                            "orch.start_worker.sync_dirty",
                                            &format!("task={task_id} synced={synced} wt={}", wt.path),
                                        );
                                    }
                                    (wt.path, "worktree", Some(wt.branch))
                                }
                                Err(err) => {
                                    let msg = format!("Failed to create isolated worktree for `{task_id}`: {err}");
                                    app_log_line("orch.start_worker.worktree_err", &msg);
                                    let _ = watchman_engine::orch_ack_intent_retry(&intent.intent_id, &cwd, false, None, Some(&msg));
                                    continue;
                                }
                            }
                        } else {
                            (cwd.clone(), "main", None)
                        };
                        let role = intent
                            .payload
                            .get("role")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or(if policy == "shared" { "reader" } else { "builder" });
                        let lead_norm = WatchmanState::normalize_provider_id(&lead_cfg.0);
                        let role_choice = orch_roles
                            .get(&format!("{lead_norm}:{role}"))
                            .or_else(|| orch_roles.get(&format!("{}:{role}", lead_cfg.0)));
                        // Prefer adaptive tier effort override (medium on routine attempt 1, high on retry)
                        // instead of always keeping raw payload effort, which previously ignored T3.7 downgrades/escalations.
                        let worker_effort = adaptive_effort_override
                            .or_else(|| {
                                intent
                                    .payload
                                    .pointer("/model_settings/effort")
                                    .or_else(|| intent.payload.get("effort"))
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(String::from)
                            })
                            .or_else(|| {
                                role_choice
                                    .map(|r| r.effort.trim().to_string())
                                    .filter(|s| !s.is_empty())
                            });
                        let worker_norm = WatchmanState::normalize_provider_id(&harness);
                        let worker_account = intent
                            .payload
                            .get("account_id")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                            .or_else(|| {
                                role_choice
                                    .map(|r| r.account_id.trim().to_string())
                                    .filter(|s| !s.is_empty())
                            })
                            .or_else(|| active_accounts.get(&worker_norm).cloned())
                            .unwrap_or_default();
                        if sandbox_req {
                            set_worker_sandbox_required(&sid, true);
                        }
                        // Place worker scratchpads inside `<project>/.incord/temp/scratchpad/<sid>`
                        // so every project's `.incord/` holds its workers' scratchpads cleanly.
                        let scratch_dir_str = match prepare_worker_scratch_dir_in_project(&sid, &cwd) {
                            Some(p) => Some(p.to_string_lossy().into_owned()),
                            None => {
                                let msg = "Failed to prepare worker scratch dir.".to_string();
                                app_log_line("orch.start_worker.scratch_err", &msg);
                                let _ = watchman_engine::orch_ack_intent_retry(&intent.intent_id, &cwd, false, None, Some(&msg));
                                continue;
                            }
                        };
                        if let Err(err) = mint_and_bind_worker_wag(
                            &sid,
                            role,
                            &lead_session_id,
                            &run_id,
                            task_id,
                            &harness,
                            &model,
                            &cwd,
                        ) {
                            app_log_line("orch.start_worker.wag_warn", &format!("sid={sid} err={err}"));
                        }
                        // Grant Watchman desktop app tools (`terminal.*`, `browser.*`, `email.*`, `secret.*`)
                        // so every Orchestrator worker can launch dev servers in Watchman Terminal and
                        // visually test & play UIs/games across desktop/tablet/mobile in Watchman Browser!
                        let _ = watchman_engine::register_session_app_grant(&sid, &work_cwd);
                        if let Ok(mut g) = workers.lock() {
                            g.insert(
                                sid.clone(),
                                OrchWorkerSlot {
                                    task_id: task_id.to_string(),
                                    harness,
                                    model,
                                    effort: worker_effort,
                                    account_id: worker_account,
                                    work_cwd: work_cwd.clone(),
                                    branch: branch.clone(),
                                    provider_session_id: None,
                                },
                            );
                        }
                        if let Ok(mut map) = task_to_session.lock() {
                            map.insert(task_id.to_string(), sid.clone());
                        }
                        let ws_id = format!("ws-{}", intent.seq);
                        let mut detail = watchman_engine::build_start_worker_workspace_detail(
                            &cwd,
                            &ws_id,
                            &work_cwd,
                            ws_kind,
                            branch.as_deref(),
                            base_sha.as_deref().or(Some("HEAD")),
                        );
                        if let Some(ref sd) = scratch_dir_str
                            && let Some(m) = detail.as_object_mut()
                        {
                            m.insert("scratch_dir".into(), serde_json::json!(sd));
                        }
                        let _ = watchman_engine::orch_ack_intent_retry(
                            &intent.intent_id,
                            &cwd,
                            true,
                            Some(detail),
                            None,
                        );
                    }
                    "steer" => {
                        let sid = intent.payload.get("session_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        // Clear stale cancellation flags from an earlier stop/integrate cycle on this session.
                        watchman_engine::clear_session_cancelled(&sid);
                        let text = intent.payload.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let _ = orch_ack_intent(&intent.intent_id, &cwd, true, None, None);
                        if text.trim().is_empty() {
                            continue;
                        }
                        let is_busy = active_turns
                            .lock()
                            .ok()
                            .is_some_and(|g| g.contains(&sid));
                        if is_busy {
                            if let Ok(mut q) = pending_steers.lock() {
                                q.entry(sid.clone()).or_default().push(text.clone());
                            }
                            app_log_line("orch.steer.queued", &format!("run={run_id} sid={sid}"));
                            let h_st = h_intent.clone();
                            let lead_s = lead_session_id.clone();
                            h_st.update_if(move |s, _| {
                                if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == lead_s) {
                                    sess.active_activity = "Queued orchestration steer…".into();
                                }
                                true
                            });
                            continue;
                        }
                        let is_lead = sid == lead_session_id
                            || !workers.lock().map(|g| g.contains_key(&sid)).unwrap_or(false);
                        let slot = resolve_orch_slot(&sid, is_lead, &lead_cfg, &cwd, &lead_psid, &workers);
                        // Launch steered orchestration turn with structured launch config.
                        spawn_orch_turn_thread(OrchTurnLaunch {
                            handle: h_intent.clone(),
                            rid_w: run_id.clone(),
                            cwd_w: cwd.clone(),
                            lead_sid: lead_session_id.clone(),
                            sid,
                            initial_text: text,
                            dispatch_id: None,
                            is_lead,
                            slot,
                            workers_w: Arc::clone(&workers),
                            lead_psid_w: Arc::clone(&lead_psid),
                            active_turns_w: Arc::clone(&active_turns),
                            pending_steers_w: Arc::clone(&pending_steers),
                        });
                    }
                    "submit" => {
                        let sid = intent.payload.get("session_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        // Clear stale cancellation flags before a fresh or retried worker submission.
                        watchman_engine::clear_session_cancelled(&sid);
                        let text = intent.payload.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let dispatch_id = intent.payload.get("dispatch_id").and_then(|v| v.as_str()).map(String::from);
                        // B15 (`engineOrchestrator.ts:1018-1029`): wait up to 15s for `sid` to go idle before submitting!
                        let wait_until = std::time::Instant::now() + std::time::Duration::from_secs(15);
                        while active_turns.lock().ok().is_some_and(|g| g.contains(&sid))
                            && std::time::Instant::now() < wait_until
                        {
                            std::thread::sleep(std::time::Duration::from_millis(150));
                        }
                        let is_lead = sid == lead_session_id
                            || (dispatch_id.is_none()
                                && !workers.lock().map(|g| g.contains_key(&sid)).unwrap_or(false));
                        let slot = resolve_orch_slot(&sid, is_lead, &lead_cfg, &cwd, &lead_psid, &workers);
                        let _ = watchman_engine::orch_ack_intent_retry(&intent.intent_id, &cwd, true, None, None);
                        // Launch submitted orchestration turn with structured launch config.
                        spawn_orch_turn_thread(OrchTurnLaunch {
                            handle: h_intent.clone(),
                            rid_w: run_id.clone(),
                            cwd_w: cwd.clone(),
                            lead_sid: lead_session_id.clone(),
                            sid,
                            initial_text: text,
                            dispatch_id,
                            is_lead,
                            slot,
                            workers_w: Arc::clone(&workers),
                            lead_psid_w: Arc::clone(&lead_psid),
                            active_turns_w: Arc::clone(&active_turns),
                            pending_steers_w: Arc::clone(&pending_steers),
                        });
                    }
                    "respond_approval" => {
                        handle_orch_respond_approval(&intent.payload, &h_intent);
                        let _ = watchman_engine::orch_ack_intent_retry(&intent.intent_id, &cwd, true, None, None);
                    }
                    "answer_question" => {
                        handle_orch_answer_question(&intent.payload, &h_intent, &pending_steers);
                        let _ = watchman_engine::orch_ack_intent_retry(&intent.intent_id, &cwd, true, None, None);
                    }
                    "stop" => {
                        let sid = intent.payload.get("session_id").and_then(|v| v.as_str()).unwrap_or("");
                        let _ = cancel_active_harness_turn(sid);
                        set_worker_sandbox_required(sid, false);
                        revoke_worker_wag(sid);
                        // Never revoke the lead's control grant on an individual worker stop;
                        // lead grants are revoked only when the entire run reaches a terminal state.
                        if sid != lead_session_id {
                            watchman_engine::revoke_lead_control_grant(sid);
                        }
                        let _ = watchman_engine::orch_ack_intent_retry(&intent.intent_id, &cwd, true, None, None);
                    }
                    "integrate" => {
                        let key = intent
                            .payload
                            .get("task_id")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .or_else(|| intent.payload.get("session_id").and_then(|v| v.as_str()))
                            .unwrap_or("");
                        let resolved_sid = resolve_worker_sid_for_key(key, &task_to_session, &workers);
                        let _ = cancel_active_harness_turn(&resolved_sid);
                        let slot = workers.lock().ok().and_then(|g| g.get(&resolved_sid).cloned());
                        match slot {
                            Some(OrchWorkerSlot { work_cwd, branch: Some(br), .. }) => {
                                // B2 (`orchestrationHostLifecycle.ts:386-411`): integrate dirty + committed edits
                                // WITHOUT deleting worktree early, returning `{ files, already_applied }`!
                                match watchman_engine::integrate_worker_worktree(&cwd, &work_cwd, &br) {
                                    Ok((files, already_applied)) => {
                                        let _ = watchman_engine::orch_ack_intent_retry(
                                            &intent.intent_id,
                                            &cwd,
                                            true,
                                            Some(serde_json::json!({
                                                "files": files,
                                                "already_applied": already_applied,
                                            })),
                                            None,
                                        );
                                    }
                                    Err(err) => {
                                        let _ = watchman_engine::orch_ack_intent_retry(
                                            &intent.intent_id,
                                            &cwd,
                                            false,
                                            None,
                                            Some(&err),
                                        );
                                    }
                                }
                            }
                            _ => {
                                let _ = watchman_engine::orch_ack_intent_retry(
                                    &intent.intent_id,
                                    &cwd,
                                    true,
                                    Some(serde_json::json!({ "files": [], "already_applied": true })),
                                    None,
                                );
                            }
                        }
                    }
                    "cleanup" => {
                        let key = intent
                            .payload
                            .get("task_id")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .or_else(|| intent.payload.get("session_id").and_then(|v| v.as_str()))
                            .unwrap_or("");
                        let only_if_unchanged = intent
                            .payload
                            .get("only_if_unchanged")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        let resolved_sid = resolve_worker_sid_for_key(key, &task_to_session, &workers);
                        let _ = cancel_active_harness_turn(&resolved_sid);
                        set_worker_sandbox_required(&resolved_sid, false);
                        revoke_worker_wag(&resolved_sid);
                        if resolved_sid != lead_session_id {
                            watchman_engine::revoke_lead_control_grant(&resolved_sid);
                        }
                        cleanup_worker_scratch_dir(&resolved_sid);
                        let slot = workers.lock().ok().and_then(|g| g.get(&resolved_sid).cloned());
                        let cleaned = match slot {
                            Some(OrchWorkerSlot { work_cwd, branch, .. }) => {
                                watchman_engine::cleanup_worker_worktree(
                                    &cwd,
                                    &work_cwd,
                                    branch.as_deref(),
                                    only_if_unchanged,
                                )
                                .unwrap_or(false)
                            }
                            None => true,
                        };
                        if cleaned {
                            if let Ok(mut map) = task_to_session.lock() {
                                map.retain(|t, s| t != key && s != &resolved_sid);
                            }
                            if let Ok(mut g) = workers.lock() {
                                g.remove(&resolved_sid);
                            }
                        }
                        let _ = watchman_engine::orch_ack_intent_retry(
                            &intent.intent_id,
                            &cwd,
                            true,
                            Some(serde_json::json!({ "cleaned": cleaned })),
                            None,
                        );
                    }
                    other => {
                        app_log_line("orch.intent.unhandled", &format!("run={run_id} kind={other} id={}", intent.intent_id));
                        let msg = format!("Host intent `{other}` is not supported by this Watchman host.");
                        let _ = orch_ack_intent(&intent.intent_id, &cwd, false, None, Some(&msg));
                    }
                }
            }
            // Use lightweight `?summary=1` run poll for terminal-state check (81 KB -> <3 KB).
            if let Ok(snap) = watchman_engine::orch_fetch_run_summary(&run_id, &cwd)
                && matches!(snap.status.as_str(), "finished" | "stopped")
            {
                // Prune integrated/orphan `mc-orch-*` worktrees once the run reaches a terminal state.
                let _ = watchman_engine::prune_stale_orch_worktrees(&cwd, &[]);
                stop_i.store(true, Ordering::SeqCst);
                break;
            }
        }
        // Only clean up the lead control grant and stop-slot when this loop was NOT replaced by
        // a newly resumed loop instance — previously an exiting old loop revoked the new loop's token.
        if is_current_orch_loop(&run_id, &stop_i) {
            watchman_engine::revoke_lead_control_grant(&lead_session_id);
            cancel_orch_loop(&run_id);
        }
    });
}

/// Encodes a composer `MessageMode` to its stable string key for per-project persistence.
/// Topic: project settings isolation
fn message_mode_key(mode: MessageMode) -> &'static str {
    match mode {
        MessageMode::Plan => "plan",
        MessageMode::Operator => "operator",
        MessageMode::Orchestrator => "orchestrator",
        MessageMode::Draft => "draft",
        MessageMode::Research => "research",
        MessageMode::Whiteboard => "whiteboard",
    }
}

/// Decodes a persisted composer `MessageMode` key back into its enum variant.
/// Topic: project settings isolation
fn parse_message_mode_key(key: &str) -> Option<MessageMode> {
    match key.trim().to_ascii_lowercase().as_str() {
        "plan" => Some(MessageMode::Plan),
        "operator" => Some(MessageMode::Operator),
        "orchestrator" => Some(MessageMode::Orchestrator),
        "draft" => Some(MessageMode::Draft),
        "research" => Some(MessageMode::Research),
        "whiteboard" => Some(MessageMode::Whiteboard),
        _ => None,
    }
}

impl WatchmanState {
    /// Persists the active project's own agent, model, effort, fast mode, and active composer
    /// modes into `ProjectAppearance` so each project retains independent settings across
    /// project switches, page navigation, and restarts.
    /// Topic: project settings isolation
    pub fn save_active_project_settings(&mut self) {
        let proj_path = self
            .sessions
            .get(self.active_session)
            .map(|s| s.project_path.clone())
            .filter(|p| !p.trim().is_empty())
            .or_else(|| self.current_project().map(|p| p.path.clone()))
            .unwrap_or_default();
        if proj_path.trim().is_empty() {
            return;
        }
        let agent = (!self.selected_agent.trim().is_empty()).then(|| self.selected_agent.clone());
        let model = (!self.selected_model.trim().is_empty()).then(|| self.selected_model.clone());
        let effort = Some(self.reasoning_effort.as_key().to_string());
        let fast = Some(self.fast_mode);
        let modes: Vec<String> = self
            .active_modes
            .iter()
            .map(|&m| message_mode_key(m).to_string())
            .collect();
        let app = self.proj.appearance_mut(&proj_path);
        if agent.is_some() {
            app.preferred_agent = agent;
        }
        if model.is_some() {
            app.preferred_model = model;
        }
        app.preferred_effort = effort;
        app.preferred_fast_mode = fast;
        app.preferred_modes = Some(modes);
        self.persist_project_prefs();
    }

    /// Restores a project's persisted agent, model, effort, fast mode, and active composer modes
    /// when switching projects or returning to Workspace, without altering other projects.
    /// Topic: project settings isolation
    pub fn restore_project_settings(&mut self, proj_path: &str) {
        if proj_path.trim().is_empty() {
            return;
        }
        let Some(saved) = self.proj.appearance_for(proj_path).cloned() else {
            return;
        };
        if let Some(ref ag) = saved.preferred_agent
            && !ag.trim().is_empty()
        {
            self.selected_agent = ag.clone();
            if let Some(ref m) = saved.preferred_model
                && !m.trim().is_empty()
            {
                self.selected_model = m.clone();
            }
        }
        if let Some(ref eff_key) = saved.preferred_effort
            && let Some(eff) = super::session::parse_effort_key(eff_key)
        {
            self.reasoning_effort = eff;
        }
        if let Some(fast) = saved.preferred_fast_mode {
            self.fast_mode = fast;
        }
        if let Some(ref mode_keys) = saved.preferred_modes {
            let decoded: Vec<MessageMode> = mode_keys
                .iter()
                .filter_map(|k| parse_message_mode_key(k))
                .collect();
            self.active_modes = decoded;
        }
        let ag = self.selected_agent.clone();
        let model = self.selected_model.clone();
        if !ag.trim().is_empty() {
            self.clamp_effort_to(&ag, (!model.is_empty()).then_some(model.as_str()));
        }
    }

    /// Pauses an active orchestration run and cancels its host polling loops.
    /// Topic: orchestration host loops
    pub fn orch_run_pause_active(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((run_id, cwd)) = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let run = sess.orch_run.as_mut()?;
            run.status = "paused".into();
            run.last_pause_reason = Some("Paused by owner".into());
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            Some((run.run_id.clone(), cwd))
        }) else {
            return;
        };
        cancel_orch_loop(&run_id);
        if self.app_handle.is_some() {
            let _ = rune::task::spawn("watchman-orch-pause", move || {
                let _ = orch_run_pause_cwd(&run_id, &cwd, "Paused by owner");
            });
        }
    }

    /// Resumes a paused orchestration run on the host and restarts its live intent/view loops.
    /// Topic: orchestration host loops
    pub fn orch_run_resume_active(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((run_id, run_token, sess_id, cwd, max_workers, lead_agent, lead_model, lead_psid)) =
            self.sessions.get_mut(sess_idx).and_then(|sess| {
                let run = sess.orch_run.as_mut()?;
                // Previously clicking Resume kept reusing a dead provider conversation ID (e.g.
                // Antigravity `conversation "..." not found`), causing an infinite failure loop.
                // Clear stale IDs on Resume and archive them so the Lead primes fresh from memory.
                let paused_on_stale = run
                    .last_pause_reason
                    .as_deref()
                    .is_some_and(watchman_engine::is_stale_provider_conversation_error)
                    || sess.turns.last().is_some_and(|t| {
                        watchman_engine::is_stale_provider_conversation_error(&t.assistant_markdown)
                            || watchman_engine::is_stale_provider_conversation_error(&t.work_summary)
                    });
                let run_id = run.run_id.clone();
                let run_token = run.run_token.clone();
                let max_workers = run.max_workers;
                run.status = "active".into();
                run.stop_requested = false;
                run.last_pause_reason = None;
                if paused_on_stale
                    && let Some(prev) = sess.provider_session_id.take()
                {
                    if !prev.trim().is_empty()
                        && !sess.memory_session_ids.iter().any(|x| x == &prev)
                    {
                        sess.memory_session_ids.push(prev.clone());
                    }
                    sess.memory_primed_agent = None;
                    sess.cache_warm = false;
                    sess.cache_last_used_ms = 0;
                    app_log_line(
                        "orch.resume.cleared_stale_conversation",
                        &format!("run={run_id} sid={} prev_provider_sid={prev}", sess.id),
                    );
                    super::session::persist_session_local(sess);
                }
                let cwd = if sess.project_path.is_empty() {
                    fallback_cwd
                } else {
                    sess.project_path.clone()
                };
                Some((
                    run_id,
                    run_token,
                    sess.id.clone(),
                    cwd,
                    max_workers,
                    sess.agent.clone(),
                    sess.model.clone(),
                    sess.provider_session_id.clone(),
                ))
            })
        else {
            return;
        };
        let lead_norm = Self::normalize_provider_id(&lead_agent);
        let lead_account = self.active_account_id_for(&lead_norm);
        let lead_effort = self
            .effective_effort_for(&lead_agent, Some(&lead_model))
            .map(|e| e.as_key().to_string());
        let worker_role_prefs = self.agents_full.prefs.orch_roles.clone();
        let active_accounts: HashMap<String, String> = [
            "claude",
            "codex",
            "antigravity",
            "grok",
            "opencode",
            "copilot",
            "incode",
        ]
        .into_iter()
        .map(|p| (p.to_string(), self.active_account_id_for(p)))
        .collect();
        let host_info = self.build_orch_host_info(&sess_id, &cwd, max_workers);
        let host_id = self.orch_host_id.clone();
        // Register the Lead's control grant synchronously BEFORE spawning any background work or
        // lead turn so `watchman-cli control` works immediately on millisecond 0 after resume.
        let sync_tok = if run_token.trim().is_empty() {
            watchman_engine::orch_run_token_load(&run_id)
                .ok()
                .flatten()
                .unwrap_or_default()
        } else {
            run_token.clone()
        };
        if !sync_tok.is_empty() {
            let _ = watchman_engine::register_lead_control_grant(
                &sess_id,
                &run_id,
                &sync_tok,
                &cwd,
            );
        }
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-orch-resume", move || {
                if let Err(err) = orch_run_resume_host(&run_id, &host_info) {
                    handle.update_if(move |s, _| {
                        s.push_notice(
                            NoticeKind::Error,
                            "Could not resume orchestration",
                            Some(err),
                            Some("orchestrator"),
                        );
                        true
                    });
                    return;
                }
                let effective_tok = if run_token.trim().is_empty() {
                    watchman_engine::orch_run_token_load(&run_id)
                        .ok()
                        .flatten()
                        .unwrap_or_default()
                } else {
                    run_token.clone()
                };
                if !effective_tok.is_empty() {
                    let _ = watchman_engine::orch_run_token_save(&run_id, &effective_tok);
                    let _ = watchman_engine::register_lead_control_grant(
                        &sess_id,
                        &run_id,
                        &effective_tok,
                        &cwd,
                    );
                }
                let _ = watchman_engine::control_save(watchman_engine::SavedControlState {
                    session_id: sess_id.clone(),
                    run_id: run_id.clone(),
                    cwd: cwd.clone(),
                    status: "active".into(),
                    updated_at_ms: watchman_engine::current_unix_ms(),
                    snapshot: serde_json::json!({ "resumed": true }),
                });
                spawn_orch_host_loops(
                    handle,
                    sess_id,
                    run_id,
                    cwd,
                    host_id,
                    (lead_agent, lead_model, lead_account, lead_effort),
                    lead_psid,
                    worker_role_prefs,
                    active_accounts,
                );
            });
        }
    }

    /// Auto-resumes a paused orchestration run when the owner sends a follow-up prompt in the
    /// session box (e.g. `"resume the work"`), unless the run is on a budget hold or the prompt
    /// explicitly asks to stop/cancel. Refreshes the Lead control grant and restarts host loops.
    /// Topic: orchestration host loops
    pub(crate) fn maybe_auto_resume_paused_orch_on_prompt(
        &mut self,
        sess_idx: usize,
        prompt: &str,
    ) {
        let should_resume = self.sessions.get(sess_idx).is_some_and(|sess| {
            sess.orch_run
                .as_ref()
                .is_some_and(|r| r.status == "paused" && !r.budget_hold)
        });
        if !should_resume {
            return;
        }
        let low = prompt.trim().to_ascii_lowercase();
        let is_stop_intent = low == "stop"
            || low.starts_with("stop ")
            || low.starts_with("cancel ")
            || low == "cancel";
        if !is_stop_intent {
            self.orch_run_resume_active(sess_idx);
        }
    }

    /// Sends a wake nudge to the active orchestration run's lead agent.
    /// Wakes both an active `control wait` in `inmem` AND an idle/stopped lead session (e.g. Codex)
    /// by fetching fresh `awaitingLead` state and submitting a wake turn when the lead is not busy.
    /// Topic: orchestration host loops
    pub fn orch_run_wake_active(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((sess_id, run_id, cwd, cached_prompt)) =
            self.sessions.get(sess_idx).and_then(|s| {
                let run = s.orch_run.as_ref()?;
                let cwd = if s.project_path.trim().is_empty() {
                    fallback_cwd
                } else {
                    s.project_path.clone()
                };
                Some((
                    s.id.clone(),
                    run.run_id.clone(),
                    cwd,
                    run.awaiting_lead_prompt.clone(),
                ))
            })
        else {
            return;
        };
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-orch-wake", move || {
                let _ = orch_wake_run(&run_id);
                let fresh_prompt = orch_fetch_run_view(&run_id, &cwd)
                    .ok()
                    .and_then(|v| v.awaiting_lead_prompt)
                    .or(cached_prompt)
                    .filter(|p| !p.trim().is_empty())
                    .unwrap_or_else(|| {
                        "Wake check: review the active orchestration run's worker results and continue."
                            .into()
                    });
                handle.update_if(move |s, _| {
                    let idle = s
                        .sessions
                        .iter()
                        .find(|x| x.id == sess_id)
                        .is_some_and(|x| !x.busy);
                    if idle {
                        s.submit_automated_session_prompt_with_origin(
                            &sess_id,
                            fresh_prompt,
                            "manual:wake",
                        );
                        return true;
                    }
                    false
                });
            });
        }
        self.push_notice(
            NoticeKind::Info,
            "Woke orchestration lead",
            None,
            Some("orchestrator"),
        );
    }

    /// Saves the previous session's composer draft and restores the active session's own draft,
    /// agent, model, and effort so different projects and windows never share typed text or models.
    /// Topic: session isolation
    pub fn sync_active_session_context(&mut self) {
        let next_sid = self
            .sessions
            .get(self.active_session)
            .map(|s| s.id.clone())
            .unwrap_or_default();
        if self.session_input_owner_id == next_sid {
            return;
        }
        if !self.session_input_owner_id.is_empty() {
            let prev = self.session_input_owner_id.clone();
            if self.session_input.text.is_empty() {
                self.session_draft_inputs.remove(&prev);
            } else {
                self.session_draft_inputs
                    .insert(prev, self.session_input.text.clone());
            }
        }
        let next_draft = if next_sid.is_empty() {
            String::new()
        } else {
            self.session_draft_inputs
                .get(&next_sid)
                .cloned()
                .unwrap_or_default()
        };
        self.session_input = if next_draft.is_empty() {
            TextEdit::default()
        } else {
            TextEdit::new(next_draft)
        };
        self.session_input_owner_id = next_sid.clone();
        // First restore the project's persisted settings (agent, model, effort, fast mode, modes),
        // then layer any session-specific agent/model/effort override on top.
        let proj_path = self
            .sessions
            .get(self.active_session)
            .map(|s| s.project_path.clone())
            .filter(|p| !p.trim().is_empty())
            .or_else(|| self.current_project().map(|p| p.path.clone()))
            .unwrap_or_default();
        self.restore_project_settings(&proj_path);
        if let Some(sess) = self.sessions.get(self.active_session) {
            let sess_agent = sess.agent.clone();
            let sess_model = sess.model.clone();
            if !sess_agent.trim().is_empty() {
                self.selected_agent = sess_agent.clone();
                if !sess_model.trim().is_empty() {
                    self.selected_model = sess_model.clone();
                }
                if let Some(saved_eff) = self.session_efforts.get(&next_sid).copied() {
                    self.reasoning_effort = saved_eff;
                }
                self.clamp_effort_to(
                    &sess_agent,
                    (!sess_model.is_empty()).then_some(sess_model.as_str()),
                );
            }
        }
    }

    /// Returns the composer `TextEdit` owned by the currently active session, syncing drafts first.
    /// Topic: session isolation
    pub fn active_session_input_mut(&mut self) -> &mut TextEdit {
        self.sync_active_session_context();
        &mut self.session_input
    }

    /// Returns the active session's `TextEdit` for read-only rendering, or `None` if `session_input`
    /// still belongs to another session (preventing any cross-project text bleed on the first frame).
    /// Topic: session isolation
    pub fn active_session_input_for_view(&self) -> Option<&TextEdit> {
        let cur_sid = self
            .sessions
            .get(self.active_session)
            .map(|s| s.id.as_str())
            .unwrap_or("");
        if self.session_input_owner_id.is_empty() || self.session_input_owner_id == cur_sid {
            Some(&self.session_input)
        } else {
            None
        }
    }

    /// Sets reasoning effort for the active session and persists it on the active project
    /// without forcing it onto other open projects.
    /// Topic: session isolation
    pub fn set_session_reasoning_effort(&mut self, eff: ReasoningEffort) {
        self.reasoning_effort = eff;
        if let Some(sess) = self.sessions.get(self.active_session) {
            self.session_efforts.insert(sess.id.clone(), eff);
        }
        self.save_active_project_settings();
    }
}

/// Launch parameters for a single background orchestration Lead or worker turn thread.
/// Topic: orchestration turns
struct OrchTurnLaunch {
    handle: rune::AppHandle<WatchmanState>,
    rid_w: String,
    cwd_w: String,
    lead_sid: String,
    sid: String,
    initial_text: String,
    dispatch_id: Option<String>,
    is_lead: bool,
    slot: OrchWorkerSlot,
    workers_w: Arc<Mutex<HashMap<String, OrchWorkerSlot>>>,
    lead_psid_w: Arc<Mutex<Option<String>>>,
    active_turns_w: Arc<Mutex<HashSet<String>>>,
    pending_steers_w: Arc<Mutex<HashMap<String, Vec<String>>>>,
}

/// Spawns a background orchestration Lead or worker turn thread with automatic 3-hop
/// provider/account/bucket fallback and live sandbox event forwarding.
/// Topic: orchestration turns
fn spawn_orch_turn_thread(launch: OrchTurnLaunch) {
    let OrchTurnLaunch {
        handle,
        rid_w,
        cwd_w,
        lead_sid,
        sid,
        initial_text,
        dispatch_id,
        is_lead,
        mut slot,
        workers_w,
        lead_psid_w,
        active_turns_w,
        pending_steers_w,
    } = launch;
    if let Ok(mut g) = active_turns_w.lock() {
        g.insert(sid.clone());
    }
    let _ = rune::task::spawn("watchman-orch-worker-turn", move || {
        let mut current_text = initial_text;
        let mut current_dispatch = dispatch_id;
        loop {
            // Clear any leftover cancellation mark from a prior stop/integrate intent on this
            // worker/lead session id so a retried task never dies immediately with "Stopped by owner".
            watchman_engine::clear_session_cancelled(&sid);
            let _ = orch_report_fact_retry(
                &rid_w,
                &cwd_w,
                serde_json::json!({ "fact": "turn_started", "session_id": &sid }),
            );
            let mut ui_turn_meta: Option<(u64, u64)> = None;
            let lead_turn_started = std::time::Instant::now();
            if is_lead {
                let (tx_meta, rx_meta) = std::sync::mpsc::channel::<(u64, u64)>();
                let lead_u = lead_sid.clone();
                let ag_u = slot.harness.clone();
                let mod_u = slot.model.clone();
                let prompt_preview: String = current_text.chars().take(160).collect();
                handle.update_if(move |s, _| {
                    if let Some(idx) = s.sessions.iter().position(|x| x.id == lead_u) {
                        let tid = s.alloc_session_turn_id(idx);
                        if let Some(sess) = s.sessions.get_mut(idx) {
                            sess.busy = true;
                            sess.active_activity = "Orchestrator lead working…".into();
                            let tgen = sess.turn_gen;
                            sess.turns.push(SessionTurn {
                                id: tid,
                                agent: ag_u,
                                model: mod_u,
                                user_prompt: prompt_preview,
                                attachments: Vec::new(),
                                work_summary: "Orchestrator lead turn…".into(),
                                work_open: true,
                                phases: Vec::new(),
                                subagents: sess.subagents.clone(),
                                assistant_markdown: String::new(),
                                pending: true,
                                // Record real local date+time on every orchestrator lead turn.
                                timestamp: watchman_engine::format_local_datetime_now(),
                                duration: String::new(),
                                metrics_tooltip: "Orchestrator lead".into(),
                                copied: false,
                            });
                            let _ = tx_meta.send((tgen, tid));
                        }
                    }
                    true
                });
                ui_turn_meta = rx_meta.recv_timeout(std::time::Duration::from_millis(500)).ok();
            }

            // Proactive 98% pre-turn handoff: if this worker/lead's current (provider, account, bucket)
            // is already at >= 98% used (<= 2% left on 5h/7d) or cooled down, switch immediately
            // BEFORE wasting a failing turn so the new CLI/account continues via Incord memory handoff.
            {
                let (tx_pre, rx_pre) = std::sync::mpsc::channel::<Option<FallbackTarget>>();
                let pre_a = slot.harness.clone();
                let pre_m = slot.model.clone();
                let pre_acc = slot.account_id.clone();
                handle.update_if(move |s, _| {
                    let next = s.proactive_fallback_at_98(&pre_a, &pre_m, &pre_acc);
                    let _ = tx_pre.send(next);
                    false
                });
                if let Some(hop) = rx_pre
                    .recv_timeout(std::time::Duration::from_millis(500))
                    .ok()
                    .flatten()
                {
                    app_log_line(
                        "orch.worker.proactive_fallback_98",
                        &format!(
                            "run={rid_w} sid={sid} from={}:{}({}) to={}:{}({}) reason={}",
                            slot.harness,
                            slot.model,
                            slot.account_id,
                            hop.agent,
                            hop.model,
                            hop.account_id,
                            hop.reason
                        ),
                    );
                    slot.harness = hop.agent.clone();
                    slot.model = hop.model.clone();
                    slot.account_id = hop.account_id.clone();
                    slot.provider_session_id = None;
                    if !is_lead
                        && let Ok(mut g) = workers_w.lock()
                        && let Some(entry) = g.get_mut(&sid)
                    {
                        entry.harness = hop.agent;
                        entry.model = hop.model;
                        entry.account_id = hop.account_id;
                        entry.provider_session_id = None;
                    }
                }
            }

            // Orchestration workers & leads get automatic 6-hop fallback (sibling account ->
            // Antigravity cross-bucket -> model -> next installed CLI & healthy bucket) on quota/429/auth/crash
            // so a single provider limit never fails a worker or stalls sibling tasks.
            let mut tried_targets: Vec<(String, String, String)> = Vec::new();
            let mut attempt_idx = 0usize;
            // Track one automatic fresh-thread recovery per turn when a resumed provider
            // conversation ID vanishes mid-run, carrying its ID to fetch its Incord memory packet.
            let mut stale_conv_retried = false;
            let mut stale_prev_psid: Option<String> = None;
            let res = loop {
                let attempt_res = if should_use_incode_chat(&slot.harness, &slot.model) {
                    send_engine_chat(
                        &slot.harness,
                        &slot.model,
                        &[("user".into(), current_text.clone())],
                    )
                    .map(|r| (r.text, r.input_tokens + r.output_tokens, None))
                } else {
                    // On cold start, restart, or post-fallback (`provider_session_id` is None),
                    // always prime BOTH leads and workers from Incord's `GET /v1/memory/session/packet`
                    // so they never start blind or resume a stale provider transcript.
                    let mut turn_mem_parts: Vec<String> = Vec::new();
                    if slot.provider_session_id.is_none() {
                        let pkt = watchman_engine::fetch_session_memory_with_context(
                            &slot.work_cwd,
                            &current_text,
                            Some(&sid),
                            stale_prev_psid.as_deref(),
                            &[],
                            &slot.harness,
                        );
                        if !pkt.text.trim().is_empty() {
                            app_log_line(
                                "orch.session_packet_loaded",
                                &format!("run={rid_w} sid={sid} lead={is_lead} chars={}", pkt.text.len()),
                            );
                            turn_mem_parts.push(pkt.text);
                        }
                        // Inject compact `<orchestration_resume_state>` for Lead cold/resumed turns
                        // so the Lead knows exact accepted/failed task IDs immediately without re-reading the repo.
                        if is_lead
                            && let Ok(snap) = watchman_engine::orch_fetch_run_summary(&rid_w, &cwd_w)
                            && !snap.tasks.is_empty()
                        {
                            turn_mem_parts
                                .push(watchman_engine::build_orch_resume_context_block(&snap));
                        }
                        // Inject host & sandbox capability manifest (T2.4) + auto-trim guidance (T1.2)
                        // on cold start so planners/workers never loop on platform-impossible tests
                        // or dump untrimmed multi-KB build logs into context.
                        let cap_manifest = watchman_engine::detect_host_capabilities_manifest(&cwd_w);
                        turn_mem_parts.push(watchman_engine::format_host_capabilities_block(
                            &cap_manifest,
                        ));
                        // Inject compact `<2K` mid-task checkpoint handoff if this worker rotated threads (T1.3).
                        if !is_lead
                            && let Some(handoff) = WORKER_CHECKPOINT_HANDOFFS
                                .get_or_init(|| Mutex::new(HashMap::new()))
                                .lock()
                                .ok()
                                .and_then(|mut g| g.remove(&sid))
                        {
                            turn_mem_parts.push(handoff);
                        }
                        if !is_lead {
                            turn_mem_parts
                                .push(watchman_engine::WORKER_AUTO_TRIM_GUIDANCE.to_string());
                        }
                        if !is_lead
                            && let Some(cli) = watchman_engine::resolve_watchman_control_cli_path()
                        {
                            turn_mem_parts.push(watchman_engine::watchman_tools_instructions(
                                &cli,
                                &slot.harness,
                            ));
                        }
                    }
                    let worker_tools_mem = (!turn_mem_parts.is_empty())
                        .then(|| turn_mem_parts.join("\n\n"));
                    let req = HarnessTurnRequest {
                        session_id: sid.clone(),
                        agent: slot.harness.clone(),
                        model: slot.model.clone(),
                        effort: slot.effort.clone(),
                        account_id: slot.account_id.clone(),
                        cwd: slot.work_cwd.clone(),
                        prompt: current_text.clone(),
                        memory_block: worker_tools_mem,
                        proxy_level: 2,
                        planning: false,
                        provider_session_id: slot.provider_session_id.clone(),
                        skip_memory_record: false,
                    };
                    let h_ev = handle.clone();
                    let lead_ev = lead_sid.clone();
                    let task_ev = slot.task_id.clone();
                    let rid_ev = rid_w.clone();
                    let cwd_ev = cwd_w.clone();
                    let sid_ev = sid.clone();
                    let disp_ev = current_dispatch.clone();
                    run_harness_turn(&req, move |ev| {
                        match &ev {
                            HarnessStreamEvent::ToolStep {
                                kind,
                                target,
                                detail,
                                done,
                                failed,
                                ..
                            } if *kind == HarnessToolKind::Run
                                && *done
                                && !*failed
                                && !target.trim().is_empty() =>
                            {
                                let _ = orch_report_verification_observed(
                                    &rid_ev,
                                    &cwd_ev,
                                    &sid_ev,
                                    target,
                                    true,
                                    detail.as_deref(),
                                );
                            }
                            HarnessStreamEvent::FileWrite { path, done, failed }
                                if !path.trim().is_empty() =>
                            {
                                if let Some(ref did) = disp_ev {
                                    let st = if *done {
                                        if *failed { "failed" } else { "completed" }
                                    } else {
                                        "started"
                                    };
                                    let _ = orch_report_write_observed(
                                        &rid_ev, &cwd_ev, &sid_ev, did, path, st,
                                    );
                                }
                            }
                            _ => {}
                        }
                        if let Some((tgen, tid)) = ui_turn_meta {
                            let l_id = lead_ev.clone();
                            h_ev.update_if(move |s, _| {
                                super::session::apply_harness_event(s, &l_id, tgen, tid, ev);
                                true
                            });
                        } else if let HarnessStreamEvent::ToolStep { verb, target, .. } = ev {
                            let l_id = lead_ev.clone();
                            let t_id = task_ev.clone();
                            let act = watchman_kit::single_line_label(
                                &format!("{verb} {target}"),
                                "Working",
                            );
                            h_ev.update_if(move |s, _| {
                                if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == l_id) {
                                    sess.active_activity = format!("Worker {t_id}: {act}");
                                    return true;
                                }
                                false
                            });
                        }
                    })
                    .map(|r| (r.text, r.input_tokens + r.output_tokens, r.conversation_id))
                };

                match attempt_res {
                    Ok(ok) => break Ok(ok),
                    Err(err) => {
                        // Recover automatically when the provider drops a resumed conversation ID
                        // (e.g. Antigravity `conversation "..." not found`) instead of failing
                        // and pausing the orchestration run with the dead ID still attached.
                        if !watchman_engine::is_session_cancelled(&sid)
                            && !stale_conv_retried
                            && slot.provider_session_id.is_some()
                            && watchman_engine::is_stale_provider_conversation_error(&err)
                        {
                            stale_conv_retried = true;
                            let dead_psid = slot.provider_session_id.take();
                            stale_prev_psid = dead_psid.clone();
                            app_log_line(
                                "orch.stale_conversation_recovered",
                                &format!(
                                    "run={rid_w} sid={sid} lead={is_lead} dead_psid={} err={err}",
                                    dead_psid.as_deref().unwrap_or("-")
                                ),
                            );
                            // Clear the dead conversation ID on shared host state and UI session
                            // so future turns and manual Resume never reuse it.
                            if is_lead {
                                if let Ok(mut g) = lead_psid_w.lock() {
                                    *g = None;
                                }
                                let l_id = lead_sid.clone();
                                let e_u = err.clone();
                                handle.update_if(move |s, _| {
                                    if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == l_id) {
                                        super::session_recovery::clear_stale_provider_conversation_on_err(
                                            sess, &e_u,
                                        );
                                        sess.active_activity =
                                            "Lead conversation expired — retrying fresh with Incord memory…".into();
                                        super::session::persist_session_local(sess);
                                    }
                                    true
                                });
                            } else if let Ok(mut g) = workers_w.lock()
                                && let Some(entry) = g.get_mut(&sid)
                            {
                                entry.provider_session_id = None;
                            }
                            continue;
                        }
                        if watchman_engine::is_session_cancelled(&sid)
                            || attempt_idx >= 6
                            || !classify_turn_failure(&err).is_fallback_eligible()
                        {
                            break Err(err);
                        }
                        tried_targets.push((
                            slot.harness.clone(),
                            slot.model.clone(),
                            slot.account_id.clone(),
                        ));
                        let (tx_fb, rx_fb) = std::sync::mpsc::channel::<Option<FallbackTarget>>();
                        let cur_a = slot.harness.clone();
                        let cur_m = slot.model.clone();
                        let cur_acc = slot.account_id.clone();
                        let err_snap = err.clone();
                        let tried_snap = tried_targets.clone();
                        // Refresh live multi-account usage and compute the next healthy
                        // sibling account, Antigravity bucket, or cross-provider CLI target.
                        handle.update_if(move |s, _| {
                            s.refresh_usage();
                            let next = s.next_fallback_target_for_failure(
                                &cur_a,
                                &cur_m,
                                &cur_acc,
                                &err_snap,
                                &tried_snap,
                            );
                            let _ = tx_fb.send(next);
                            false
                        });
                        let Some(hop) = rx_fb
                            .recv_timeout(std::time::Duration::from_millis(500))
                            .ok()
                            .flatten()
                        else {
                            break Err(err);
                        };
                        app_log_line(
                            "orch.worker.fallback",
                            &format!(
                                "run={rid_w} sid={sid} from={}:{} to={}:{} reason={} err={}",
                                slot.harness, slot.model, hop.agent, hop.model, hop.reason, err
                            ),
                        );
                        slot.harness = hop.agent.clone();
                        slot.model = hop.model.clone();
                        slot.account_id = hop.account_id.clone();
                        slot.provider_session_id = None;
                        if !is_lead
                            && let Ok(mut g) = workers_w.lock()
                            && let Some(entry) = g.get_mut(&sid)
                        {
                            entry.harness = hop.agent;
                            entry.model = hop.model;
                            entry.account_id = hop.account_id;
                            entry.provider_session_id = None;
                        }
                        attempt_idx += 1;
                    }
                }
            };

            let settled = match res {
                Ok((txt, used, cid)) => {
                    if let Some(c) = cid {
                        slot.provider_session_id = Some(c.clone());
                        if is_lead {
                            if let Ok(mut g) = lead_psid_w.lock() {
                                *g = Some(c.clone());
                            }
                        } else if let Ok(mut g) = workers_w.lock()
                            && let Some(entry) = g.get_mut(&sid)
                        {
                            entry.provider_session_id = Some(c);
                        }
                    }
                    if let Some((tgen, tid)) = ui_turn_meta {
                        let l_id = lead_sid.clone();
                        let txt_u = txt.clone();
                        let cid_u = slot.provider_session_id.clone();
                        // Compute real elapsed duration and completion timestamp so settled lead
                        // turns never remain stuck on `now · ..`.
                        let elapsed_lbl = watchman_engine::format_elapsed_duration(
                            lead_turn_started.elapsed().as_secs_f32(),
                        );
                        let settled_ts = watchman_engine::format_local_datetime_now();
                        handle.update_if(move |s, _| {
                            // Track settlement so queued owner follow-ups drain after dropping `&mut SessionRecord`.
                            let mut drained = false;
                            if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == l_id)
                                && sess.turn_gen == tgen
                            {
                                sess.busy = false;
                                sess.active_activity.clear();
                                sess.updated = settled_ts.clone();
                                sess.cache_warm = true;
                                sess.cache_last_used_ms = watchman_engine::current_unix_ms();
                                sess.cache_spell_acted = false;
                                if let Some(c) = cid_u {
                                    sess.provider_session_id = Some(c);
                                }
                                if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == tid) {
                                    tr.pending = false;
                                    tr.work_open = false;
                                    tr.timestamp = settled_ts;
                                    tr.duration = elapsed_lbl.clone();
                                    tr.work_summary = format!("Orchestrator lead done ({elapsed_lbl})");
                                    if tr.assistant_markdown.trim().is_empty() && !txt_u.is_empty() {
                                        tr.assistant_markdown = txt_u;
                                    }
                                }
                                super::session::persist_session_local(sess);
                                drained = true;
                            }
                            if drained { super::chat_prompt::drain_session_followup_queue(s, &l_id); }
                            true
                        });
                    }
                    Ok((txt, used))
                }
                Err(e) => {
                    if let Some((tgen, tid)) = ui_turn_meta {
                        let l_id = lead_sid.clone();
                        let e_u = e.clone();
                        let elapsed_lbl = watchman_engine::format_elapsed_duration(
                            lead_turn_started.elapsed().as_secs_f32(),
                        );
                        let failed_ts = watchman_engine::format_local_datetime_now();
                        handle.update_if(move |s, _| {
                            // Track failure settlement so queued owner follow-ups drain after dropping `&mut SessionRecord`.
                            let mut drained = false;
                            if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == l_id)
                                && sess.turn_gen == tgen
                            {
                                sess.busy = false;
                                sess.active_activity.clear();
                                sess.updated = failed_ts.clone();
                                if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.id == tid) {
                                    tr.pending = false;
                                    tr.work_open = false;
                                    tr.timestamp = failed_ts;
                                    tr.duration = elapsed_lbl;
                                    let short_err: String = e_u.lines().next().unwrap_or(&e_u).chars().take(96).collect();
                                    tr.work_summary = format!("Orchestrator lead failed: {short_err}");
                                    let guidance = if e_u.to_ascii_lowercase().contains("usage limit")
                                        || e_u.to_ascii_lowercase().contains("rate limit")
                                        || e_u.to_ascii_lowercase().contains("quota")
                                    {
                                        "Next step: Watchman will auto-fallback or resume when a healthy account/model has headroom; you can also switch the lead model in the composer."
                                    } else {
                                        "Next step: Check the error above; Watchman's bounded wake loop will retry or escalate to Proxy/Owner if it repeats."
                                    };
                                    let err_block = format!("**Orchestrator lead error:** {e_u}\n\n> {guidance}");
                                    if tr.assistant_markdown.trim().is_empty() {
                                        tr.assistant_markdown = err_block;
                                    } else {
                                        tr.assistant_markdown.push_str("\n\n---\n\n");
                                        tr.assistant_markdown.push_str(&err_block);
                                    }
                                }
                                super::session::persist_session_local(sess);
                                drained = true;
                            }
                            if drained { super::chat_prompt::drain_session_followup_queue(s, &l_id); }
                            true
                        });
                    }
                    Err(e)
                }
            };
            // Apply Tier 1.2 output trimming, Tier 1.3 mid-task checkpoint rotation (>=120K tokens),
            // and Tier 2.5 zero-LLM pre-review classification before reporting TurnSettled to Lead.
            let mut fact = match settled {
                Ok((txt, tok)) => {
                    if !is_lead
                        && watchman_engine::should_checkpoint_worker_context(tok, 50_000)
                    {
                        app_log_line(
                            "orch.worker.checkpoint_rotated",
                            &format!("run={rid_w} sid={sid} used={tok} rotating to fresh thread"),
                        );
                        // Build and stash compact `<2K` live-diff handoff for the next fresh worker turn (T1.3).
                        let checkpoint = watchman_engine::build_worker_checkpoint_handoff_prompt(
                            &slot.task_id,
                            &slot.work_cwd,
                            "run the task's required build/test verification",
                            &txt,
                        );
                        if let Ok(mut g) = WORKER_CHECKPOINT_HANDOFFS
                            .get_or_init(|| Mutex::new(HashMap::new()))
                            .lock()
                        {
                            g.insert(sid.clone(), checkpoint);
                        }
                        slot.provider_session_id = None;
                        if let Ok(mut g) = workers_w.lock()
                            && let Some(entry) = g.get_mut(&sid)
                        {
                            entry.provider_session_id = None;
                        }
                    }
                    let mut final_txt = if txt.chars().count() > 20_000 {
                        watchman_engine::trim_worker_shell_output(&txt, 220)
                    } else {
                        txt
                    };
                    if !is_lead {
                        match watchman_engine::classify_worker_pre_review(&final_txt, 0, 0) {
                            watchman_engine::PreReviewVerdict::ReadyForLeadAccept {
                                host_capability_only: true,
                            } => {
                                final_txt.push_str(
                                    "\n\n[Watchman Pre-Review: remaining items are external host/sandbox capability skips only (`SKIP_HOST_CAPABILITY`); eligible for Lead accept with `leadVerifiedEvidence`.]",
                                );
                            }
                            watchman_engine::PreReviewVerdict::AutoNudgeWorker(ref note) => {
                                app_log_line(
                                    "orch.worker.pre_review_note",
                                    &format!("run={rid_w} sid={sid} note={note}"),
                                );
                            }
                            _ => {}
                        }
                    }
                    let total_chars = final_txt.chars().count();
                    let skip = total_chars.saturating_sub(20_000);
                    let tail: String = final_txt.chars().skip(skip).collect();
                    // Include the exact active `model` (including Lead & fallback-hopped models)
                    // so `inmem`'s `spend.redb` prices Lead and Worker turns accurately instead of
                    // falling back to an unpriced `"orchestrator"` label.
                    serde_json::json!({
                        "fact": "turn_settled",
                        "session_id": &sid,
                        "status": "completed",
                        "text_tail": tail,
                        "used": tok,
                        "model": &slot.model,
                    })
                }
                Err(err) => serde_json::json!({
                    "fact": "turn_settled",
                    "session_id": &sid,
                    "status": "failed",
                    "error": err,
                    "model": &slot.model,
                }),
            };
            if let Some(d) = current_dispatch.as_deref().filter(|s| !s.is_empty()) {
                fact["dispatch_id"] = serde_json::json!(d);
            }
            let _ = orch_report_fact_retry(&rid_w, &cwd_w, fact);
            // Refresh live provider + per-account usage immediately after every settled worker/lead
            // turn so 95%/98% proactive handoff and footer meters never lag behind active consumption.
            handle.update_if(|s, _| {
                s.refresh_usage();
                false
            });

            let next_steer = pending_steers_w
                .lock()
                .ok()
                .and_then(|mut q| q.remove(&sid))
                .filter(|v| !v.is_empty())
                .map(|v| v.join("\n\n"));
            if let Some(steer_txt) = next_steer {
                current_text = steer_txt;
                current_dispatch = None;
                continue;
            }
            break;
        }
        if let Ok(mut g) = active_turns_w.lock() {
            g.remove(&sid);
        }
    });
}

#[cfg(test)]
mod project_isolation_tests {
    use super::*;
    use crate::state::{Page, SessionRecord};

    /// Verifies that typing in Project A's composer never leaks into Project B, that each
    /// project preserves its own model/effort/modes across switches and page changes, and that
    /// UMA Chat keeps its own independent model selection.
    /// Topic: tests
    #[test]
    fn projects_and_chat_keep_independent_drafts_models_and_modes() {
        let mut s = WatchmanState::default();
        s.proj.persist_to_disk = false;
        s.sessions.push(SessionRecord {
            id: "s-proj-a".into(),
            project_path: "D:/Projects/niyam".into(),
            agent: "antigravity".into(),
            model: "gemini-pro-orchestrator".into(),
            ..SessionRecord::default()
        });
        s.sessions.push(SessionRecord {
            id: "s-proj-b".into(),
            project_path: "D:/Projects/Watchman-RUST".into(),
            agent: "claude".into(),
            model: "claude-opus-5-5".into(),
            ..SessionRecord::default()
        });

        // Start in Project A, type "hi", and save Project A's settings.
        s.active_session = 0;
        s.sync_active_session_context();
        s.active_session_input_mut().text = "hi".into();
        s.save_active_project_settings();
        assert_eq!(s.selected_model, "gemini-pro-orchestrator");

        // Switch to Project B: composer must be empty (not "hi") and model must be Project B's.
        s.active_session = 1;
        s.sync_active_session_context();
        assert_eq!(s.session_input.text, "");
        assert_eq!(s.selected_agent, "claude");
        assert_eq!(s.selected_model, "claude-opus-5-5");

        // Navigate away to Chat and back to Workspace; Project B keeps its own model, while Chat
        // does not inherit Project B's Workspace model.
        s.uma.chat_agent = "codex".into();
        s.uma.chat_model = "gpt-5.6".into();
        s.navigate(Page::Chat);
        assert_eq!(s.uma_effective_model(), "gpt-5.6");
        s.navigate(Page::Workspace);
        assert_eq!(s.selected_model, "claude-opus-5-5");

        // Switch back to Project A: "hi" and Project A's model are restored intact.
        s.active_session = 0;
        s.sync_active_session_context();
        assert_eq!(s.session_input.text, "hi");
        assert_eq!(s.selected_agent, "antigravity");
        assert_eq!(s.selected_model, "gemini-pro-orchestrator");
    }

    /// Verifies `tasks_to_subagents` marks ONLY actively running/starting workers as `active`,
    /// keeping `"queued"` and `"failed"` workers static in the sidebar Worktrees tree.
    /// Topic: tests
    #[test]
    fn tasks_to_subagents_marks_only_running_workers_active() {
        let tasks = vec![
            watchman_engine::OrchTaskSnapshot {
                task_id: "t-run".into(),
                title: "Running worker".into(),
                status: "running".into(),
                ..watchman_engine::OrchTaskSnapshot::default()
            },
            watchman_engine::OrchTaskSnapshot {
                task_id: "t-q".into(),
                title: "Queued worker".into(),
                status: "queued".into(),
                ..watchman_engine::OrchTaskSnapshot::default()
            },
            watchman_engine::OrchTaskSnapshot {
                task_id: "t-fail".into(),
                title: "Failed worker".into(),
                status: "failed".into(),
                error: Some("boom".into()),
                ..watchman_engine::OrchTaskSnapshot::default()
            },
        ];
        let subs = tasks_to_subagents(&tasks);
        assert!(subs[0].active && !subs[0].failed);
        assert!(!subs[1].active && !subs[1].failed);
        assert!(!subs[2].active && subs[2].failed);
    }

    /// Verifies clicking Resume on an orchestration run paused by a missing provider conversation
    /// clears the stale `provider_session_id` and archives it into `memory_session_ids`.
    /// Topic: tests
    #[test]
    fn resume_clears_stale_provider_conversation_id_when_paused_on_missing_conv() {
        let mut s = WatchmanState::default();
        s.sessions.clear();
        s.sessions.push(super::super::SessionRecord {
            id: "session-lead".into(),
            agent: "antigravity".into(),
            model: "gemini-4-carbon-high".into(),
            provider_session_id: Some("604fed1f-f36b-49b7-afe8-375928d76419".into()),
            orch_run: Some(super::super::SessionOrchRun {
                run_id: "01MB4D496TB9H6CFWK868X66FV".into(),
                status: "paused".into(),
                last_pause_reason: Some(
                    r#"Antigravity: conversation "604fed1f-f36b-49b7-afe8-375928d76419" not found"#
                        .into(),
                ),
                ..super::super::SessionOrchRun::default()
            }),
            ..super::super::SessionRecord::default()
        });
        s.orch_run_resume_active(0);
        let sess = &s.sessions[0];
        assert!(sess.provider_session_id.is_none());
        assert!(
            sess.memory_session_ids
                .iter()
                .any(|x| x == "604fed1f-f36b-49b7-afe8-375928d76419")
        );
    }
}
