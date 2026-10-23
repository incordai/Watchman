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

use std::collections::BTreeSet;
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
pub fn sessions_live_set<R: tauri::Runtime>(app: AppHandle<R>, ids: Vec<String>) -> Result<(), String> {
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
) -> Result<(), String> {
    crate::session_store::validate_id(&session_id, "session")?;
    if !blocks.is_array() {
        return Err("blocks must be a list".into());
    }
    let _ = app.emit(STREAM, json!({ "sessionId": session_id, "blocks": blocks }));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_report_replaces_the_set_and_only_a_change_is_announced() {
        assert_eq!(replace(vec!["b".into(), "a".into()]), Some(vec!["a".to_string(), "b".to_string()]));
        assert_eq!(current(), vec!["a", "b"]);
        assert_eq!(replace(vec!["a".into(), "b".into()]), None, "the same set again is not a change");
        assert_eq!(replace(vec!["a".into()]), Some(vec!["a".to_string()]), "a finished turn leaves the set");
        assert_eq!(replace(Vec::new()), Some(Vec::new()));
        assert!(current().is_empty());
    }
}
