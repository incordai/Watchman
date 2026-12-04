// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! THE OWNER'S EMAIL SERVICES FOR AGENTS (Settings › Connectors › Email for agents; the owner, 2026-11-22).
//!
//! WHICH SERVICE: mail.tm (built in, no setup), the owner's own mail server (SMTP and IMAP) or Resend. The two that need setup
//! are `agent_mail` connectors in `connectors.rs` (their passwords and keys in the OS credential store); the choice is
//! `connectors.json` `agent_mail`. An agent's `email.new {"via":"internet"}` is made on the chosen one ([`chosen_backend`]).
//!
//! THE OWNER'S OWN ADDRESSES (info@, support@): each connection lists addresses on its domain, each with a display name and an
//! ACCESS list: for each kind of Watchman agent ([`ROLES`]: the orchestrator's lead and workers, the proxy, the auditor, Insi, the
//! session agents) a "can read" and a "can reply" switch, all off by default. The switches are enforced here, on the native side:
//! `email.read` gives an address's mail only to a role that may read it ([`may`]), and refuses any other in the same words whether
//! the address exists or not. NOTHING IS SENT BY AN AGENT: `email.draft_reply` only stores a draft ([`Drafts`]) and asks the owner
//! (the window shows it as a decision card); only the owner's Send ([`agent_mail_decide`]) sends it, from the address the draft
//! names. Every draft and the owner's decision go to the app's log (`app_log.rs`), never a password or key.
//!
//! The saved services are connectors like any other: listed, tested (`connectors.rs` connector_test calls [`test_saved`]) and
//! removed with them, made in the connector dialog. The test makes one real call per service and answers in plain words: mail.tm
//! (built in, [`agent_mail_test`]) makes and removes
//! an inbox; this machine's Mailpit sends itself a message and reads it back; the mail server sends to its own "+" address by SMTP
//! and finds it by IMAP; Resend checks the key (`GET /domains`) and sends a test to the account's own email when one is given.
//!
//! Called by `mod.rs` (`agent_email_new`) and by the window (`src/features/spaces/model/agentMail.ts`, the agent tools in
//! `agentTools.ts`). Calls `connectors.rs`, `server.rs`, `resend.rs`, `wire.rs`, `internet.rs`, `local.rs`.

use super::http::{Clock, Http, UreqHttp};
use super::resend::{Api, ResendSettings};
use super::server::{self, ServerSettings};
use super::wire::{self, Door, Login, Outgoing, Security};
use super::{AgentEmail, Backend, Filter, Listed, Mailbox, Opened, Received};
use crate::connectors::{self, Record};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

/// The kinds of Watchman agent an address can be opened to.
pub(crate) const ROLES: [&str; 5] = ["orchestrator", "proxy", "auditor", "insi", "session"];
/// The most addresses one connection lists.
const ADDRESSES_MAX: usize = 20;
/// The longest display name, subject and body of a draft, in characters.
const NAME_MAX: usize = 100;
const SUBJECT_MAX: usize = 300;
const BODY_MAX: usize = 20_000;
/// The most drafts waiting for the owner at once.
const DRAFTS_MAX: usize = 50;
/// How long the owner's Inbox goes between two listings of one address, in milliseconds.
const ADDRESS_REFRESH_MS: u64 = 30_000;
/// How long the Settings test waits for its message to come back, in seconds.
const TEST_WAIT_SECS: u64 = 45;
/// The event the window shows a new draft by (`src/features/spaces/model/agentMail.ts` DRAFT_EVENT).
const DRAFT_EVENT: &str = "agent-mail-draft";

/* ── Settings: what a connection's public config may hold ───────────────── */

/// A role's two switches on an address.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Access {
    #[serde(default)]
    pub(crate) read: bool,
    #[serde(default)]
    pub(crate) reply: bool,
}

/// One of the owner's addresses on a connection.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct OwnerAddress {
    pub(crate) address: String,
    #[serde(default)]
    pub(crate) name: String,
    /// By role; a role not named here has both switches off.
    #[serde(default)]
    pub(crate) access: HashMap<String, Access>,
}

impl OwnerAddress {
    fn access_of(&self, role: &str) -> Access {
        self.access.get(role).copied().unwrap_or_default()
    }
}

fn text_field<'a>(config: &'a Map<String, Value>, key: &str) -> &'a str {
    config.get(key).and_then(Value::as_str).unwrap_or("").trim()
}

fn port_field(config: &Map<String, Value>, key: &str) -> Result<u16, String> {
    let port = match config.get(key) {
        Some(Value::Number(n)) => n.as_u64(),
        Some(Value::String(s)) => s.trim().parse().ok(),
        _ => None,
    };
    port.filter(|p| (1..=65_535).contains(p))
        .map(|p| p as u16)
        .ok_or_else(|| {
            format!(
                "The {} port must be a number from 1 to 65535.",
                key.split('_').next().unwrap_or("").to_uppercase()
            )
        })
}

/// A server's name: letters, digits, dots and dashes, as DNS allows.
fn clean_host(host: &str, what: &str) -> Result<String, String> {
    let ok = !host.is_empty()
        && host.len() <= 253
        && host.contains('.')
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                && !label.starts_with('-')
        });
    ok.then(|| host.to_ascii_lowercase())
        .ok_or_else(|| format!("Enter the {what} server's name, like mail.example.com."))
}

fn clean_user(user: &str, what: &str) -> Result<String, String> {
    if user.is_empty() || user.len() > 320 || user.contains(['\r', '\n', '\0']) {
        return Err(format!("Enter the {what} user name."));
    }
    Ok(user.to_string())
}

fn domain_of(address: &str) -> String {
    address
        .rsplit_once('@')
        .map(|(_, d)| d.to_ascii_lowercase())
        .unwrap_or_default()
}

/// The addresses a connection lists, each checked: a valid address on `domain`, a short one-line name, known roles only.
pub(crate) fn owner_addresses(
    config: &Map<String, Value>,
    domain: &str,
) -> Result<Vec<OwnerAddress>, String> {
    let Some(list) = config.get("addresses") else {
        return Ok(Vec::new());
    };
    let list: Vec<OwnerAddress> = serde_json::from_value(list.clone())
        .map_err(|_| "The address list could not be read.".to_string())?;
    if list.len() > ADDRESSES_MAX {
        return Err(format!(
            "A connection can list at most {ADDRESSES_MAX} addresses."
        ));
    }
    let mut seen = Vec::new();
    for entry in &list {
        let address = wire::clean_address(entry.address.trim())?.to_ascii_lowercase();
        if domain_of(&address) != domain {
            return Err(format!(
                "{address} is not on this connection's domain ({domain})."
            ));
        }
        if seen.contains(&address) {
            return Err(format!("{address} is listed twice."));
        }
        seen.push(address);
        if entry.name.chars().count() > NAME_MAX || entry.name.contains(['\r', '\n', '<', '>', '"'])
        {
            return Err(format!(
                "The name for {} must be one short line.",
                entry.address
            ));
        }
        if let Some(role) = entry.access.keys().find(|r| !ROLES.contains(&r.as_str())) {
            return Err(format!("{role:?} is not a kind of Watchman agent."));
        }
    }
    Ok(list
        .into_iter()
        .map(|e| OwnerAddress {
            address: e.address.trim().to_ascii_lowercase(),
            ..e
        })
        .collect())
}

/// The domain a connection's addresses must be on.
fn connection_domain(auth: &str, config: &Map<String, Value>) -> String {
    match auth {
        "resend" => text_field(config, "domain").to_ascii_lowercase(),
        _ => domain_of(text_field(config, "address")),
    }
}

/// A connection's public settings checked before they are saved (`connectors.rs` `validate`, `set_agent_mail_config`).
pub(crate) fn check_settings(auth: &str, config: &Map<String, Value>) -> Result<(), String> {
    match auth {
        "server" => {
            wire::clean_address(text_field(config, "address"))
                .map_err(|_| "Enter the mailbox's email address.".to_string())?;
            for side in ["smtp", "imap"] {
                let what = side.to_uppercase();
                clean_host(text_field(config, &format!("{side}_host")), &what)?;
                port_field(config, &format!("{side}_port"))?;
                Security::parse(text_field(config, &format!("{side}_security")))
                    .map_err(|_| format!("Choose TLS or STARTTLS for {what}."))?;
                clean_user(text_field(config, &format!("{side}_user")), &what)?;
            }
            let folder = text_field(config, "folder");
            if folder.len() > 200 || folder.contains(['\r', '\n', '"', '\\']) {
                return Err("The folder name must be one line, without quotes.".into());
            }
        }
        "resend" => {
            clean_host(text_field(config, "domain"), "receiving").map_err(|_| "Enter the receiving domain, like abc123.resend.app or your own verified domain.".to_string())?;
            let account = text_field(config, "account_email");
            if !account.is_empty() {
                wire::clean_address(account)
                    .map_err(|_| "The account's email is not a valid address.".to_string())?;
            }
        }
        other => return Err(format!("{other} is not an agent mail service.")),
    }
    owner_addresses(config, &connection_domain(auth, config)).map(|_| ())
}

/* ── From a saved connection to a backend ───────────────────────────────── */

fn server_settings(record: &Record) -> Result<ServerSettings, String> {
    let c = &record.config;
    let door = |side: &str| -> Result<Door, String> {
        Ok(Door {
            host: clean_host(text_field(c, &format!("{side}_host")), side)?,
            port: port_field(c, &format!("{side}_port"))?,
            security: Security::parse(text_field(c, &format!("{side}_security")))?,
        })
    };
    let folder = text_field(c, "folder");
    Ok(ServerSettings {
        address: wire::clean_address(text_field(c, "address"))?.to_string(),
        smtp: door("smtp")?,
        smtp_login: Login {
            user: text_field(c, "smtp_user").to_string(),
            password: connectors::secret(&record.id, "SMTP_PASSWORD")?,
        },
        imap: door("imap")?,
        imap_login: Login {
            user: text_field(c, "imap_user").to_string(),
            password: connectors::secret(&record.id, "IMAP_PASSWORD")?,
        },
        folder: if folder.is_empty() {
            "INBOX".into()
        } else {
            folder.to_string()
        },
    })
}

fn resend_api(record: &Record, state: &AgentEmail) -> Result<Api, String> {
    let base = crate::memory_engine::settings()
        .setup_sources
        .get("services")
        .and_then(|s| s.get("resend"))
        .and_then(Value::as_str)
        .ok_or("Resend is not set: services.resend is missing from memory-engine.json")?
        .to_string();
    let test_sender = crate::memory_engine::settings()
        .watchman
        .get("agent_mail")
        .and_then(|m| m.get("resend_test_sender"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok(Api {
        http: Arc::new(UreqHttp),
        clock: Arc::clone(&state.clock),
        settings: Arc::new(ResendSettings {
            key: connectors::secret(&record.id, "RESEND_API_KEY")?,
            domain: text_field(&record.config, "domain").to_ascii_lowercase(),
            base,
            account_email: text_field(&record.config, "account_email").to_string(),
            test_sender,
        }),
        next_call_ms: Arc::clone(&state.resend_pace),
    })
}

/// A saved connection as a backend agents' inboxes are made on.
fn backend_of(record: &Record, state: &AgentEmail) -> Result<Backend, String> {
    match record.auth.as_str() {
        "server" => Ok(Backend::Server(Arc::new(server_settings(record)?))),
        "resend" => Ok(Backend::Resend(resend_api(record, state)?)),
        other => Err(format!("{other} is not an agent mail service.")),
    }
}

/// The service the owner chose for agents' internet inboxes: mail.tm when none, or when the chosen one is gone.
pub(crate) fn chosen_backend(app: &AppHandle, state: &AgentEmail) -> Result<Backend, String> {
    let (chosen, saved) = connectors::agent_mail(app)?;
    match saved.iter().find(|r| r.id == chosen) {
        Some(record) => backend_of(record, state),
        None => Ok(Backend::MailTm),
    }
}

/* ── Settings commands ──────────────────────────────────────────────────── */

/// Which service agents' internet inboxes are made on: a saved `agent_mail` connector's id, or empty for mail.tm. The services
/// themselves are listed with every connector (`connectors.rs` connectors_list).
#[tauri::command(async)]
pub fn agent_mail_chosen(app: AppHandle) -> Result<String, String> {
    connectors::agent_mail(&app).map(|(chosen, _)| chosen)
}

/// Chooses the service agents' internet inboxes are made on: a saved one's id, or empty for mail.tm.
#[tauri::command(async)]
pub fn agent_mail_choose(app: AppHandle, id: String) -> Result<(), String> {
    connectors::choose_agent_mail(&app, id.trim())
}

/// Saves a connection's addresses and who may use them (the rest of its settings stays).
#[tauri::command(async)]
pub fn agent_mail_update(app: AppHandle, id: String, addresses: Value) -> Result<(), String> {
    let (_, saved) = connectors::agent_mail(&app)?;
    let record = saved
        .into_iter()
        .find(|r| r.id == id)
        .ok_or("That mail service no longer exists.")?;
    let mut config = record.config.clone();
    config.insert("addresses".into(), addresses);
    connectors::set_agent_mail_config(&app, &id, config)
}

/// mail.tm: makes a real inbox and removes it.
pub(crate) fn test_mail_tm(
    http: Arc<dyn Http>,
    clock: Arc<dyn Clock>,
    limit: Arc<Mutex<super::mailbox_rate_limit::MailboxRateLimit>>,
) -> Result<String, String> {
    let mut inbox = super::internet::Internet::open(http, Arc::clone(&clock), limit)?;
    let address = inbox.address().to_string();
    inbox.delete(clock.now_ms() + 60_000)?;
    Ok(format!(
        "mail.tm works: a test inbox ({address}) was made and removed."
    ))
}

/// This machine's Mailpit: a message sent to a new inbox comes back, and the inbox is removed.
pub(crate) fn test_local(
    http: Arc<dyn Http>,
    clock: Arc<dyn Clock>,
    server: &super::local_server::LocalServer,
) -> Result<String, String> {
    let mut inbox = super::local::Local::open(http, Arc::clone(&clock), server)?;
    let smtp = inbox
        .smtp_address()
        .ok_or("The local mail server has no address to send to")?
        .to_string();
    let (host, port) = smtp
        .rsplit_once(':')
        .ok_or("The local mail server's address is not host:port")?;
    let door = Door {
        host: host.to_string(),
        port: port
            .parse()
            .map_err(|_| "The local mail server's port is not a number".to_string())?,
        security: Security::Plain,
    };
    let to = inbox.address().to_string();
    let from = format!("watchman-test@{}", domain_of(&to));
    wire::send(
        &door,
        None,
        &Outgoing {
            from: &from,
            from_name: "Watchman",
            to: &to,
            subject: "Watchman test",
            body: "A test from Watchman's email settings.",
        },
    )?;
    let got = super::wait_for_message(
        &mut inbox,
        &Filter::new(None, Some("Watchman test".into())),
        15,
        clock.as_ref(),
    );
    let _ = inbox.delete(clock.now_ms() + 10_000);
    match got? {
        Some(_) => Ok(
            "The mail server on this machine works: a test message went in and came back.".into(),
        ),
        None => Err(
            "The local mail server took the test message but did not show it within 15 seconds."
                .into(),
        ),
    }
}

/// The owner's mail server: SMTP sends to a new "+" address of the mailbox, IMAP finds it, and it is removed.
pub(crate) fn test_server(
    settings: Arc<ServerSettings>,
    clock: &dyn Clock,
) -> Result<String, String> {
    let mut inbox = server::ServerInbox::open(Arc::clone(&settings))?;
    let to = inbox.address().to_string();
    server::send(
        &settings,
        &Outgoing {
            from: &settings.address,
            from_name: "Watchman",
            to: &to,
            subject: "Watchman test",
            body: "A test from Watchman's email settings. It is removed once it arrives.",
        },
    )?;
    let got = super::wait_for_message(
        &mut inbox,
        &Filter::new(None, Some("Watchman test".into())),
        TEST_WAIT_SECS,
        clock,
    )?;
    let _ = inbox.delete(clock.now_ms() + 30_000);
    match got {
        Some(_) => Ok("Your mail server works: a test message went out by SMTP and came back by IMAP, and was removed.".into()),
        None => Err(format!(
            "The test message was sent, but IMAP did not find it within {TEST_WAIT_SECS} seconds. Check the folder, and that your server takes \"+\" addresses ({to})."
        )),
    }
}

/// A saved service's test, for `connectors.rs` connector_test: the mail server's round trip, or Resend's key check (and a test
/// message to the account's own email when one is given).
pub(crate) async fn test_saved(app: &AppHandle, record: &Record) -> Result<String, String> {
    let state = app.state::<AgentEmail>();
    let clock = Arc::clone(&state.clock);
    match backend_of(record, &state)? {
        Backend::Server(settings) => {
            tauri::async_runtime::spawn_blocking(move || test_server(settings, clock.as_ref()))
                .await
                .map_err(|e| e.to_string())?
        }
        Backend::Resend(api) => tauri::async_runtime::spawn_blocking(move || api.test())
            .await
            .map_err(|e| e.to_string())?,
        _ => Err("Not a service that can be tested here.".into()),
    }
}

/// The test of a built-in service, which keeps no connector: "mailtm" (makes and removes an inbox) or "local" (this machine's
/// Mailpit, a message round trip). A saved service is tested by `connector_test`.
#[tauri::command]
pub async fn agent_mail_test(
    state: State<'_, AgentEmail>,
    id: String,
) -> Result<connectors::TestResult, String> {
    let clock = Arc::clone(&state.clock);
    let answer = match id.as_str() {
        "mailtm" => {
            let limit = Arc::clone(&state.internet_limit);
            tauri::async_runtime::spawn_blocking(move || {
                test_mail_tm(Arc::new(UreqHttp), clock, limit)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "local" => {
            let server = Arc::clone(&state.server);
            tauri::async_runtime::spawn_blocking(move || {
                test_local(Arc::new(UreqHttp), clock, &server)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        _ => Err("Not a built-in mail service.".into()),
    };
    Ok(connectors::TestResult::of(answer))
}

/* ── The owner's addresses: who may read and reply ──────────────────────── */

/// What an agent asks to do with an address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Want {
    Read,
    Reply,
}

/// The one refusal for an address an agent may not use, the same whether it exists or not.
fn closed(address: &str, want: Want) -> String {
    let what = if want == Want::Read {
        "read"
    } else {
        "reply from"
    };
    format!("No email address {address:?} is open to this agent to {what}. The owner opens an address to an agent in Settings › Connectors › Email for agents.")
}

/// The connection and address `role` may use `address` of for `want`; refused alike when it is not listed or not open to it.
pub(crate) fn may<'a>(
    services: &'a [Record],
    address: &str,
    role: &str,
    want: Want,
) -> Result<(&'a Record, OwnerAddress), String> {
    let address = address.trim().to_ascii_lowercase();
    if !ROLES.contains(&role) {
        return Err(closed(&address, want));
    }
    for record in services {
        let Ok(listed) = owner_addresses(
            &record.config,
            &connection_domain(&record.auth, &record.config),
        ) else {
            continue;
        };
        if let Some(entry) = listed.into_iter().find(|a| a.address == address) {
            let access = entry.access_of(role);
            let open = if want == Want::Read {
                access.read
            } else {
                access.reply
            };
            return if open {
                Ok((record, entry))
            } else {
                Err(closed(&address, want))
            };
        }
    }
    Err(closed(&address, want))
}

/// The messages sent to an owner address, and one of them read.
trait AddressMail {
    fn list(&self, address: &str) -> Result<Vec<Listed>, String>;
    fn open(&self, id: &str) -> Result<Option<super::Message>, String>;
    fn send(&self, from: &OwnerAddress, to: &str, subject: &str, body: &str) -> Result<(), String>;
}

struct ServerMail(Arc<ServerSettings>);
impl AddressMail for ServerMail {
    fn list(&self, address: &str) -> Result<Vec<Listed>, String> {
        server::list_to(&self.0, address)
    }
    fn open(&self, id: &str) -> Result<Option<super::Message>, String> {
        server::open_uid(&self.0, id)
    }
    fn send(&self, from: &OwnerAddress, to: &str, subject: &str, body: &str) -> Result<(), String> {
        server::send(
            &self.0,
            &Outgoing {
                from: &from.address,
                from_name: &from.name,
                to,
                subject,
                body,
            },
        )
    }
}

struct ResendMail(Api);
impl AddressMail for ResendMail {
    fn list(&self, address: &str) -> Result<Vec<Listed>, String> {
        self.0.list_to(address)
    }
    fn open(&self, id: &str) -> Result<Option<super::Message>, String> {
        self.0.open(id)
    }
    fn send(&self, from: &OwnerAddress, to: &str, subject: &str, body: &str) -> Result<(), String> {
        self.0
            .send(&from.address, &from.name, to, subject, body)
            .map(|_| ())
    }
}

fn mail_of(record: &Record, state: &AgentEmail) -> Result<Box<dyn AddressMail + Send>, String> {
    Ok(match backend_of(record, state)? {
        Backend::Server(settings) => Box::new(ServerMail(settings)),
        Backend::Resend(api) => Box::new(ResendMail(api)),
        _ => return Err("Not an agent mail service.".into()),
    })
}

/// `email.read` for an owner address: its messages (no id), or one message read for the agent (with an id). Only for a role the
/// address is open to; the agent's role is what its window says it is (`agentTools.ts` emailRole), never the agent's own word.
#[tauri::command]
pub async fn agent_email_read(
    app: AppHandle,
    state: State<'_, AgentEmail>,
    role: String,
    address: String,
    id: Option<String>,
) -> Result<Value, String> {
    let (_, saved) = connectors::agent_mail(&app)?;
    let (record, _) = may(&saved, &address, &role, Want::Read)?;
    let mail = mail_of(record, &state)?;
    let address = address.trim().to_ascii_lowercase();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        match id {
            None => Ok(json!({ "address": address, "messages": mail.list(&address)? })),
            Some(id) => match mail.open(id.trim())? {
                Some(message) => Ok(json!({ "found": true, "message": Received::of(&message) })),
                None => Ok(json!({ "found": false })),
            },
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ── The owner's Inbox: every listed address's mail ─────────────────────── */

type AddressCacheEntry = (u64, Vec<Listed>, Option<String>);

/// What the owner's Inbox last saw of each address: when (the clock's ms), the messages, and the last error.
#[derive(Default)]
pub(crate) struct AddressCache {
    seen: Mutex<HashMap<String, AddressCacheEntry>>,
}

/// One owner address as the Inbox shows it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AddressView {
    connector: String,
    service: String,
    address: String,
    name: String,
    messages: Vec<Listed>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Every address listed on every saved connection, with its messages: the owner sees them all, whatever the agents may.
#[tauri::command]
pub async fn agent_mail_inbox(
    app: AppHandle,
    state: State<'_, AgentEmail>,
) -> Result<Vec<AddressView>, String> {
    let (_, saved) = connectors::agent_mail(&app)?;
    let mut work = Vec::new();
    for record in &saved {
        let Ok(listed) = owner_addresses(
            &record.config,
            &connection_domain(&record.auth, &record.config),
        ) else {
            continue;
        };
        if listed.is_empty() {
            continue;
        }
        let service = if record.auth == "resend" {
            "Resend"
        } else {
            "Your mail server"
        };
        let mail: Result<Arc<dyn AddressMail + Send + Sync>, String> =
            match backend_of(record, &state) {
                Ok(Backend::Server(settings)) => Ok(Arc::new(ServerMail(settings))),
                Ok(Backend::Resend(api)) => Ok(Arc::new(ResendMail(api))),
                Ok(_) => Err("Not an agent mail service.".into()),
                Err(why) => Err(why),
            };
        work.push((record.id.clone(), service, listed, mail));
    }
    let cache = Arc::clone(&state.addresses_seen);
    let clock = Arc::clone(&state.clock);
    tauri::async_runtime::spawn_blocking(move || {
        let now = clock.now_ms();
        let mut views = Vec::new();
        for (connector, service, listed, mail) in work {
            for entry in listed {
                let key = format!("{connector}:{}", entry.address);
                let due = cache
                    .seen
                    .lock()
                    .map(|seen| {
                        seen.get(&key)
                            .is_none_or(|(at, _, _)| now.saturating_sub(*at) >= ADDRESS_REFRESH_MS)
                    })
                    .unwrap_or(false);
                if due {
                    let fresh = mail
                        .as_ref()
                        .map_err(Clone::clone)
                        .and_then(|m| m.list(&entry.address));
                    if let Ok(mut seen) = cache.seen.lock() {
                        let old = seen
                            .remove(&key)
                            .map(|(_, messages, _)| messages)
                            .unwrap_or_default();
                        let value = match fresh {
                            Ok(messages) => (now, messages, None),
                            Err(error) => (now, old, Some(error)),
                        };
                        seen.insert(key.clone(), value);
                    }
                }
                let (messages, error) = cache
                    .seen
                    .lock()
                    .ok()
                    .and_then(|seen| seen.get(&key).map(|(_, m, e)| (m.clone(), e.clone())))
                    .unwrap_or_default();
                views.push(AddressView {
                    connector: connector.clone(),
                    service: service.to_string(),
                    address: entry.address,
                    name: entry.name,
                    messages,
                    error,
                });
            }
        }
        views
    })
    .await
    .map_err(|e| e.to_string())
}

/// One message of an owner address, opened for the owner as plain text (never HTML).
#[tauri::command]
pub async fn agent_mail_open(
    app: AppHandle,
    state: State<'_, AgentEmail>,
    connector: String,
    id: String,
) -> Result<Opened, String> {
    let (_, saved) = connectors::agent_mail(&app)?;
    let record = saved
        .iter()
        .find(|r| r.id == connector)
        .ok_or("That mail service no longer exists.")?;
    let mail = mail_of(record, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let message = mail
            .open(id.trim())?
            .ok_or("That message is no longer there")?;
        let read = Received::of(&message);
        Ok(Opened {
            from: read.from,
            subject: read.subject,
            text: read.text,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ── Drafts: written by an agent, sent only by the owner ────────────────── */

/// A reply an agent wrote, waiting for the owner.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    pub(crate) id: String,
    pub(crate) session: String,
    pub(crate) role: String,
    pub(crate) connector: String,
    pub(crate) from: String,
    pub(crate) from_name: String,
    pub(crate) to: String,
    pub(crate) subject: String,
    pub(crate) body: String,
    pub(crate) created_ms: u64,
}

/// The owner's edit of a draft before Send.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct DraftEdit {
    pub to: Option<String>,
    pub subject: Option<String>,
    pub body: Option<String>,
}

/// Drafts waiting for the owner, in this run of the app (a draft left at exit is in the log, not sent).
#[derive(Default)]
pub(crate) struct Drafts {
    waiting: Mutex<Vec<Draft>>,
}

fn one_line(text: &str, max: usize, what: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > max || text.contains(['\r', '\n']) {
        return Err(format!(
            "{what} must be one line of at most {max} characters"
        ));
    }
    Ok(text.to_string())
}

/// Message fields for an agent email draft kept for the owner's review.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftInput {
    pub from: String,
    pub to: String,
    pub subject: String,
    pub body: String,
}

impl Drafts {
    /// Keeps a draft from an agent that may reply from `input.from`. Nothing is sent.
    pub(crate) fn write(
        &self,
        services: &[Record],
        session: &str,
        role: &str,
        input: &DraftInput,
    ) -> Result<Draft, String> {
        let (record, entry) = may(services, &input.from, role, Want::Reply)?;
        let to = wire::clean_address(input.to.trim())?.to_string();
        let subject = one_line(&input.subject, SUBJECT_MAX, "The subject")?;
        if input.body.trim().is_empty() || input.body.chars().count() > BODY_MAX {
            return Err(format!(
                "The body must have text, at most {BODY_MAX} characters"
            ));
        }
        let draft = Draft {
            id: format!("draft-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]),
            session: session.to_string(),
            role: role.to_string(),
            connector: record.id.clone(),
            from: entry.address.clone(),
            from_name: entry.name.clone(),
            to,
            subject,
            body: input.body.clone(),
            created_ms: super::wall_ms(),
        };
        let mut waiting = self
            .waiting
            .lock()
            .map_err(|_| "The drafts are unavailable".to_string())?;
        if waiting.len() >= DRAFTS_MAX {
            return Err(format!(
                "{DRAFTS_MAX} drafts are already waiting for the owner"
            ));
        }
        waiting.push(draft.clone());
        Ok(draft)
    }

    pub(crate) fn waiting(&self) -> Vec<Draft> {
        self.waiting.lock().map(|w| w.clone()).unwrap_or_default()
    }

    /// Takes draft `id` out of the waiting ones: the owner decided.
    pub(crate) fn take(&self, id: &str) -> Result<Draft, String> {
        let mut waiting = self
            .waiting
            .lock()
            .map_err(|_| "The drafts are unavailable".to_string())?;
        let at = waiting
            .iter()
            .position(|d| d.id == id)
            .ok_or("That draft is no longer waiting")?;
        Ok(waiting.remove(at))
    }

    /// Puts a draft back (a send that failed), so the owner can try again.
    pub(crate) fn put_back(&self, draft: Draft) {
        if let Ok(mut waiting) = self.waiting.lock() {
            waiting.push(draft);
        }
    }
}

/// The owner's decision on a draft: "send" (with the owner's edit, if any) through `mail`, or "discard". Only the window calls this,
/// on the owner's click; no agent tool reaches it.
pub(crate) fn decide(
    drafts: &Drafts,
    id: &str,
    decision: &str,
    edit: DraftEdit,
    mail: impl FnOnce(&Draft) -> Result<Box<dyn AddressMailSend>, String>,
) -> Result<(Draft, &'static str), String> {
    let mut draft = drafts.take(id)?;
    match decision {
        "discard" => Ok((draft, "discarded")),
        "send" => {
            if let Some(to) = edit.to {
                draft.to = wire::clean_address(to.trim())?.to_string();
            }
            if let Some(subject) = edit.subject {
                draft.subject = one_line(&subject, SUBJECT_MAX, "The subject")?;
            }
            if let Some(body) = edit.body {
                draft.body = body;
            }
            let sent = mail(&draft).and_then(|m| m.send(&draft));
            match sent {
                Ok(()) => Ok((draft, "sent")),
                Err(why) => {
                    drafts.put_back(draft);
                    Err(why)
                }
            }
        }
        _ => {
            drafts.put_back(draft);
            Err("The decision must be send or discard".into())
        }
    }
}

/// Sends a decided draft.
pub(crate) trait AddressMailSend {
    fn send(&self, draft: &Draft) -> Result<(), String>;
}

struct SendThrough(Box<dyn AddressMail + Send>);
impl AddressMailSend for SendThrough {
    fn send(&self, draft: &Draft) -> Result<(), String> {
        let from = OwnerAddress {
            address: draft.from.clone(),
            name: draft.from_name.clone(),
            access: HashMap::new(),
        };
        self.0.send(&from, &draft.to, &draft.subject, &draft.body)
    }
}

/// The draft and what happened to it, in the app's log (`app_log.rs`); never a password or key (a draft holds none).
fn log(what: &str, draft: &Draft) {
    crate::app_log::line(
        &format!("agent_mail.{what}"),
        &json!({ "draft": draft }).to_string(),
    );
}

/// `email.draft_reply`: an agent's reply, kept as a draft for the owner. Nothing is sent: the window shows the draft as a card,
/// and only the owner's Send sends it. Returns the card's id and "waiting for the owner".
#[tauri::command]
pub async fn agent_email_draft(
    app: AppHandle,
    state: State<'_, AgentEmail>,
    session_id: String,
    role: String,
    draft: DraftInput,
) -> Result<Value, String> {
    let (_, saved) = connectors::agent_mail(&app)?;
    let draft = state.drafts.write(&saved, &session_id, &role, &draft)?;
    log("draft", &draft);
    let _ = app.emit(DRAFT_EVENT, &draft);
    Ok(json!({ "status": "waiting for the owner", "card": draft.id }))
}

/// The drafts waiting for the owner, for the window's cards.
#[tauri::command]
pub async fn agent_mail_drafts(state: State<'_, AgentEmail>) -> Result<Vec<Draft>, String> {
    Ok(state.drafts.waiting())
}

/// The owner's Send or Discard on a draft card.
#[tauri::command]
pub async fn agent_mail_decide(
    app: AppHandle,
    state: State<'_, AgentEmail>,
    id: String,
    decision: String,
    edit: Option<DraftEdit>,
) -> Result<(), String> {
    let (_, saved) = connectors::agent_mail(&app)?;
    let drafts = Arc::clone(&state.drafts);
    let made: Result<Box<dyn AddressMail + Send>, String> = {
        // The connection is found before the blocking send: the draft names it.
        let waiting = drafts.waiting();
        match waiting
            .iter()
            .find(|d| d.id == id)
            .and_then(|d| saved.iter().find(|r| r.id == d.connector))
        {
            Some(record) => mail_of(record, &state),
            None => Err("The draft's mail service no longer exists".into()),
        }
    };
    let edit = edit.unwrap_or_default();
    let draft_id = id.clone();
    let decided = tauri::async_runtime::spawn_blocking(move || {
        decide(&drafts, &id, &decision, edit, move |_| {
            made.map(|m| Box::new(SendThrough(m)) as Box<dyn AddressMailSend>)
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    match decided {
        Ok((draft, what)) => {
            log(what, &draft);
            Ok(())
        }
        Err(why) => {
            crate::app_log::line(
                "agent_mail.not_sent",
                &json!({ "draft": draft_id, "why": why }).to_string(),
            );
            Err(why)
        }
    }
}

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;
