// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Sends the full session log (`session_events.rs`) to the memory engine, records what the
//! engine accepted, and deletes Watchman's own log rows once the engine holds them embedded.
//!
//! WHY (the owner, 2026-11-12): a chat reaches memory from what Watchman logged, never from an
//! agent's transcript file, and both copies go once captured. The log alone is not enough: it
//! has to reach the engine with no window open, survive an engine that is down, and be removed
//! only when the engine says it has stored and embedded it.
//!
//! WHERE IT RUNS: one thread (`session-capture`, started by `init` after `session_events::init`)
//! in the Rust app, not the window. It wakes on `nudge`, which the log's writer calls after it has
//! written events and when an agent's output ends (so a burst of lines is sent about
//! `DEBOUNCE` after the last one), and on a slow timer (`SLOW_TICK`) that covers a missed nudge,
//! an engine that was down, and the deletion pass.
//!
//! THE CONTRACT (engine `POST /v1/memory/capture/watchman`, `GET .../state`): events are sent
//! per provider session, in order, with `seq` continuing from the engine's `accepted_through_seq`.
//! A 409 says which seq it expects (also while another batch of the same session is being stored,
//! then the sender waits and asks again); a 413 means the batch was too large (halved here, and a
//! single event the engine still refuses is reported and left, never dropped); a batch is kept
//! under `MAX_BODY_BYTES` of JSON and `MAX_EVENTS` events because the engine's router refuses
//! a body over 4 MiB.
//!
//! SEQ CHOICE: the log numbers rows per Watchman session, across all of its provider sessions
//! (`append`), so a chat that was resumed or handed off has gaps inside one provider session's
//! rows. The engine wants each provider session contiguous from `accepted_through_seq + 1`, so
//! the sender sends a per-provider ordinal (1, 2, 3 ... in log order for that provider session)
//! and keeps the mapping in `session_event_sent` (`through_seq` is the log seq of the last row
//! the engine accepted, `through_ordinal` its ordinal). The mapping survives the deletion of the
//! rows: once they are deleted and the chat goes on, its next row is ordinal `through_ordinal + 1`
//! again, so the engine never sees a seq it already holds. A row whose provider session id is
//! empty (the agent had not named one yet) is sent with the provider session before it, or, when
//! none came before, the first one after it; with none at all it waits.
//!
//! `captured_seq` (`session_event_capture`, read by the window) moves only when the engine
//! answers 200, to the log seq of the last accepted row.
//!
//! DELETION (`delete_when_captured`): Watchman's log rows of a chat are removed only when every
//! row has been accepted, the engine's state says every provider session of the chat is embedded
//! and complete (so a `final` was sent), the agent is not running, and the chat has been idle for
//! the keep period. The owner closing a chat is the existing close flow: it removes the chat and
//! its log rows together (`session_store.rs` `delete_session`), after the engine's saved-state
//! says the chat is saved. Display blocks (`sessions.blocks_json`) are never touched here.
//!
//! SETTINGS: `session_event_settings`, read and written through the two commands below; sending
//! is on by default and the keep period is seven days, as the engine's.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager, State};

use crate::session_store::{now_millis, SessionStore};

/// Events in one request: the engine refuses more.
const MAX_EVENTS: usize = 500;

/// JSON bytes of one request. The engine's router refuses a body over 4 MiB, and the engine's own
/// limit is 8 MB of payload; this leaves room for the request's other fields.
const MAX_BODY_BYTES: usize = 3_000_000;

/// How long the sender waits after the last nudge before it sends, and the longest it waits
/// while nudges keep coming.
const DEBOUNCE: Duration = Duration::from_secs(2);
const MAX_DEBOUNCE: Duration = Duration::from_secs(10);

/// How often every session is looked at, whether or not it was nudged.
const SLOW_TICK: Duration = Duration::from_secs(60);

/// How long after the app starts the first look waits, so start-up is not slowed by it.
const STARTUP_DELAY: Duration = Duration::from_secs(15);

/// The engine not answering: wait this long, doubling up to the cap, before asking again.
const DOWN_FIRST_SECS: u64 = 2;
const DOWN_CAP_SECS: u64 = 120;

/// A chat the engine refused for a reason waiting will not mend (an event it will not take, a
/// refusal other than a full or absent engine) is left alone for this long.
const STUCK_WAIT: Duration = Duration::from_secs(30 * 60);

/// How often a chat that is waiting for the keep period is asked about at the engine.
const DELETE_CHECK_WAIT: Duration = Duration::from_secs(10 * 60);

/// 409 answers in a row before a chat is left for the next look.
const CONFLICT_ATTEMPTS: u32 = 6;

/// How long to wait before asking again after a 409 that names the seq just sent (the engine is
/// still storing another batch of the same session).
const CONFLICT_WAIT: Duration = Duration::from_secs(1);

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_ANSWER: u64 = 1024 * 1024;

const CAPTURE_PATH: &str = "/v1/memory/capture/watchman";
const STATE_PATH: &str = "/v1/memory/capture/watchman/state";

pub const DEFAULT_KEEP_DAYS: i64 = 7;
const MAX_KEEP_DAYS: i64 = 3650;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// Creates what the sender keeps beside the log. Called by `session_events.rs` `ensure_tables`.
pub(crate) fn ensure_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_event_sent (
           session_id TEXT NOT NULL,
           provider_session_id TEXT NOT NULL,
           through_seq INTEGER NOT NULL,
           through_ordinal INTEGER NOT NULL,
           updated_at INTEGER NOT NULL,
           PRIMARY KEY (session_id, provider_session_id)
         );
         CREATE TABLE IF NOT EXISTS session_event_settings (
           key TEXT PRIMARY KEY,
           value TEXT NOT NULL
         );",
    )
}

/// Removes what the sender kept for a chat that is deleted. Called by
/// `session_events.rs` `delete_for_session`.
pub(crate) fn forget_session(conn: &Connection, session_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM session_event_sent WHERE session_id = ?1",
        [session_id],
    )?;
    Ok(())
}

// ---------------------------------------------------------------- settings

/// What the owner sets: whether the log is sent at all, and how long a finished chat's log rows
/// stay in Watchman after the engine holds them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSettings {
    pub send: bool,
    pub keep_days: i64,
}

impl Default for CaptureSettings {
    fn default() -> Self {
        Self {
            send: true,
            keep_days: DEFAULT_KEEP_DAYS,
        }
    }
}

pub(crate) fn load_settings(conn: &Connection) -> CaptureSettings {
    let mut settings = CaptureSettings::default();
    let Ok(mut statement) = conn.prepare("SELECT key, value FROM session_event_settings") else {
        return settings;
    };
    let Ok(rows) = statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        return settings;
    };
    for (key, value) in rows.flatten() {
        match key.as_str() {
            "send" => settings.send = value != "0",
            "keep_days" => {
                if let Ok(days) = value.parse::<i64>() {
                    settings.keep_days = days.clamp(1, MAX_KEEP_DAYS);
                }
            }
            _ => {}
        }
    }
    settings
}

pub(crate) fn save_settings(conn: &Connection, settings: CaptureSettings) -> rusqlite::Result<()> {
    let keep = settings.keep_days.clamp(1, MAX_KEEP_DAYS);
    let upsert = "INSERT INTO session_event_settings (key, value) VALUES (?1, ?2)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value";
    conn.execute(
        upsert,
        params!["send", if settings.send { "1" } else { "0" }],
    )?;
    conn.execute(upsert, params!["keep_days", keep.to_string()])?;
    Ok(())
}

#[tauri::command(async)]
pub fn session_capture_settings_get(
    store: State<'_, SessionStore>,
) -> Result<CaptureSettings, String> {
    let conn = store.lock_conn()?;
    Ok(load_settings(&conn))
}

#[tauri::command(async)]
pub fn session_capture_settings_set(
    store: State<'_, SessionStore>,
    settings: CaptureSettings,
) -> Result<CaptureSettings, String> {
    let conn = store.lock_conn()?;
    save_settings(&conn, settings).map_err(|e| e.to_string())?;
    let saved = load_settings(&conn);
    drop(conn);
    if saved.send {
        nudge_all();
    }
    Ok(saved)
}

// ---------------------------------------------------------------- the engine

/// Where the engine is and the key it wants, when it wants one.
#[derive(Clone, Debug)]
pub(crate) struct Engine {
    pub origin: String,
    pub key: Option<String>,
}

impl Engine {
    /// The engine this computer runs, as the rest of the app reaches it
    /// (`runtime/engine.rs`).
    pub(crate) fn runtime() -> Self {
        Self {
            origin: crate::runtime::engine::default_origin(),
            key: crate::runtime::engine::engine_key().map(str::to_string),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Reply {
    Accepted {
        through: i64,
    },
    Conflict {
        expected: i64,
    },
    TooLarge,
    /// The engine did not answer, or is not able to now (not there, starting, failing).
    Down(String),
    /// The engine answered and will not take this as it is.
    Refused(String),
}

fn answer_error(answer: &Value) -> String {
    answer
        .get("error")
        .and_then(Value::as_str)
        .map(|text| text.chars().take(200).collect())
        .unwrap_or_default()
}

fn read_answer(response: ureq::Response) -> Value {
    let mut text = String::new();
    let _ = response
        .into_reader()
        .take(MAX_ANSWER)
        .read_to_string(&mut text);
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirects(0)
        .build()
}

fn post_capture(engine: &Engine, body: &Value) -> Reply {
    let request = agent()
        .post(&format!("{}{CAPTURE_PATH}", engine.origin))
        .set("Content-Type", "application/json");
    let request = crate::runtime::engine::with_key(request, engine.key.as_deref());
    let response = match request.send_string(&body.to_string()) {
        Ok(response) | Err(ureq::Error::Status(_, response)) => response,
        Err(error) => return Reply::Down(error.to_string()),
    };
    let status = response.status();
    let answer = read_answer(response);
    match status {
        200 => match answer.get("accepted_through_seq").and_then(Value::as_i64) {
            Some(through) => Reply::Accepted { through },
            None => Reply::Refused("the answer has no accepted_through_seq".into()),
        },
        409 => match answer.get("expected_seq").and_then(Value::as_i64) {
            Some(expected) => Reply::Conflict { expected },
            None => Reply::Refused("409 without expected_seq".into()),
        },
        413 => Reply::TooLarge,
        404 | 405 | 500..=599 => Reply::Down(format!("status {status} {}", answer_error(&answer))),
        other => Reply::Refused(format!("status {other} {}", answer_error(&answer))),
    }
}

/// What the engine says about one provider session of a chat.
#[derive(Debug, PartialEq, Eq)]
struct ProviderState {
    provider_session_id: String,
    accepted_through_seq: i64,
    embedded: bool,
    complete: bool,
}

fn get_state(engine: &Engine, session_id: &str) -> Result<Vec<ProviderState>, String> {
    let id: String = url::form_urlencoded::byte_serialize(session_id.as_bytes()).collect();
    let request = agent().get(&format!(
        "{}{STATE_PATH}?watchman_session_id={id}",
        engine.origin
    ));
    let request = crate::runtime::engine::with_key(request, engine.key.as_deref());
    let response = match request.call() {
        Ok(response) => response,
        Err(ureq::Error::Status(status, _)) => return Err(format!("status {status}")),
        Err(error) => return Err(error.to_string()),
    };
    let answer = read_answer(response);
    let sessions = answer
        .get("sessions")
        .and_then(Value::as_array)
        .ok_or("the answer has no sessions")?;
    Ok(sessions
        .iter()
        .filter_map(|entry| {
            Some(ProviderState {
                provider_session_id: entry.get("provider_session_id")?.as_str()?.to_string(),
                accepted_through_seq: entry.get("accepted_through_seq")?.as_i64()?,
                embedded: entry.get("embedded")?.as_bool()?,
                complete: entry.get("complete")?.as_bool()?,
            })
        })
        .collect())
}

// ---------------------------------------------------------------- the plan

/// One provider session's rows in the log, and how far the engine has them.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ProviderPlan {
    provider: String,
    agent: String,
    /// The log seq of every row of this provider session, in order.
    seqs: Vec<i64>,
    /// How many of those rows the engine has accepted.
    sent: usize,
    /// The ordinal of the last accepted row.
    through_ordinal: i64,
}

impl ProviderPlan {
    /// The ordinal of `seqs[0]`; row `i` is `first_ordinal() + i`.
    fn first_ordinal(&self) -> i64 {
        (self.through_ordinal - self.sent as i64 + 1).max(1)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SessionPlan {
    providers: Vec<ProviderPlan>,
    /// The provider session of the newest row: the one an agent that is running still writes.
    current: Option<String>,
    /// Rows no provider session can be named for yet.
    held: usize,
    max_seq: i64,
}

fn plan(conn: &Connection, session_id: &str) -> rusqlite::Result<SessionPlan> {
    let mut order: Vec<String> = Vec::new();
    let mut seqs: HashMap<String, Vec<i64>> = HashMap::new();
    let mut agents: HashMap<String, String> = HashMap::new();
    let mut leading: Vec<(i64, String)> = Vec::new();
    let mut current: Option<String> = None;
    let mut max_seq = 0;
    {
        let mut statement = conn.prepare(
            "SELECT seq, provider_session_id, agent FROM session_events
             WHERE session_id = ?1 ORDER BY seq",
        )?;
        let mut rows = statement.query([session_id])?;
        while let Some(row) = rows.next()? {
            let seq: i64 = row.get(0)?;
            let id: String = row.get(1)?;
            let agent: String = row.get(2)?;
            max_seq = seq;
            if id.is_empty() {
                match &current {
                    Some(provider) => seqs.entry(provider.clone()).or_default().push(seq),
                    None => leading.push((seq, agent)),
                }
                continue;
            }
            if !seqs.contains_key(&id) {
                order.push(id.clone());
                agents.insert(id.clone(), agent.clone());
            }
            let list = seqs.entry(id.clone()).or_default();
            // Rows from before the first provider session id belong to it.
            for (early, early_agent) in leading.drain(..) {
                list.push(early);
                agents.insert(id.clone(), early_agent);
            }
            list.push(seq);
            current = Some(id);
        }
    }
    let held = leading.len();
    let sent: HashMap<String, (i64, i64)> = {
        let mut statement = conn.prepare(
            "SELECT provider_session_id, through_seq, through_ordinal
             FROM session_event_sent WHERE session_id = ?1",
        )?;
        let rows = statement.query_map([session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?),
            ))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let providers = order
        .into_iter()
        .map(|provider| {
            let list = seqs.remove(&provider).unwrap_or_default();
            let (through_seq, through_ordinal) = sent.get(&provider).copied().unwrap_or((0, 0));
            ProviderPlan {
                agent: agents.remove(&provider).unwrap_or_default(),
                sent: list.partition_point(|seq| *seq <= through_seq),
                through_ordinal,
                seqs: list,
                provider,
            }
        })
        .collect();
    Ok(SessionPlan {
        providers,
        current,
        held,
        max_seq,
    })
}

fn max_seq(conn: &Connection, session_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) FROM session_events WHERE session_id = ?1",
        [session_id],
        |row| row.get(0),
    )
}

fn cwd_of(conn: &Connection, session_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT cwd FROM sessions WHERE id = ?1",
        [session_id],
        |row| row.get(0),
    )
    .optional()
}

/// Chats that have any log rows. Seeks per chat rather than scanning the log.
fn sessions_with_events(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT id FROM sessions s
         WHERE EXISTS (SELECT 1 FROM session_events e WHERE e.session_id = s.id)",
    )?;
    let ids = statement.query_map([], |row| row.get(0))?;
    ids.collect()
}

struct Batch {
    events: Vec<Value>,
    count: usize,
    bytes: usize,
}

/// Up to `max_events` rows of a provider session from index `start`, as the engine takes them,
/// stopping before the request would pass `MAX_BODY_BYTES` (a first row is always taken, however
/// large). None when the first row is gone (the chat was deleted meanwhile).
fn read_batch(
    conn: &Connection,
    session_id: &str,
    seqs: &[i64],
    first_ordinal: i64,
    start: usize,
    max_events: usize,
) -> rusqlite::Result<Option<Batch>> {
    let mut statement = conn.prepare(
        "SELECT at_ms, kind, origin, direction, event_uid, message_id, tool_use_id,
                parent_tool_use_id, model, payload, text
         FROM session_events WHERE session_id = ?1 AND seq = ?2",
    )?;
    let mut batch = Batch {
        events: Vec::new(),
        count: 0,
        bytes: 0,
    };
    for (offset, seq) in seqs[start..seqs.len().min(start + max_events)]
        .iter()
        .enumerate()
    {
        let index = start + offset;
        let row = statement
            .query_row(params![session_id, seq], |row| {
                let at_ms: i64 = row.get(0)?;
                let kind: String = row.get(1)?;
                let origin: Option<String> = row.get(2)?;
                let direction: String = row.get(3)?;
                let event_uid: Option<String> = row.get(4)?;
                let message_id: Option<String> = row.get(5)?;
                let tool_use_id: Option<String> = row.get(6)?;
                let parent_tool_use_id: Option<String> = row.get(7)?;
                let model: Option<String> = row.get(8)?;
                let payload: String = row.get(9)?;
                // The plain text of the event for an engine that does not read the agent's
                // protocol; null where the row has none. `payload` stays the record.
                let text: Option<String> = row.get(10)?;
                // The contract's payload is a string: the line exactly as received or sent,
                // never parsed and written out again.
                Ok(json!({
                    "seq": first_ordinal + index as i64,
                    "at_ms": at_ms,
                    "kind": kind,
                    "origin": origin,
                    "direction": direction,
                    "event_uid": event_uid,
                    "message_id": message_id,
                    "tool_use_id": tool_use_id,
                    "parent_tool_use_id": parent_tool_use_id,
                    "model": model,
                    "text": text,
                    "payload": payload,
                }))
            })
            .optional()?;
        let Some(event) = row else {
            break;
        };
        let size = event.to_string().len() + 1;
        if !batch.events.is_empty() && batch.bytes + size > MAX_BODY_BYTES {
            break;
        }
        batch.bytes += size;
        batch.count += 1;
        batch.events.push(event);
    }
    Ok(if batch.count == 0 && start < seqs.len() {
        None
    } else {
        Some(batch)
    })
}

fn request_body(
    session_id: &str,
    cwd: &str,
    provider: &ProviderPlan,
    events: Vec<Value>,
    last: bool,
) -> Value {
    let mut body = Map::new();
    body.insert("watchman_session_id".into(), json!(session_id));
    body.insert("agent".into(), json!(provider.agent));
    body.insert("provider_session_id".into(), json!(provider.provider));
    body.insert("cwd".into(), json!(cwd));
    body.insert("project".into(), Value::Null);
    body.insert("events".into(), Value::Array(events));
    body.insert("final".into(), json!(last));
    Value::Object(body)
}

/// Writes what the engine accepted: the mapping the sender resumes from and the `captured_seq`
/// the window reads, together. A chat deleted meanwhile (its row at `through_seq` gone) is not
/// written, so a deleted chat leaves no marks behind.
fn record_accepted(
    conn: &Connection,
    session_id: &str,
    provider: &str,
    through_seq: i64,
    through_ordinal: i64,
) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM session_events WHERE session_id = ?1 AND seq = ?2)",
        params![session_id, through_seq],
        |row| row.get(0),
    )?;
    if exists {
        tx.execute(
            "INSERT INTO session_event_sent
               (session_id, provider_session_id, through_seq, through_ordinal, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(session_id, provider_session_id) DO UPDATE SET
               through_seq = excluded.through_seq,
               through_ordinal = excluded.through_ordinal,
               updated_at = excluded.updated_at",
            params![
                session_id,
                provider,
                through_seq,
                through_ordinal,
                now_millis()
            ],
        )?;
        crate::session_events::set_captured_seq(&tx, session_id, provider, through_seq)?;
    }
    tx.commit()
}

// ---------------------------------------------------------------- the push

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// Everything there is was sent (or the chat is gone).
    Done,
    /// The engine is not answering: try again later, everywhere.
    EngineDown(String),
    /// This chat cannot go on now for a reason waiting will not mend; the reason is for the log.
    Stuck(String),
}

pub(crate) struct Pusher {
    /// Provider sessions the engine was last sent an end for.
    finals: HashSet<(String, String)>,
    conflict_wait: Duration,
    /// Which agents' provider sessions are sent at all (`session_events::sent_to_memory`). The
    /// others stay in the log, untouched, until they are added to that set.
    ready: fn(&str) -> bool,
}

impl Pusher {
    pub(crate) fn new() -> Self {
        Self::with_conflict_wait(CONFLICT_WAIT)
    }

    pub(crate) fn with_conflict_wait(conflict_wait: Duration) -> Self {
        Self {
            finals: HashSet::new(),
            conflict_wait,
            ready: crate::session_events::sent_to_memory,
        }
    }

    /// A sender with its own set of agents that are sent, for a test.
    #[cfg(test)]
    pub(crate) fn with_ready(mut self, ready: fn(&str) -> bool) -> Self {
        self.ready = ready;
        self
    }

    /// Sends what the engine has not accepted of a chat's log, one provider session after the
    /// other in the order they began. `live` is whether the chat's agent is running: a provider
    /// session is ended, and its last request says so, when the agent is not running, or the chat
    /// has gone on under a newer provider session.
    pub(crate) fn push_session(
        &mut self,
        store: &SessionStore,
        engine: &Engine,
        session_id: &str,
        live: bool,
    ) -> Outcome {
        let (cwd, plan) = {
            let conn = match store.lock_conn() {
                Ok(conn) => conn,
                Err(error) => return Outcome::Stuck(error),
            };
            match (cwd_of(&conn, session_id), plan(&conn, session_id)) {
                (Ok(Some(cwd)), Ok(plan)) => (cwd, plan),
                // The chat is gone.
                (Ok(None), _) => return Outcome::Done,
                (Err(error), _) | (_, Err(error)) => return Outcome::Stuck(error.to_string()),
            }
        };
        for provider in &plan.providers {
            // The engine reads only some agents' lines so far; sending another's would make it
            // claim the provider session and extract nothing. Its rows wait in the log.
            if !(self.ready)(&provider.agent) {
                continue;
            }
            let ended = !live || plan.current.as_deref() != Some(provider.provider.as_str());
            match self.push_provider(store, engine, session_id, &cwd, provider, ended) {
                Outcome::Done => {}
                other => return other,
            }
        }
        Outcome::Done
    }

    fn push_provider(
        &mut self,
        store: &SessionStore,
        engine: &Engine,
        session_id: &str,
        cwd: &str,
        provider: &ProviderPlan,
        ended: bool,
    ) -> Outcome {
        let key = (session_id.to_string(), provider.provider.clone());
        let first = provider.first_ordinal();
        let len = provider.seqs.len();
        // The index of the first row the engine has not accepted.
        let mut next = provider.sent;
        let mut limit = MAX_EVENTS;
        let mut conflicts = 0u32;
        loop {
            if next >= len && (!ended || self.finals.contains(&key)) {
                return Outcome::Done;
            }
            let batch = if next >= len {
                Batch {
                    events: Vec::new(),
                    count: 0,
                    bytes: 0,
                }
            } else {
                let conn = match store.lock_conn() {
                    Ok(conn) => conn,
                    Err(error) => return Outcome::Stuck(error),
                };
                match read_batch(&conn, session_id, &provider.seqs, first, next, limit) {
                    Ok(Some(batch)) => batch,
                    Ok(None) => return Outcome::Done,
                    Err(error) => return Outcome::Stuck(error.to_string()),
                }
            };
            let count = batch.count;
            let bytes = batch.bytes;
            let last = ended && next + count >= len;
            let body = request_body(session_id, cwd, provider, batch.events, last);
            match post_capture(engine, &body) {
                Reply::Accepted { through } => {
                    conflicts = 0;
                    let accepted = (through - first + 1).clamp(0, len as i64) as usize;
                    let reached = accepted.max(next);
                    if count > 0 && reached == next {
                        return Outcome::Stuck(format!(
                            "the engine took none of the events it was sent (accepted through {through})"
                        ));
                    }
                    if reached > next {
                        let recorded = match store.lock_conn() {
                            Ok(conn) => record_accepted(
                                &conn,
                                session_id,
                                &provider.provider,
                                provider.seqs[reached - 1],
                                first + reached as i64 - 1,
                            )
                            .map_err(|error| error.to_string()),
                            Err(error) => Err(error),
                        };
                        if let Err(error) = recorded {
                            return Outcome::Stuck(error);
                        }
                    }
                    next = reached;
                    if last && next >= len {
                        self.finals.insert(key.clone());
                    } else {
                        self.finals.remove(&key);
                    }
                }
                Reply::Conflict { expected } => {
                    conflicts += 1;
                    if conflicts > CONFLICT_ATTEMPTS {
                        return Outcome::Stuck(format!(
                            "the engine keeps answering 409 (expects seq {expected})"
                        ));
                    }
                    let at = expected - first;
                    if at < 0 {
                        return Outcome::Stuck(format!(
                            "the engine expects seq {expected} of a provider session whose rows before seq {first} are no longer in Watchman"
                        ));
                    }
                    let at = (at as usize).min(len);
                    // Asking for what was just sent means another batch of this chat is being
                    // stored: let it finish.
                    if at == next {
                        thread::sleep(self.conflict_wait);
                    }
                    next = at;
                }
                Reply::TooLarge => {
                    if count > 1 {
                        limit = (count / 2).max(1);
                    } else {
                        return Outcome::Stuck(format!(
                            "the engine refused event {} of a provider session with 413 ({bytes} bytes); it stays in the log and is not sent",
                            first + next as i64
                        ));
                    }
                }
                Reply::Down(why) => return Outcome::EngineDown(why),
                Reply::Refused(why) => return Outcome::Stuck(why),
            }
        }
    }
}

// ---------------------------------------------------------------- deletion

/// Deletes a chat's log rows when every one has been accepted, the engine says each provider
/// session is embedded and complete, the agent is not running and the chat has been idle for the
/// keep period. Returns the rows deleted, or None when something said not yet. Never touches
/// `sessions.blocks_json`. One log line per deletion.
pub(crate) fn delete_when_captured(
    store: &SessionStore,
    engine: &Engine,
    session_id: &str,
    live: bool,
    keep_ms: i64,
    now: i64,
) -> Result<Option<usize>, String> {
    if live {
        return Ok(None);
    }
    let plan = {
        let conn = store.lock_conn()?;
        let idle_since: Option<i64> = conn
            .query_row(
                "SELECT updated_at FROM sessions WHERE id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(updated) = idle_since else {
            return Ok(None);
        };
        let last_event: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(at_ms), 0) FROM session_events WHERE session_id = ?1",
                [session_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if now - updated.max(last_event) < keep_ms {
            return Ok(None);
        }
        plan(&conn, session_id).map_err(|e| e.to_string())?
    };
    let everything_sent = !plan.providers.is_empty()
        && plan.held == 0
        // A provider session that is not sent (its agent is not in `sent_to_memory`) is not
        // captured, so the rows of the chat are not deleted while it has one.
        && plan.providers.iter().all(|provider| {
            crate::session_events::sent_to_memory(&provider.agent) && provider.sent == provider.seqs.len()
        });
    if !everything_sent {
        return Ok(None);
    }
    let states = get_state(engine, session_id)?;
    let engine_has_all = plan.providers.iter().all(|provider| {
        states.iter().any(|state| {
            state.provider_session_id == provider.provider
                && state.embedded
                && state.complete
                && state.accepted_through_seq >= provider.through_ordinal
        })
    });
    if !engine_has_all {
        return Ok(None);
    }
    let conn = store.lock_conn()?;
    let deleted = delete_captured(&conn, session_id, plan.max_seq).map_err(|e| e.to_string())?;
    if deleted > 0 {
        eprintln!(
            "Session capture: deleted {deleted} log rows of session {session_id}; the memory engine holds them embedded and complete"
        );
        return Ok(Some(deleted));
    }
    Ok(None)
}

/// Removes the log rows of a chat up to `through_seq` and their capture marks, only while that is
/// still the chat's newest row (a row that arrived since is not covered by what was checked, and
/// nothing is deleted). The mapping in `session_event_sent` stays, with its row seq cleared, so
/// the chat's next events continue the engine's numbering. Display blocks are not touched.
pub(crate) fn delete_captured(
    conn: &Connection,
    session_id: &str,
    through_seq: i64,
) -> rusqlite::Result<usize> {
    let tx = conn.unchecked_transaction()?;
    if max_seq(&tx, session_id)? != through_seq {
        return Ok(0);
    }
    tx.execute(
        "DELETE FROM session_event_capture WHERE session_id = ?1",
        [session_id],
    )?;
    tx.execute(
        "UPDATE session_event_sent SET through_seq = 0 WHERE session_id = ?1",
        [session_id],
    )?;
    let deleted = tx.execute(
        "DELETE FROM session_events WHERE session_id = ?1 AND seq <= ?2",
        params![session_id, through_seq],
    )?;
    tx.commit()?;
    Ok(deleted)
}

// ---------------------------------------------------------------- the passes

struct PassState {
    pusher: Pusher,
    down_until: Option<Instant>,
    down_secs: u64,
    /// Chats left alone until this time.
    wait: HashMap<String, Instant>,
    /// The newest seq of a chat that was last sent completely (and its agent not running).
    clean: HashMap<String, i64>,
    /// When a chat waiting for the keep period is next asked about at the engine.
    delete_check: HashMap<String, Instant>,
}

impl PassState {
    fn new() -> Self {
        Self {
            pusher: Pusher::new(),
            down_until: None,
            down_secs: 0,
            wait: HashMap::new(),
            clean: HashMap::new(),
            delete_check: HashMap::new(),
        }
    }
}

/// One look. `only` names the chats that were nudged; None looks at every chat with log rows
/// (the slow timer), which also runs the deletion step.
fn run_pass(
    store: &SessionStore,
    engine: &Engine,
    state: &mut PassState,
    only: Option<Vec<String>>,
    live: &dyn Fn(&str) -> bool,
) {
    let slow = only.is_none();
    let (settings, ids) = {
        let conn = match store.lock_conn() {
            Ok(conn) => conn,
            Err(error) => {
                eprintln!("Session capture could not read the store: {error}");
                return;
            }
        };
        let settings = load_settings(&conn);
        let ids = match only {
            Some(ids) => ids,
            None => sessions_with_events(&conn).unwrap_or_default(),
        };
        (settings, ids)
    };
    // With sending off the log stays where it is, and nothing is deleted.
    if !settings.send {
        return;
    }
    let now = Instant::now();
    if state.down_until.is_some_and(|until| until > now) {
        return;
    }
    for id in &ids {
        if state.wait.get(id).is_some_and(|until| *until > now) {
            continue;
        }
        let running = live(id);
        let newest = store
            .lock_conn()
            .ok()
            .and_then(|conn| max_seq(&conn, id).ok())
            .unwrap_or(0);
        if !(slow && !running && state.clean.get(id) == Some(&newest)) {
            match state.pusher.push_session(store, engine, id, running) {
                Outcome::Done => {
                    state.down_until = None;
                    state.down_secs = 0;
                    state.clean.insert(id.clone(), newest);
                }
                Outcome::EngineDown(why) => {
                    state.down_secs = (state.down_secs * 2).clamp(DOWN_FIRST_SECS, DOWN_CAP_SECS);
                    state.down_until = Some(Instant::now() + Duration::from_secs(state.down_secs));
                    eprintln!(
                        "Session capture: the memory engine is not answering ({why}); trying again in {} s",
                        state.down_secs
                    );
                    return;
                }
                Outcome::Stuck(why) => {
                    eprintln!("Session capture: session {id} was not sent: {why}");
                    state.wait.insert(id.clone(), now + STUCK_WAIT);
                    state.clean.remove(id);
                    continue;
                }
            }
        }
        if slow && !running && state.delete_check.get(id).is_none_or(|until| *until <= now) {
            match delete_when_captured(
                store,
                engine,
                id,
                running,
                settings.keep_days * DAY_MS,
                now_millis(),
            ) {
                Ok(Some(_)) => {
                    state.clean.remove(id);
                }
                Ok(None) => {
                    state
                        .delete_check
                        .insert(id.clone(), now + DELETE_CHECK_WAIT);
                }
                Err(why) => {
                    eprintln!("Session capture: could not check session {id} for deletion: {why}");
                    state
                        .delete_check
                        .insert(id.clone(), now + DELETE_CHECK_WAIT);
                }
            }
        }
    }
}

// ---------------------------------------------------------------- the thread

enum Wake {
    Session(String),
    All,
}

static WAKE: OnceLock<Mutex<mpsc::Sender<Wake>>> = OnceLock::new();

fn wake(message: Wake) {
    if let Some(tx) = WAKE.get() {
        if let Ok(tx) = tx.lock() {
            let _ = tx.send(message);
        }
    }
}

/// Something was written to a chat's log, or its agent ended. Returns at once; the sender looks
/// at the chat after `DEBOUNCE`.
pub(crate) fn nudge(session_id: &str) {
    wake(Wake::Session(session_id.to_string()));
}

pub(crate) fn nudge_all() {
    wake(Wake::All);
}

/// Starts the sender thread. Called by `lib.rs` setup after `session_events::init`.
pub fn init(app: &AppHandle) {
    let (tx, rx) = mpsc::channel::<Wake>();
    let app = app.clone();
    let started = thread::Builder::new()
        .name("session-capture".into())
        .spawn(move || run(rx, app));
    match started {
        Ok(_) => {
            let _ = WAKE.set(Mutex::new(tx));
        }
        Err(error) => eprintln!("The session capture sender could not start: {error}"),
    }
}

fn run(rx: mpsc::Receiver<Wake>, app: AppHandle) {
    let mut state = PassState::new();
    let mut wait = STARTUP_DELAY;
    loop {
        let mut dirty: HashSet<String> = HashSet::new();
        let mut everything = false;
        match rx.recv_timeout(wait) {
            Ok(first) => {
                collect(first, &mut dirty, &mut everything);
                let started = Instant::now();
                loop {
                    match rx.recv_timeout(DEBOUNCE) {
                        Ok(more) => {
                            collect(more, &mut dirty, &mut everything);
                            if started.elapsed() >= MAX_DEBOUNCE {
                                break;
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => everything = true,
            Err(RecvTimeoutError::Disconnected) => return,
        }
        if let Some(store) = app.try_state::<SessionStore>() {
            let only = if everything {
                None
            } else {
                Some(dirty.into_iter().collect())
            };
            run_pass(&store, &Engine::runtime(), &mut state, only, &|id| {
                crate::session_events::is_logging(id)
            });
        }
        // After the engine was not answering, the next look is when the wait ends.
        wait = match state.down_until {
            Some(until) => until
                .saturating_duration_since(Instant::now())
                .max(Duration::from_secs(1)),
            None => SLOW_TICK,
        };
    }
}

fn collect(message: Wake, dirty: &mut HashSet<String>, everything: &mut bool) {
    match message {
        Wake::Session(id) => {
            dirty.insert(id);
        }
        Wake::All => *everything = true,
    }
}

#[cfg(test)]
#[path = "session_capture_tests.rs"]
mod tests;
