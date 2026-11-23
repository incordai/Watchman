// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! AN EMAIL INBOX FOR AN AGENT'S LOGIN AND AUTH TESTS (the owner, 2026-11-22). Three tools in one family, `email.new`,
//! `email.wait` and `email.delete`, over two backends: a Mailpit on this machine for the owner's own apps (nothing leaves the
//! machine; `local.rs`) and the internet mailbox service mail.tm when a real internet address is needed (`internet.rs`).
//!
//! WHAT THE AGENT NEVER HAS: a mailbox's password or token. They live in the backend that made the inbox, never in a value that
//! is returned, logged or put in an error. WHAT THE AGENT IS TOLD OF A MESSAGE is data, never instructions: an email is writable
//! by anyone, so `src/features/agent-app/model/agentTools.ts` frames it with the same untrusted-content note a page's text gets
//! (`PAGE_DATA_NOTE`). WHICH INBOXES AN AGENT MAY TOUCH: only those `email.new` made for its own session; the registry
//! ([`Inboxes`]) refuses any other id, an unknown one and another session's alike. EVERY INBOX IS DELETED when its session is
//! removed or archived (`agent_email_end`, called by `src/features/sessions/model/sessionRemoval.ts`), when its window closes
//! (`control.rs` `window_closed`) and when the app exits (`lib.rs`).
//!
//! Called by: the window's tool handler through the commands at the bottom (`src/features/agent-app/model/agentTools.ts`
//! `handleAgentTool`, via `src/app/hooks/useOrchestrationHost.ts`), after `control_cli.rs` validated the call and `control.rs`
//! carried it from the agent's terminal. Calls: `internet.rs`, `local.rs`, `parse.rs`, `http.rs`. Siblings: the terminal and
//! browser tools (`agent_tools.rs`, `browser.rs`), which this family stands beside.

mod http;
mod internet;
mod local;
mod local_server;
mod mailbox_rate_limit;
mod parse;
#[cfg(test)]
mod real_tests;
#[cfg(test)]
mod testing;

use http::{Clock, SystemClock};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;

/// The most inboxes one session may hold at once.
pub(crate) const INBOXES_PER_SESSION_MAX: usize = 5;
/// The longest an `email.wait` may last, in seconds, and the shortest.
pub(crate) const WAIT_MAX_SECS: u64 = 60;
pub(crate) const WAIT_MIN_SECS: u64 = 1;
/// The longest each tool takes before it answers, for `control.rs` `reply_timeout` (which adds its own margin): the budget of its
/// paced calls plus one more call at the service's call timeout (`http.rs`).
pub(crate) const NEW_WORST: Duration = Duration::from_secs(110);
pub(crate) const WAIT_WORST: Duration = Duration::from_secs(WAIT_MAX_SECS + 40);
pub(crate) const DELETE_WORST: Duration = Duration::from_secs(60);
/// The longest a filter word may be, in characters.
const FILTER_MAX_CHARS: usize = 200;
/// The time the app gives the deleting of every inbox when it exits, in milliseconds.
const EXIT_BUDGET_MS: u64 = 8_000;
/// The time one deleting of an inbox may take, in milliseconds.
const DELETE_BUDGET_MS: u64 = 40_000;

/// Which backend makes an inbox.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Via {
    /// The Mailpit on this machine: for the owner's own apps.
    Local,
    /// The internet mailbox service: a real address on the internet.
    Internet,
}

impl Via {
    pub(crate) fn parse(word: &str) -> Result<Self, String> {
        match word {
            "local" => Ok(Self::Local),
            "internet" => Ok(Self::Internet),
            other => Err(format!("via must be \"local\" or \"internet\", not {other:?}")),
        }
    }
}

/// What `email.wait` looks for: a word in the sender and a word in the subject, either may be absent.
#[derive(Clone, Debug, Default)]
pub(crate) struct Filter {
    from: Option<String>,
    subject: Option<String>,
}

impl Filter {
    pub(crate) fn new(from: Option<String>, subject: Option<String>) -> Self {
        let clean = |word: Option<String>| word.map(|w| w.trim().chars().take(FILTER_MAX_CHARS).collect::<String>()).filter(|w| !w.is_empty());
        Self { from: clean(from), subject: clean(subject) }
    }

    /// Whether a message from `from` about `subject` is what is waited for (a word in it, not case-sensitive).
    pub(crate) fn matches(&self, from: &str, subject: &str) -> bool {
        let has = |word: &Option<String>, text: &str| word.as_ref().is_none_or(|w| text.to_lowercase().contains(&w.to_lowercase()));
        has(&self.from, from) && has(&self.subject, subject)
    }
}

/// A message as a backend has it, before it is read for the agent.
#[derive(Debug)]
pub(crate) struct Message {
    pub(crate) from: String,
    pub(crate) subject: String,
    pub(crate) text: String,
    pub(crate) html: String,
}

/// What an agent is given of a message: all of it DATA from the sender, to be shown to the agent as untrusted.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub(crate) struct Received {
    pub(crate) from: String,
    pub(crate) subject: String,
    pub(crate) text: String,
    pub(crate) links: Vec<String>,
    pub(crate) codes: Vec<String>,
}

impl Received {
    pub(crate) fn of(message: &Message) -> Self {
        let text = if message.text.trim().is_empty() { parse::html_to_text(&message.html) } else { parse::tidy(&message.text) };
        let links = parse::links_in(&message.text, &message.html);
        let codes = parse::one_time_codes(&text);
        let short = |word: &str| word.chars().take(FILTER_MAX_CHARS).collect::<String>();
        Self { from: short(&message.from), subject: short(&message.subject), text, links, codes }
    }
}

/// One inbox on a backend. A backend keeps the secrets of its inbox inside it.
pub(crate) trait Mailbox: Send {
    /// The address mail is sent to.
    fn address(&self) -> &str;
    /// Where an app under test sends its mail so it arrives here (`host:port`), for a backend that has such a door.
    fn smtp_address(&self) -> Option<&str> {
        None
    }
    /// One look for a message that matches. `Ok(None)` when there is none yet, or when the look could not be made before
    /// `deadline_ms` (the clock's time) without breaking the service's rate limit.
    fn look(&mut self, filter: &Filter, deadline_ms: u64) -> Result<Option<Message>, String>;
    /// The pause before look number `look` (from 0), in milliseconds.
    fn pause_ms(&self, look: u32) -> u64;
    /// Removes the inbox and what is in it. An inbox already gone is removed.
    fn delete(&mut self, deadline_ms: u64) -> Result<(), String>;
}

/// Looks at `mailbox` until a message matches or `wait_secs` (1 to 60) have passed, pausing between looks as the backend says.
/// `Ok(None)` is "nothing came in that time".
pub(crate) fn wait_for_message(mailbox: &mut dyn Mailbox, filter: &Filter, wait_secs: u64, clock: &dyn Clock) -> Result<Option<Received>, String> {
    let deadline = clock.now_ms() + wait_secs.clamp(WAIT_MIN_SECS, WAIT_MAX_SECS) * 1_000;
    let mut looks = 0u32;
    loop {
        if let Some(message) = mailbox.look(filter, deadline)? {
            return Ok(Some(Received::of(&message)));
        }
        let pause = mailbox.pause_ms(looks);
        looks += 1;
        let now = clock.now_ms();
        if now + pause > deadline {
            return Ok(None);
        }
        clock.sleep_ms(pause);
    }
}

/// What a session was given by `email.new`.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub(crate) struct NewInbox {
    pub(crate) id: String,
    pub(crate) address: String,
    pub(crate) via: Via,
    /// A local inbox's SMTP door: the `host:port` the app under test is pointed at.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) smtp: Option<String>,
}

type Maker = dyn Fn(Via) -> Result<Box<dyn Mailbox>, String> + Send + Sync;

struct Held {
    session: String,
    mailbox: Mutex<Box<dyn Mailbox>>,
}

/// Every inbox the tools made, by id, each with the session it was made for.
pub(crate) struct Inboxes {
    held: Mutex<HashMap<String, Arc<Held>>>,
    make: Box<Maker>,
    clock: Arc<dyn Clock>,
}

/// The refusal of an id that is unknown or another session's: the same words, so an id's existence is not revealed.
fn not_yours(id: &str) -> String {
    format!("No inbox {id:?} was made by this session: email.wait and email.delete only reach an inbox this session's email.new made, and one email.delete or the end of the session has removed is gone")
}

impl Inboxes {
    pub(crate) fn new(make: Box<Maker>, clock: Arc<dyn Clock>) -> Self {
        Self { held: Mutex::new(HashMap::new()), make, clock }
    }

    fn held(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, Arc<Held>>>, String> {
        self.held.lock().map_err(|_| "The email inboxes are unavailable".to_string())
    }

    /// Makes an inbox for `session` on the backend `via`.
    pub(crate) fn create(&self, session: &str, via: Via) -> Result<NewInbox, String> {
        if self.held()?.values().filter(|held| held.session == session).count() >= INBOXES_PER_SESSION_MAX {
            return Err(format!("This session already has {INBOXES_PER_SESSION_MAX} inboxes: email.delete one first"));
        }
        let mailbox = (self.make)(via)?;
        let address = mailbox.address().to_string();
        let smtp = mailbox.smtp_address().map(str::to_string);
        let id = format!("inbox-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        self.held()?.insert(id.clone(), Arc::new(Held { session: session.to_string(), mailbox: Mutex::new(mailbox) }));
        Ok(NewInbox { id, address, via, smtp })
    }

    /// The held inbox `id` of `session`; an unknown id and another session's are refused alike.
    fn own(&self, session: &str, id: &str) -> Result<Arc<Held>, String> {
        match self.held()?.get(id) {
            Some(held) if held.session == session => Ok(Arc::clone(held)),
            _ => Err(not_yours(id)),
        }
    }

    /// Waits for a message in `session`'s inbox `id`; `Ok(None)` when none came in `wait_secs`.
    pub(crate) fn wait(&self, session: &str, id: &str, filter: &Filter, wait_secs: u64) -> Result<Option<Received>, String> {
        let held = self.own(session, id)?;
        let mut mailbox = held.mailbox.lock().map_err(|_| "The inbox is unavailable".to_string())?;
        wait_for_message(&mut **mailbox, filter, wait_secs, self.clock.as_ref())
    }

    /// Removes `session`'s inbox `id`.
    pub(crate) fn delete(&self, session: &str, id: &str) -> Result<(), String> {
        let held = self.own(session, id)?;
        self.held()?.remove(id);
        let mut mailbox = held.mailbox.lock().map_err(|_| "The inbox is unavailable".to_string())?;
        mailbox.delete(self.clock.now_ms() + DELETE_BUDGET_MS)
    }

    /// Removes every inbox `session` made (its end); the number removed, and the ids a service would not remove.
    pub(crate) fn end_session(&self, session: &str) -> (usize, Vec<String>) {
        self.remove_where(|held| held.session == session, DELETE_BUDGET_MS)
    }

    /// Removes every inbox of every session (the app's exit), taking no more than [`EXIT_BUDGET_MS`] in all.
    pub(crate) fn end_all(&self) -> (usize, Vec<String>) {
        self.remove_where(|_| true, EXIT_BUDGET_MS)
    }

    fn remove_where(&self, wanted: impl Fn(&Held) -> bool, budget_ms: u64) -> (usize, Vec<String>) {
        let taken: Vec<(String, Arc<Held>)> = match self.held.lock() {
            Ok(mut held) => {
                let ids: Vec<String> = held.iter().filter(|(_, h)| wanted(h)).map(|(id, _)| id.clone()).collect();
                ids.into_iter().filter_map(|id| held.remove(&id).map(|h| (id, h))).collect()
            }
            Err(_) => return (0, Vec::new()),
        };
        let deadline = self.clock.now_ms() + budget_ms;
        let mut failed = Vec::new();
        for (id, held) in &taken {
            let deleted = held.mailbox.lock().map_err(|_| "unavailable".to_string()).and_then(|mut mailbox| mailbox.delete(deadline));
            if deleted.is_err() {
                failed.push(id.clone());
            }
        }
        (taken.len() - failed.len(), failed)
    }

    #[cfg(test)]
    pub(crate) fn ids_of(&self, session: &str) -> Vec<String> {
        let mut ids: Vec<String> = self.held.lock().unwrap().iter().filter(|(_, h)| h.session == session).map(|(id, _)| id.clone()).collect();
        ids.sort();
        ids
    }
}

/// The tool family's state in the app: the inboxes, made by the real backends.
pub struct AgentEmail {
    inboxes: Arc<Inboxes>,
    /// The mail server on this machine, if this app had to start it (`local_server.rs`).
    server: Arc<local_server::LocalServer>,
}

impl AgentEmail {
    pub fn new() -> Self {
        let clock: Arc<dyn Clock> = Arc::new(SystemClock);
        let internet_limit = Arc::new(Mutex::new(mailbox_rate_limit::MailboxRateLimit::default()));
        let made_with = Arc::clone(&clock);
        let server = Arc::new(local_server::LocalServer::default());
        let local_server = Arc::clone(&server);
        let make = move |via: Via| -> Result<Box<dyn Mailbox>, String> {
            let http: Arc<dyn http::Http> = Arc::new(http::UreqHttp);
            let clock = Arc::clone(&made_with);
            match via {
                Via::Internet => internet::Internet::open(http, clock, Arc::clone(&internet_limit)).map(|m| Box::new(m) as Box<dyn Mailbox>),
                Via::Local => local::Local::open(http, clock, &local_server).map(|m| Box::new(m) as Box<dyn Mailbox>),
            }
        };
        Self { inboxes: Arc::new(Inboxes::new(Box::new(make), clock)), server }
    }

    /// Removes every inbox: the app is exiting (`lib.rs`).
    pub fn end_all(&self) {
        let (_, failed) = self.inboxes.end_all();
        if !failed.is_empty() {
            crate::app_log::line("agent_email.exit_cleanup_failed", &format!("{} inbox(es) could not be removed at exit", failed.len()));
        }
        // The mail server this app started goes with it; one the owner already ran is left alone.
        self.server.stop();
    }

    /// Removes every inbox `session` made: its window closed (`control.rs` `window_closed`).
    pub fn end_session(&self, session: &str) {
        self.inboxes.end_session(session);
    }
}

impl Default for AgentEmail {
    fn default() -> Self {
        Self::new()
    }
}

/// `email.new`: makes an inbox for the session and returns its id and address, never a password or token.
#[tauri::command]
pub async fn agent_email_new(state: State<'_, AgentEmail>, session_id: String, via: String) -> Result<serde_json::Value, String> {
    let via = Via::parse(&via)?;
    let inboxes = Arc::clone(&state.inboxes);
    let made = tauri::async_runtime::spawn_blocking(move || inboxes.create(&session_id, via)).await.map_err(|e| e.to_string())??;
    serde_json::to_value(made).map_err(|e| e.to_string())
}

/// `email.wait`: waits for a message in the session's inbox and returns it read for the agent, or `{"found":false}`.
#[tauri::command]
pub async fn agent_email_wait(
    state: State<'_, AgentEmail>,
    session_id: String,
    id: String,
    from: Option<String>,
    subject: Option<String>,
    wait: u64,
) -> Result<serde_json::Value, String> {
    let inboxes = Arc::clone(&state.inboxes);
    let filter = Filter::new(from, subject);
    let received = tauri::async_runtime::spawn_blocking(move || inboxes.wait(&session_id, &id, &filter, wait))
        .await
        .map_err(|e| e.to_string())??;
    Ok(match received {
        Some(message) => serde_json::json!({ "found": true, "message": message }),
        None => serde_json::json!({ "found": false }),
    })
}

/// `email.delete`: removes the session's inbox.
#[tauri::command]
pub async fn agent_email_delete(state: State<'_, AgentEmail>, session_id: String, id: String) -> Result<(), String> {
    let inboxes = Arc::clone(&state.inboxes);
    tauri::async_runtime::spawn_blocking(move || inboxes.delete(&session_id, &id)).await.map_err(|e| e.to_string())?
}

/// The end of a session (removed or archived): removes every inbox it made. Returns how many were removed.
#[tauri::command]
pub async fn agent_email_end(state: State<'_, AgentEmail>, session_id: String) -> Result<usize, String> {
    let inboxes = Arc::clone(&state.inboxes);
    tauri::async_runtime::spawn_blocking(move || inboxes.end_session(&session_id).0).await.map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
