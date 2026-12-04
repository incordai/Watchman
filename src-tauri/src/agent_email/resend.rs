// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! RESEND as an agent mail service (Settings › Connectors › Email for agents; the owner, 2026-11-22). Plain HTTPS through
//! `http.rs` (no Resend library). Its base address is `services.resend` in `src-tauri/memory-engine.json`; the paths used are
//! `GET /domains` (the key check), `GET /emails/receiving?to=` and `GET /emails/receiving/{id}` (receiving, by polling: this app
//! has no public address for a webhook) and `POST /emails` (an owner-approved send, and the Settings test send).
//!
//! An agent's inbox is a fresh address on the receiving domain the owner gave (the account's `<id>.resend.app`, or a verified
//! domain with Resend's MX record). Resend has no call to delete a received email: removing an inbox only forgets its address,
//! and the mail stays in the account for its 30 days (Settings says so). Received mail counts against Resend's daily quota.
//!
//! Calls are paced under Resend's 10 a second per team, and a 429 is waited out by its `retry-after`. The API key stays in
//! [`ResendSettings`] (no `Debug`); errors carry Resend's error name and words, never the key. The error body's shape is not
//! documented, so it is read defensively ([`refusal`]).
//!
//! Called by `mod.rs` (the maker) and `provider.rs` (the Settings test, owner addresses, approved sends).

use super::http::{Clock, Http, Reply, Request};
use super::{Listed, Mailbox, Message};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

/// The least time between two calls, in milliseconds (Resend allows 10 a second per team).
const CALL_GAP_MS: u64 = 150;
/// How many 429s in a row are waited out before giving up.
const RETRIES_MAX: u32 = 3;
/// The longest a 429's `retry-after` is waited, in seconds.
const RETRY_WAIT_MAX_SECS: u64 = 10;
/// The pause between two looks at an inbox, in milliseconds.
const LOOK_PAUSE_MS: u64 = 3_000;
/// The most received messages one listing asks for.
const LIST_MAX: u32 = 50;

/// How Resend is reached. Holds the API key: never printed, never sent to the page.
pub(crate) struct ResendSettings {
    pub(crate) key: String,
    /// Where inboxes' addresses are made: the account's `<id>.resend.app` or a verified receiving domain.
    pub(crate) domain: String,
    pub(crate) base: String,
    /// The account's own email: the only place a test can send to without a verified domain.
    pub(crate) account_email: String,
    /// Resend's own sender for a test without a verified domain (`watchman.agent_mail.resend_test_sender` in memory-engine.json).
    pub(crate) test_sender: String,
}

/// Resend's calls, paced together.
#[derive(Clone)]
pub(crate) struct Api {
    pub(crate) http: Arc<dyn Http>,
    pub(crate) clock: Arc<dyn Clock>,
    pub(crate) settings: Arc<ResendSettings>,
    /// When the next call may go, in the clock's milliseconds; shared by every caller of one Resend account.
    pub(crate) next_call_ms: Arc<Mutex<u64>>,
}

/// Resend's refusal in plain words: its error name and message (both read defensively), never the key.
pub(crate) fn refusal(what: &str, reply: &Reply) -> String {
    let body = reply.json();
    let field = |key: &str| {
        body.get(key)
            .or_else(|| body.get("error").and_then(|e| e.get(key)))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let (name, message) = (field("name"), field("message"));
    let detail = [name.as_str(), message.as_str()]
        .iter()
        .filter(|s| !s.is_empty())
        .copied()
        .collect::<Vec<_>>()
        .join(": ");
    format!(
        "Resend refused to {what} (HTTP {}{}{detail})",
        reply.status,
        if detail.is_empty() { "" } else { ", " }
    )
}

/// The error name in Resend's answer, read defensively.
pub(crate) fn error_name(reply: &Reply) -> String {
    let body = reply.json();
    body.get("name")
        .or_else(|| body.get("error").and_then(|e| e.get("name")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

impl Api {
    /// One call, paced and with 429s waited out. Any answer is returned, a refusal included; `Err` only when none came.
    pub(crate) fn call(
        &self,
        method: &'static str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Reply, String> {
        let request = Request {
            method,
            url: format!("{}{path}", self.settings.base.trim_end_matches('/')),
            bearer: Some(self.settings.key.clone()),
            json: body,
        };
        let mut tries = 0;
        loop {
            {
                let mut next = self
                    .next_call_ms
                    .lock()
                    .map_err(|_| "Resend's pacing is unavailable".to_string())?;
                let now = self.clock.now_ms();
                if *next > now {
                    self.clock.sleep_ms(*next - now);
                }
                *next = self.clock.now_ms() + CALL_GAP_MS;
            }
            let reply = self
                .http
                .send(&request)
                .map_err(|e| e.replace("the mailbox service", "Resend"))?;
            if reply.status != 429 || tries >= RETRIES_MAX {
                return Ok(reply);
            }
            tries += 1;
            let wait = reply
                .retry_after
                .as_deref()
                .and_then(|s| s.trim().parse::<u64>().ok())
                .unwrap_or(1)
                .clamp(1, RETRY_WAIT_MAX_SECS);
            self.clock.sleep_ms(wait * 1_000);
        }
    }

    /// The messages received for `address`, newest first.
    pub(crate) fn list_to(&self, address: &str) -> Result<Vec<Listed>, String> {
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("to", address)
            .append_pair("limit", &LIST_MAX.to_string())
            .finish();
        let reply = self.call("GET", &format!("/emails/receiving?{query}"), None)?;
        if !(200..300).contains(&reply.status) {
            return Err(refusal("list the received mail", &reply));
        }
        let body = reply.json();
        let rows = body
            .get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let text = |row: &Value, key: &str| {
            row.get(key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        let mut listed: Vec<Listed> = rows
            .iter()
            .filter(|row| safe_id(&text(row, "id")).is_ok())
            .map(|row| Listed {
                id: text(row, "id"),
                from: text(row, "from"),
                subject: text(row, "subject"),
                at_ms: super::parse::time_ms(&text(row, "created_at")),
            })
            .collect();
        listed.sort_by_key(|a| std::cmp::Reverse(a.at_ms));
        Ok(listed)
    }

    /// One received message by id.
    pub(crate) fn open(&self, id: &str) -> Result<Option<Message>, String> {
        let reply = self.call("GET", &format!("/emails/receiving/{}", safe_id(id)?), None)?;
        if reply.status == 404 {
            return Ok(None);
        }
        if !(200..300).contains(&reply.status) {
            return Err(refusal("read the message", &reply));
        }
        let body = reply.json();
        let text = |key: &str| {
            body.get(key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        // The header keeps the sender's name; the field is the bare address.
        let from = body
            .get("headers")
            .and_then(|h| h.get("from"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| text("from"));
        Ok(Some(Message {
            from,
            subject: text("subject"),
            text: text("text"),
            html: text("html"),
        }))
    }

    /// Sends one plain-text message; the id Resend gave it.
    pub(crate) fn send(
        &self,
        from: &str,
        from_name: &str,
        to: &str,
        subject: &str,
        text: &str,
    ) -> Result<String, String> {
        let from = super::wire::clean_address(from)?;
        let to = super::wire::clean_address(to)?;
        let name = from_name.replace(['\r', '\n', '<', '>', '"'], " ");
        let sender = if name.trim().is_empty() {
            from.to_string()
        } else {
            format!("{} <{from}>", name.trim())
        };
        let reply = self.call(
            "POST",
            "/emails",
            Some(json!({ "from": sender, "to": [to], "subject": subject, "text": text })),
        )?;
        if !(200..300).contains(&reply.status) {
            return Err(refusal("send the message", &reply));
        }
        Ok(reply
            .json()
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string())
    }

    /// The Settings test: the key's check (`GET /domains`), then a test message to the account's own email when one is given.
    /// Plain words either way; the daily quota used is said when Resend reports it.
    pub(crate) fn test(&self) -> Result<String, String> {
        let reply = self.call("GET", "/domains", None)?;
        let quota = reply
            .daily_quota
            .as_deref()
            .map(|q| format!(" Today's emails so far: {}.", q.trim()))
            .unwrap_or_default();
        match (reply.status, error_name(&reply).as_str()) {
            (200..=299, _) => {}
            (401, "restricted_api_key") => {
                return Err(
                    "This key can send but not read mail; receiving needs a full-access key."
                        .into(),
                )
            }
            (403, _) => {
                return Err(
                    "This Resend key is not active. Make a new one on Resend's API keys page."
                        .into(),
                )
            }
            (400 | 401, _) => {
                return Err(
                    "Resend did not accept this key. Check it on Resend's API keys page.".into(),
                )
            }
            _ => return Err(refusal("check the key", &reply)),
        }
        let account = self.settings.account_email.trim();
        if account.is_empty() {
            return Ok(format!("Resend works: this key can read mail.{quota}"));
        }
        let sender = self.settings.test_sender.clone();
        self.send(
            &sender,
            "Watchman",
            account,
            "Watchman test",
            "This is a test from Watchman's email settings. You can delete it.",
        )?;
        Ok(format!("Resend works: this key can read mail, and a test message was sent to {account}.{quota}"))
    }
}

/// Ids Resend gives go in a path: only the characters a UUID is made of.
fn safe_id(id: &str) -> Result<&str, String> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        Ok(id)
    } else {
        Err("Resend gave an id that cannot be used".into())
    }
}

/// An agent's inbox on Resend: an address on the receiving domain.
pub(crate) struct ResendInbox {
    api: Api,
    address: String,
}

impl ResendInbox {
    /// A new address on the receiving domain. No call is made: Resend takes mail for any name there.
    pub(crate) fn open(api: Api) -> Result<Self, String> {
        let address = format!(
            "wm-{}@{}",
            &uuid::Uuid::new_v4().simple().to_string()[..12],
            api.settings.domain
        );
        super::wire::clean_address(&address)?;
        Ok(Self { api, address })
    }
}

impl Mailbox for ResendInbox {
    fn address(&self) -> &str {
        &self.address
    }

    fn look(
        &mut self,
        filter: &super::Filter,
        deadline_ms: u64,
    ) -> Result<Option<Message>, String> {
        super::look_by_listing(self, filter, deadline_ms)
    }

    fn list(&mut self, _deadline_ms: u64) -> Result<Option<Vec<Listed>>, String> {
        self.api.list_to(&self.address).map(Some)
    }

    fn open(&mut self, id: &str, _deadline_ms: u64) -> Result<Option<Message>, String> {
        self.api.open(id)
    }

    fn pause_ms(&self, _look: u32) -> u64 {
        LOOK_PAUSE_MS
    }

    /// Resend cannot delete received mail: the address is forgotten, and the mail stays in the account for its 30 days.
    fn delete(&mut self, _deadline_ms: u64) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
#[path = "resend_tests.rs"]
mod tests;
