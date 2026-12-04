// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Which of the window's sessions have a turn running right now, for the phone.
//!
//! The phone reads the desktop's sessions from the store (`runtime/methods.rs`
//! sessions.get), and a stored session is never busy (`sessionStore.ts`
//! recordToSession): a turn the desktop is running looked idle on the phone,
//! with no live state and no runner game. Whether a turn runs is known only to
//! the window, so the window says so here (`src/app/mobile/liveSessions.ts`
//! usePublishLiveSessions) and the phone reads it with `sessions.live` and hears
//! each change as [`CHANGED`], carried on runtime topic "sessions"
//! (`runtime/events.rs`, forwarded by `runtime/mod.rs`).
//!
//! Sibling: `agents_live.rs` answers the same question for Claude Code sessions
//! running OUTSIDE Watchman, for the floating bar.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

use serde_json::json;
use tauri::{AppHandle, Emitter};

/// Payload `{ids}`: every session with a turn running, sorted.
pub const CHANGED: &str = "watchman:sessions-live";

static LIVE: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn lock() -> std::sync::MutexGuard<'static, BTreeSet<String>> {
    LIVE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Keeps `ids` as the running set; the new set when it differs from the old,
/// so an unchanged report announces nothing.
fn replace(ids: Vec<String>) -> Option<Vec<String>> {
    let next: BTreeSet<String> = ids.into_iter().collect();
    let mut live = lock();
    if *live == next {
        return None;
    }
    *live = next;
    Some(live.iter().cloned().collect())
}

/// The sessions with a turn running, sorted.
pub fn current() -> Vec<String> {
    lock().iter().cloned().collect()
}

/// The window reports every session with a turn running, each time the set
/// changes. Ids are checked like any session id; one bad id refuses the report.
#[tauri::command]
pub fn sessions_live_set<R: tauri::Runtime>(
    app: AppHandle<R>,
    ids: Vec<String>,
) -> Result<(), String> {
    for id in &ids {
        crate::session_store::validate_id(id, "session")?;
    }
    if let Some(list) = replace(ids) {
        let _ = app.emit(CHANGED, json!({ "ids": list }));
    }
    Ok(())
}

/// A running turn's newest blocks, sent by the window
/// (`src/app/mobile/sessionStream.ts` useStreamTurns) and announced from here.
pub const STREAM: &str = "watchman:session-stream";

/// The window hands over a running session's newest blocks; announced from
/// Rust so the runtime forwards them to the phone (topic "sessions",
/// `runtime/events.rs`). An event emitted by the window's own JavaScript was
/// never forwarded: a probe on 2026-10-23 saw no event at all in 60 s of a
/// live turn. Same path as [`sessions_live_set`], whose events do arrive.
#[tauri::command]
pub fn session_stream_push<R: tauri::Runtime>(
    app: AppHandle<R>,
    session_id: String,
    blocks: serde_json::Value,
    cache_used_at: Option<f64>,
) -> Result<(), String> {
    crate::session_store::validate_id(&session_id, "session")?;
    if !blocks.is_array() {
        return Err("blocks must be a list".into());
    }
    let turn = streamed(&session_id, blocks, cache_used_at);
    keep_tail(&session_id, &turn);
    let _ = app.emit(STREAM, turn);
    Ok(())
}

/// The streamed turn as the phone reads it (`sessionStream.ts` readStreamed):
/// `{sessionId, blocks, cacheUsedAt?}`, the last only when it is a time.
fn streamed(
    session_id: &str,
    blocks: serde_json::Value,
    cache_used_at: Option<f64>,
) -> serde_json::Value {
    let mut turn = json!({ "sessionId": session_id, "blocks": blocks });
    if let Some(at) = cache_used_at.filter(|at| at.is_finite()) {
        turn["cacheUsedAt"] = json!(at);
    }
    turn
}

/// The last tail relayed per session. The window sends a tail only when it
/// changes, so a phone that (re)joined in a quiet stretch (a reconnect during a
/// long build) heard nothing until the next change, and its re-read brought the
/// saved copy, which has none of the running turn. It reads these instead
/// (`sessions.streamTails`, `runtime/methods.rs`).
static TAILS: Mutex<BTreeMap<String, serde_json::Value>> = Mutex::new(BTreeMap::new());

fn tails_lock() -> std::sync::MutexGuard<'static, BTreeMap<String, serde_json::Value>> {
    TAILS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Keeps `turn` (as [`streamed`] builds it) as the session's last tail.
fn keep_tail(session_id: &str, turn: &serde_json::Value) {
    tails_lock().insert(session_id.to_string(), turn.clone());
}

/// The kept tails of the sessions still running, each as it was streamed; a
/// finished session's tail is dropped here, so the map holds only running ones.
pub fn tails() -> Vec<serde_json::Value> {
    let live = lock().clone();
    running_tails(&live, &mut tails_lock())
}

fn running_tails(
    live: &BTreeSet<String>,
    tails: &mut BTreeMap<String, serde_json::Value>,
) -> Vec<serde_json::Value> {
    tails.retain(|id, _| live.contains(id));
    tails.values().cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_report_replaces_the_set_and_only_a_change_is_announced() {
        assert_eq!(
            replace(vec!["b".into(), "a".into()]),
            Some(vec!["a".to_string(), "b".to_string()])
        );
        assert_eq!(current(), vec!["a", "b"]);
        assert_eq!(
            replace(vec!["a".into(), "b".into()]),
            None,
            "the same set again is not a change"
        );
        assert_eq!(
            replace(vec!["a".into()]),
            Some(vec!["a".to_string()]),
            "a finished turn leaves the set"
        );
        assert_eq!(replace(Vec::new()), Some(Vec::new()));
        assert!(current().is_empty());
    }

    #[test]
    fn the_last_tail_of_a_running_session_is_kept_for_a_phone_that_rejoins() {
        // Local maps: the module's statics are shared with the test above.
        let mut kept = BTreeMap::new();
        kept.insert(
            "run".to_string(),
            streamed(
                "run",
                json!([{ "id": "b1" }, { "id": "b2" }]),
                Some(1_700.0),
            ),
        );
        kept.insert(
            "done".to_string(),
            streamed("done", json!([{ "id": "x" }]), None),
        );
        let live: BTreeSet<String> = ["run".to_string()].into();
        assert_eq!(
            running_tails(&live, &mut kept),
            vec![
                json!({ "sessionId": "run", "blocks": [{ "id": "b1" }, { "id": "b2" }], "cacheUsedAt": 1_700.0 })
            ],
            "running sessions only, as streamed"
        );
        assert!(
            !kept.contains_key("done"),
            "a finished turn's tail is dropped from the map"
        );
        assert!(running_tails(&BTreeSet::new(), &mut kept).is_empty());
    }

    #[test]
    fn a_relayed_tail_replaces_the_last_one_kept() {
        keep_tail(
            "tail-test-session",
            &streamed("tail-test-session", json!([{ "id": "b1" }]), None),
        );
        let newer = streamed(
            "tail-test-session",
            json!([{ "id": "b1" }, { "id": "b2" }]),
            Some(5.0),
        );
        keep_tail("tail-test-session", &newer);
        assert_eq!(tails_lock().get("tail-test-session"), Some(&newer));
        tails_lock().remove("tail-test-session");
    }

    #[test]
    fn the_streamed_turn_carries_the_last_request_time_only_when_it_is_one() {
        assert_eq!(
            streamed("s", json!([]), Some(42.0))["cacheUsedAt"],
            json!(42.0)
        );
        assert!(streamed("s", json!([]), None).get("cacheUsedAt").is_none());
        assert!(streamed("s", json!([]), Some(f64::NAN))
            .get("cacheUsedAt")
            .is_none());
    }
}
