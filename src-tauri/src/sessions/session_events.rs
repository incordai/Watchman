// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The full, append-only log of what an agent run in a Watchman chat says and is told.
//!
//! WHY (the owner, 2026-11-12): a chat's record reaches memory from Watchman's own saved data
//! only, never from the agent's transcript file, and both copies are deleted once captured.
//! The display blocks in `sessions.blocks_json` cannot serve that: they are trimmed for the
//! window (tool results to 8,000 characters, edits to a six-line excerpt, sub-agent steps to
//! 300 of 2,000 characters), carry no per-call usage and no time but the user's, and they were
//! seen to miss calls. This table keeps what arrived, whole.
//!
//! THE SHAPE: one row per line as the agent wrote it. The raw line is stored as received
//! (`payload`), so nothing can be cut or lost to a parser that skips a field, and the columns
//! beside it are only what a reader needs to find rows without parsing every payload: the kind,
//! the agent's own ids, the time, the model and the tokens. A reader that wants more reads the
//! payload. Splitting a line into one row per content block was rejected: it would store the
//! line again for each block (a 177,000-character result twice) and the unique event id would
//! no longer name a row. A line that carries several blocks has the one `kind` that matters
//! most to a reader (a tool call before text before reasoning) and the rest is in the payload.
//!
//! WHERE IT IS WRITTEN: `harness.rs` reads every line of an agent's stdout on its own thread,
//! before the window sees it, so the log does not depend on the window being open, visible or
//! keeping up. That thread hands each raw line to `EventLog`, whose writer thread classifies
//! it (`session_events_claude.rs` for Claude) and writes what has gathered in one transaction
//! every `BATCH_WINDOW`, at once when a batch is full, and when the agent's output ends. A
//! crash loses at most the last window. What Watchman sends the agent (the owner's prompt, a
//! permission answer, an interrupt) is logged by `harness_write` the same way, since the agent
//! does not echo it.
//!
//! DELIBERATELY NOT STORED: Claude's `stream_event` partial-message lines (every token delta
//! and every fragment of a tool's input, several times the size of the rest together) and its
//! `keep_alive` lines. The complete `assistant` message that follows carries all of that text
//! and the whole tool input, and the agent's own transcript does not keep them either.
//!
//! EVERY OTHER AGENT (the owner, 2026-11-12: every harness Watchman runs in a chat) is logged the
//! same way, each by its own classifier, and each file says exactly what it stores of the
//! agent's streamed text: Codex `session_events_codex.rs`; the ACP agents (Cursor, Grok, Hermes,
//! Incode, Fx, Antigravity's server) `session_events_acp.rs`; Antigravity's CLI
//! `session_events_agy.rs`; OpenCode `session_events_opencode.rs`; Pi and Omp
//! `session_events_pi.rs`; the helpers they share `session_events_common.rs`. An agent with none
//! is kept line by line as `other`. Where an agent streams text in pieces and no finished
//! message exists, or one that can be cut off, the pieces are rows of the `*_delta` kinds with
//! the same `message_id` as the finished row when there is one: a reader takes the finished
//! row, or else the deltas of that id in `seq` order.
//!
//! Not every agent's output passes through `harness.rs`'s stdout thread: OpenCode's arrives as
//! a server-sent event stream and its requests go over HTTP, and `harness.rs` logs both where
//! it reads and sends them (`harness_sse_open`, `harness_http`), in Rust.
//!
//! `captured_seq` (per Watchman session and agent session) is the engine's acknowledgement of
//! how far it has taken the log, written by the sender (`session_capture.rs`), which also
//! deletes a chat's rows once the engine holds them embedded.

use std::collections::{HashMap, HashSet};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use crate::session_events_common::LineState;
use crate::session_store::{now_millis, validate_id, SessionStore};

/// How long lines gather before they are written together. The log is written as the lines
/// arrive, not at the end of a turn; this bounds the cost of a transaction per line.
const BATCH_WINDOW: Duration = Duration::from_millis(250);

/// A batch this large is written without waiting out the window.
const MAX_BATCH: usize = 500;

/// Lines kept for another attempt while the database cannot be written. Past this the oldest
/// go, so a stuck database cannot grow Watchman's memory without bound.
const MAX_PENDING: usize = 20_000;

/// How long the end of an agent's output waits for its lines to reach the database.
const FLUSH_WAIT: Duration = Duration::from_secs(3);

/// Events in one page of `read_after`, and the payload bytes one page may carry (a page always
/// holds at least one event, however large).
const PAGE_MAX_EVENTS: i64 = 500;
const PAGE_MAX_BYTES: usize = 8 * 1024 * 1024;

/// A note's payload is Watchman's own short record (a hand-off), never an agent's output.
const NOTE_MAX_BYTES: usize = 256 * 1024;

pub(crate) mod kind {
    /// What the owner wrote, and only that. Never anything Watchman added.
    pub const USER_PROMPT: &str = "user_prompt";
    /// A prompt Watchman wrote to the agent itself (a compaction, a hand-off request or note,
    /// the memory packet, a continue, an orchestration's prompt, or a write that did not say who
    /// wrote it); its `origin` says which. Memory takes the owner's words by kind and origin,
    /// never by wording.
    pub const AUTOMATED_PROMPT: &str = "automated_prompt";
    /// The summary Claude writes into the conversation when it compacts, which comes back on its
    /// output as a user-role line.
    pub const COMPACTION_SUMMARY: &str = "compaction_summary";
    /// A line the agent sends again when a session is resumed, which it had already sent.
    pub const REPLAY: &str = "replay";
    pub const ASSISTANT_TEXT: &str = "assistant_text";
    pub const REASONING: &str = "reasoning";
    pub const TOOL_CALL: &str = "tool_call";
    pub const TOOL_RESULT: &str = "tool_result";
    /// A piece of an agent's reply, as it streamed. The finished reply, when the agent sends
    /// one, is an `assistant_text` row with the same `message_id`; a reader takes that and
    /// leaves the pieces, or, with no finished row, joins the pieces in `seq` order.
    pub const ASSISTANT_DELTA: &str = "assistant_text_delta";
    /// A piece of an agent's reasoning, as it streamed; read as `ASSISTANT_DELTA` is.
    pub const REASONING_DELTA: &str = "reasoning_delta";
    /// A piece of a tool's output, as it streamed; the finished result, when sent, is a
    /// `tool_result` row with the same `tool_use_id`.
    pub const TOOL_RESULT_DELTA: &str = "tool_result_delta";
    pub const USAGE: &str = "usage";
    pub const SUBAGENT: &str = "subagent";
    pub const COMPACTION: &str = "compaction";
    pub const ERROR: &str = "error";
    pub const INTERRUPT: &str = "interrupt";
    pub const HANDOFF: &str = "handoff";
    pub const SYSTEM: &str = "system";
    pub const OTHER: &str = "other";
}

/// Which way a line went. `app` is Watchman's own note (a hand-off), not a line of the stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Direction {
    In,
    Out,
    App,
}

impl Direction {
    fn as_str(self) -> &'static str {
        match self {
            Direction::In => "in",
            Direction::Out => "out",
            Direction::App => "app",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Usage {
    pub input: Option<i64>,
    pub output: Option<i64>,
    pub cache_read: Option<i64>,
    pub cache_creation: Option<i64>,
}

/// One line of a stream, classified and ready to store. Built by an agent's classifier; the
/// writer adds the Watchman session, the agent and, when the line names none, the agent's
/// session id.
#[derive(Clone, Debug)]
pub(crate) struct EventDraft {
    pub kind: &'static str,
    pub direction: Direction,
    /// The agent's own id for the event (Claude's `uuid`): what makes an insert idempotent.
    pub event_uid: Option<String>,
    /// The agent's id for the API call the event belongs to, so usage repeated on every line of
    /// one call can be counted once.
    pub message_id: Option<String>,
    pub provider_session_id: Option<String>,
    /// The event's own time when the stream carries one, else when Watchman received it.
    pub at_ms: i64,
    pub at_source: &'static str,
    pub parent_tool_use_id: Option<String>,
    pub tool_use_id: Option<String>,
    pub model: Option<String>,
    pub usage: Usage,
    /// Who wrote a prompt Watchman sent: `owner`, or `automated:<reason>`. None on a line that is
    /// not a prompt.
    pub origin: Option<String>,
    /// The plain text of the event where it has one, for a reader that does not know the agent's
    /// protocol: a prompt's text, a reply's or a delta's text, a tool call as its name and an
    /// input summary, a tool result's text. Set by the agent's classifier (`event_text` in each
    /// of them); None for a row with no text of its own. `payload` is unchanged and is the
    /// record; this is only the reading of it.
    pub text: Option<String>,
    pub payload: String,
}

impl EventDraft {
    pub(crate) fn new(
        kind: &'static str,
        direction: Direction,
        received_ms: i64,
        payload: &str,
    ) -> Self {
        Self {
            kind,
            direction,
            event_uid: None,
            message_id: None,
            provider_session_id: None,
            at_ms: received_ms,
            at_source: "received",
            parent_tool_use_id: None,
            tool_use_id: None,
            model: None,
            usage: Usage::default(),
            origin: None,
            text: None,
            payload: payload.to_string(),
        }
    }
}

/// The reason given when a write does not say who wrote it. Unknown is never the owner.
pub(crate) const UNMARKED: &str = "automated:unmarked";

/// One stretch of the text of a prompt Watchman sent, and who wrote it (`child.ts`
/// `PromptPart`). A prompt is often several: the owner's words with a memory packet before them
/// and instructions after. `text` is needed only when there is more than one part.
#[derive(Clone, Debug, Deserialize)]
pub struct PromptPart {
    pub origin: String,
    #[serde(default)]
    pub text: Option<String>,
}

/// `owner` or `automated:<reason>` with a plain reason; anything else is an unmarked write.
pub(crate) fn clean_origin(origin: &str) -> String {
    let reason = origin.strip_prefix("automated:");
    let plain = |text: &str| {
        !text.is_empty()
            && text.len() <= 40
            && text
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    };
    match reason {
        // The proxy represents the owner, so memory counts its words with the owner's, under
        // its own mark.
        _ if origin == "owner" || origin == "proxy" => origin.to_string(),
        Some(reason) if plain(reason) => origin.to_string(),
        _ => UNMARKED.to_string(),
    }
}

/// The kind a prompt's origin gives it.
pub(crate) fn prompt_kind(origin: &str) -> &'static str {
    if origin == "owner" || origin == "proxy" {
        kind::USER_PROMPT
    } else {
        kind::AUTOMATED_PROMPT
    }
}

/// A draft with the session and agent it belongs to.
#[derive(Clone, Debug)]
pub(crate) struct NewEvent {
    pub session_id: String,
    pub agent: String,
    pub draft: EventDraft,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredEvent {
    pub seq: i64,
    pub agent: String,
    pub provider_session_id: String,
    pub event_uid: Option<String>,
    pub message_id: Option<String>,
    pub kind: String,
    pub direction: String,
    pub at_ms: i64,
    pub at_source: String,
    pub parent_tool_use_id: Option<String>,
    pub tool_use_id: Option<String>,
    pub model: Option<String>,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub cache_read_tokens: Option<i64>,
    pub cache_creation_tokens: Option<i64>,
    /// Who wrote a prompt Watchman sent: `owner`, or `automated:<reason>`.
    pub origin: Option<String>,
    /// The plain text of the event, where it has one (`EventDraft::text`).
    pub text: Option<String>,
    /// The line as the agent wrote it.
    pub payload: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EventPage {
    pub events: Vec<StoredEvent>,
    /// Ask for the next page after this seq (the last event's, or the one asked after when the
    /// page is empty).
    pub next_after_seq: i64,
    pub has_more: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CaptureMark {
    pub provider_session_id: String,
    pub captured_seq: i64,
    pub updated_at: i64,
}

/// Creates the log's tables and indexes when absent. Called by `session_store.rs` `migrate`,
/// both for the version that introduced them and at the end for a database whose version row
/// outlived the schema.
pub(crate) fn ensure_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_events (
           session_id TEXT NOT NULL,
           seq INTEGER NOT NULL,
           agent TEXT NOT NULL,
           provider_session_id TEXT NOT NULL DEFAULT '',
           event_uid TEXT,
           message_id TEXT,
           kind TEXT NOT NULL,
           direction TEXT NOT NULL,
           at_ms INTEGER NOT NULL,
           at_source TEXT NOT NULL,
           parent_tool_use_id TEXT,
           tool_use_id TEXT,
           model TEXT,
           input_tokens INTEGER,
           output_tokens INTEGER,
           cache_read_tokens INTEGER,
           cache_creation_tokens INTEGER,
           origin TEXT,
           text TEXT,
           payload TEXT NOT NULL
         );
         CREATE UNIQUE INDEX IF NOT EXISTS session_events_seq_idx
           ON session_events (session_id, seq);
         CREATE INDEX IF NOT EXISTS session_events_provider_idx
           ON session_events (provider_session_id, seq);
         CREATE UNIQUE INDEX IF NOT EXISTS session_events_uid_idx
           ON session_events (session_id, provider_session_id, event_uid)
           WHERE event_uid IS NOT NULL;
         CREATE TABLE IF NOT EXISTS session_event_capture (
           session_id TEXT NOT NULL,
           provider_session_id TEXT NOT NULL,
           captured_seq INTEGER NOT NULL,
           updated_at INTEGER NOT NULL,
           PRIMARY KEY (session_id, provider_session_id)
         );",
    )?;
    // The `text` column was added after the table was first made: a table made before it gets it
    // here, empty for the rows it already holds (their payload still has everything).
    let has_text: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('session_events') WHERE name = 'text'",
        [],
        |row| row.get(0),
    )?;
    if has_text == 0 {
        conn.execute("ALTER TABLE session_events ADD COLUMN text TEXT", [])?;
    }
    // What the sender keeps beside the log (`session_capture.rs`).
    crate::session_capture::ensure_tables(conn)
}

/// Writes the events, giving each the next `seq` of its Watchman session, in one transaction.
/// An event whose id the session's agent session already holds is skipped, so a retry or a
/// replayed line stores nothing twice. Returns how many were new.
pub(crate) fn append(conn: &Connection, events: &[NewEvent]) -> rusqlite::Result<usize> {
    if events.is_empty() {
        return Ok(0);
    }
    let tx = conn.unchecked_transaction()?;
    let mut next: HashMap<&str, i64> = HashMap::new();
    let mut inserted = 0;
    {
        let mut insert = tx.prepare(
            "INSERT OR IGNORE INTO session_events (
               session_id, seq, agent, provider_session_id, event_uid, message_id, kind,
               direction, at_ms, at_source, parent_tool_use_id, tool_use_id, model,
               input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, origin, text, payload
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
        )?;
        for event in events {
            let seq = match next.get(event.session_id.as_str()) {
                Some(seq) => *seq,
                None => tx.query_row(
                    "SELECT COALESCE(MAX(seq), 0) + 1 FROM session_events WHERE session_id = ?1",
                    [&event.session_id],
                    |row| row.get(0),
                )?,
            };
            let draft = &event.draft;
            let changed = insert.execute(params![
                event.session_id,
                seq,
                event.agent,
                draft.provider_session_id.as_deref().unwrap_or(""),
                draft.event_uid,
                draft.message_id,
                draft.kind,
                draft.direction.as_str(),
                draft.at_ms,
                draft.at_source,
                draft.parent_tool_use_id,
                draft.tool_use_id,
                draft.model,
                draft.usage.input,
                draft.usage.output,
                draft.usage.cache_read,
                draft.usage.cache_creation,
                draft.origin,
                draft.text,
                draft.payload,
            ])?;
            // A skipped event leaves its number for the next one, so a session's seqs have no gaps.
            next.insert(&event.session_id, if changed > 0 { seq + 1 } else { seq });
            inserted += changed;
        }
    }
    tx.commit()?;
    Ok(inserted)
}

/// Events of a Watchman session after `after_seq`, in order, one page at a time. The
/// next step (pushing to the memory engine) calls this with the last seq it was given.
pub(crate) fn read_after(
    conn: &Connection,
    session_id: &str,
    after_seq: i64,
    limit: i64,
) -> rusqlite::Result<EventPage> {
    let limit = limit.clamp(1, PAGE_MAX_EVENTS);
    let mut statement = conn.prepare(
        "SELECT seq, agent, provider_session_id, event_uid, message_id, kind, direction, at_ms,
                at_source, parent_tool_use_id, tool_use_id, model, input_tokens, output_tokens,
                cache_read_tokens, cache_creation_tokens, origin, payload, text
         FROM session_events WHERE session_id = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3",
    )?;
    let mut rows = statement.query(params![session_id, after_seq, limit + 1])?;
    let mut events: Vec<StoredEvent> = Vec::new();
    let mut bytes = 0usize;
    let mut has_more = false;
    while let Some(row) = rows.next()? {
        let event = StoredEvent {
            seq: row.get(0)?,
            agent: row.get(1)?,
            provider_session_id: row.get(2)?,
            event_uid: row.get(3)?,
            message_id: row.get(4)?,
            kind: row.get(5)?,
            direction: row.get(6)?,
            at_ms: row.get(7)?,
            at_source: row.get(8)?,
            parent_tool_use_id: row.get(9)?,
            tool_use_id: row.get(10)?,
            model: row.get(11)?,
            input_tokens: row.get(12)?,
            output_tokens: row.get(13)?,
            cache_read_tokens: row.get(14)?,
            cache_creation_tokens: row.get(15)?,
            origin: row.get(16)?,
            payload: row.get(17)?,
            text: row.get(18)?,
        };
        let full = events.len() as i64 >= limit
            || (!events.is_empty() && bytes + event.payload.len() > PAGE_MAX_BYTES);
        if full {
            has_more = true;
            break;
        }
        bytes += event.payload.len();
        events.push(event);
    }
    let next_after_seq = events.last().map_or(after_seq, |event| event.seq);
    Ok(EventPage {
        events,
        next_after_seq,
        has_more,
    })
}

/// Removes a session's events, its capture marks and what the sender kept for it. Called by
/// `session_store.rs` `delete_session` (the chat is gone, whether the owner closed it or
/// deleted it). The sender's own clean-up after the engine holds a chat's log is
/// `session_capture.rs` `delete_captured`, which keeps the numbering.
pub(crate) fn delete_for_session(conn: &Connection, session_id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM session_event_capture WHERE session_id = ?1",
        [session_id],
    )?;
    crate::session_capture::forget_session(conn, session_id)?;
    conn.execute(
        "DELETE FROM session_events WHERE session_id = ?1",
        [session_id],
    )
}

/// How far the engine has taken this agent session's events. It only moves forward: a late or
/// repeated acknowledgement cannot send the push back over events the engine holds.
pub(crate) fn set_captured_seq(
    conn: &Connection,
    session_id: &str,
    provider_session_id: &str,
    seq: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO session_event_capture (session_id, provider_session_id, captured_seq, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(session_id, provider_session_id) DO UPDATE SET
           captured_seq = MAX(captured_seq, excluded.captured_seq),
           updated_at = excluded.updated_at",
        params![session_id, provider_session_id, seq, now_millis()],
    )?;
    Ok(())
}

pub(crate) fn captured_marks(
    conn: &Connection,
    session_id: &str,
) -> rusqlite::Result<Vec<CaptureMark>> {
    let mut statement = conn.prepare(
        "SELECT provider_session_id, captured_seq, updated_at
         FROM session_event_capture WHERE session_id = ?1 ORDER BY provider_session_id",
    )?;
    let marks = statement
        .query_map([session_id], |row| {
            Ok(CaptureMark {
                provider_session_id: row.get(0)?,
                captured_seq: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(marks)
}

/// Agents this log can keep: any agent with a plain name. Those with a classifier of their own
/// are named in `classify`; one without is kept whole, line by line, as `other`, since losing
/// what a newly added agent says is worse than storing it unclassified.
pub(crate) fn supports(agent: &str) -> bool {
    !agent.is_empty()
        && agent.len() <= 40
        && agent
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// Agents whose logged chats are sent to the memory engine (`session_capture.rs`), which reads
/// the lines of each of them. These are the names the window logs under (`eventLog.agent` in
/// `src/integrations/harness/providers/*`; Antigravity logs as `antigravity`, never `agy`). An
/// agent not listed is logged all the same, but its rows stay, unsent and undeleted, until the
/// engine reads it and it is added here. Keep it the same as `FULL_LOG_AGENTS` in
/// `src/features/sessions/model/fullLog.ts`, which keeps the old saver off for exactly these.
const SENT_TO_MEMORY: [&str; 12] = [
    "claude",
    "codex",
    "cursor",
    "grok",
    "opencode",
    "pi",
    "omp",
    "fx",
    "hermes",
    "copilot",
    "incode",
    "antigravity",
];

pub(crate) fn sent_to_memory(agent: &str) -> bool {
    SENT_TO_MEMORY.contains(&agent)
}

/// The events of one line: none for a line not logged, several for a prompt Watchman put
/// together from parts of different origins. `marks` says who wrote a prompt Watchman sent
/// and is empty for what the agent wrote. `state` is what the agent's classifier has learned
/// from the lines before this one.
fn classify(
    agent: &str,
    direction: Direction,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
    state: &mut LineState,
) -> Vec<EventDraft> {
    match agent {
        "claude" => crate::session_events_claude::classify(direction, raw, received_ms, marks),
        "codex" => crate::session_events_codex::classify(direction, raw, received_ms, marks, state),
        "cursor" | "grok" | "hermes" | "copilot" | "incode" | "fx" => {
            crate::session_events_acp::classify(direction, raw, received_ms, marks, state)
        }
        "antigravity" => {
            crate::session_events_agy::classify(direction, raw, received_ms, marks, state)
        }
        "opencode" => {
            crate::session_events_opencode::classify(direction, raw, received_ms, marks, state)
        }
        "pi" | "omp" => {
            crate::session_events_pi::classify(direction, raw, received_ms, marks, state)
        }
        _ => crate::session_events_common::classify_other(direction, raw, received_ms, marks),
    }
}

/// What the window asks for when it starts an agent that should be logged
/// (`child.ts` spawnChild `eventLog`).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventLogRequest {
    pub agent: String,
    /// The agent's own session id at the start, when Watchman knows it (Claude: the id it
    /// mints or resumes). Lines that carry one replace it.
    #[serde(default)]
    pub provider_session_id: Option<String>,
    /// The Watchman session the events belong to, when the id the agent is started or opened
    /// under is not it: Antigravity's processes are started under a generation key
    /// (`<session>#<n>`) so that a replaced process never feeds its successor.
    #[serde(default)]
    pub session_id: Option<String>,
}

/// What the writer thread is told, in the order it happened.
enum Msg {
    Register {
        session_id: String,
        token: u64,
        agent: String,
        provider_session_id: Option<String>,
    },
    /// The events of the run registered under `session_id` belong to another Watchman session
    /// (`EventLogRequest::session_id`).
    LogAs {
        session_id: String,
        log_session_id: String,
    },
    Line {
        session_id: String,
        direction: Direction,
        raw: String,
        at_ms: i64,
        /// Who wrote each part of a prompt Watchman sent; empty for what the agent wrote.
        marks: Vec<PromptPart>,
    },
    Note(Box<NewEvent>),
    Flush(Sender<()>),
    Forget {
        session_id: String,
        token: u64,
    },
}

struct Source {
    token: u64,
    agent: String,
    provider_session_id: Option<String>,
    /// The Watchman session its events are stored under, when that is not the id it runs under.
    log_session_id: Option<String>,
    /// What the agent's classifier has learned from the lines so far.
    state: LineState,
}

/// The writer's state: what each running agent is, and the events waiting for the database.
/// Kept apart from the thread so a test can drive it message by message.
struct Writer {
    sources: HashMap<String, Source>,
    pending: Vec<NewEvent>,
    acks: Vec<Sender<()>>,
}

impl Writer {
    fn new() -> Self {
        Self {
            sources: HashMap::new(),
            pending: Vec::new(),
            acks: Vec::new(),
        }
    }

    fn handle(&mut self, msg: Msg) {
        match msg {
            Msg::Register {
                session_id,
                token,
                agent,
                provider_session_id,
            } => {
                self.sources.insert(
                    session_id,
                    Source {
                        token,
                        agent,
                        provider_session_id,
                        log_session_id: None,
                        state: LineState::default(),
                    },
                );
            }
            Msg::LogAs {
                session_id,
                log_session_id,
            } => {
                if let Some(source) = self.sources.get_mut(&session_id) {
                    source.log_session_id = Some(log_session_id);
                }
            }
            Msg::Line {
                session_id,
                direction,
                raw,
                at_ms,
                marks,
            } => {
                let Some(source) = self.sources.get_mut(&session_id) else {
                    return;
                };
                source.state.session = source.provider_session_id.clone();
                let drafts = classify(
                    &source.agent,
                    direction,
                    &raw,
                    at_ms,
                    &marks,
                    &mut source.state,
                );
                let stored_under = source
                    .log_session_id
                    .clone()
                    .unwrap_or_else(|| session_id.clone());
                for mut draft in drafts {
                    // An agent session id the line names is the one from here on; a line that
                    // names none (what Watchman sent, a line without one) belongs to the last.
                    match draft.provider_session_id.clone() {
                        Some(id) => source.provider_session_id = Some(id),
                        None => draft.provider_session_id = source.provider_session_id.clone(),
                    }
                    self.pending.push(NewEvent {
                        session_id: stored_under.clone(),
                        agent: source.agent.clone(),
                        draft,
                    });
                }
            }
            Msg::Note(event) => self.pending.push(*event),
            Msg::Flush(ack) => self.acks.push(ack),
            Msg::Forget { session_id, token } => {
                if self
                    .sources
                    .get(&session_id)
                    .is_some_and(|source| source.token == token)
                {
                    self.sources.remove(&session_id);
                }
            }
        }
    }

    fn flush_requested(&self) -> bool {
        !self.acks.is_empty()
    }

    /// Writes what is waiting. On a failure the events stay for the next attempt.
    fn flush(&mut self, conn: &Connection) -> Result<usize, String> {
        let written = append(conn, &self.pending).map_err(|error| error.to_string());
        if written.is_ok() {
            self.pending.clear();
        } else if self.pending.len() > MAX_PENDING {
            let excess = self.pending.len() - MAX_PENDING;
            self.pending.drain(..excess);
        }
        for ack in self.acks.drain(..) {
            let _ = ack.send(());
        }
        written
    }
}

struct EventLog {
    tx: Mutex<Sender<Msg>>,
    active: Mutex<HashMap<String, u64>>,
    next_token: Mutex<u64>,
}

static LOG: OnceLock<EventLog> = OnceLock::new();

impl EventLog {
    fn send(&self, msg: Msg) {
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(msg);
        }
    }

    fn is_active(&self, session_id: &str) -> bool {
        self.active
            .lock()
            .map(|active| active.contains_key(session_id))
            .unwrap_or(false)
    }
}

/// Starts the writer thread. Called by `lib.rs` setup after `session_store::init`, which
/// manages the store the thread writes to.
pub fn init(app: &AppHandle) {
    let (tx, rx) = mpsc::channel::<Msg>();
    let app = app.clone();
    let started = thread::Builder::new()
        .name("session-events".into())
        .spawn(move || run_writer(rx, app));
    match started {
        Ok(_) => {
            let _ = LOG.set(EventLog {
                tx: Mutex::new(tx),
                active: Mutex::new(HashMap::new()),
                next_token: Mutex::new(0),
            });
        }
        Err(error) => eprintln!("The session event log could not start: {error}"),
    }
}

fn run_writer(rx: mpsc::Receiver<Msg>, app: AppHandle) {
    let mut writer = Writer::new();
    loop {
        let Ok(first) = rx.recv() else {
            break;
        };
        writer.handle(first);
        let deadline = Instant::now() + BATCH_WINDOW;
        let mut closed = false;
        while writer.pending.len() < MAX_BATCH && !writer.flush_requested() {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            match rx.recv_timeout(deadline - now) {
                Ok(msg) => writer.handle(msg),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => {
                    closed = true;
                    break;
                }
            }
        }
        write_pending(&app, &mut writer);
        if closed {
            break;
        }
    }
}

fn write_pending(app: &AppHandle, writer: &mut Writer) {
    let Some(store) = app.try_state::<SessionStore>() else {
        eprintln!("The session event log has no store to write to");
        for ack in writer.acks.drain(..) {
            let _ = ack.send(());
        }
        return;
    };
    let sessions: HashSet<String> = writer
        .pending
        .iter()
        .map(|event| event.session_id.clone())
        .collect();
    let result = match store.lock_conn() {
        Ok(conn) => writer.flush(&conn),
        Err(error) => Err(error),
    };
    // Only the reason is logged: a line is an agent's output and may hold anything.
    match result {
        Ok(_) => {
            // The sender looks at these chats shortly; this never waits on it.
            for session in &sessions {
                crate::session_capture::nudge(session);
            }
        }
        Err(error) => eprintln!(
            "The session event log could not write {} events yet: {error}",
            writer.pending.len()
        ),
    }
}

/// Starts logging a session's agent output. Returns the token the end of that output hands to
/// `finish`, or None when the request is for an agent this log cannot classify, an id that is
/// not a Watchman session's, or the log is not running. Called by `harness.rs` `harness_spawn`.
pub(crate) fn register(session_id: &str, request: &EventLogRequest) -> Option<u64> {
    let log = LOG.get()?;
    let log_session = request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty() && *id != session_id);
    if !supports(&request.agent)
        || validate_id(log_session.unwrap_or(session_id), "session").is_err()
    {
        return None;
    }
    let token = {
        let mut next = log.next_token.lock().ok()?;
        *next += 1;
        *next
    };
    log.active
        .lock()
        .ok()?
        .insert(session_id.to_string(), token);
    log.send(Msg::Register {
        session_id: session_id.to_string(),
        token,
        agent: request.agent.clone(),
        provider_session_id: request
            .provider_session_id
            .clone()
            .filter(|id| !id.trim().is_empty()),
    });
    if let Some(log_session) = log_session {
        log.send(Msg::LogAs {
            session_id: session_id.to_string(),
            log_session_id: log_session.to_string(),
        });
    }
    Some(token)
}

/// A line the agent wrote. Called by the stdout thread in `harness.rs` for a session
/// `register` accepted, and by the reader of OpenCode's event stream (`harness_sse_open`), whose
/// events are the agent's lines.
pub(crate) fn record_line(session_id: &str, raw: &str) {
    send_line(session_id, Direction::In, raw, Vec::new());
}

/// A line Watchman wrote to the agent, with who wrote each part of it when it is a prompt.
/// Called by `harness_write`; a session that is not logged is ignored. A prompt sent without
/// marks is recorded as automated, never as the owner's.
pub(crate) fn record_sent(session_id: &str, raw: &str, marks: Option<Vec<PromptPart>>) {
    if LOG.get().is_some_and(|log| log.is_active(session_id)) {
        send_line(session_id, Direction::Out, raw, marks.unwrap_or_default());
    }
}

fn send_line(session_id: &str, direction: Direction, raw: &str, marks: Vec<PromptPart>) {
    if let Some(log) = LOG.get() {
        log.send(Msg::Line {
            session_id: session_id.to_string(),
            direction,
            raw: raw.to_string(),
            at_ms: now_millis(),
            marks,
        });
    }
}

/// The agent's output has ended: what has gathered is written before this returns (up to
/// `FLUSH_WAIT`), then the session stops being logged unless a newer start has taken it over.
pub(crate) fn finish(session_id: &str, token: u64) {
    let Some(log) = LOG.get() else {
        return;
    };
    let (ack, acked) = mpsc::channel();
    log.send(Msg::Flush(ack));
    let _ = acked.recv_timeout(FLUSH_WAIT);
    if let Ok(mut active) = log.active.lock() {
        if active.get(session_id) == Some(&token) {
            active.remove(session_id);
        }
    }
    log.send(Msg::Forget {
        session_id: session_id.to_string(),
        token,
    });
    // The agent has ended: the sender closes its provider session at the engine.
    crate::session_capture::nudge(session_id);
}

/// Whether an agent of this chat is running and being logged now. The sender ends a provider
/// session at the engine only when this is false for the chat, or the chat has moved on to a
/// newer provider session.
pub(crate) fn is_logging(session_id: &str) -> bool {
    LOG.get().is_some_and(|log| log.is_active(session_id))
}

/// A record Watchman makes itself rather than reads from a stream (a hand-off between agents).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventNote {
    pub session_id: String,
    pub agent: String,
    #[serde(default)]
    pub provider_session_id: Option<String>,
    pub kind: String,
    pub payload: Value,
}

#[tauri::command(async)]
pub fn session_events_note(note: EventNote) -> Result<(), String> {
    validate_id(&note.session_id, "session")?;
    let kind = match note.kind.as_str() {
        "handoff" => kind::HANDOFF,
        "system" => kind::SYSTEM,
        "error" => kind::ERROR,
        _ => return Err("Unknown event kind".into()),
    };
    let payload = serde_json::to_string(&note.payload).map_err(|e| e.to_string())?;
    if payload.len() > NOTE_MAX_BYTES {
        return Err("The note is too large".into());
    }
    let mut draft = EventDraft::new(kind, Direction::App, now_millis(), &payload);
    draft.provider_session_id = note.provider_session_id.filter(|id| !id.trim().is_empty());
    let log = LOG.get().ok_or("The session event log is not running")?;
    log.send(Msg::Note(Box::new(NewEvent {
        session_id: note.session_id,
        agent: note.agent,
        draft,
    })));
    Ok(())
}

#[tauri::command(async)]
pub fn session_events_read(
    store: State<'_, SessionStore>,
    session_id: String,
    after_seq: i64,
    limit: i64,
) -> Result<EventPage, String> {
    validate_id(&session_id, "session")?;
    let conn = store.lock_conn()?;
    read_after(&conn, &session_id, after_seq, limit).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn session_events_delete(
    store: State<'_, SessionStore>,
    session_id: String,
) -> Result<usize, String> {
    validate_id(&session_id, "session")?;
    let conn = store.lock_conn()?;
    delete_for_session(&conn, &session_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn session_events_captured_get(
    store: State<'_, SessionStore>,
    session_id: String,
) -> Result<Vec<CaptureMark>, String> {
    validate_id(&session_id, "session")?;
    let conn = store.lock_conn()?;
    captured_marks(&conn, &session_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn session_events_captured_set(
    store: State<'_, SessionStore>,
    session_id: String,
    provider_session_id: String,
    seq: i64,
) -> Result<(), String> {
    validate_id(&session_id, "session")?;
    let conn = store.lock_conn()?;
    set_captured_seq(&conn, &session_id, &provider_session_id, seq).map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "session_events_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "session_events_agents_tests.rs"]
mod agents_tests;
