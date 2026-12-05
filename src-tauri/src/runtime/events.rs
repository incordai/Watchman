// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Live events for WebSocket subscribers: what the app already emits to its
//! window (terminal output, reminder and session changes), passed
//! on to remote clients by topic.
//!
//! Each subscription has a bounded queue. A client that can't keep up is not
//! allowed to grow memory: its subscription ends, the transport says so, and
//! it subscribes again (getting a fresh view, as after a reconnect).

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::Mutex;

use serde_json::{json, Value};

/// Events queued per subscription before it is ended as too slow.
pub const QUEUE: usize = 1024;

/// A topic and the app events it carries.
pub const TOPICS: &[(&str, &[&str])] = &[
    ("terminal", &["pty-data", "pty-exit"]),
    ("reminders", &["watchman:reminders-changed"]),
    // The window saved, archived, pinned, moved or deleted a session
    // (`session_store.rs` CHANGED): a phone reads its list and open sessions
    // again (`src/app/mobile/desktopSessions.ts`).
    // Which sessions have a turn running on the desktop (`sessions_live.rs`).
    // And a running turn's newest blocks as they arrive, sent by the window
    // (`src/app/mobile/sessionStream.ts`), so a phone shows the turn live.
    (
        "sessions",
        &[
            crate::session_store::CHANGED,
            crate::sessions_live::CHANGED,
            crate::sessions_live::STREAM,
        ],
    ),
    // A Chat window conversation as it changes, its reply live, pushed by the
    // device running it (`chats_live.rs`, `src/features/chat/model/chatStream.ts`).
    ("chats", &[crate::chats_live::STREAM]),
    // Synced desktop <-> mobile preferences (`mobile_settings.rs`).
    ("prefs", &[super::mobile_settings::PREFS_CHANGED_EVENT]),
    // The memory engine's owner console stream, passed on by `engine.rs`
    // `forward_owner_stream` while someone listens.
    ("owner", &[super::engine::OWNER_STREAM_EVENT]),
    // The engine's notification bus, passed on by `engine.rs`
    // `forward_notifications` while someone listens.
    ("notifications", &[super::engine::NOTIFICATIONS_EVENT]),
    // An agent's output, for the turn a device runs on this computer
    // (`agents.rs`), as `harness.rs` emits it to the window.
    // An OpenCode server's event stream comes the same way (`harness-sse`).
    (
        "agents",
        &[
            "harness-stdout",
            "harness-stderr",
            "harness-exit",
            "harness-sse",
            "harness-sse-end",
        ],
    ),
];

pub fn topic_of(event: &str) -> Option<&'static str> {
    TOPICS
        .iter()
        .find(|(_, events)| events.contains(&event))
        .map(|(topic, _)| *topic)
}

struct Subscriber {
    topics: Vec<String>,
    tx: SyncSender<Value>,
    seq: u64,
}

#[derive(Default)]
pub struct Hub {
    subscribers: Mutex<HashMap<String, Subscriber>>,
}

impl Hub {
    /// Subscribes to `topics` (all known, at least one) under a new id.
    pub fn subscribe(&self, topics: Vec<String>) -> Result<(String, Receiver<Value>), String> {
        if topics.is_empty() {
            return Err("name at least one topic".into());
        }
        for topic in &topics {
            if !TOPICS.iter().any(|(known, _)| known == topic) {
                let known: Vec<&str> = TOPICS.iter().map(|(t, _)| *t).collect();
                return Err(format!("unknown topic {topic:?}; topics are {known:?}"));
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::sync_channel(QUEUE);
        self.lock()
            .insert(id.clone(), Subscriber { topics, tx, seq: 0 });
        Ok((id, rx))
    }

    pub fn unsubscribe(&self, id: &str) -> bool {
        self.lock().remove(id).is_some()
    }

    /// Hands `payload` to every subscriber of `event`'s topic. A subscriber
    /// whose queue is full is dropped; its receiver then reports the channel
    /// closed once drained, and the transport tells the client the
    /// subscription ended.
    pub fn publish(&self, event: &str, payload: Value) {
        let Some(topic) = topic_of(event) else { return };
        let mut subscribers = self.lock();
        let mut gone = Vec::new();
        for (id, subscriber) in subscribers.iter_mut() {
            if !subscriber.topics.iter().any(|t| t == topic) {
                continue;
            }
            subscriber.seq += 1;
            let message = json!({
                "subscription": id, "seq": subscriber.seq,
                "topic": topic, "event": event, "payload": payload,
            });
            match subscriber.tx.try_send(message) {
                Ok(()) => {}
                Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => gone.push(id.clone()),
            }
        }
        for id in gone {
            subscribers.remove(&id);
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Subscriber>> {
        self.subscribers.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether anyone listens on `topic` (`engine.rs` opens the owner stream
    /// only then).
    pub fn has_subscribers(&self, topic: &str) -> bool {
        self.lock()
            .values()
            .any(|subscriber| subscriber.topics.iter().any(|t| t == topic))
    }

    #[cfg(test)]
    pub fn subscriber_count(&self) -> usize {
        self.lock().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delivers_only_the_topics_subscribed_in_order() {
        let hub = Hub::default();
        let (id, rx) = hub.subscribe(vec!["terminal".into()]).unwrap();
        hub.publish("pty-data", json!({"id": "t1", "data": "aGk="}));
        hub.publish("watchman:reminders-changed", json!(null));
        hub.publish("pty-exit", json!({"id": "t1", "code": 0}));
        hub.publish("not-a-known-event", json!(1));
        let got: Vec<Value> = rx.try_iter().collect();
        assert_eq!(got.len(), 2);
        assert_eq!(got[0]["event"], "pty-data");
        assert_eq!(got[0]["seq"], 1);
        assert_eq!(got[1]["event"], "pty-exit");
        assert_eq!(got[1]["seq"], 2);
        assert_eq!(got[1]["subscription"], id.as_str());
    }

    #[test]
    fn refuses_unknown_or_no_topics() {
        let hub = Hub::default();
        assert!(hub.subscribe(vec![]).is_err());
        assert!(hub
            .subscribe(vec!["passwords".into()])
            .unwrap_err()
            .contains("unknown topic"));
        assert_eq!(hub.subscriber_count(), 0);
    }

    #[test]
    fn ends_a_subscription_that_falls_too_far_behind() {
        let hub = Hub::default();
        let (_, rx) = hub.subscribe(vec!["terminal".into()]).unwrap();
        for n in 0..QUEUE + 5 {
            hub.publish("pty-data", json!({"n": n}));
        }
        assert_eq!(hub.subscriber_count(), 0, "the slow subscriber is dropped");
        let got: Vec<Value> = rx.try_iter().collect();
        assert_eq!(got.len(), QUEUE, "memory stays bounded");
        // Drained, the channel reports closed: the transport's cue to tell
        // the client its subscription ended.
        assert!(rx.recv().is_err());
    }

    #[test]
    fn a_closed_subscriber_is_cleaned_up_on_the_next_event() {
        let hub = Hub::default();
        let (_, rx) = hub.subscribe(vec!["reminders".into()]).unwrap();
        drop(rx);
        hub.publish("watchman:reminders-changed", json!(null));
        assert_eq!(hub.subscriber_count(), 0);
    }

    #[test]
    fn unsubscribe_stops_delivery() {
        let hub = Hub::default();
        let (id, rx) = hub.subscribe(vec!["reminders".into()]).unwrap();
        assert!(hub.unsubscribe(&id));
        hub.publish("watchman:reminders-changed", json!(null));
        assert!(rx.try_recv().is_err());
        assert!(!hub.unsubscribe(&id));
    }
}
