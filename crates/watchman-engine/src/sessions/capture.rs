//! Background debounced session-capture sender (`sessions/session_capture.rs` pure-Rust port).
//!
//! Coalesces live session events with a 2s debounce (10s max wait) and ships contiguous-`seq`
//! batches (max 500 events) to `engine_api::memory::capture_watchman()`. On `409 Conflict` or
//! offline engine, leaves items queued in memory for the next tick instead of dropping them.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{OnceLock, mpsc};
use std::time::{Duration, Instant};

use serde_json::json;

use super::events::SessionLogEvent;
use super::memory::WatchmanCaptureEvent;
use crate::providers::watchman_data_dir;
use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

const MAX_BATCH_EVENTS: usize = 500;
const MAX_PERSISTED_EVENTS: usize = 4_000;
const DEBOUNCE: Duration = Duration::from_secs(2);
const MAX_DEBOUNCE: Duration = Duration::from_secs(10);
const QUEUE_FILE: &str = "capture-queue.json";

fn queue_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(QUEUE_FILE))
}

fn load_persisted_queue_from(path: &std::path::Path) -> BTreeMap<(String, String), Vec<SessionLogEvent>> {
    let mut map: BTreeMap<(String, String), Vec<SessionLogEvent>> = BTreeMap::new();
    let Ok(raw) = fs::read_to_string(path) else {
        return map;
    };
    let Ok(items) = serde_json::from_str::<Vec<SessionLogEvent>>(&raw) else {
        return map;
    };
    for ev in items {
        let key = (ev.watchman_session_id.clone(), ev.provider_session_id.clone());
        map.entry(key).or_default().push(ev);
    }
    map
}

fn persist_pending_queue_to(
    path: &std::path::Path,
    pending: &BTreeMap<(String, String), Vec<SessionLogEvent>>,
) {
    let mut flat: Vec<&SessionLogEvent> = pending.values().flat_map(|v| v.iter()).collect();
    if flat.is_empty() {
        let _ = fs::remove_file(path);
        return;
    }
    if flat.len() > MAX_PERSISTED_EVENTS {
        let drop_n = flat.len() - MAX_PERSISTED_EVENTS;
        flat.drain(0..drop_n);
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if let Ok(bytes) = serde_json::to_vec(&flat)
        && fs::write(&tmp, &bytes).is_ok()
        && fs::rename(&tmp, path).is_err()
    {
        let _ = fs::remove_file(&tmp);
        let _ = fs::write(path, &bytes);
    }
}

static TX: OnceLock<mpsc::Sender<SessionLogEvent>> = OnceLock::new();

fn ensure_worker() -> &'static mpsc::Sender<SessionLogEvent> {
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<SessionLogEvent>();
        let _ = std::thread::Builder::new()
            .name("watchman-session-capture".into())
            .spawn(move || run_loop(rx));
        tx
    })
}

/// Enqueues one session event for debounced delivery to `inmem`'s capture ledger.
pub fn enqueue_capture_event(ev: SessionLogEvent) {
    if ev.provider_session_id.trim().is_empty() || ev.watchman_session_id.trim().is_empty() {
        return;
    }
    let _ = ensure_worker().send(ev);
}

fn run_loop(rx: mpsc::Receiver<SessionLogEvent>) {
    let mut pending: BTreeMap<(String, String), Vec<SessionLogEvent>> = queue_path()
        .map(|p| load_persisted_queue_from(&p))
        .unwrap_or_default();
    let mut first_queued: Option<Instant> = (!pending.is_empty()).then(Instant::now);

    loop {
        let timeout = match first_queued {
            Some(since) => {
                let cap = MAX_DEBOUNCE.saturating_sub(since.elapsed());
                DEBOUNCE.min(cap)
            }
            None => Duration::from_secs(60),
        };
        match rx.recv_timeout(timeout) {
            Ok(ev) => {
                if first_queued.is_none() {
                    first_queued = Some(Instant::now());
                }
                let key = (ev.watchman_session_id.clone(), ev.provider_session_id.clone());
                pending.entry(key).or_default().push(ev);
                if let Some(p) = queue_path() {
                    persist_pending_queue_to(&p, &pending);
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if !pending.is_empty() {
                    flush_pending(&mut pending);
                    if let Some(p) = queue_path() {
                        persist_pending_queue_to(&p, &pending);
                    }
                    first_queued = (!pending.is_empty()).then(Instant::now);
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

fn flush_pending(pending: &mut BTreeMap<(String, String), Vec<SessionLogEvent>>) {
    let keys: Vec<(String, String)> = pending.keys().cloned().collect();
    for key in keys {
        let Some(items) = pending.get_mut(&key) else {
            continue;
        };
        if items.is_empty() {
            pending.remove(&key);
            continue;
        }
        items.sort_by_key(|e| e.seq);
        let take_n = items.len().min(MAX_BATCH_EVENTS);
        let batch: Vec<SessionLogEvent> = items[..take_n].to_vec();
        let first = &batch[0];
        let is_final = batch.iter().any(|e| e.is_final);
        let wire_events: Vec<WatchmanCaptureEvent> = batch
            .iter()
            .map(|e| WatchmanCaptureEvent {
                seq: e.seq,
                at_ms: e.at_ms,
                kind: e.kind.clone(),
                origin: e.origin.clone(),
                text: e.text.clone(),
                model: e.model.clone(),
                payload: e.payload.clone(),
            })
            .collect();
        let client = client_with_timeout(15_000);
        let tok = read_owner_token();
        let mut body = json!({
            "watchman_session_id": first.watchman_session_id,
            "agent": first.agent,
            "provider_session_id": first.provider_session_id,
            "cwd": first.cwd,
            "events": wire_events,
            "final": is_final,
        });
        if let Some(ref proj) = first.project
            && !proj.is_empty()
        {
            body["project"] = json!(proj);
        }
        match post_json(
            &client,
            &engine_api::memory::capture_watchman(),
            body,
            tok.as_deref(),
        ) {
            Ok(_) => {
                items.drain(0..take_n);
                if items.is_empty() {
                    pending.remove(&key);
                }
            }
            Err(err) if err.starts_with("HTTP 409") => {
                // Reconcile sequence mismatch (`GAP-P1-12`): ask `inmem` for the provider
                // session's `accepted_through_seq` and drop already-acknowledged events so the
                // next tick resumes cleanly.
                if let Ok(state) = fetch_capture_state(&first.watchman_session_id)
                    && let Some(last_seq) =
                        extract_capture_last_seq(&state, &first.provider_session_id)
                {
                    reconcile_acked_events(items, last_seq);
                    if items.is_empty() {
                        pending.remove(&key);
                    }
                }
            }
            Err(_) => {}
        }
    }
}

fn extract_capture_last_seq(state: &serde_json::Value, provider_session_id: &str) -> Option<u64> {
    // 1. Canonical `inmem` `GET /capture/watchman/state` schema:
    //    `{ "sessions": [{ "provider_session_id": "...", "accepted_through_seq": N, ... }] }`
    if let Some(arr) = state.get("sessions").and_then(serde_json::Value::as_array)
        && let Some(entry) = arr.iter().find(|e| {
            e.get("provider_session_id")
                .and_then(serde_json::Value::as_str)
                == Some(provider_session_id)
        })
        && let Some(seq) = entry
            .get("accepted_through_seq")
            .and_then(serde_json::Value::as_i64)
        && seq >= 0
    {
        return Some(seq as u64);
    }
    // 2. Fallback flat/nested shapes
    if let Some(v) = state
        .get("accepted_through_seq")
        .or_else(|| state.get("last_seq"))
        .or_else(|| state.get("lastSeq"))
        .or_else(|| state.pointer("/state/accepted_through_seq"))
        .or_else(|| state.pointer("/state/last_seq"))
        .or_else(|| state.pointer("/state/lastSeq"))
        .and_then(serde_json::Value::as_u64)
    {
        return Some(v);
    }
    state
        .get("expected_seq")
        .or_else(|| state.get("next_seq"))
        .or_else(|| state.get("nextSeq"))
        .or_else(|| state.pointer("/state/next_seq"))
        .or_else(|| state.pointer("/state/nextSeq"))
        .and_then(serde_json::Value::as_u64)
        .and_then(|n| n.checked_sub(1))
}

fn reconcile_acked_events(items: &mut Vec<SessionLogEvent>, server_last_seq: u64) {
    items.retain(|ev| ev.seq > server_last_seq);
}

/// Reads `inmem`'s capture ledger state for one Watchman session (`GET .../capture/watchman/state`).
pub fn fetch_capture_state(watchman_session_id: &str) -> Result<serde_json::Value, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::memory::capture_watchman_state(watchman_session_id),
        tok.as_deref(),
    )
}

/// Lists any stuck capture rows reported by `inmem` (`GET .../capture/watchman/stuck`).
pub fn fetch_capture_stuck() -> Result<serde_json::Value, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::memory::capture_watchman_stuck(),
        tok.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_and_reloads_offline_capture_queue_across_restarts() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "wm-capture-q-{}",
            crate::current_unix_ms()
        ));
        let path = tmp_dir.join(QUEUE_FILE);
        let mut pending: BTreeMap<(String, String), Vec<SessionLogEvent>> = BTreeMap::new();
        let ev = SessionLogEvent {
            watchman_session_id: "wsession-1".into(),
            agent: "claude".into(),
            provider_session_id: "ps-1".into(),
            cwd: "/work/app".into(),
            project: Some("app".into()),
            seq: 7,
            at_ms: 1_700_000_000_000,
            kind: "user_prompt".into(),
            origin: Some("owner".into()),
            text: Some("persist me".into()),
            model: Some("claude-sonnet-4-6".into()),
            payload: String::new(),
            is_final: false,
        };
        pending
            .entry(("wsession-1".into(), "ps-1".into()))
            .or_default()
            .push(ev);
        persist_pending_queue_to(&path, &pending);
        assert!(path.is_file());

        let reloaded = load_persisted_queue_from(&path);
        assert_eq!(reloaded.len(), 1);
        assert_eq!(reloaded[&("wsession-1".into(), "ps-1".into())][0].seq, 7);

        pending.clear();
        persist_pending_queue_to(&path, &pending);
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn reconcile_409_drops_already_acked_events_up_to_server_last_seq() {
        let mut items = vec![
            SessionLogEvent {
                watchman_session_id: "s1".into(),
                agent: "claude".into(),
                provider_session_id: "p1".into(),
                cwd: "/w".into(),
                project: None,
                seq: 1,
                at_ms: 1,
                kind: "user_prompt".into(),
                origin: None,
                text: None,
                model: None,
                payload: String::new(),
                is_final: false,
            },
            SessionLogEvent {
                watchman_session_id: "s1".into(),
                agent: "claude".into(),
                provider_session_id: "p1".into(),
                cwd: "/w".into(),
                project: None,
                seq: 2,
                at_ms: 2,
                kind: "assistant_text".into(),
                origin: None,
                text: None,
                model: None,
                payload: String::new(),
                is_final: false,
            },
            SessionLogEvent {
                watchman_session_id: "s1".into(),
                agent: "claude".into(),
                provider_session_id: "p1".into(),
                cwd: "/w".into(),
                project: None,
                seq: 3,
                at_ms: 3,
                kind: "assistant_text".into(),
                origin: None,
                text: None,
                model: None,
                payload: String::new(),
                is_final: true,
            },
        ];
        let inmem_state = json!({
            "sessions": [
                { "provider_session_id": "other", "accepted_through_seq": 99, "embedded": true, "complete": true },
                { "provider_session_id": "p1", "accepted_through_seq": 2, "embedded": false, "complete": false }
            ]
        });
        assert_eq!(extract_capture_last_seq(&inmem_state, "p1"), Some(2));
        assert_eq!(extract_capture_last_seq(&json!({ "last_seq": 2 }), "p1"), Some(2));
        assert_eq!(extract_capture_last_seq(&json!({ "next_seq": 3 }), "p1"), Some(2));
        assert_eq!(extract_capture_last_seq(&json!({ "next_seq": 0 }), "p1"), None);
        reconcile_acked_events(&mut items, 2);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].seq, 3);
    }
}
