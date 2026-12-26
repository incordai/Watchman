//! Pub/sub event bus for live Watchman runtime subscribers (`runtime/events.rs`).
//! Supports topics: `terminal`, `reminders`, `sessions`, `approvals`, `services`.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock, mpsc};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RuntimeEvent {
    pub seq: u64,
    pub topic: String,
    pub kind: String,
    pub payload: Value,
    pub at_ms: i64,
}

struct Subscriber {
    topics: BTreeSet<String>,
    tx: mpsc::SyncSender<RuntimeEvent>,
}

struct EventBus {
    next_sub_id: u64,
    subs: BTreeMap<u64, Subscriber>,
}

static SEQ: AtomicU64 = AtomicU64::new(1);
static BUS: OnceLock<Mutex<EventBus>> = OnceLock::new();

fn bus() -> &'static Mutex<EventBus> {
    BUS.get_or_init(|| {
        Mutex::new(EventBus {
            next_sub_id: 1,
            subs: BTreeMap::new(),
        })
    })
}

/// Registers a subscriber for `topics` (empty = all topics) and returns `(sub_id, receiver)`.
pub fn subscribe_runtime_events(topics: &[String]) -> (u64, mpsc::Receiver<RuntimeEvent>) {
    let (tx, rx) = mpsc::sync_channel(1024);
    let set: BTreeSet<String> = topics
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let mut g = bus().lock().unwrap_or_else(|e| e.into_inner());
    let id = g.next_sub_id;
    g.next_sub_id += 1;
    g.subs.insert(id, Subscriber { topics: set, tx });
    (id, rx)
}

pub fn unsubscribe_runtime_events(sub_id: u64) -> bool {
    let mut g = bus().lock().unwrap_or_else(|e| e.into_inner());
    g.subs.remove(&sub_id).is_some()
}

/// Broadcasts one runtime event to all matching live subscribers and prunes disconnected ones.
pub fn publish_runtime_event(topic: &str, kind: &str, payload: Value) -> RuntimeEvent {
    let ev = RuntimeEvent {
        seq: SEQ.fetch_add(1, Ordering::Relaxed),
        topic: topic.trim().to_ascii_lowercase(),
        kind: kind.to_string(),
        payload,
        at_ms: crate::current_unix_ms(),
    };
    let mut g = bus().lock().unwrap_or_else(|e| e.into_inner());
    let mut dead = Vec::new();
    for (&id, sub) in &g.subs {
        if (sub.topics.is_empty() || sub.topics.contains(&ev.topic))
            && matches!(
                sub.tx.try_send(ev.clone()),
                Err(mpsc::TrySendError::Disconnected(_))
            ) {
                dead.push(id);
            }
    }
    for id in dead {
        g.subs.remove(&id);
    }
    ev
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filters_by_topic_and_unsubscribes_cleanly() {
        let (id, rx) = subscribe_runtime_events(&["approvals".into()]);
        publish_runtime_event("terminal", "exit", json!({ "code": 0 }));
        publish_runtime_event("approvals", "pending", json!({ "token": "t1" }));
        let got = rx.try_recv().unwrap();
        assert_eq!(got.topic, "approvals");
        assert_eq!(got.kind, "pending");
        assert!(unsubscribe_runtime_events(id));
    }
}
