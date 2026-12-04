// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE OWNER'S OWN MAIL SERVER as an agent mail service (Settings › Connectors › Email for agents; the owner, 2026-11-22). One
//! mailbox, reached by IMAP to read and SMTP to send. An agent's inbox here is a "+" address of the mailbox
//! (`me+wm-1a2b3c4d5e6f@example.com`): mail to it lands in the same mailbox, and the inbox is what IMAP finds sent to that
//! address. Deleting the inbox removes those messages and nothing else. The owner's own addresses on the account (info@,
//! support@) are read the same way, one search per address.
//!
//! The passwords stay in [`ServerSettings`] (no `Debug`, no `Serialize`), read from the credential store by `provider.rs`; every
//! error is scrubbed of them by `wire.rs`.
//!
//! Called by `mod.rs` (`AgentEmail::new`'s maker) and `provider.rs` (the Settings test, owner addresses). Calls `wire.rs`, `mime.rs`.

use super::mime;
use super::wire::{self, Door, Imap, Login, Outgoing};
use super::{Listed, Mailbox, Message};
use std::sync::Arc;

/// The pause between two looks at the mailbox, in milliseconds: each look is a new IMAP sign-in.
const LOOK_PAUSE_MS: u64 = 5_000;
/// The most messages one listing reads the headers of.
const LIST_MAX: usize = 50;

/// How the owner's mail server is reached. Holds the passwords: never printed, never sent to the page.
pub(crate) struct ServerSettings {
    /// The mailbox's own address: inboxes are "+" addresses of it.
    pub(crate) address: String,
    pub(crate) smtp: Door,
    pub(crate) smtp_login: Login,
    pub(crate) imap: Door,
    pub(crate) imap_login: Login,
    pub(crate) folder: String,
}

/// `me@example.com` with `tag`: `me+tag@example.com`.
pub(crate) fn plus_address(address: &str, tag: &str) -> Result<String, String> {
    let (local, domain) = wire::clean_address(address)?
        .split_once('@')
        .ok_or("not an address")?;
    let local = local.split('+').next().unwrap_or(local);
    Ok(format!("{local}+{tag}@{domain}"))
}

/// The messages sent to `address`, newest first: their UID as id, sender, subject and time.
pub(crate) fn list_to(settings: &ServerSettings, address: &str) -> Result<Vec<Listed>, String> {
    let mut imap = Imap::open(&settings.imap, &settings.imap_login, &settings.folder)?;
    let mut uids = imap.search_to(address)?;
    uids.sort_unstable_by(|a, b| b.cmp(a));
    uids.truncate(LIST_MAX);
    let headers = imap.headers(&uids)?;
    imap.logout();
    let mut listed: Vec<Listed> = headers
        .into_iter()
        .map(|(uid, raw)| {
            let head = mime::parse_headers(&raw);
            Listed {
                id: uid.to_string(),
                from: head.from,
                subject: head.subject,
                at_ms: super::parse::time_ms(&head.date),
            }
        })
        .collect();
    listed.sort_by_key(|a| std::cmp::Reverse(a.id.parse::<u32>().unwrap_or(0)));
    Ok(listed)
}

/// Message `id` (a UID `list_to` gave), read without marking it read.
pub(crate) fn open_uid(settings: &ServerSettings, id: &str) -> Result<Option<Message>, String> {
    let uid: u32 = id.parse().map_err(|_| "Not a message id".to_string())?;
    let mut imap = Imap::open(&settings.imap, &settings.imap_login, &settings.folder)?;
    let raw = imap.message(uid)?;
    imap.logout();
    Ok(raw.map(|raw| {
        let parsed = mime::parse(&raw);
        Message {
            from: parsed.from,
            subject: parsed.subject,
            text: parsed.text,
            html: parsed.html,
        }
    }))
}

/// Sends one message as `from` (an address the account may send as).
pub(crate) fn send(settings: &ServerSettings, message: &Outgoing) -> Result<(), String> {
    wire::send(&settings.smtp, Some(&settings.smtp_login), message)
}

/// An agent's inbox on the owner's mail server.
pub(crate) struct ServerInbox {
    settings: Arc<ServerSettings>,
    address: String,
}

impl ServerInbox {
    /// A new "+" address of the mailbox. No call is made: the address works as soon as mail is sent to it.
    pub(crate) fn open(settings: Arc<ServerSettings>) -> Result<Self, String> {
        let tag = format!("wm-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        let address = plus_address(&settings.address, &tag)?;
        Ok(Self { settings, address })
    }
}

impl Mailbox for ServerInbox {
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
        list_to(&self.settings, &self.address).map(Some)
    }

    fn open(&mut self, id: &str, _deadline_ms: u64) -> Result<Option<Message>, String> {
        open_uid(&self.settings, id)
    }

    fn pause_ms(&self, _look: u32) -> u64 {
        LOOK_PAUSE_MS
    }

    fn refresh_ms(&self) -> u64 {
        20_000
    }

    fn delete(&mut self, _deadline_ms: u64) -> Result<(), String> {
        let mut imap = Imap::open(
            &self.settings.imap,
            &self.settings.imap_login,
            &self.settings.folder,
        )?;
        let uids = imap.search_to(&self.address)?;
        imap.remove(&uids)?;
        imap.logout();
        Ok(())
    }
}
