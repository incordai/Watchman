// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! TEST DOUBLES for the agent email family: a service that answers from a script and records what it was asked, a clock that
//! only moves when something sleeps, and a mailbox that counts its deleting. Used by `internet_tests.rs`, `local_tests.rs` and
//! `tests.rs`; compiled for tests only.

use super::http::{Clock, Http, Reply, Request};
use super::{Filter, Mailbox, Message};
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

pub(crate) struct FakeClock {
    now: AtomicU64,
    pub(crate) slept: Mutex<Vec<u64>>,
}

impl FakeClock {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            now: AtomicU64::new(1_000),
            slept: Mutex::new(Vec::new()),
        })
    }

    pub(crate) fn total_slept(&self) -> u64 {
        self.slept.lock().unwrap().iter().sum()
    }
}

impl Clock for FakeClock {
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }

    fn sleep_ms(&self, ms: u64) {
        self.slept.lock().unwrap().push(ms);
        self.now.fetch_add(ms, Ordering::SeqCst);
    }
}

pub(crate) fn reply(status: u16, body: Value) -> Result<Reply, String> {
    Ok(Reply {
        status,
        body: body.to_string(),
        ..Reply::default()
    })
}

pub(crate) fn reply_with_policy(status: u16, policy: &str, body: Value) -> Result<Reply, String> {
    Ok(Reply {
        status,
        rate_limit_policy: Some(policy.to_string()),
        body: body.to_string(),
        ..Reply::default()
    })
}

/// A reply with Resend's headers.
pub(crate) fn reply_with_headers(
    status: u16,
    retry_after: Option<&str>,
    daily_quota: Option<&str>,
    body: Value,
) -> Result<Reply, String> {
    Ok(Reply {
        status,
        body: body.to_string(),
        retry_after: retry_after.map(str::to_string),
        daily_quota: daily_quota.map(str::to_string),
        ..Reply::default()
    })
}

/// A service that answers each call with the next scripted reply and records `METHOD url` plus the body and whether it was signed in.
pub(crate) struct ScriptedHttp {
    replies: Mutex<VecDeque<Result<Reply, String>>>,
    pub(crate) seen: Mutex<Vec<String>>,
}

impl ScriptedHttp {
    pub(crate) fn new(replies: Vec<Result<Reply, String>>) -> Arc<Self> {
        Arc::new(Self {
            replies: Mutex::new(replies.into()),
            seen: Mutex::new(Vec::new()),
        })
    }

    pub(crate) fn calls(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }
}

impl Http for ScriptedHttp {
    fn send(&self, request: &Request) -> Result<Reply, String> {
        let body = request
            .json
            .as_ref()
            .map(|b| format!(" {b}"))
            .unwrap_or_default();
        let signed = if request.bearer.is_some() {
            " [signed in]"
        } else {
            ""
        };
        self.seen
            .lock()
            .unwrap()
            .push(format!("{} {}{body}{signed}", request.method, request.url));
        self.replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("a call the script has no reply for")
    }
}

/// A mailbox that has messages to give and counts how often it was removed.
pub(crate) struct FakeMailbox {
    pub(crate) address: String,
    pub(crate) messages: Vec<Message>,
    pub(crate) deleted: Arc<AtomicUsize>,
    pub(crate) fail_delete: bool,
    pub(crate) looks: Arc<AtomicUsize>,
}

impl FakeMailbox {
    pub(crate) fn new(address: &str, deleted: &Arc<AtomicUsize>) -> Self {
        Self {
            address: address.to_string(),
            messages: Vec::new(),
            deleted: Arc::clone(deleted),
            fail_delete: false,
            looks: Arc::new(AtomicUsize::new(0)),
        }
    }
}

impl Mailbox for FakeMailbox {
    fn address(&self) -> &str {
        &self.address
    }

    fn look(&mut self, filter: &Filter, _deadline_ms: u64) -> Result<Option<Message>, String> {
        self.looks.fetch_add(1, Ordering::SeqCst);
        Ok(self
            .messages
            .iter()
            .position(|m| filter.matches(&m.from, &m.subject))
            .map(|at| self.messages.remove(at)))
    }

    fn pause_ms(&self, _look: u32) -> u64 {
        4_000
    }

    fn delete(&mut self, _deadline_ms: u64) -> Result<(), String> {
        if self.fail_delete {
            return Err("the service said no".into());
        }
        self.deleted.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}

pub(crate) fn message(from: &str, subject: &str, text: &str) -> Message {
    Message {
        from: from.into(),
        subject: subject.into(),
        text: text.into(),
        html: String::new(),
    }
}
