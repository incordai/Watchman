//! Acyclic leaf helpers for session handoff dividers and stale provider conversation recovery.
//! Extracted from `session_hooks.rs` so `session.rs`, `session_fallback.rs`, and
//! `session_orch_loops.rs` never form a circular module dependency with `session_hooks.rs`.

#![forbid(unsafe_code)]

use super::{SessionRecord, SessionTurn, WatchmanState};

/// Appends a visible terminal divider turn (`agent = "divider"`) onto `sess` whenever a session
/// clears, compacts, or restarts cold so the owner sees the exact handoff boundary in the thread.
/// Topic: session cache
pub(crate) fn push_handoff_divider(sess: &mut SessionRecord, label: impl Into<String>) {
    let div_id = sess.turns.last().map(|t| t.id + 1).unwrap_or(1);
    sess.turns.push(SessionTurn {
        id: div_id,
        agent: "divider".into(),
        work_summary: label.into(),
        pending: false,
        timestamp: watchman_engine::format_local_datetime_now(),
        ..SessionTurn::default()
    });
}

/// Clears a dead provider conversation ID (`provider_session_id`) when a CLI returns a missing
/// conversation/session/thread error, archiving it into `memory_session_ids` so the next turn
/// primes cleanly from Incord's session memory packet instead of looping forever.
/// Topic: harness recovery
pub(crate) fn clear_stale_provider_conversation_on_err(
    sess: &mut SessionRecord,
    err: &str,
) -> Option<String> {
    if !watchman_engine::is_stale_provider_conversation_error(err) {
        return None;
    }
    let prev = sess.provider_session_id.take()?;
    if !prev.trim().is_empty() && !sess.memory_session_ids.iter().any(|x| x == &prev) {
        sess.memory_session_ids.push(prev.clone());
    }
    sess.memory_primed_agent = None;
    sess.cache_warm = false;
    sess.cache_last_used_ms = 0;
    watchman_engine::app_log_line(
        "session.stale_conversation_cleared",
        &format!("sid={} prev_provider_sid={prev}", sess.id),
    );
    Some(prev)
}

/// Builds a fresh `<incord_memory>` or local transfer packet after a stale provider conversation
/// ID was dropped so the immediate retry starts with full prior context.
/// Topic: harness recovery
pub(crate) fn build_stale_conversation_memory_block(
    cwd: &str,
    prompt: &str,
    session_id: &str,
    prev_psid: Option<&str>,
    agent: &str,
) -> Option<String> {
    let mem_pkt = watchman_engine::fetch_session_memory_with_context(
        cwd,
        prompt,
        Some(session_id),
        prev_psid,
        &[],
        agent,
    );
    if !mem_pkt.text.trim().is_empty() {
        return Some(mem_pkt.text);
    }
    watchman_engine::load_local_sessions()
        .into_iter()
        .find(|s| s.id == session_id)
        .map(|saved| watchman_engine::build_transfer_packet(&saved, 3_000))
        .filter(|xfer| !xfer.trim().is_empty())
}

/// Drops a dead `req.provider_session_id` on stale-conversation errors, clears it on UI state,
/// attaches a fresh Incord session memory packet, and returns `true` so the caller retries fresh.
/// Topic: harness recovery
pub(crate) fn recover_stale_cli_req(
    req: &mut watchman_engine::HarnessTurnRequest,
    err: &str,
    handle: &rune::AppHandle<WatchmanState>,
    session_id: &str,
    turn_gen: u64,
    turn_id: u64,
) -> bool {
    if req.provider_session_id.is_none()
        || !watchman_engine::is_stale_provider_conversation_error(err)
    {
        return false;
    }
    let prev_psid = req.provider_session_id.take();
    if let Some(pkt) = build_stale_conversation_memory_block(
        &req.cwd,
        &req.prompt,
        session_id,
        prev_psid.as_deref(),
        &req.agent,
    ) {
        req.memory_block = Some(pkt);
    }
    let sid_u = session_id.to_string();
    let err_u = err.to_string();
    handle.update_if(move |s, _| {
        if let Some(sess) = s.sessions.iter_mut().find(|x| x.id == sid_u) {
            clear_stale_provider_conversation_on_err(sess, &err_u);
            if sess.turn_gen == turn_gen {
                sess.active_activity =
                    "Provider conversation expired — starting fresh with Incord memory…".into();
                if let Some(turn) = sess.turns.iter_mut().rev().find(|t| t.id == turn_id) {
                    turn.assistant_markdown.clear();
                    turn.work_summary =
                        "Conversation expired — retrying fresh with memory…".into();
                }
            }
        }
        true
    });
    true
}

#[cfg(test)]
mod session_recovery_tests {
    use super::*;

    /// Verifies `session_recovery` clears dead provider IDs on missing-conversation errors,
    /// preserves IDs on non-stale errors, and appends dated handoff dividers.
    /// Topic: tests
    #[test]
    fn session_recovery_clears_stale_conversation_and_pushes_divider() {
        let mut sess = SessionRecord {
            id: "sess-rec-1".into(),
            provider_session_id: Some("604fed1f-f36b-49b7-afe8-375928d76419".into()),
            memory_primed_agent: Some("antigravity".into()),
            cache_warm: true,
            ..SessionRecord::default()
        };
        assert!(clear_stale_provider_conversation_on_err(&mut sess, "HTTP 429 rate limit").is_none());
        assert!(sess.provider_session_id.is_some());

        let cleared = clear_stale_provider_conversation_on_err(
            &mut sess,
            r#"Antigravity: conversation "604fed1f-f36b-49b7-afe8-375928d76419" not found"#,
        );
        assert_eq!(cleared.as_deref(), Some("604fed1f-f36b-49b7-afe8-375928d76419"));
        assert!(sess.provider_session_id.is_none());
        assert!(sess.memory_primed_agent.is_none());
        assert!(!sess.cache_warm);
        assert!(sess.memory_session_ids.iter().any(|x| x == "604fed1f-f36b-49b7-afe8-375928d76419"));

        push_handoff_divider(&mut sess, "Fresh thread");
        assert_eq!(sess.turns.len(), 1);
        assert_eq!(sess.turns[0].agent, "divider");
        assert_eq!(sess.turns[0].work_summary, "Fresh thread");
    }
}
