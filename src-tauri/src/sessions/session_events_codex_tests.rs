// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Codex's app-server lines through the real classifier (`session_events_codex.rs`). Every line
//! is made up in the shape `codexProtocol.ts` reads, never copied from a real conversation.

use super::classify as classify_with;
use crate::session_events::{append, kind, Direction, EventDraft, NewEvent, PromptPart};
use crate::session_events_common::LineState;
use crate::session_store::SessionStore;
use serde_json::{json, Value};

const THREAD: &str = "00000000-0000-4000-8000-0000000000c1";
const CHILD_THREAD: &str = "00000000-0000-4000-8000-0000000000c2";

fn line(value: Value) -> String {
    value.to_string()
}

fn received(state: &mut LineState, value: Value) -> Vec<EventDraft> {
    classify_with(Direction::In, &line(value), 5_000, &[], state)
}

fn one(state: &mut LineState, value: Value) -> EventDraft {
    let mut drafts = received(state, value);
    assert_eq!(drafts.len(), 1, "one line is one event");
    drafts.remove(0)
}

fn sent(state: &mut LineState, value: Value, marks: &[PromptPart]) -> Vec<EventDraft> {
    classify_with(Direction::Out, &line(value), 6_000, marks, state)
}

fn mark(origin: &str, text: Option<&str>) -> PromptPart {
    PromptPart {
        origin: origin.to_string(),
        text: text.map(str::to_string),
    }
}

fn notification(method: &str, params: Value) -> Value {
    json!({ "method": method, "params": params })
}

fn state_in_thread() -> LineState {
    LineState {
        session: Some(THREAD.to_string()),
        ..LineState::default()
    }
}

/// A turn through the classifier: the thread opens, a reply streams and finishes, a command runs
/// with a 200,000-character result, usage is read, a turn fails. Each is classified, has an id
/// where Codex gives one and a time, and the big result is stored whole.
/// FAILS if a kind is wrong, an item's id or time is lost, or the payload is not the line.
#[test]
fn a_turn_is_classified_with_ids_times_and_a_big_result_whole() {
    let mut state = LineState::default();

    let opened = one(
        &mut state,
        json!({ "id": 2, "result": { "thread": { "id": THREAD, "turns": [] } } }),
    );
    assert_eq!(opened.kind, kind::SYSTEM);
    assert_eq!(opened.provider_session_id.as_deref(), Some(THREAD));

    state.session = Some(THREAD.to_string());
    let delta = one(
        &mut state,
        notification(
            "item/agentMessage/delta",
            json!({ "threadId": THREAD, "itemId": "msg_1", "delta": "Hel" }),
        ),
    );
    assert_eq!(delta.kind, kind::ASSISTANT_DELTA);
    assert_eq!(delta.message_id.as_deref(), Some("msg_1"));
    assert_eq!(delta.event_uid, None, "a delta has no id of its own");
    assert_eq!(delta.at_source, "received");
    assert_eq!(delta.at_ms, 5_000);

    let finished = one(
        &mut state,
        notification(
            "item/completed",
            json!({
                "threadId": THREAD,
                "turnId": "turn_1",
                "item": { "type": "agentMessage", "id": "msg_1", "text": "Hello there", "completedAt": 1_700_000_000 }
            }),
        ),
    );
    assert_eq!(finished.kind, kind::ASSISTANT_TEXT);
    assert_eq!(finished.message_id.as_deref(), Some("msg_1"));
    assert_eq!(finished.event_uid.as_deref(), Some("item:msg_1:completed"));
    assert_eq!(finished.at_ms, 1_700_000_000_000);
    assert_eq!(finished.at_source, "stream");

    let reasoning_delta = one(
        &mut state,
        notification(
            "item/reasoning/summaryTextDelta",
            json!({ "threadId": THREAD, "itemId": "rs_1", "delta": "thinking" }),
        ),
    );
    assert_eq!(reasoning_delta.kind, kind::REASONING_DELTA);
    let reasoning = one(
        &mut state,
        notification(
            "item/completed",
            json!({ "threadId": THREAD, "item": { "type": "reasoning", "id": "rs_1", "summary": ["thinking hard"] } }),
        ),
    );
    assert_eq!(reasoning.kind, kind::REASONING);

    let call = one(
        &mut state,
        notification(
            "item/started",
            json!({ "threadId": THREAD, "item": { "type": "commandExecution", "id": "cmd_1", "command": "ls" } }),
        ),
    );
    assert_eq!(call.kind, kind::TOOL_CALL);
    assert_eq!(call.tool_use_id.as_deref(), Some("cmd_1"));
    assert_eq!(call.event_uid.as_deref(), Some("item:cmd_1:started"));

    let output_delta = one(
        &mut state,
        notification(
            "item/commandExecution/outputDelta",
            json!({ "threadId": THREAD, "itemId": "cmd_1", "delta": "a.txt\n" }),
        ),
    );
    assert_eq!(output_delta.kind, kind::TOOL_RESULT_DELTA);
    assert_eq!(output_delta.tool_use_id.as_deref(), Some("cmd_1"));

    let big = "x".repeat(200_000);
    let raw = line(notification(
        "item/completed",
        json!({
            "threadId": THREAD,
            "item": { "type": "commandExecution", "id": "cmd_1", "aggregatedOutput": big, "status": "completed" }
        }),
    ));
    let result = classify_with(Direction::In, &raw, 5_000, &[], &mut state).remove(0);
    assert_eq!(result.kind, kind::TOOL_RESULT);
    assert_eq!(result.tool_use_id.as_deref(), Some("cmd_1"));
    assert_eq!(result.event_uid.as_deref(), Some("item:cmd_1:completed"));
    assert_eq!(result.payload, raw, "the whole line is the payload");
    assert!(result.payload.len() > 200_000);

    let usage = |state: &mut LineState| {
        one(
            state,
            notification(
                "thread/tokenUsage/updated",
                json!({
                    "threadId": THREAD,
                    "turnId": "turn_1",
                    "tokenUsage": {
                        "last": { "inputTokens": 100, "cachedInputTokens": 40, "outputTokens": 20, "totalTokens": 120 },
                        "total": { "totalTokens": 120 }
                    }
                }),
            ),
        )
    };
    let first = usage(&mut state);
    assert_eq!(first.kind, kind::USAGE);
    assert_eq!(first.message_id.as_deref(), Some("turn_1"));
    assert_eq!(
        (
            first.usage.input,
            first.usage.output,
            first.usage.cache_read
        ),
        (Some(100), Some(20), Some(40))
    );
    let repeated = usage(&mut state);
    assert_eq!(
        repeated.kind,
        kind::USAGE,
        "a repeated reading is still kept"
    );
    assert_eq!(repeated.usage.input, None, "but it counts for nothing");

    let failed = one(
        &mut state,
        notification(
            "turn/completed",
            json!({ "threadId": THREAD, "turn": { "id": "turn_1", "status": "failed" } }),
        ),
    );
    assert_eq!(failed.kind, kind::ERROR);
    assert_eq!(failed.event_uid.as_deref(), Some("turn:turn_1:completed"));
    let error = one(
        &mut state,
        notification("error", json!({ "error": { "message": "boom" } })),
    );
    assert_eq!(error.kind, kind::ERROR);
    let aborted = one(
        &mut state,
        notification(
            "turn/aborted",
            json!({ "threadId": THREAD, "turnId": "turn_2" }),
        ),
    );
    assert_eq!(aborted.kind, kind::INTERRUPT);
}

/// What Codex echoes of the prompt, its own sub-agents' threads, and a resumed thread's history
/// are not the owner's new words and not the chat's own thread.
/// FAILS if an echoed prompt is a prompt, a sub-agent's row has no thread id, or the chat's own
/// row has one.
#[test]
fn echoes_sub_agents_and_resumed_history_are_marked() {
    let mut state = state_in_thread();
    let echo = one(
        &mut state,
        notification(
            "item/completed",
            json!({ "threadId": THREAD, "item": { "type": "userMessage", "id": "um_1", "content": [] } }),
        ),
    );
    assert_eq!(echo.kind, kind::REPLAY);

    let own = one(
        &mut state,
        notification(
            "item/completed",
            json!({ "threadId": THREAD, "item": { "type": "agentMessage", "id": "m1", "text": "a" } }),
        ),
    );
    assert_eq!(own.parent_tool_use_id, None);
    let child = one(
        &mut state,
        notification(
            "item/completed",
            json!({ "threadId": CHILD_THREAD, "item": { "type": "agentMessage", "id": "m2", "text": "b" } }),
        ),
    );
    assert_eq!(child.kind, kind::ASSISTANT_TEXT);
    assert_eq!(child.parent_tool_use_id.as_deref(), Some(CHILD_THREAD));

    let spawned = one(
        &mut state,
        notification(
            "item/started",
            json!({ "threadId": THREAD, "item": { "type": "collabAgentToolCall", "id": "collab_1" } }),
        ),
    );
    assert_eq!(spawned.kind, kind::SUBAGENT);

    let resumed = one(
        &mut LineState::default(),
        json!({ "id": 3, "result": { "thread": { "id": THREAD, "turns": [{ "id": "t0", "items": [] }] } } }),
    );
    assert_eq!(resumed.kind, kind::REPLAY);
    assert_eq!(resumed.provider_session_id.as_deref(), Some(THREAD));
}

/// What Watchman sends is a prompt only by its marks: the owner's own words are the owner's,
/// the memory packet beside them is Watchman's, an unmarked write is automated, a compaction is
/// Watchman's, an answer carries who decided, an interrupt is one.
/// FAILS if any text Watchman added is a user prompt, or an unmarked write is taken for the owner's.
#[test]
fn sent_lines_carry_who_wrote_or_decided_them() {
    let mut state = state_in_thread();
    let turn = |text: &str| json!({ "id": 5, "method": "turn/start", "params": { "threadId": THREAD, "input": [{ "type": "text", "text": text }] } });

    let owner = sent(&mut state, turn("fix the build"), &[mark("owner", None)]);
    assert_eq!(owner.len(), 1);
    assert_eq!(
        (owner[0].kind, owner[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("owner"))
    );
    assert_eq!(owner[0].direction, Direction::Out);
    assert_eq!(owner[0].provider_session_id.as_deref(), Some(THREAD));

    let packet = "<memory>the record</memory>\n\n";
    let words = "now add a test";
    let mixed = sent(
        &mut state,
        turn(&format!("{packet}{words}")),
        &[
            mark("automated:memory_packet", Some(packet)),
            mark("owner", Some(words)),
        ],
    );
    let rows: Vec<(&str, Option<&str>)> = mixed
        .iter()
        .map(|d| (d.kind, d.origin.as_deref()))
        .collect();
    assert_eq!(
        rows,
        vec![
            (kind::AUTOMATED_PROMPT, Some("automated:memory_packet")),
            (kind::USER_PROMPT, Some("owner")),
        ]
    );
    assert_eq!(mixed[1].payload, json!({ "text": words }).to_string());

    let unmarked = sent(&mut state, turn("a write that did not say"), &[]);
    assert_eq!(
        (unmarked[0].kind, unmarked[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:unmarked"))
    );

    let steer = sent(
        &mut state,
        json!({ "id": 6, "method": "turn/steer", "params": { "threadId": THREAD, "expectedTurnId": "t1", "input": [] } }),
        &[mark("proxy", None)],
    );
    assert_eq!(
        (steer[0].kind, steer[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("proxy"))
    );

    let compact = sent(
        &mut state,
        json!({ "id": 7, "method": "thread/compact/start", "params": { "threadId": THREAD } }),
        &[mark("automated:compaction", None)],
    );
    assert_eq!(
        (compact[0].kind, compact[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:compaction"))
    );

    for who in ["owner", "proxy"] {
        let answer = sent(
            &mut state,
            json!({ "id": 9, "result": { "decision": "accept" } }),
            &[mark(who, None)],
        );
        assert_eq!(
            (answer[0].kind, answer[0].origin.as_deref()),
            (kind::SYSTEM, Some(who))
        );
    }
    let nobody = sent(
        &mut state,
        json!({ "id": 9, "result": { "decision": "accept" } }),
        &[],
    );
    assert_eq!(
        nobody[0].origin, None,
        "an answer nobody named has no origin"
    );

    let stop = sent(
        &mut state,
        json!({ "id": 8, "method": "turn/interrupt", "params": { "threadId": THREAD, "turnId": "t1" } }),
        &[],
    );
    assert_eq!(stop[0].kind, kind::INTERRUPT);
}

/// The ids Codex gives make the insert idempotent: the same finished item twice is one row.
/// FAILS if a repeated item is stored twice, or a delta (which has no id) is skipped.
#[test]
fn a_finished_item_seen_twice_is_stored_once_and_deltas_are_all_kept() {
    let store = SessionStore::open_in_memory().unwrap();
    let conn = store.lock_conn().unwrap();
    let mut state = state_in_thread();
    let raw_done = line(notification(
        "item/completed",
        json!({ "threadId": THREAD, "item": { "type": "agentMessage", "id": "msg_9", "text": "done" } }),
    ));
    let raw_delta = line(notification(
        "item/agentMessage/delta",
        json!({ "threadId": THREAD, "itemId": "msg_9", "delta": "d" }),
    ));
    let mut events = Vec::new();
    for raw in [&raw_delta, &raw_delta, &raw_done, &raw_done] {
        for mut draft in classify_with(Direction::In, raw, 1_000, &[], &mut state) {
            draft.provider_session_id = Some(THREAD.to_string());
            events.push(NewEvent {
                session_id: "session-one".to_string(),
                agent: "codex".to_string(),
                draft,
            });
        }
    }
    assert_eq!(
        append(&conn, &events).unwrap(),
        3,
        "two deltas and one finished item"
    );
}
