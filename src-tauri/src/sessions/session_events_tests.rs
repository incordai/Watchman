// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The session event log's table, its writer and its read side. Lines are made up in the shape
//! of Claude's stream, never copied from a real conversation.

use super::*;
use crate::session_store::SessionStore;
use serde_json::{json, Value};

const S1: &str = "session-one";
const S2: &str = "session-two";
const CLAUDE_FIRST: &str = "00000000-0000-4000-8000-0000000000b1";
const CLAUDE_SECOND: &str = "00000000-0000-4000-8000-0000000000b2";

fn store() -> SessionStore {
    SessionStore::open_in_memory().unwrap()
}

fn new_event(session: &str, uid: Option<&str>, payload: &str) -> NewEvent {
    let mut draft = EventDraft::new(kind::ASSISTANT_TEXT, Direction::In, 1_000, payload);
    draft.event_uid = uid.map(str::to_string);
    draft.provider_session_id = Some(CLAUDE_FIRST.to_string());
    NewEvent {
        session_id: session.to_string(),
        agent: "claude".to_string(),
        draft,
    }
}

fn count(conn: &Connection, table: &str, session: &str) -> i64 {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM {table} WHERE session_id = ?1"),
        [session],
        |row| row.get(0),
    )
    .unwrap()
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE name = ?1",
        [name],
        |row| row.get::<_, i64>(0),
    )
    .unwrap()
        > 0
}

/// A database made before the log existed has neither table, and opening it adds them without
/// touching what it holds; opening it again changes nothing.
/// FAILS if the migration does not create the tables, or a second run drops or duplicates rows.
#[test]
fn an_old_database_gets_the_tables_and_keeps_its_rows() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    conn.execute_batch(
        "DROP TABLE session_events;
         DROP TABLE session_event_capture;
         DELETE FROM schema_migrations WHERE version >= 20;",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, blocks_json, created_at, updated_at)
         VALUES ('old', '/tmp', 'claude', 'm', 'supervised', 'Old', '[]', 1, 1)",
        [],
    )
    .unwrap();
    assert!(!table_exists(&conn, "session_events"));

    crate::session_store::migrate(&conn).unwrap();
    assert!(table_exists(&conn, "session_events"));
    assert!(table_exists(&conn, "session_event_capture"));
    let version: i64 = conn
        .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(version >= 20);

    append(&conn, &[new_event(S1, Some("a"), "{}")]).unwrap();
    crate::session_store::migrate(&conn).unwrap();
    assert_eq!(count(&conn, "session_events", S1), 1);
    let rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sessions WHERE id = 'old'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(rows, 1);
}

/// Writing an event the agent session already holds adds nothing, and the next new event takes
/// the next number, so a retry leaves no gap.
/// FAILS if a repeated event id is stored twice or leaves a hole in the seqs.
#[test]
fn an_event_id_is_stored_once() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    assert_eq!(
        append(&conn, &[new_event(S1, Some("u1"), "{\"n\":1}")]).unwrap(),
        1
    );
    assert_eq!(
        append(&conn, &[new_event(S1, Some("u1"), "{\"n\":1}")]).unwrap(),
        0
    );
    let batch = [
        new_event(S1, Some("u1"), "{\"n\":1}"),
        new_event(S1, Some("u2"), "{\"n\":2}"),
    ];
    assert_eq!(append(&conn, &batch).unwrap(), 1);
    let seqs: Vec<i64> = read_after(&conn, S1, 0, 10)
        .unwrap()
        .events
        .iter()
        .map(|event| event.seq)
        .collect();
    assert_eq!(seqs, vec![1, 2]);

    // The same id under another agent session is another event; without an id nothing dedupes.
    let mut other = new_event(S1, Some("u1"), "{}");
    other.draft.provider_session_id = Some(CLAUDE_SECOND.to_string());
    assert_eq!(append(&conn, &[other]).unwrap(), 1);
    let no_id = [new_event(S1, None, "{}"), new_event(S1, None, "{}")];
    assert_eq!(append(&conn, &no_id).unwrap(), 2);
}

/// Each session counts its own seq from 1, in the order the events were written, across
/// batches and interleaved with another session's.
/// FAILS if seqs are shared between sessions, repeat, or follow anything but write order.
#[test]
fn seq_counts_up_per_session_in_write_order() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    append(
        &conn,
        &[
            new_event(S1, Some("a"), "{}"),
            new_event(S2, Some("a"), "{}"),
            new_event(S1, Some("b"), "{}"),
        ],
    )
    .unwrap();
    append(
        &conn,
        &[
            new_event(S2, Some("b"), "{}"),
            new_event(S1, Some("c"), "{}"),
        ],
    )
    .unwrap();
    let uids = |session: &str| -> Vec<(i64, Option<String>)> {
        read_after(&conn, session, 0, 10)
            .unwrap()
            .events
            .into_iter()
            .map(|event| (event.seq, event.event_uid))
            .collect()
    };
    let one = uids(S1);
    assert_eq!(
        one,
        vec![
            (1, Some("a".into())),
            (2, Some("b".into())),
            (3, Some("c".into()))
        ]
    );
    assert_eq!(uids(S2), vec![(1, Some("a".into())), (2, Some("b".into()))]);
}

/// A reader asks for the events after the last seq it has, a page at a time, and is told when
/// there is more. A page stops at its byte limit but always holds one event.
/// FAILS if a page repeats or skips an event, mis-reports `has_more`, or a large event stalls the read.
#[test]
fn reading_after_a_seq_pages_in_order() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let events: Vec<NewEvent> = (1..=7)
        .map(|n| new_event(S1, Some(&format!("u{n}")), &format!("{{\"n\":{n}}}")))
        .collect();
    append(&conn, &events).unwrap();

    let first = read_after(&conn, S1, 0, 3).unwrap();
    assert_eq!(first.events.len(), 3);
    assert!(first.has_more);
    assert_eq!(first.next_after_seq, 3);
    let second = read_after(&conn, S1, first.next_after_seq, 3).unwrap();
    assert_eq!(
        second.events.iter().map(|e| e.seq).collect::<Vec<_>>(),
        vec![4, 5, 6]
    );
    assert!(second.has_more);
    let last = read_after(&conn, S1, second.next_after_seq, 3).unwrap();
    assert_eq!(
        last.events.iter().map(|e| e.seq).collect::<Vec<_>>(),
        vec![7]
    );
    assert!(!last.has_more);
    let none = read_after(&conn, S1, 7, 3).unwrap();
    assert!(none.events.is_empty() && !none.has_more);
    assert_eq!(none.next_after_seq, 7);
    assert!(read_after(&conn, S2, 0, 3).unwrap().events.is_empty());

    let big = "x".repeat(5 * 1024 * 1024);
    let heavy = [
        new_event(S2, Some("h1"), &big),
        new_event(S2, Some("h2"), &big),
        new_event(S2, Some("h3"), &big),
    ];
    append(&conn, &heavy).unwrap();
    let page = read_after(&conn, S2, 0, 500).unwrap();
    assert_eq!(
        page.events.len(),
        1,
        "the second would take the page past its byte limit"
    );
    assert!(page.has_more);
    assert_eq!(page.events[0].payload.len(), big.len());
    let rest = read_after(&conn, S2, page.next_after_seq, 500).unwrap();
    assert_eq!(rest.events.len(), 1);
    assert!(rest.has_more);
}

/// A session's events and capture marks go with the session, and only with it.
/// FAILS if deleting the session leaves its events, or takes another session's.
#[test]
fn deleting_a_session_deletes_its_events() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    for id in [S1, S2] {
        conn.execute(
            "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, blocks_json, created_at, updated_at)
             VALUES (?1, '/tmp', 'claude', 'm', 'supervised', 'T', '[]', 1, 1)",
            [id],
        )
        .unwrap();
        append(
            &conn,
            &[
                new_event(id, Some("a"), "{}"),
                new_event(id, Some("b"), "{}"),
            ],
        )
        .unwrap();
        set_captured_seq(&conn, id, CLAUDE_FIRST, 2).unwrap();
    }

    crate::session_store::delete_session(&conn, S1).unwrap();
    assert_eq!(count(&conn, "session_events", S1), 0);
    assert_eq!(count(&conn, "session_event_capture", S1), 0);
    assert_eq!(count(&conn, "session_events", S2), 2);
    assert_eq!(count(&conn, "session_event_capture", S2), 1);

    assert_eq!(delete_for_session(&conn, S2).unwrap(), 2);
    assert_eq!(count(&conn, "session_events", S2), 0);
    assert!(captured_marks(&conn, S2).unwrap().is_empty());
}

/// The engine's acknowledgement is kept per agent session and only moves forward.
/// FAILS if a late, lower acknowledgement moves the mark back, or two agent sessions share one.
#[test]
fn the_captured_seq_only_moves_forward() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    assert!(captured_marks(&conn, S1).unwrap().is_empty());
    set_captured_seq(&conn, S1, CLAUDE_FIRST, 40).unwrap();
    set_captured_seq(&conn, S1, CLAUDE_FIRST, 25).unwrap();
    set_captured_seq(&conn, S1, CLAUDE_SECOND, 7).unwrap();
    let marks = captured_marks(&conn, S1).unwrap();
    assert_eq!(marks.len(), 2);
    assert_eq!(marks[0].provider_session_id, CLAUDE_FIRST);
    assert_eq!(marks[0].captured_seq, 40);
    assert_eq!(marks[1].captured_seq, 7);
    set_captured_seq(&conn, S1, CLAUDE_FIRST, 41).unwrap();
    assert_eq!(captured_marks(&conn, S1).unwrap()[0].captured_seq, 41);
}

fn claude_line(value: Value) -> String {
    value.to_string()
}

fn call(uuid: &str, tool: &str, parent: Option<&str>, session: &str) -> String {
    claude_line(json!({
        "type": "assistant", "uuid": uuid, "session_id": session, "parent_tool_use_id": parent,
        "message": { "id": format!("msg_{uuid}"), "model": "claude-test-model",
                     "content": [{ "type": "tool_use", "id": tool, "name": "Bash", "input": { "command": "ls" } }],
                     "usage": { "input_tokens": 10, "output_tokens": 2 } }
    }))
}

fn result(uuid: &str, tool: &str, text: &str, parent: Option<&str>, session: &str) -> String {
    claude_line(json!({
        "type": "user", "uuid": uuid, "session_id": session, "parent_tool_use_id": parent,
        "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": tool, "content": text }] }
    }))
}

fn feed(writer: &mut Writer, session: &str, direction: Direction, raw: &str, at_ms: i64) {
    writer.handle(Msg::Line {
        session_id: session.to_string(),
        direction,
        raw: raw.to_string(),
        at_ms,
        marks: Vec::new(),
    });
}

fn feed_sent(writer: &mut Writer, session: &str, raw: &str, marks: Vec<PromptPart>, at_ms: i64) {
    writer.handle(Msg::Line {
        session_id: session.to_string(),
        direction: Direction::Out,
        raw: raw.to_string(),
        at_ms,
        marks,
    });
}

fn part(origin: &str, text: Option<&str>) -> PromptPart {
    PromptPart {
        origin: origin.to_string(),
        text: text.map(str::to_string),
    }
}

fn prompt_line(text: &str) -> String {
    claude_line(json!({
        "type": "user", "session_id": "", "parent_tool_use_id": null,
        "message": { "role": "user", "content": [{ "type": "text", "text": text }] }
    }))
}

/// A model switch mid-session: Watchman asks the outgoing agent for a hand-off, compacts, and
/// starts the new agent with the memory packet in front of the owner's words, while the owner
/// went on typing. The owner's prompts are `user_prompt` once each; everything Watchman wrote,
/// whole writes and the packet inside the owner's turn, is `automated_prompt` with its reason;
/// a write that did not say who wrote it is automated; Claude's compaction summary is not a
/// user prompt.
/// FAILS if any text Watchman added is a user prompt, an owner prompt is missing or repeated,
/// or an unmarked write is taken for the owner's.
#[test]
fn a_model_switch_logs_only_the_owners_words_as_user_prompts() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, S1, 1, Some(CLAUDE_FIRST));

    feed_sent(
        &mut writer,
        S1,
        &prompt_line("first, add a login page"),
        vec![part("owner", None)],
        10,
    );
    feed_sent(
        &mut writer,
        S1,
        &prompt_line("write a hand-off note"),
        vec![part("automated:handoff", None)],
        20,
    );
    feed_sent(
        &mut writer,
        S1,
        &prompt_line("/compact keep the plan"),
        vec![part("automated:compaction", None)],
        30,
    );
    let summary = claude_line(json!({
        "type": "user", "uuid": "sum1", "session_id": CLAUDE_FIRST, "isCompactSummary": true,
        "message": { "role": "user", "content": [{ "type": "text", "text": "Summary of the work so far" }] }
    }));
    feed(&mut writer, S1, Direction::In, &summary, 40);

    let packet = "<incord_memory>the project's record</incord_memory>\n\n";
    let words = "now make it use the new model";
    let tail = "\n\nWatchman's terminal is available.";
    feed_sent(
        &mut writer,
        S1,
        &prompt_line(&format!("{packet}{words}{tail}")),
        vec![
            part("automated:memory_packet", Some(packet)),
            part("owner", Some(words)),
            part("automated:watchman_instructions", Some(tail)),
        ],
        50,
    );
    feed_sent(
        &mut writer,
        S1,
        &prompt_line("continue"),
        vec![part("automated:auto_continue", None)],
        60,
    );
    feed_sent(
        &mut writer,
        S1,
        &prompt_line("a write whose sender did not say"),
        Vec::new(),
        70,
    );
    writer.flush(&conn).unwrap();

    let events = read_after(&conn, S1, 0, 100).unwrap().events;
    let rows: Vec<(&str, Option<&str>)> = events
        .iter()
        .map(|e| (e.kind.as_str(), e.origin.as_deref()))
        .collect();
    assert_eq!(
        rows,
        vec![
            ("user_prompt", Some("owner")),
            ("automated_prompt", Some("automated:handoff")),
            ("automated_prompt", Some("automated:compaction")),
            ("compaction_summary", None),
            ("automated_prompt", Some("automated:memory_packet")),
            ("user_prompt", Some("owner")),
            ("automated_prompt", Some("automated:watchman_instructions")),
            ("automated_prompt", Some("automated:auto_continue")),
            ("automated_prompt", Some("automated:unmarked")),
        ]
    );
    let owner_texts: Vec<String> = events
        .iter()
        .filter(|e| e.kind == "user_prompt")
        .map(|e| {
            let payload: Value = serde_json::from_str(&e.payload).unwrap();
            payload["text"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| {
                    payload["message"]["content"][0]["text"]
                        .as_str()
                        .unwrap()
                        .to_string()
                })
        })
        .collect();
    assert_eq!(
        owner_texts,
        vec!["first, add a login page".to_string(), words.to_string()]
    );
    assert!(events
        .iter()
        .all(|e| !e.payload.contains("incord_memory") || e.kind == "automated_prompt"));
}

fn register(writer: &mut Writer, session: &str, token: u64, provider: Option<&str>) {
    writer.handle(Msg::Register {
        session_id: session.to_string(),
        token,
        agent: "claude".to_string(),
        provider_session_id: provider.map(str::to_string),
    });
}

/// A recorded-style run goes through the writer and comes back whole and in order: the owner's
/// prompt as sent, a 177,184-character result, a large Write, a sub-agent's calls under their
/// parent, a compaction with its numbers, usage per call, the turn's end. Every row has a time
/// and the agent's session id.
/// FAILS if any payload is changed, a row has no time or no agent session, or the order breaks.
#[test]
fn a_run_is_written_whole_with_times_ids_and_order() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, S1, 1, Some(CLAUDE_FIRST));

    let prompt = claude_line(json!({
        "type": "user", "session_id": "", "parent_tool_use_id": null,
        "message": { "role": "user", "content": [{ "type": "text", "text": "list and write" }] }
    }));
    let init =
        claude_line(json!({ "type": "system", "subtype": "init", "session_id": CLAUDE_SECOND }));
    let write = claude_line(json!({
        "type": "assistant", "uuid": "w1", "session_id": CLAUDE_SECOND,
        "message": { "id": "msg_w", "model": "claude-test-model",
                     "content": [{ "type": "tool_use", "id": "toolu_w", "name": "Write",
                                   "input": { "file_path": "/repo/big.txt", "content": "c".repeat(120_000) } }],
                     "usage": { "input_tokens": 300, "output_tokens": 120_000, "cache_read_input_tokens": 5 } }
    }));
    let big_result = result("r1", "toolu_w", &"r".repeat(177_184), None, CLAUDE_SECOND);
    let inner = call("i1", "toolu_inner", Some("toolu_agent"), "sub-agent-own-id");
    let inner_result = result(
        "i2",
        "toolu_inner",
        "ok",
        Some("toolu_agent"),
        "sub-agent-own-id",
    );
    let compact = claude_line(json!({
        "type": "system", "subtype": "compact_boundary", "uuid": "c1", "session_id": CLAUDE_SECOND,
        "compact_metadata": { "trigger": "auto", "pre_tokens": 167_000, "post_tokens": 12_400 }
    }));
    let end = claude_line(json!({
        "type": "result", "subtype": "success", "is_error": false, "uuid": "e1",
        "session_id": CLAUDE_SECOND, "usage": { "input_tokens": 310, "output_tokens": 120_050 }
    }));
    let noise = claude_line(json!({
        "type": "stream_event", "session_id": CLAUDE_SECOND,
        "event": { "type": "content_block_delta", "delta": { "type": "text_delta", "text": "a" } }
    }));

    feed_sent(&mut writer, S1, &prompt, vec![part("owner", None)], 5_000);
    for (n, raw) in [
        &init,
        &noise,
        &write,
        &noise,
        &big_result,
        &inner,
        &inner_result,
        &compact,
        &end,
    ]
    .into_iter()
    .enumerate()
    {
        feed(&mut writer, S1, Direction::In, raw, 5_001 + n as i64);
    }
    assert_eq!(
        writer.flush(&conn).unwrap(),
        8,
        "the two partial deltas are not logged"
    );

    let page = read_after(&conn, S1, 0, 100).unwrap();
    let kinds: Vec<&str> = page.events.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec![
            "user_prompt",
            "system",
            "tool_call",
            "tool_result",
            "tool_call",
            "tool_result",
            "compaction",
            "usage"
        ]
    );
    let seqs: Vec<i64> = page.events.iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (1..=8).collect::<Vec<i64>>());
    assert!(page
        .events
        .iter()
        .all(|e| e.at_ms >= 5_000 && !e.at_source.is_empty()));
    assert!(page
        .events
        .iter()
        .all(|e| !e.provider_session_id.is_empty()));

    // What Watchman sent is attributed to the agent session known then; the init names the new one.
    assert_eq!(page.events[0].direction, "out");
    assert_eq!(page.events[0].provider_session_id, CLAUDE_FIRST);
    assert_eq!(page.events[1].provider_session_id, CLAUDE_SECOND);
    assert_eq!(page.events[0].payload, prompt);

    assert_eq!(page.events[2].payload, write);
    assert_eq!(page.events[2].input_tokens, Some(300));
    assert_eq!(page.events[2].output_tokens, Some(120_000));
    assert_eq!(page.events[2].cache_read_tokens, Some(5));
    assert_eq!(page.events[2].model.as_deref(), Some("claude-test-model"));
    assert_eq!(page.events[3].payload, big_result);
    assert_eq!(page.events[3].tool_use_id.as_deref(), Some("toolu_w"));

    // A sub-agent's lines keep the parent and stay under the conversation's own session id.
    assert_eq!(
        page.events[4].parent_tool_use_id.as_deref(),
        Some("toolu_agent")
    );
    assert_eq!(
        page.events[5].parent_tool_use_id.as_deref(),
        Some("toolu_agent")
    );
    assert_eq!(page.events[4].provider_session_id, CLAUDE_SECOND);

    let stored: Value = serde_json::from_str(&page.events[6].payload).unwrap();
    assert_eq!(stored["compact_metadata"]["pre_tokens"], 167_000);
    assert_eq!(stored["compact_metadata"]["post_tokens"], 12_400);

    // The events of one agent session are found without reading the rest.
    let first_session: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM session_events WHERE provider_session_id = ?1",
            [CLAUDE_FIRST],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(first_session, 1);
}

/// The case a live chat showed: tool calls the window's display never rendered. Calls made by
/// sub-agents under a parent the window had forgotten, calls after a compaction, and calls in
/// a stream with a line that is not JSON in it are all in the log, each once.
/// FAILS if the log holds fewer tool calls than the stream made (51 here: 13 by the agent
/// itself, 38 by sub-agents), or any result is not tied to its call.
#[test]
fn every_tool_call_in_a_stream_is_logged() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, S1, 1, Some(CLAUDE_FIRST));

    let mut calls = 0;
    for n in 0..13 {
        let id = format!("toolu_main_{n}");
        feed(
            &mut writer,
            S1,
            Direction::In,
            &call(&format!("m{n}"), &id, None, CLAUDE_FIRST),
            10 + n,
        );
        feed(
            &mut writer,
            S1,
            Direction::In,
            &result(&format!("mr{n}"), &id, "done", None, CLAUDE_FIRST),
            10 + n,
        );
        calls += 1;
    }
    feed(
        &mut writer,
        S1,
        Direction::In,
        "warning printed outside the stream",
        30,
    );
    for n in 0..38 {
        let id = format!("toolu_sub_{n}");
        // The parent is a background agent started in an earlier turn.
        let parent = if n % 2 == 0 {
            "toolu_agent_old"
        } else {
            "toolu_agent_new"
        };
        feed(
            &mut writer,
            S1,
            Direction::In,
            &call(&format!("s{n}"), &id, Some(parent), "sub-id"),
            40 + n,
        );
        feed(
            &mut writer,
            S1,
            Direction::In,
            &result(&format!("sr{n}"), &id, "ok", Some(parent), "sub-id"),
            40 + n,
        );
        calls += 1;
    }
    assert_eq!(calls, 51);
    writer.flush(&conn).unwrap();

    let page = read_after(&conn, S1, 0, 500).unwrap();
    let call_rows: Vec<&StoredEvent> = page
        .events
        .iter()
        .filter(|e| e.kind == "tool_call")
        .collect();
    assert_eq!(call_rows.len(), 51);
    let results = page
        .events
        .iter()
        .filter(|e| e.kind == "tool_result")
        .count();
    assert_eq!(results, 51);
    assert_eq!(
        call_rows
            .iter()
            .filter(|e| e.parent_tool_use_id.is_some())
            .count(),
        38
    );
    assert!(page.events.iter().any(|e| e.kind == "other"));
}

/// Lines of a session nobody asked to log are ignored, and a newer start of the same session
/// is not undone by the end of the older one's output.
/// FAILS if an unregistered session is logged, or a stale `Forget` ends the newer registration.
#[test]
fn only_registered_sessions_are_logged_and_a_stale_end_does_not_unregister() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    let raw = call("u1", "toolu_1", None, CLAUDE_FIRST);
    feed(&mut writer, S2, Direction::In, &raw, 1);
    assert!(writer.pending.is_empty());

    register(&mut writer, S1, 1, None);
    register(&mut writer, S1, 2, None);
    writer.handle(Msg::Forget {
        session_id: S1.to_string(),
        token: 1,
    });
    feed(&mut writer, S1, Direction::In, &raw, 2);
    assert_eq!(writer.pending.len(), 1);
    writer.handle(Msg::Forget {
        session_id: S1.to_string(),
        token: 2,
    });
    feed(
        &mut writer,
        S1,
        Direction::In,
        &call("u2", "toolu_2", None, CLAUDE_FIRST),
        3,
    );
    assert_eq!(writer.pending.len(), 1);
    writer.flush(&conn).unwrap();
    assert_eq!(count(&conn, "session_events", S2), 0);
}

/// A write that fails keeps its events for the next attempt, and whoever asked to be told gets
/// told either way.
/// FAILS if a failed write drops the events, or a flush request is left waiting.
#[test]
fn a_failed_write_keeps_the_events_and_flush_is_answered() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    register(&mut writer, S1, 1, Some(CLAUDE_FIRST));
    feed(
        &mut writer,
        S1,
        Direction::In,
        &call("u1", "toolu_1", None, CLAUDE_FIRST),
        1,
    );
    let (ack, acked) = mpsc::channel();
    writer.handle(Msg::Flush(ack));
    assert!(writer.flush_requested());

    conn.execute_batch("ALTER TABLE session_events RENAME TO session_events_away;")
        .unwrap();
    assert!(writer.flush(&conn).is_err());
    assert!(acked.try_recv().is_ok());
    assert_eq!(writer.pending.len(), 1);

    conn.execute_batch("ALTER TABLE session_events_away RENAME TO session_events;")
        .unwrap();
    assert_eq!(writer.flush(&conn).unwrap(), 1);
    assert!(writer.pending.is_empty());
    assert_eq!(count(&conn, "session_events", S1), 1);
}

/// A hand-off the window notes is stored as Watchman's own record, with a time, between the
/// stream's lines.
/// FAILS if the note is dropped or loses its kind or its agent session.
#[test]
fn a_note_is_stored_as_a_handoff() {
    let store = store();
    let conn = store.lock_conn().unwrap();
    let mut writer = Writer::new();
    let payload = json!({ "from": "claude", "to": "codex" }).to_string();
    let mut draft = EventDraft::new(kind::HANDOFF, Direction::App, 9_000, &payload);
    draft.provider_session_id = Some(CLAUDE_FIRST.to_string());
    writer.handle(Msg::Note(Box::new(NewEvent {
        session_id: S1.to_string(),
        agent: "claude".to_string(),
        draft,
    })));
    writer.flush(&conn).unwrap();
    let page = read_after(&conn, S1, 0, 10).unwrap();
    assert_eq!(page.events.len(), 1);
    assert_eq!(page.events[0].kind, "handoff");
    assert_eq!(page.events[0].direction, "app");
    assert_eq!(page.events[0].at_ms, 9_000);
    assert_eq!(page.events[0].provider_session_id, CLAUDE_FIRST);
    assert_eq!(page.events[0].payload, payload);
}
