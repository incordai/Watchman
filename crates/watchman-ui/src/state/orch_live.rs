//! Live Orchestrator Lead messaging without queueing:
//! - On an active Orchestration run, workers execute in isolated threads/worktrees and never block
//!   the Lead chat. If the Lead itself is mid-turn, owner messages either inject directly into the
//!   live CLI stdin (`agy` / `claude`, mirroring Antigravity `Ctrl+M`) or interrupt ONLY the Lead's
//!   current turn and dispatch immediately without pausing the run or touching any worker.

#![forbid(unsafe_code)]

use watchman_engine::{
    app_log_line, cancel_active_harness_turn, clear_session_cancelled, has_active_harness_stdin,
    inject_live_harness_user_message,
};
use watchman_kit::NoticeKind;

use super::{ComposerAttachment, WatchmanState};

/// Routes an owner message sent while `sess.busy` is true:
/// - For an active Orchestrator Lead, NEVER queues the message: injects live into open CLI stdin
///   (`agy`/`claude`) when available, or redirects ONLY the Lead turn immediately (leaving workers
///   and `orch_run.status == "active"` completely untouched) and returns `true` so `send_session_turn`
///   dispatches immediately.
/// - For normal single-agent coding sessions, delegates to Haru's follow-up queue and returns `false`.
///
/// Topic: orchestrator live messaging
pub(crate) fn handle_busy_session_send(
    s: &mut WatchmanState,
    sess_idx: usize,
    agent: &str,
    raw_prompt: &str,
    attachments: &[ComposerAttachment],
) -> bool {
    let Some((lead_sid, is_active_orch)) = s.sessions.get(sess_idx).map(|sess| {
        let active_orch = sess
            .orch_run
            .as_ref()
            .is_some_and(|r| r.status == "active");
        (sess.id.clone(), active_orch)
    }) else {
        return false;
    };

    if !is_active_orch {
        super::chat_prompt::enqueue_busy_session_followup(
            s,
            sess_idx,
            raw_prompt.to_string(),
            attachments.to_vec(),
        );
        return false;
    }

    // Path A: True live mid-turn stdin injection (`agy` / `claude`, Ctrl+M style) with zero interruption.
    if has_active_harness_stdin(&lead_sid)
        && inject_live_harness_user_message(&lead_sid, agent, raw_prompt).is_ok()
    {
        if let Some(sess) = s.sessions.get_mut(sess_idx) {
            sess.active_activity = "Sent live message to Orchestrator…".into();
            if let Some(tr) = sess.turns.iter_mut().rev().find(|t| t.pending) {
                if !tr.user_prompt.trim().is_empty() {
                    tr.user_prompt.push_str("\n\n[Live message] ");
                }
                tr.user_prompt.push_str(raw_prompt.trim());
            }
        }
        app_log_line("orch.live_inject", &format!("sid={lead_sid} agent={agent}"));
        s.push_notice(
            NoticeKind::Success,
            "Sent live to Orchestrator",
            Some("Delivered mid-turn without interrupting workers.".into()),
            Some("orch"),
        );
        return false;
    }

    // Path B: Interrupt ONLY the Lead's current thinking turn (workers & active run stay untouched)
    // and fall through `send_session_turn` so the owner's message dispatches immediately with zero queue.
    if let Some(sess) = s.sessions.get_mut(sess_idx) {
        sess.turn_gen = sess.turn_gen.wrapping_add(1);
        sess.busy = false;
        sess.active_activity.clear();
        for t in &mut sess.turns {
            if t.pending {
                t.pending = false;
                t.work_open = false;
                t.work_summary = "Redirected by owner".into();
                t.duration = "redirected".into();
            }
        }
    }
    if s.app_handle.is_some() {
        let _ = cancel_active_harness_turn(&lead_sid);
        clear_session_cancelled(&lead_sid);
    }
    app_log_line("orch.live_redirect", &format!("sid={lead_sid} agent={agent}"));
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{SessionOrchRun, SessionRecord, SessionTurn};

    /// Verifies an active Orchestrator Lead redirects immediately without queueing or pausing workers,
    /// while normal coding sessions still enqueue through Haru when busy.
    /// Topic: tests
    #[test]
    fn active_orchestrator_redirects_lead_immediately_without_pausing_workers() {
        let mut s = WatchmanState::default();
        s.sessions.push(SessionRecord {
            id: "orch-lead-1".into(),
            agent: "antigravity".into(),
            busy: true,
            turn_gen: 3,
            orch_run: Some(SessionOrchRun {
                run_id: "run-1".into(),
                status: "active".into(),
                ..SessionOrchRun::default()
            }),
            turns: vec![SessionTurn {
                id: 1,
                pending: true,
                work_open: true,
                ..SessionTurn::default()
            }],
            ..SessionRecord::default()
        });

        let dispatch_now = handle_busy_session_send(
            &mut s,
            0,
            "antigravity",
            "launch research on caching",
            &[],
        );
        assert!(
            dispatch_now,
            "active orchestrator must dispatch immediately without queueing"
        );
        let sess = &s.sessions[0];
        assert!(!sess.busy);
        assert_eq!(sess.turn_gen, 4);
        assert_eq!(
            sess.orch_run.as_ref().map(|r| r.status.as_str()),
            Some("active"),
            "redirecting Lead must never pause the orchestration run or workers"
        );
        assert!(!sess.turns[0].pending);
        assert_eq!(sess.turns[0].work_summary, "Redirected by owner");

        // Normal non-orchestrator busy session still returns false (queued via Haru).
        s.sessions.push(SessionRecord {
            id: "plain-coding-1".into(),
            agent: "codex".into(),
            busy: true,
            ..SessionRecord::default()
        });
        let plain_dispatch =
            handle_busy_session_send(&mut s, 1, "codex", "also check tests", &[]);
        assert!(
            !plain_dispatch,
            "non-orchestrator coding session should stay queued"
        );
    }
}
