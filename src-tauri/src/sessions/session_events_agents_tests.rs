// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The session event log for every agent but Claude, through the writer as `harness.rs` drives
//! it: which agents are logged, what a run learns from its own lines, and where its rows are
//! stored. Lines are made up in each agent's shape, never copied from a real conversation.

use super::*;
use crate::session_store::SessionStore;
use serde_json::{json, Value};

const SESSION: &str = "session-one";
const THREAD: &str = "00000000-0000-4000-8000-0000000000d1";

fn store() -> SessionStore {
    SessionStore::open_in_memory().unwrap()
}

fn register(writer: &mut Writer, key: &str, agent: &str, provider: Option<&str>) {
    writer.handle(Msg::Register {
        session_id: key.to_string(),
        token: 1,
        agent: agent.to_string(),
        provider_session_id: provider.map(str::to_string),
    });
}

fn feed(
    writer: &mut Writer,
    key: &str,
    direction: Direction,
    value: Value,
    marks: Vec<PromptPart>,
) {
    writer.handle(Msg::Line {
        session_id: key.to_string(),
        direction,
        raw: value.to_string(),
        at_ms: 7_000,
        marks,
    });
}

fn owner() -> Vec<PromptPart> {
    vec![PromptPart {
        origin: "owner".to_string(),
        text: None,
    }]
}

fn rows(conn: &Connection, session: &str) -> Vec<StoredEvent> {
    read_after(conn, session, 0, 100).unwrap().events
}

/// Every agent Watchman runs in a chat is logged; the plain name is the only test, so an agent
/// added later is kept too.
/// FAILS if a harness is refused, or a name that is not plain is accepted.
#[test]
fn every_agent_with_a_plain_name_is_logged() {
    for agent in [
        "claude",
        "codex",
        "antigravity",
        "cursor",
        "grok",
        "hermes",
        "incode",
        "fx",
        "opencode",
        "pi",
        "omp",
        "a_future_agent",
    ] {
        assert!(supports(agent), "{agent} is logged");
    }
    for agent in ["", "Claude Code", "../etc", "a".repeat(41).as_str()] {
        assert!(!supports(agent), "{agent:?} is not a name");
    }
}

/// A Codex run through the writer: its own thread id comes from the answer to thread/start and
/// is on every row after it, the owner's prompt is the owner's, an unmarked one is not, a
/// sub-agent's thread is marked, and a finished item seen twice is stored once.
/// FAILS if a row has no thread id, the agent name is not the run's, or a repeat is stored.
#[test]
fn a_codex_run_is_stored_under_its_thread() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, SESSION, "codex", None);

    feed(
        &mut writer,
        SESSION,
        Direction::Out,
        json!({ "id": 1, "method": "thread/start", "params": {} }),
        vec![],
    );
    feed(
        &mut writer,
        SESSION,
        Direction::In,
        json!({ "id": 1, "result": { "thread": { "id": THREAD, "turns": [] } } }),
        vec![],
    );
    feed(
        &mut writer,
        SESSION,
        Direction::Out,
        json!({ "id": 2, "method": "turn/start", "params": { "threadId": THREAD, "input": [] } }),
        owner(),
    );
    let done = json!({
        "method": "item/completed",
        "params": { "threadId": THREAD, "item": { "type": "agentMessage", "id": "m1", "text": "hello" } }
    });
    feed(&mut writer, SESSION, Direction::In, done.clone(), vec![]);
    feed(&mut writer, SESSION, Direction::In, done, vec![]);
    feed(
        &mut writer,
        SESSION,
        Direction::In,
        json!({ "method": "item/completed", "params": { "threadId": "other-thread", "item": { "type": "agentMessage", "id": "m2", "text": "child" } } }),
        vec![],
    );
    writer.flush(&conn).unwrap();

    let events = rows(&conn, SESSION);
    let kinds: Vec<&str> = events.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec![
            "system",
            "system",
            "user_prompt",
            "assistant_text",
            "assistant_text"
        ]
    );
    assert!(events.iter().all(|e| e.agent == "codex"));
    assert_eq!(
        events[0].provider_session_id, "",
        "the thread is not known until its answer"
    );
    assert!(events[1..].iter().all(|e| e.provider_session_id == THREAD));
    assert_eq!(events[2].origin.as_deref(), Some("owner"));
    assert_eq!(
        events[4].parent_tool_use_id.as_deref(),
        Some("other-thread")
    );
    assert!(events.iter().all(|e| e.at_ms > 0));
}

/// An ACP agent that loads a session: the history it sends back is `replay` because the writer
/// remembers the load request between lines, and the first update after the answer is not.
/// FAILS if the state does not persist from one line to the next, or is not per run.
#[test]
fn what_a_run_learns_persists_between_its_lines_and_is_its_own() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, "s-a", "grok", Some("acp-1"));
    register(&mut writer, "s-b", "cursor", Some("acp-9"));
    let chunk = |text: &str| {
        json!({ "jsonrpc": "2.0", "method": "session/update",
                "params": { "sessionId": "acp-1", "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } } } })
    };

    feed(
        &mut writer,
        "s-a",
        Direction::Out,
        json!({ "jsonrpc": "2.0", "id": 4, "method": "session/load", "params": { "sessionId": "acp-1" } }),
        vec![],
    );
    feed(&mut writer, "s-a", Direction::In, chunk("old"), vec![]);
    feed(
        &mut writer,
        "s-b",
        Direction::In,
        chunk("another run's chunk"),
        vec![],
    );
    feed(
        &mut writer,
        "s-a",
        Direction::In,
        json!({ "jsonrpc": "2.0", "id": 4, "result": {} }),
        vec![],
    );
    feed(&mut writer, "s-a", Direction::In, chunk("new"), vec![]);
    writer.flush(&conn).unwrap();

    let a: Vec<(String, String)> = rows(&conn, "s-a")
        .into_iter()
        .map(|e| (e.agent, e.kind))
        .collect();
    assert_eq!(
        a,
        vec![
            ("grok".to_string(), "system".to_string()),
            ("grok".to_string(), "replay".to_string()),
            ("grok".to_string(), "system".to_string()),
            ("grok".to_string(), "assistant_text_delta".to_string()),
        ]
    );
    let b = rows(&conn, "s-b");
    assert_eq!(b.len(), 1);
    assert_eq!(
        b[0].kind, "assistant_text_delta",
        "another run's load does not make this one's lines history"
    );
    assert_eq!(b[0].agent, "cursor");
}

/// Antigravity's processes run under a generation key (`<session>#<n>`), which is not a session
/// id; the rows are stored under the Watchman session, and what Watchman sent to the process is
/// logged with them.
/// FAILS if the rows are stored under the key, or lost, or a second process of the session
/// numbers its rows apart from the first.
#[test]
fn a_generation_key_logs_under_the_watchman_session() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, "session-one#0", "antigravity", None);
    writer.handle(Msg::LogAs {
        session_id: "session-one#0".to_string(),
        log_session_id: SESSION.to_string(),
    });
    feed(
        &mut writer,
        "session-one#0",
        Direction::Out,
        json!({ "event": "user", "message": { "content": "ping" } }),
        owner(),
    );
    feed(
        &mut writer,
        "session-one#0",
        Direction::In,
        json!({ "event": "init", "conversation_id": "conv-1" }),
        vec![],
    );

    register(&mut writer, "session-one#1", "antigravity", Some("conv-1"));
    writer.handle(Msg::LogAs {
        session_id: "session-one#1".to_string(),
        log_session_id: SESSION.to_string(),
    });
    feed(
        &mut writer,
        "session-one#1",
        Direction::Out,
        json!({ "event": "user", "message": { "content": "pong" } }),
        owner(),
    );
    writer.flush(&conn).unwrap();

    assert!(rows(&conn, "session-one#0").is_empty());
    let events = rows(&conn, SESSION);
    assert_eq!(
        events.iter().map(|e| e.seq).collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
    assert_eq!(
        events
            .iter()
            .map(|e| (e.kind.as_str(), e.provider_session_id.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("user_prompt", ""),
            ("system", "conv-1"),
            ("user_prompt", "conv-1")
        ]
    );
}

/// An agent with no classifier of its own is kept whole line by line: what it says as `other`, a
/// prompt Watchman sent by its marks.
/// FAILS if a line of an unknown agent is dropped, or its prompt is the owner's without a mark.
#[test]
fn an_agent_without_a_classifier_is_kept_whole() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, SESSION, "a_future_agent", None);
    writer.handle(Msg::Line {
        session_id: SESSION.to_string(),
        direction: Direction::In,
        raw: "{\"anything\":1}".to_string(),
        at_ms: 7_000,
        marks: vec![],
    });
    feed(
        &mut writer,
        SESSION,
        Direction::Out,
        json!({ "text": "hi" }),
        owner(),
    );
    feed(
        &mut writer,
        SESSION,
        Direction::Out,
        json!({ "text": "unmarked" }),
        vec![],
    );
    writer.flush(&conn).unwrap();

    let events = rows(&conn, SESSION);
    assert_eq!(
        events
            .iter()
            .map(|e| (e.kind.as_str(), e.origin.as_deref()))
            .collect::<Vec<_>>(),
        vec![
            ("other", None),
            ("user_prompt", Some("owner")),
            ("other", None)
        ]
    );
    assert_eq!(events[0].payload, "{\"anything\":1}");
    assert!(events.iter().all(|e| e.agent == "a_future_agent"));
    assert_eq!(
        events[1].text.as_deref(),
        Some("{\"text\":\"hi\"}"),
        "without a classifier the text is the line"
    );
}

/// A log table made before the `text` column gets it, keeping its rows; a new one has it; the text
/// is stored and read back beside the unchanged payload.
/// FAILS if the migration drops the rows or leaves the column out, or the text is not stored.
#[test]
fn the_text_column_is_added_to_an_old_table_and_stored() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE session_events (
           session_id TEXT NOT NULL, seq INTEGER NOT NULL, agent TEXT NOT NULL,
           provider_session_id TEXT NOT NULL DEFAULT '', event_uid TEXT, message_id TEXT,
           kind TEXT NOT NULL, direction TEXT NOT NULL, at_ms INTEGER NOT NULL, at_source TEXT NOT NULL,
           parent_tool_use_id TEXT, tool_use_id TEXT, model TEXT, input_tokens INTEGER,
           output_tokens INTEGER, cache_read_tokens INTEGER, cache_creation_tokens INTEGER,
           origin TEXT, payload TEXT NOT NULL);
         INSERT INTO session_events (session_id, seq, agent, kind, direction, at_ms, at_source, payload)
           VALUES ('s', 1, 'claude', 'assistant_text', 'in', 1, 'received', '{}');",
    )
    .unwrap();
    ensure_tables(&conn).unwrap();
    ensure_tables(&conn).unwrap();

    let mut draft = EventDraft::new(kind::ASSISTANT_TEXT, Direction::In, 2, "{\"raw\":1}");
    draft.text = Some("hello".to_string());
    append(
        &conn,
        &[NewEvent {
            session_id: "s".to_string(),
            agent: "codex".to_string(),
            draft,
        }],
    )
    .unwrap();
    let events = rows(&conn, "s");
    assert_eq!(events.len(), 2);
    assert_eq!(
        (events[0].text.clone(), events[0].payload.as_str()),
        (None, "{}")
    );
    assert_eq!(
        (events[1].text.as_deref(), events[1].payload.as_str()),
        (Some("hello"), "{\"raw\":1}")
    );
}
