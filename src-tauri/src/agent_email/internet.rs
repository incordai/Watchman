// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE INTERNET BACKEND: an inbox on mail.tm, a free mailbox service with a real address on the internet, for the times an agent
//! needs one (the owner, 2026-11-22). The service's base address is `services.mail_tm` in `src-tauri/memory-engine.json`; only its
//! paths are written here: `GET /domains`, `POST /accounts`, `POST /token`, `GET /messages`, `GET /messages/{id}`,
//! `DELETE /accounts/{id}`.
//!
//! The mailbox's password and token stay in [`Internet`]: no method returns them, the type has no `Debug`, and no error carries one.
//! Every call goes through `call`, which keeps to the service's rate limit (`mailbox_rate_limit.rs`, measured 2026-11-22: about ten
//! calls a minute, a 429 with no `Retry-After`), shared by every inbox of the app.
//!
//! Called by `agent_email/mod.rs` (`AgentEmail::new`). Sibling: `local.rs`, the same trait over a Mailpit on this machine.

use super::http::{Clock, Http, Request};
use super::mailbox_rate_limit::{parse_rate_limit_policy, poll_pause, MailboxRateLimit};
use super::{Filter, Listed, Mailbox, Message};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

/// The time creating an inbox may take in all, in milliseconds: three calls, each paced.
const CREATE_BUDGET_MS: u64 = 90_000;

pub(crate) struct Internet {
    http: Arc<dyn Http>,
    clock: Arc<dyn Clock>,
    limit: Arc<Mutex<MailboxRateLimit>>,
    base: String,
    address: String,
    /// The service's id of the account, for deleting it.
    account_id: String,
    token: String,
}

/// Ids the service gives are put in a path: only the characters an id is made of are allowed.
fn safe_id(id: &str) -> Result<&str, String> {
    if !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Ok(id)
    } else {
        Err("The mailbox service gave an id that cannot be used".into())
    }
}

/// The list in a collection answer: a plain array, or the `hydra:member` of the service's own format.
fn members(body: &Value) -> Vec<Value> {
    match body {
        Value::Array(list) => list.clone(),
        other => other
            .get("hydra:member")
            .or_else(|| other.get("member"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
    }
}

/// Words for a failed call that give nothing a secret could be in: the status and the service's own reason, if it gave one.
fn failure(what: &str, status: u16, body: &Value) -> String {
    let reason = ["hydra:description", "detail", "message"]
        .iter()
        .find_map(|key| body.get(*key).and_then(Value::as_str))
        .unwrap_or("");
    format!(
        "the mailbox service refused to {what} (HTTP {status}{}{reason})",
        if reason.is_empty() { "" } else { ": " }
    )
}

impl Internet {
    /// Makes an inbox on the service named in the settings.
    pub(crate) fn open(
        http: Arc<dyn Http>,
        clock: Arc<dyn Clock>,
        limit: Arc<Mutex<MailboxRateLimit>>,
    ) -> Result<Self, String> {
        let base = crate::memory_engine::settings()
            .setup_sources
            .get("services")
            .and_then(|services| services.get("mail_tm"))
            .and_then(Value::as_str)
            .ok_or("The internet mailbox service is not set: services.mail_tm is missing from memory-engine.json")?
            .to_string();
        Self::open_at(http, clock, limit, &base)
    }

    pub(crate) fn open_at(
        http: Arc<dyn Http>,
        clock: Arc<dyn Clock>,
        limit: Arc<Mutex<MailboxRateLimit>>,
        base: &str,
    ) -> Result<Self, String> {
        let mut inbox = Self {
            http,
            clock,
            limit,
            base: base.trim_end_matches('/').to_string(),
            address: String::new(),
            account_id: String::new(),
            token: String::new(),
        };
        let deadline = inbox.clock.now_ms() + CREATE_BUDGET_MS;

        let domains = inbox.call(
            "GET",
            "/domains",
            None,
            false,
            deadline,
            "list the mailbox domains",
        )?;
        let domain = members(&domains)
            .iter()
            .find(|d| {
                d.get("isActive").and_then(Value::as_bool).unwrap_or(true)
                    && !d.get("isPrivate").and_then(Value::as_bool).unwrap_or(false)
            })
            .and_then(|d| d.get("domain").and_then(Value::as_str).map(str::to_string))
            .ok_or("The mailbox service has no domain to make an address on")?;

        let random = uuid::Uuid::new_v4().simple().to_string();
        let address = format!("wm-{}@{domain}", &random[..12]);
        let password = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let credentials = json!({ "address": address, "password": password });

        let account = inbox.call(
            "POST",
            "/accounts",
            Some(credentials.clone()),
            false,
            deadline,
            "make the inbox",
        )?;
        inbox.account_id = safe_id(
            account
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        )?
        .to_string();
        inbox.address = address;
        // If this fails the account exists, and without a token the service cannot be told to remove it: the failure is said plainly.
        let token = inbox.call(
            "POST",
            "/token",
            Some(credentials),
            false,
            deadline,
            "sign in to the inbox",
        )?;
        inbox.token = token
            .get("token")
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
            .ok_or("The mailbox service gave no sign-in token")?
            .to_string();
        Ok(inbox)
    }

    /// One call of the service, kept to its rate limit. The body of the answer when it is 2xx; `Err` otherwise. An answer is
    /// waited for no later than `deadline_ms`, and 429s are waited out in seconds, a few times, then reported.
    fn call(
        &self,
        method: &'static str,
        path: &str,
        body: Option<Value>,
        authorized: bool,
        deadline_ms: u64,
        what: &str,
    ) -> Result<Value, String> {
        self.call_within(method, path, body, authorized, deadline_ms, what)?
            .ok_or_else(|| {
                "The mailbox service's rate limit leaves no room for another call in the time given"
                    .to_string()
            })
    }

    /// Like `call`, but `Ok(None)` when the rate limit would make the call later than `deadline_ms`.
    fn call_within(
        &self,
        method: &'static str,
        path: &str,
        body: Option<Value>,
        authorized: bool,
        deadline_ms: u64,
        what: &str,
    ) -> Result<Option<Value>, String> {
        let request = Request {
            method,
            url: format!("{}{path}", self.base),
            bearer: authorized.then(|| self.token.clone()),
            json: body,
        };
        loop {
            // The limit is held through the wait and the call: the service counts this machine's calls together.
            let mut limit = self
                .limit
                .lock()
                .map_err(|_| "The mailbox service's rate limit state is unavailable".to_string())?;
            let wait = limit.wait_for(self.clock.now_ms());
            if self.clock.now_ms() + wait > deadline_ms {
                return Ok(None);
            }
            if wait > 0 {
                self.clock.sleep_ms(wait);
            }
            limit.called(self.clock.now_ms());
            let reply = self.http.send(&request)?;
            if reply.status == 429 {
                if limit.refused(self.clock.now_ms()).is_none() {
                    return Err("The mailbox service kept refusing calls (HTTP 429): too many calls from this machine in a minute, try again later".into());
                }
                continue;
            }
            limit.answered();
            if let Some(policy) = reply
                .rate_limit_policy
                .as_deref()
                .and_then(parse_rate_limit_policy)
            {
                limit.learned(policy);
            }
            let json = reply.json();
            return if (200..300).contains(&reply.status) {
                Ok(Some(json))
            } else {
                Err(failure(what, reply.status, &json))
            };
        }
    }
}

impl Mailbox for Internet {
    fn address(&self) -> &str {
        &self.address
    }

    fn look(&mut self, filter: &Filter, deadline_ms: u64) -> Result<Option<Message>, String> {
        let Some(list) = self.call_within(
            "GET",
            "/messages",
            None,
            true,
            deadline_ms,
            "list the inbox",
        )?
        else {
            return Ok(None);
        };
        let wanted = members(&list).into_iter().find(|m| {
            let from = m
                .get("from")
                .and_then(|f| f.get("address"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            let name = m
                .get("from")
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            let subject = m.get("subject").and_then(Value::as_str).unwrap_or_default();
            filter.matches(&format!("{name} {from}"), subject)
        });
        let Some(wanted) = wanted else {
            return Ok(None);
        };
        let id = wanted
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        self.open(&id, deadline_ms)
    }

    /// The inbox's messages for the owner's Inbox. Never waits on the rate limit: with no room now, `Ok(None)` (shown as last seen).
    fn list(&mut self, deadline_ms: u64) -> Result<Option<Vec<Listed>>, String> {
        let Some(list) = self.call_within(
            "GET",
            "/messages",
            None,
            true,
            deadline_ms,
            "list the inbox",
        )?
        else {
            return Ok(None);
        };
        let text = |m: &Value, key: &str| {
            m.get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        Ok(Some(
            members(&list)
                .iter()
                .filter(|m| safe_id(&text(m, "id")).is_ok())
                .map(|m| {
                    let sender = m.get("from").cloned().unwrap_or(Value::Null);
                    let (name, address) = (text(&sender, "name"), text(&sender, "address"));
                    Listed {
                        id: text(m, "id"),
                        from: if name.is_empty() {
                            address
                        } else {
                            format!("{name} <{address}>")
                        },
                        subject: text(m, "subject"),
                        at_ms: super::parse::time_ms(&text(m, "createdAt")),
                    }
                })
                .collect(),
        ))
    }

    fn open(&mut self, id: &str, deadline_ms: u64) -> Result<Option<Message>, String> {
        let id = safe_id(id)?;
        let Some(full) = self.call_within(
            "GET",
            &format!("/messages/{id}"),
            None,
            true,
            deadline_ms,
            "read the message",
        )?
        else {
            return Ok(None);
        };
        let text_of = |key: &str| match full.get(key) {
            Some(Value::String(text)) => text.clone(),
            Some(Value::Array(parts)) => parts
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::new(),
        };
        let sender = full.get("from");
        let name = sender
            .and_then(|f| f.get("name"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let address = sender
            .and_then(|f| f.get("address"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        Ok(Some(Message {
            from: if name.is_empty() {
                address.to_string()
            } else {
                format!("{name} <{address}>")
            },
            subject: full
                .get("subject")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            text: text_of("text"),
            html: text_of("html"),
        }))
    }

    fn pause_ms(&self, look: u32) -> u64 {
        poll_pause(look)
    }

    /// mail.tm allows about ten calls a minute for the whole machine: the owner's Inbox lists an inbox at most twice a minute.
    fn refresh_ms(&self) -> u64 {
        30_000
    }

    fn delete(&mut self, deadline_ms: u64) -> Result<(), String> {
        let path = format!("/accounts/{}", self.account_id);
        let request = Request {
            method: "DELETE",
            url: format!("{}{path}", self.base),
            bearer: Some(self.token.clone()),
            json: None,
        };
        loop {
            let mut limit = self
                .limit
                .lock()
                .map_err(|_| "The mailbox service's rate limit state is unavailable".to_string())?;
            let wait = limit.wait_for(self.clock.now_ms());
            if self.clock.now_ms() + wait > deadline_ms {
                return Err("The inbox was not removed in the time given: the mailbox service's rate limit left no room for the call".into());
            }
            if wait > 0 {
                self.clock.sleep_ms(wait);
            }
            limit.called(self.clock.now_ms());
            let reply = self.http.send(&request)?;
            if reply.status == 429 {
                if limit.refused(self.clock.now_ms()).is_none() {
                    return Err("The mailbox service kept refusing calls (HTTP 429): the inbox was not removed".into());
                }
                continue;
            }
            limit.answered();
            // 404: the account is already gone, which is what was asked for.
            return if (200..300).contains(&reply.status) || reply.status == 404 {
                Ok(())
            } else {
                Err(failure("remove the inbox", reply.status, &reply.json()))
            };
        }
    }
}

#[cfg(test)]
#[path = "internet_tests.rs"]
mod tests;
