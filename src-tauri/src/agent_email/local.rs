// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE LOCAL BACKEND: an inbox on a Mailpit running on this machine, for testing the owner's own apps with nothing leaving it
//! (the owner, 2026-11-22). Mailpit takes every message sent to its SMTP port and keeps it; an "inbox" here is an address on the
//! test domain, and what is in it is what Mailpit's search finds for that address. Its addresses and the test domain are in
//! `src-tauri/memory-engine.json` `watchman.mailpit` (`http_address`, `smtp_address`, `domain`), never in this code.
//!
//! The app under test is pointed at `smtp_address` (the tool's help in `control_cli.rs` `APP_USAGE` says how a project sets it) and
//! sends mail to the address `email.new` returned. Mailpit's HTTP API used: `GET /api/v1/info`, `GET /api/v1/search?query=`,
//! `GET /api/v1/message/{id}`, `DELETE /api/v1/search?query=`.
//!
//! Called by `agent_email/mod.rs` (`AgentEmail::new`). Sibling: `internet.rs`, the same trait over the internet mailbox service.
//! The local server is not rate-limited: it is on this machine.

use super::http::{Clock, Http, Request};
use super::local_server::{Doors, LocalServer};
use super::{Filter, Listed, Mailbox, Message};
use serde_json::Value;
use std::sync::Arc;

/// The pause before a look at the local mailbox, in milliseconds: it is on this machine, so looks are cheap, and still not a tight loop.
const LOOK_PAUSE_MS: u64 = 1_000;

pub(crate) struct Local {
    http: Arc<dyn Http>,
    http_address: String,
    smtp_address: String,
    address: String,
}

/// Mailpit's ids go in a path: only the characters an id is made of are allowed.
fn safe_id(id: &str) -> Result<&str, String> {
    if !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Ok(id)
    } else {
        Err("The local mail server gave an id that cannot be used".into())
    }
}

/// `path?query=to:<address>` with the address encoded.
fn search_url(base: &str, path: &str, address: &str) -> Result<String, String> {
    let mut url = url::Url::parse(&format!("{base}{path}"))
        .map_err(|_| "The local mail server's address is not valid".to_string())?;
    url.query_pairs_mut()
        .append_pair("query", &format!("to:{address}"));
    Ok(url.into())
}

impl Local {
    /// Makes an inbox on the Mailpit the settings name, starting it first if nothing answers (`local_server.rs`).
    pub(crate) fn open(
        http: Arc<dyn Http>,
        clock: Arc<dyn Clock>,
        server: &LocalServer,
    ) -> Result<Self, String> {
        let settings = crate::memory_engine::settings().watchman.get("mailpit");
        let field = |name: &str| {
            settings
                .and_then(|m| m.get(name))
                .and_then(Value::as_str)
                .map(str::to_string)
        };
        let http_address = field("http_address").ok_or("The local mail server is not set: watchman.mailpit.http_address is missing from memory-engine.json")?;
        let smtp_address = field("smtp_address").ok_or("The local mail server is not set: watchman.mailpit.smtp_address is missing from memory-engine.json")?;
        let domain = field("domain").ok_or("The local mail server is not set: watchman.mailpit.domain is missing from memory-engine.json")?;
        let binary = field("binary").ok_or("The local mail server is not set: watchman.mailpit.binary is missing from memory-engine.json")?;
        server.ensure(
            &http,
            clock.as_ref(),
            &Doors {
                http_address: http_address.clone(),
                smtp_address: smtp_address.clone(),
            },
            &binary,
        )?;
        Self::open_at(http, &http_address, &smtp_address, &domain)
    }

    pub(crate) fn open_at(
        http: Arc<dyn Http>,
        http_address: &str,
        smtp_address: &str,
        domain: &str,
    ) -> Result<Self, String> {
        let http_address = http_address.trim_end_matches('/').to_string();
        let up = http.send(&Request {
            method: "GET",
            url: format!("{http_address}/api/v1/info"),
            bearer: None,
            json: None,
        });
        if !up.is_ok_and(|reply| reply.status == 200) {
            return Err(
                "The local mail server (Mailpit) is not running: start it, or use via \"internet\""
                    .into(),
            );
        }
        let random = uuid::Uuid::new_v4().simple().to_string();
        Ok(Self {
            http,
            http_address,
            smtp_address: smtp_address.to_string(),
            address: format!("wm-{}@{domain}", &random[..12]),
        })
    }

    fn get(&self, url: String, what: &str) -> Result<Value, String> {
        let reply = self.http.send(&Request {
            method: "GET",
            url,
            bearer: None,
            json: None,
        })?;
        if reply.status == 200 {
            Ok(reply.json())
        } else {
            Err(format!(
                "the local mail server refused to {what} (HTTP {})",
                reply.status
            ))
        }
    }
}

impl Mailbox for Local {
    fn address(&self) -> &str {
        &self.address
    }

    fn smtp_address(&self) -> Option<&str> {
        Some(&self.smtp_address)
    }

    fn look(&mut self, filter: &Filter, _deadline_ms: u64) -> Result<Option<Message>, String> {
        let found = self.get(
            search_url(&self.http_address, "/api/v1/search", &self.address)?,
            "search the inbox",
        )?;
        let wanted = found
            .get("messages")
            .and_then(Value::as_array)
            .and_then(|messages| {
                messages.iter().find(|m| {
                    let sender = m.get("From");
                    let from = format!(
                        "{} {}",
                        sender
                            .and_then(|f| f.get("Name"))
                            .and_then(Value::as_str)
                            .unwrap_or_default(),
                        sender
                            .and_then(|f| f.get("Address"))
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                    );
                    filter.matches(
                        &from,
                        m.get("Subject").and_then(Value::as_str).unwrap_or_default(),
                    )
                })
            });
        let Some(wanted) = wanted else {
            return Ok(None);
        };
        let id = wanted
            .get("ID")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        self.open(&id, 0)
    }

    fn list(&mut self, _deadline_ms: u64) -> Result<Option<Vec<Listed>>, String> {
        let found = self.get(
            search_url(&self.http_address, "/api/v1/search", &self.address)?,
            "search the inbox",
        )?;
        let text = |m: &Value, key: &str| {
            m.get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        let messages = found
            .get("messages")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(Some(
            messages
                .iter()
                .filter(|m| safe_id(&text(m, "ID")).is_ok())
                .map(|m| {
                    let sender = m.get("From").cloned().unwrap_or(Value::Null);
                    let (name, address) = (text(&sender, "Name"), text(&sender, "Address"));
                    Listed {
                        id: text(m, "ID"),
                        from: if name.is_empty() {
                            address
                        } else {
                            format!("{name} <{address}>")
                        },
                        subject: text(m, "Subject"),
                        at_ms: super::parse::time_ms(&text(m, "Created")),
                    }
                })
                .collect(),
        ))
    }

    fn open(&mut self, id: &str, _deadline_ms: u64) -> Result<Option<Message>, String> {
        let id = safe_id(id)?;
        let full = self.get(
            format!("{}/api/v1/message/{id}", self.http_address),
            "read the message",
        )?;
        let sender = full.get("From");
        let name = sender
            .and_then(|f| f.get("Name"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let address = sender
            .and_then(|f| f.get("Address"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let text_of = |key: &str| {
            full.get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        Ok(Some(Message {
            from: if name.is_empty() {
                address.to_string()
            } else {
                format!("{name} <{address}>")
            },
            subject: text_of("Subject"),
            text: text_of("Text"),
            html: text_of("HTML"),
        }))
    }

    fn pause_ms(&self, _look: u32) -> u64 {
        LOOK_PAUSE_MS
    }

    fn delete(&mut self, _deadline_ms: u64) -> Result<(), String> {
        let reply = self.http.send(&Request {
            method: "DELETE",
            url: search_url(&self.http_address, "/api/v1/search", &self.address)?,
            bearer: None,
            json: None,
        })?;
        if (200..300).contains(&reply.status) {
            Ok(())
        } else {
            Err(format!(
                "the local mail server refused to remove the inbox (HTTP {})",
                reply.status
            ))
        }
    }
}

#[cfg(test)]
#[path = "local_tests.rs"]
mod tests;
