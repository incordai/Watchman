//! Startup orchestration recovery (M1) and Budget Hold continuation (M5).
//! Kept in a dedicated module so `session_orch.rs` and `boot.rs` stay well below 2,000 lines.

#![forbid(unsafe_code)]

use serde_json::{Value, json};
use watchman_engine::{
    app_log_line, cancel_active_harness_turn, current_unix_ms, fetch_orch_runs,
    fetch_project_roadmap_turn_end, is_session_cancelled, orch_cancel_task_with_token,
    orch_fetch_run_view, orch_harness_has_engine_stop_hook, orch_run_delete, orch_run_stop_cwd,
    submit_orch_run_action,
};
use watchman_engine::agents::os_sandbox::cleanup_worker_scratch_dir;
use watchman_engine::agents::wag_runtime::revoke_worker_wag;
use watchman_engine::harness::runner::set_worker_sandbox_required;
use watchman_kit::NoticeKind;

use super::WatchmanState;
use super::session_orch_loops::{cancel_orch_loop, tasks_to_subagents};
use super::types::SessionOrchRun;

impl WatchmanState {
    /// M1 (`useOrchestrationHost.ts:288-292` + `engineOrchestrator.ts:582-714`):
    /// Lists any active or paused orchestration runs on `inmem` for the active project at boot
    /// and reattaches them to the matching session so unfinished work is never lost on restart.
    pub fn recover_unfinished_orch_runs(&mut self) {
        let cwd = self.active_workspace_cwd();
        if cwd.trim().is_empty() {
            return;
        }
        let Some(handle) = self.app_handle.clone() else {
            return;
        };
        std::thread::spawn(move || {
            let runs = match fetch_orch_runs(&cwd) {
                Ok(r) => r,
                Err(_) => return,
            };
            let unfinished: Vec<_> = runs
                .into_iter()
                .filter(|r| matches!(r.status.as_str(), "active" | "paused"))
                .collect();
            if unfinished.is_empty() {
                return;
            }
            for run in unfinished {
                let Ok(view) = orch_fetch_run_view(&run.id, &cwd) else {
                    continue;
                };
                if !matches!(view.status.as_str(), "active" | "paused") {
                    continue;
                }
                let persisted_token = watchman_engine::orch_run_token_load(&view.run_id)
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                let cwd_u = cwd.clone();
                app_log_line(
                    "orch.recover",
                    &format!("recovered run={} status={} tasks={}", view.run_id, view.status, view.tasks.len()),
                );
                handle.update_if(move |s, _| {
                    let target_idx = s
                        .sessions
                        .iter()
                        .position(|x| x.id == view.lead_session_id)
                        .or_else(|| {
                            s.sessions
                                .iter()
                                .position(|x| x.project_path.eq_ignore_ascii_case(&cwd_u))
                        })
                        .or_else(|| (!s.sessions.is_empty()).then_some(0));
                    let Some(idx) = target_idx else {
                        return false;
                    };
                    if let Some(sess) = s.sessions.get_mut(idx)
                        && sess.orch_run.is_none()
                    {
                        sess.subagents = tasks_to_subagents(&view.tasks);
                        sess.orch_run = Some(SessionOrchRun {
                            run_id: view.run_id.clone(),
                            run_token: persisted_token.clone(),
                            status: view.status.clone(),
                            max_workers: view.max_workers,
                            checkout: if view.checkout.is_empty() {
                                cwd_u.clone()
                            } else {
                                view.checkout.clone()
                            },
                            error: view.error.clone(),
                            last_pause_reason: view.last_pause_reason.clone(),
                            awaiting_lead_prompt: view.awaiting_lead_prompt.clone(),
                            awaiting_lead_key: view.awaiting_lead_key.clone(),
                            lead_envelope: None,
                            budget_hold: view.budget_hold,
                            tasks: view.tasks.clone(),
                            rev: view.rev,
                            stop_requested: false,
                        });
                        return true;
                    }
                    false
                });
            }
        });
    }

    /// M5 (`engineOrchestrator.ts:558-568`): clears a `budgetHold` on a paused run by sending
    /// `{ action: "budget", input: { continue: true, unlimited: true } }` and then resuming workers.
    pub fn orch_continue_budget_hold(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((run_id, run_token, cwd)) = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let run = sess.orch_run.as_mut()?;
            run.budget_hold = false;
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            Some((run.run_id.clone(), run.run_token.clone(), cwd))
        }) else {
            return;
        };
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("watchman-orch-budget-continue", move || {
                let req_id = format!("budget-{}-{}", run_id, current_unix_ms());
                let res = submit_orch_run_action(
                    &run_id,
                    &run_token,
                    json!({
                        "cwd": cwd,
                        "request_id": req_id,
                        "action": "budget",
                        "input": { "continue": true, "raiseTo": 0 },
                    }),
                );
                handle.update(move |s, _| match res {
                    Ok(_) => s.orch_run_resume_active(sess_idx),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        "Could not lift budget hold",
                        Some(e),
                        Some("orchestrator"),
                    ),
                });
            });
        }
    }

    pub fn orch_run_stop_active(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((sess_id, run_id, cwd, worker_sids)) = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let run = sess.orch_run.as_mut()?;
            run.status = "stopped".into();
            run.stop_requested = true;
            let cwd = if sess.project_path.is_empty() { fallback_cwd } else { sess.project_path.clone() };
            let sids: Vec<String> = run.tasks.iter().map(|t| t.session_id.clone()).collect();
            Some((sess.id.clone(), run.run_id.clone(), cwd, sids))
        }) else {
            return;
        };
        watchman_engine::revoke_lead_control_grant(&sess_id);
        super::session_orch_loops::cancel_orch_loop(&run_id);
        let _ = watchman_engine::orch_run_token_forget(&run_id);
        let _ = watchman_engine::control_save(watchman_engine::SavedControlState {
            session_id: sess_id.clone(),
            run_id: run_id.clone(),
            cwd: cwd.clone(),
            status: "stopped".into(),
            updated_at_ms: current_unix_ms(),
            snapshot: json!({ "stopped": true }),
        });
        for sid in &worker_sids {
            let _ = cancel_active_harness_turn(sid);
        }
        if self.app_handle.is_some() {
            let _ = rune::task::spawn("watchman-orch-stop", move || {
                let _ = orch_run_stop_cwd(&run_id, &cwd);
                for sid in &worker_sids {
                    set_worker_sandbox_required(sid, false);
                    revoke_worker_wag(sid);
                    cleanup_worker_scratch_dir(sid);
                }
            });
        }
    }

    /// B1 (`engineOrchestrator.ts:1322-1324` + `Inmem/src/api/orch_api.rs:1480-1518`):
    /// cancels a single worker task using `run_token` authentication.
    pub fn orch_cancel_task_action(&mut self, sess_idx: usize, task_id: String) {
        let fallback_cwd = self.active_workspace_cwd();
        let Some((run_id, run_token, cwd)) = self.sessions.get(sess_idx).and_then(|sess| {
            let run = sess.orch_run.as_ref()?;
            let cwd = if sess.project_path.is_empty() { fallback_cwd } else { sess.project_path.clone() };
            Some((run.run_id.clone(), run.run_token.clone(), cwd))
        }) else {
            return;
        };
        if let Some(handle) = self.app_handle.clone() {
            let tid = task_id.clone();
            let _ = rune::task::spawn("watchman-orch-cancel-task", move || {
                let res = orch_cancel_task_with_token(&run_id, &run_token, &cwd, &tid);
                handle.update(move |s, _| match res {
                    Ok(()) => s.push_notice(
                        NoticeKind::Info,
                        format!("Cancelled task `{tid}`"),
                        None,
                        Some("orchestrator"),
                    ),
                    Err(e) => s.push_notice(
                        NoticeKind::Error,
                        format!("Could not cancel task `{tid}`"),
                        Some(e),
                        Some("orchestrator"),
                    ),
                });
            });
        }
    }

    pub fn orch_run_dismiss_active(&mut self, sess_idx: usize) {
        let fallback_cwd = self.active_workspace_cwd();
        let removed = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let sid = sess.id.clone();
            let run = sess.orch_run.take()?;
            let cwd = if sess.project_path.is_empty() { fallback_cwd } else { sess.project_path.clone() };
            Some((sid, run.run_id, cwd))
        });
        if let Some((sid, run_id, cwd)) = removed {
            watchman_engine::revoke_lead_control_grant(&sid);
            cancel_orch_loop(&run_id);
            if self.app_handle.is_some() {
                let _ = rune::task::spawn("watchman-orch-delete", move || {
                    let _ = orch_run_delete(&run_id, &cwd);
                });
            }
        }
    }
}

/// Returns `true` only when a session's orchestration run is still actively executing or paused.
/// Terminal runs (`finished`, `stopped`, `cancelled`, `failed`) return `false` so follow-up
/// proposals and roadmap continuations in the same session are never blocked.
/// Topic: orchestration recovery
pub(crate) fn orch_run_is_active(run: Option<&SessionOrchRun>) -> bool {
    run.is_some_and(|r| matches!(r.status.as_str(), "active" | "paused"))
}

/// Returns `true` when a newly settled `ready` orchestration proposal should auto-approve and
/// start immediately without pausing for a manual `Go` click:
/// - **Proxy 3 (Full Access)** (`proxy_level >= 3`): auto-starts automatically unless the owner
///   explicitly clicked `Research more` (`is_research_more`).
/// - **Same-orchestration milestone continuation** (`had_finished_prior_run`): once the owner
///   approved an earlier milestone in the same session and Proxy is enabled (`proxy_level >= 1`),
///   subsequent milestones (`m2`, `m3`, ...) auto-start seamlessly without manual intervention.
///
/// Never auto-starts invalid, errored, empty-task, or `Research more` proposals.
/// Topic: orchestration recovery
pub(crate) fn should_auto_approve_orch_proposal(
    card_status: &str,
    has_tasks: bool,
    has_error: bool,
    proxy_level: u8,
    had_finished_prior_run: bool,
    is_research_more: bool,
) -> bool {
    if card_status != "ready" || !has_tasks || has_error || is_research_more {
        return false;
    }
    proxy_level >= 3 || (had_finished_prior_run && proxy_level >= 1)
}

/// Detects headless one-shot agent replies that exited early while waiting on a background shell
/// command or setup step without emitting any question card, docs, or proposal.
///
/// Empty replies (`""`) MUST return `false` so a CLI whose output arrived via SSE/card or exited
/// cleanly without stdout NEVER triggers an infinite auto-resume loop.
pub(crate) fn looks_like_stalled_setup_reply(reply: &str) -> bool {
    let trimmed = reply.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let stalled_phrase = lower.contains("waiting for those to finish")
        || lower.contains("waiting for that to finish")
        || lower.contains("waiting for the command")
        || lower.contains("waiting for background")
        || lower.contains("still running")
        || lower.contains("initializing the session");
    if stalled_phrase {
        return true;
    }
    let has_question = trimmed.contains('?') || lower.contains("owner decision needed");
    !has_question && trimmed.len() < 320
}

/// 1:1 with `useSubmitSession.ts:129-138`:
/// Once project setup is done, milestone continuations from `roadmap turn_end` route through
/// Orchestrator (`/orchestrator ...`) so the Go card with tasks & sub-agents opens, EXCEPT
/// direct setup or first-commit prompts which run directly on the lead.
pub(crate) fn should_route_roadmap_continuation_to_orch(
    setup_done: bool,
    orch_mode_active: bool,
    reason: &str,
) -> bool {
    if !setup_done || !orch_mode_active {
        return false;
    }
    let low = reason.trim().to_ascii_lowercase();
    let is_direct_setup_or_commit = low.starts_with("project setup not finished")
        || low.contains("setup not finished")
        || low.contains("first commit")
        || low.contains("initial commit")
        || low.contains("layout is not approved");
    !is_direct_setup_or_commit
}

/// If an interactive new-project setup turn exits early (e.g. headless `agy -p` backgrounded a
/// command and replied "waiting for those to finish") with zero pending question card, zero
/// proposal, and setup still incomplete, automatically resumes the session (max 3 retries per
/// session so it never loops) instead of leaving the owner staring at a dead stop.
pub fn maybe_continue_stalled_setup_turn(
    handle: rune::AppHandle<WatchmanState>,
    cwd: String,
    session_id: String,
    last_words: String,
) {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static RETRIES: OnceLock<Mutex<HashMap<String, u8>>> = OnceLock::new();

    if cwd.trim().is_empty()
        || is_session_cancelled(&session_id)
        || !looks_like_stalled_setup_reply(&last_words)
    {
        return;
    }
    let count = {
        let map = RETRIES.get_or_init(|| Mutex::new(HashMap::new()));
        let Ok(mut g) = map.lock() else { return };
        let entry = g.entry(session_id.clone()).or_insert(0);
        if *entry >= 3 {
            return;
        }
        *entry += 1;
        *entry
    };
    let _ = rune::task::spawn("watchman-setup-stall-resume", move || {
        // Give any in-flight owner question card SSE 350ms to arrive before assuming none opened.
        std::thread::sleep(std::time::Duration::from_millis(350));
        if is_session_cancelled(&session_id) || watchman_engine::orch_roadmap_setup_done(&cwd) {
            return;
        }
        let has_live_card = watchman_engine::fetch_pending_owner_cards_live("")
            .ok()
            .is_some_and(|cards| {
                cards
                    .iter()
                    .any(|c| watchman_engine::same_project_ref(&c.project, &cwd) || c.project.is_empty())
            });
        if has_live_card {
            return;
        }
        app_log_line(
            "orch.setup.auto_resume",
            &format!("sid={session_id} cwd={cwd} attempt={count}"),
        );
        let resume_prompt = format!(
            "Your previous headless turn exited early while waiting on a background task (attempt {count}/3). \
             Do NOT background commands or end your turn saying \"waiting for those to finish\" — continue synchronously \
             and follow Inmem's project setup instructions (ask the owner your clickable product questions first with your question tool)."
        );
        handle.update_if(move |s, _| {
            let has_ui_card = !s.notices_ui.pending_cards.is_empty();
            // Allow recovery when no run is active/paused (terminal runs stay visible as history).
            let can_continue = !has_ui_card
                && s.sessions.iter().any(|x| {
                    x.id == session_id
                        && !x.busy
                        && !orch_run_is_active(x.orch_run.as_ref())
                        && x.orch_proposal.is_none()
                        && !x.is_new_project
                        && !x.project_path.trim().is_empty()
                });
            if can_continue {
                s.submit_automated_session_prompt(&session_id, resume_prompt);
            }
            true
        });
    });
}

/// Exact 1:1 `roadmapFlow.ts:137-143, 242-254` + `Inmem/src/cli/roadmap.rs:488-496`:
/// Checks `POST /v1/memory/project/roadmap` (`ask: "turn_end"`, `last_words`, `orchestration_lead`),
/// reads `reason` (Inmem's real key), skips engine-hooked harnesses (`claude`/`codex`/`antigravity`)
/// unless headless `antigravity` exited on a stalled reply, skips user-cancelled sessions, and
/// auto-submits the continuation turn into the idle session!
pub fn spawn_roadmap_turn_end_check_full(
    handle: rune::AppHandle<WatchmanState>,
    cwd: String,
    session_id: String,
    agent: String,
    last_words: String,
    orchestration_lead: bool,
    roadmap_on: bool,
) {
    let agy_stalled = matches!(
        agent.trim().to_ascii_lowercase().as_str(),
        "antigravity" | "agy"
    ) && looks_like_stalled_setup_reply(&last_words);
    if !roadmap_on
        || cwd.trim().is_empty()
        || (orch_harness_has_engine_stop_hook(&agent) && !agy_stalled)
        || is_session_cancelled(&session_id)
    {
        return;
    }
    let _ = rune::task::spawn("watchman-roadmap-turn-end", move || {
        let Ok(v) = fetch_project_roadmap_turn_end(
            &cwd,
            Some(&session_id),
            &last_words,
            orchestration_lead,
        ) else {
            return;
        };
        let action = v.get("action").and_then(Value::as_str).unwrap_or("");
        let reason = v
            .get("reason")
            .or_else(|| v.get("instruction"))
            .or_else(|| v.get("prompt"))
            .or_else(|| v.get("message"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        if action != "continue" || reason.is_empty() || is_session_cancelled(&session_id) {
            return;
        }
        let setup_done = watchman_engine::orch_roadmap_setup_done(&cwd);
        app_log_line(
            "roadmap.turn_end.continue",
            &format!("sid={session_id} cwd={cwd} setup_done={setup_done} chars={}", reason.len()),
        );
        // Allow roadmap continuation after a prior milestone run finishes (not only when cleared).
        handle.update_if(move |s, _| {
            let can_continue = s.sessions.iter().any(|x| {
                x.id == session_id
                    && !x.busy
                    && !orch_run_is_active(x.orch_run.as_ref())
                    && !x.is_new_project
                    && !x.project_path.trim().is_empty()
            });
            if can_continue {
                let prompt = if should_route_roadmap_continuation_to_orch(
                    setup_done,
                    s.is_orchestration_active(),
                    &reason,
                ) && !reason.trim_start().starts_with("/orchestrator")
                {
                    format!("/orchestrator {reason}")
                } else {
                    reason
                };
                s.submit_automated_session_prompt(&session_id, prompt);
            }
            true
        });
    });
}

impl WatchmanState {
    /// Sets a proposed task's harness and model from the Go card Model Picker dropdown and syncs
    /// immediately via `PATCH /v1/orch/proposals/{id}`.
    /// Topic: orchestration ui
    pub fn orch_proposal_set_task_model(
        &mut self,
        sess_idx: usize,
        task_id: String,
        harness: String,
        model: String,
    ) {
        self.ws.orch_task_model_picker = None;
        self.ws.orch_task_model_search.clear();
        let fallback_cwd = self.active_workspace_cwd();
        let sync = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let prop = sess.orch_proposal.as_mut()?;
            if prop.status != "ready" || prop.approving {
                return None;
            }
            let task = prop.tasks.iter_mut().find(|tk| tk.id == task_id)?;
            task.harness = Self::normalize_provider_id(&harness);
            task.model = model.trim().to_string();
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            Some((
                prop.proposal_id.clone(),
                cwd,
                prop.tasks.clone(),
                prop.max_workers,
                prop.docs_only,
            ))
        });
        if let Some((pid, cwd, tasks, workers, docs_only)) = sync
            && !pid.is_empty()
            && self.app_handle.is_some()
        {
            let _ = rune::task::spawn("watchman-orch-set-model", move || {
                let _ = watchman_engine::orch_edit_proposal(&pid, &cwd, &tasks, workers, docs_only);
            });
        }
    }

    /// Removes a task from an editable Orchestrator Go card (keeps at least 1 task) and syncs via `PATCH`.
    pub fn orch_proposal_remove_task(&mut self, sess_idx: usize, task_id: String) {
        let fallback_cwd = self.active_workspace_cwd();
        let sync = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let prop = sess.orch_proposal.as_mut()?;
            if prop.status != "ready" || prop.approving || prop.tasks.len() <= 1 {
                return None;
            }
            let before = prop.tasks.len();
            prop.tasks.retain(|tk| tk.id != task_id);
            if prop.tasks.len() == before {
                return None;
            }
            for tk in &mut prop.tasks {
                tk.depends_on.retain(|d| d != &task_id);
            }
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            Some((
                prop.proposal_id.clone(),
                cwd,
                prop.tasks.clone(),
                prop.max_workers,
                prop.docs_only,
            ))
        });
        if let Some((pid, cwd, tasks, workers, docs_only)) = sync
            && !pid.is_empty()
            && self.app_handle.is_some()
        {
            let _ = rune::task::spawn("watchman-orch-remove-task", move || {
                let _ = watchman_engine::orch_edit_proposal(&pid, &cwd, &tasks, workers, docs_only);
            });
        }
    }

    /// Expands/collapses a live worker's inspection drawer inside `orch_run_card`.
    pub fn orch_run_toggle_worker_detail(&mut self, sess_idx: usize, task_id: String) {
        if let Some(sess) = self.sessions.get_mut(sess_idx) {
            if let Some(sa) = sess.subagents.iter_mut().find(|x| x.id == task_id) {
                sa.open = !sa.open;
            } else if let Some(ref run) = sess.orch_run
                && let Some(t) = run.tasks.iter().find(|x| x.task_id == task_id)
            {
                sess.subagents.push(super::SubagentRun {
                    id: t.task_id.clone(),
                    name: t.title.clone(),
                    type_name: t.harness.clone(),
                    model: t.model.clone(),
                    brief: t.files.join(", "),
                    active: matches!(t.status.as_str(), "running" | "starting" | "queued"),
                    failed: matches!(t.status.as_str(), "failed" | "error"),
                    open: true,
                    steps: Vec::new(),
                    report: if !t.result.trim().is_empty() {
                        Some(t.result.clone())
                    } else {
                        t.error.clone()
                    },
                });
            }
        }
    }

    /// Cancels a single running/queued orchestration worker via `orch_cancel_task_with_token`.
    pub fn orch_run_cancel_worker(&mut self, sess_idx: usize, task_id: String) {
        let fallback_cwd = self.active_workspace_cwd();
        let cancel_info = self.sessions.get_mut(sess_idx).and_then(|sess| {
            let run = sess.orch_run.as_mut()?;
            if let Some(tk) = run.tasks.iter_mut().find(|t| t.task_id == task_id) {
                tk.status = "cancelled".into();
            }
            let cwd = if sess.project_path.is_empty() {
                fallback_cwd
            } else {
                sess.project_path.clone()
            };
            let tok = if run.run_token.trim().is_empty() {
                watchman_engine::orch_run_token_load(&run.run_id)
                    .ok()
                    .flatten()
                    .unwrap_or_default()
            } else {
                run.run_token.clone()
            };
            Some((run.run_id.clone(), tok, cwd))
        });
        if let Some((run_id, run_token, cwd)) = cancel_info
            && self.app_handle.is_some()
        {
            let tid = task_id.clone();
            let _ = rune::task::spawn("watchman-orch-cancel-worker", move || {
                let _ = watchman_engine::orch_cancel_task_with_token(&run_id, &run_token, &cwd, &tid);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies terminal orchestration runs never block follow-up roadmap continuation or recovery.
    /// Topic: tests
    #[test]
    fn orch_run_is_active_distinguishes_live_vs_terminal_runs() {
        assert!(!orch_run_is_active(None));
        for live in ["active", "paused"] {
            let run = SessionOrchRun {
                status: live.into(),
                ..SessionOrchRun::default()
            };
            assert!(orch_run_is_active(Some(&run)), "{live} must count as active");
        }
        for done in ["finished", "stopped", "cancelled", "failed"] {
            let run = SessionOrchRun {
                status: done.into(),
                ..SessionOrchRun::default()
            };
            assert!(!orch_run_is_active(Some(&run)), "{done} must not block follow-up work");
        }
    }

    /// Verifies auto-approval fires for Proxy 3 or follow-up milestones in the same orchestration,
    /// while respecting Proxy 0 (Ask me), Research-more cards, errors, and empty task lists.
    /// Topic: tests
    #[test]
    fn auto_approve_runs_for_proxy3_and_same_orchestration_milestones() {
        // Proxy 3 auto-starts even the first milestone.
        assert!(should_auto_approve_orch_proposal("ready", true, false, 3, false, false));
        // Continuing the same orchestration after m1 finished auto-starts on Proxy 1/2/3.
        assert!(should_auto_approve_orch_proposal("ready", true, false, 1, true, false));
        assert!(should_auto_approve_orch_proposal("ready", true, false, 2, true, false));
        assert!(should_auto_approve_orch_proposal("ready", true, false, 3, true, false));
        // First milestone on Proxy 0/1/2 still waits for manual Go confirmation.
        assert!(!should_auto_approve_orch_proposal("ready", true, false, 0, false, false));
        assert!(!should_auto_approve_orch_proposal("ready", true, false, 1, false, false));
        assert!(!should_auto_approve_orch_proposal("ready", true, false, 2, false, false));
        // Proxy 0 (Ask me) always waits even after a finished milestone.
        assert!(!should_auto_approve_orch_proposal("ready", true, false, 0, true, false));
        // Never auto-start Research-more, invalid, errored, or empty-task proposals.
        assert!(!should_auto_approve_orch_proposal("ready", true, false, 3, true, true));
        assert!(!should_auto_approve_orch_proposal("invalid", true, false, 3, true, false));
        assert!(!should_auto_approve_orch_proposal("ready", false, false, 3, true, false));
        assert!(!should_auto_approve_orch_proposal("ready", true, true, 3, true, false));
    }

    #[test]
    fn empty_reply_never_triggers_stalled_setup_loop() {
        assert!(!looks_like_stalled_setup_reply(""));
        assert!(!looks_like_stalled_setup_reply("   \n\t  "));
        assert!(!looks_like_stalled_setup_reply(
            "Would you like to **Go**, **Talk more**, or **Research more**?"
        ));
        assert!(looks_like_stalled_setup_reply(
            "I'm waiting for those to finish before continuing."
        ));
    }

    #[test]
    fn post_setup_roadmap_continuation_routes_into_orchestrator() {
        assert!(!should_route_roadmap_continuation_to_orch(
            false,
            true,
            "Continue with milestone m1."
        ));
        assert!(!should_route_roadmap_continuation_to_orch(
            true,
            true,
            "Project setup not finished: docs/PRD.md needs Index."
        ));
        assert!(!should_route_roadmap_continuation_to_orch(
            true,
            true,
            "Create the first commit before coding."
        ));
        assert!(should_route_roadmap_continuation_to_orch(
            true,
            true,
            "Continue with milestone m1 (physics engine)."
        ));
        assert!(!should_route_roadmap_continuation_to_orch(
            true,
            false,
            "Continue with milestone m1 (physics engine)."
        ));
    }
}
