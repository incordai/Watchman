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
/// Maximum consecutive `HTTP 409` sequence-reconciliation retries before dropping a stuck batch.
/// Topic: session capture
const MAX_409_RETRIES: u8 = 3;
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

/// Drives the background session-capture queue, debouncing live events and bounding 409 retries.
/// Topic: session capture
fn run_loop(rx: mpsc::Receiver<SessionLogEvent>) {
    let mut pending: BTreeMap<(String, String), Vec<SessionLogEvent>> = queue_path()
        .map(|p| load_persisted_queue_from(&p))
        .unwrap_or_default();
    let mut conflict_retries: BTreeMap<(String, String), u8> = BTreeMap::new();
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
                    flush_pending(&mut pending, &mut conflict_retries);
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

/// Ships queued per-conversation event batches to `inmem` and reconciles `409 Conflict` sequence gaps.
/// Topic: session capture
fn flush_pending(
    pending: &mut BTreeMap<(String, String), Vec<SessionLogEvent>>,
    conflict_retries: &mut BTreeMap<(String, String), u8>,
) {
    let keys: Vec<(String, String)> = pending.keys().cloned().collect();
    for key in keys {
        let Some(items) = pending.get_mut(&key) else {
            continue;
        };
        if items.is_empty() {
            pending.remove(&key);
            conflict_retries.remove(&key);
            continue;
        }
        items.sort_by_key(|e| (e.seq, e.at_ms));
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
                conflict_retries.remove(&key);
                items.drain(0..take_n);
                if items.is_empty() {
                    pending.remove(&key);
                }
            }
            Err(err) if err.starts_with("HTTP 409") => {
                // Reconcile sequence mismatch (`GAP-P1-12`): ask `inmem` for the provider
                // session's `accepted_through_seq`, drop already-acknowledged events, and re-base
                // any forward gap (e.g. a fresh provider window starting at seq > 1) so the next
                // tick succeeds instead of looping forever.
                if let Ok(state) = fetch_capture_state(&first.watchman_session_id)
                    && let Some(last_seq) =
                        extract_capture_last_seq(&state, &first.provider_session_id)
                {
                    reconcile_acked_events(items, last_seq);
                    if items.is_empty() {
                        pending.remove(&key);
                        conflict_retries.remove(&key);
                        continue;
                    }
                }
                if record_409_attempt(conflict_retries, &key) {
                    crate::app_log_line(
                        "capture.409_dropped",
                        &format!(
                            "sid={} psid={} dropped={} retries={MAX_409_RETRIES}",
                            key.0,
                            key.1,
                            items.len()
                        ),
                    );
                    pending.remove(&key);
                }
            }
            Err(_) => {}
        }
    }
}

/// Increments the consecutive `409 Conflict` counter for a capture key and returns `true` once
/// `MAX_409_RETRIES` is reached so an unrecoverable batch is dropped instead of looping forever.
/// Topic: session capture
fn record_409_attempt(
    conflict_retries: &mut BTreeMap<(String, String), u8>,
    key: &(String, String),
) -> bool {
    let attempts = conflict_retries.entry(key.clone()).or_insert(0);
    *attempts = attempts.saturating_add(1);
    if *attempts >= MAX_409_RETRIES {
        conflict_retries.remove(key);
        true
    } else {
        false
    }
}

/// Extracts `accepted_through_seq` for `provider_session_id` from `inmem`'s capture state response.
/// When `state["sessions"]` is an authoritative array without `provider_session_id`, returns `Some(0)`
/// so fresh conversations whose first event had a stale non-1 sequence re-base cleanly to `1`.
/// Topic: session capture
fn extract_capture_last_seq(state: &serde_json::Value, provider_session_id: &str) -> Option<u64> {
    // 1. Canonical `inmem` `GET /capture/watchman/state` schema:
    //    `{ "sessions": [{ "provider_session_id": "...", "accepted_through_seq": N, ... }] }`
    if let Some(arr) = state.get("sessions").and_then(serde_json::Value::as_array) {
        if let Some(entry) = arr.iter().find(|e| {
            e.get("provider_session_id")
                .and_then(serde_json::Value::as_str)
                == Some(provider_session_id)
        }) {
            let seq = entry
                .get("accepted_through_seq")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(0);
            return Some(seq.max(0) as u64);
        }
        // `inmem` returned the authoritative session list for this Watchman session and has
        // accepted zero events for `provider_session_id` so far (`expected_seq = 1`).
        return Some(0);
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

/// Drops events at or below `server_last_seq` and contiguously re-bases remaining events from
/// `server_last_seq + 1` whenever a forward gap or duplicate sequence would re-trigger `HTTP 409`.
/// Topic: session capture
fn reconcile_acked_events(items: &mut Vec<SessionLogEvent>, server_last_seq: u64) {
    items.retain(|ev| ev.seq > server_last_seq);
    items.sort_by_key(|ev| (ev.seq, ev.at_ms));
    let contiguous = items
        .iter()
        .enumerate()
        .all(|(idx, ev)| ev.seq == server_last_seq + 1 + idx as u64);
    if !contiguous {
        for (idx, ev) in items.iter_mut().enumerate() {
            ev.seq = server_last_seq + 1 + idx as u64;
        }
    }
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

    /// Verifies missing `provider_session_id` in `state["sessions"]` returns `Some(0)`, forward
    /// gaps/duplicates re-base contiguously from `server_last_seq + 1`, and 409 retries are capped.
    /// Topic: tests
    #[test]
    fn reconcile_409_rebases_forward_gaps_and_caps_retries() {
        let state_missing = json!({
            "sessions": [
                { "provider_session_id": "older-conv", "accepted_through_seq": 42 }
            ]
        });
        assert_eq!(extract_capture_last_seq(&state_missing, "fresh-conv"), Some(0));

        let mk = |seq: u64, at_ms: i64| SessionLogEvent {
            watchman_session_id: "s1".into(),
            agent: "antigravity".into(),
            provider_session_id: "fresh-conv".into(),
            cwd: "/w".into(),
            project: None,
            seq,
            at_ms,
            kind: "user_prompt".into(),
            origin: None,
            text: None,
            model: None,
            payload: String::new(),
            is_final: false,
        };
        let mut stale_new_conv = vec![mk(43, 10), mk(44, 20)];
        reconcile_acked_events(&mut stale_new_conv, 0);
        assert_eq!(
            stale_new_conv.iter().map(|e| e.seq).collect::<Vec<_>>(),
            vec![1, 2]
        );

        let mut gapped = vec![mk(1, 1), mk(2, 2), mk(7, 3), mk(7, 4), mk(9, 5)];
        reconcile_acked_events(&mut gapped, 2);
        assert_eq!(
            gapped.iter().map(|e| e.seq).collect::<Vec<_>>(),
            vec![3, 4, 5]
        );

        let mut retries = BTreeMap::new();
        let key = ("s1".to_string(), "fresh-conv".to_string());
        assert!(!record_409_attempt(&mut retries, &key));
        assert!(!record_409_attempt(&mut retries, &key));
        assert!(record_409_attempt(&mut retries, &key));
        assert!(!retries.contains_key(&key));
    }
}
