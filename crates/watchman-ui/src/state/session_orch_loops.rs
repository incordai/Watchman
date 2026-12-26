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

use watchman_engine::{
    app_log_line, cancel_active_harness_turn, create_git_worktree,
    orch_ack_intent, orch_fetch_run_view, orch_git_head_sha,
    orch_poll_intents, orch_wait_run_view,
};
use watchman_engine::agents::os_sandbox::{
    cleanup_worker_scratch_dir, prepare_worker_scratch_dir,
};
use watchman_engine::agents::wag_runtime::{mint_and_bind_worker_wag, revoke_worker_wag};
use watchman_engine::harness::runner::set_worker_sandbox_required;

use super::session_fallback::{
    OrchWorkerSlot, handle_orch_answer_question, handle_orch_respond_approval, resolve_orch_slot,
    resolve_worker_sid_for_key, spawn_orch_turn_thread,
};
use super::{SubagentRun, WatchmanState};

static ORCH_LOOP_STOPS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

pub(crate) fn register_orch_loop_stop(run_id: &str) -> Arc<AtomicBool> {
    let map = ORCH_LOOP_STOPS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut g = map.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = g.insert(run_id.to_string(), Arc::new(AtomicBool::new(false))) {
        prev.store(true, Ordering::SeqCst);
    }
    Arc::clone(g.get(run_id).expect("just inserted"))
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
            active: matches!(t.status.as_str(), "running" | "starting" | "queued"),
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

/// Spawns the two live engine orchestration loops matching `engineOrchestrator.ts`:
/// 1. View long-poll (`GET /v1/orch/runs/{id}/wait`) updating worker cards in real time.
/// 2. Intent executor (`GET /v1/orch/runs/{id}/intents`) handling all 8 intent kinds with
///    real Git worktrees (with real HEAD commit SHA `base`), per-worker WAG mint/revoke,
///    scratch isolation, and 404 cleanup.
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
        while !stop_v.load(Ordering::SeqCst) {
            match orch_wait_run_view(&rid_v, &cwd_v, rev, 20) {
                Ok(snap) => {
                    rev = snap.rev;
                    let term_status = snap.status.clone();
                    let term_rev = snap.rev;
                    let terminal = matches!(term_status.as_str(), "finished" | "stopped");
                    let sid_u = sid_v.clone();
                    h_view.update_if(move |s, _| {
                        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_u)
                            && let Some(ref mut run) = sess.orch_run
                            && run.run_id == snap.run_id
                        {
                            run.status = snap.status.clone();
                            run.error = snap.error.clone();
                            run.last_pause_reason = snap.last_pause_reason.clone();
                            run.awaiting_lead_prompt = snap.awaiting_lead_prompt.clone();
                            run.budget_hold = snap.budget_hold;
                            run.tasks = snap.tasks.clone();
                            run.rev = snap.rev;
                            sess.subagents = tasks_to_subagents(&snap.tasks);
                        }
                        true
                    });
                    if terminal {
                        watchman_engine::revoke_lead_control_grant(&sid_v);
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
                        let harness = intent.payload.get("harness").and_then(|v| v.as_str()).unwrap_or("incode").to_string();
                        let model = intent.payload.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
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
                        if let Ok(view) = orch_fetch_run_view(&run_id, &cwd)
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
                                Ok(wt) => (wt.path, "worktree", Some(wt.branch)),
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
                        let worker_effort = intent
                            .payload
                            .pointer("/model_settings/effort")
                            .or_else(|| intent.payload.get("effort"))
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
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
                        let scratch_dir_str = match prepare_worker_scratch_dir(&sid) {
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
                        spawn_orch_turn_thread(
                            h_intent.clone(),
                            run_id.clone(),
                            cwd.clone(),
                            lead_session_id.clone(),
                            sid,
                            text,
                            None,
                            is_lead,
                            slot,
                            Arc::clone(&workers),
                            Arc::clone(&lead_psid),
                            Arc::clone(&active_turns),
                            Arc::clone(&pending_steers),
                        );
                    }
                    "submit" => {
                        let sid = intent.payload.get("session_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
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
                        spawn_orch_turn_thread(
                            h_intent.clone(),
                            run_id.clone(),
                            cwd.clone(),
                            lead_session_id.clone(),
                            sid,
                            text,
                            dispatch_id,
                            is_lead,
                            slot,
                            Arc::clone(&workers),
                            Arc::clone(&lead_psid),
                            Arc::clone(&active_turns),
                            Arc::clone(&pending_steers),
                        );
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
                        watchman_engine::revoke_lead_control_grant(sid);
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
                        watchman_engine::revoke_lead_control_grant(&resolved_sid);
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
            if let Ok(snap) = orch_fetch_run_view(&run_id, &cwd)
                && matches!(snap.status.as_str(), "finished" | "stopped")
            {
                stop_i.store(true, Ordering::SeqCst);
                break;
            }
        }
        watchman_engine::revoke_lead_control_grant(&lead_session_id);
        cancel_orch_loop(&run_id);
    });
}
