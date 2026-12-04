// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The Agent Client Protocol's lines through the real classifier (`session_events_acp.rs`), as
//! every agent that speaks it sends them. Every line is made up in the shape the providers read
//! (`antigravityProtocol.ts` `eventsFromAcpUpdate`), never copied from a real conversation.

use super::classify as classify_with;
use crate::session_events::{kind, Direction, EventDraft, PromptPart};
use crate::session_events_common::LineState;
use serde_json::{json, Value};

const SESSION: &str = "acp-session-1";
const OTHER_SESSION: &str = "acp-session-2";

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

fn update(session: &str, body: Value) -> Value {
    json!({ "jsonrpc": "2.0", "method": "session/update", "params": { "sessionId": session, "update": body } })
}

fn chunk(session: &str, update_kind: &str, text: &str) -> Value {
    update(
        session,
        json!({ "sessionUpdate": update_kind, "content": { "type": "text", "text": text } }),
    )
}

fn state_in_session() -> LineState {
    LineState {
        session: Some(SESSION.to_string()),
        ..LineState::default()
    }
}

/// A turn: the session opens, the reply and its reasoning stream as chunks (the only record ACP
/// has of them), a tool runs with a 200,000-character result, the turn closes with usage, and a
/// later turn fails. Each is classified, the chunks keep their text and order, the big result is
/// stored whole.
/// FAILS if a kind is wrong, a chunk is dropped or counted as a finished message, or the payload
/// is not the line.
#[test]
fn a_turn_is_classified_and_its_chunks_are_all_kept_in_order() {
    let mut state = LineState::default();

    let created = one(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 2, "result": { "sessionId": SESSION } }),
    );
    assert_eq!(created.kind, kind::SYSTEM);
    assert_eq!(created.provider_session_id.as_deref(), Some(SESSION));

    state.session = Some(SESSION.to_string());
    let chunks: Vec<EventDraft> = ["Hel", "lo ", "there"]
        .iter()
        .map(|text| one(&mut state, chunk(SESSION, "agent_message_chunk", text)))
        .collect();
    assert!(chunks.iter().all(|c| c.kind == kind::ASSISTANT_DELTA));
    assert!(
        chunks.iter().all(|c| c.event_uid.is_none()),
        "ACP puts no id on an event"
    );
    assert!(chunks.iter().all(|c| c.parent_tool_use_id.is_none()));
    let joined: String = chunks
        .iter()
        .map(|c| {
            let rec: Value = serde_json::from_str(&c.payload).unwrap();
            rec["params"]["update"]["content"]["text"]
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
    assert_eq!(
        joined, "Hello there",
        "the chunks in order are the whole reply"
    );

    let thought = one(&mut state, chunk(SESSION, "agent_thought_chunk", "hmm"));
    assert_eq!(thought.kind, kind::REASONING_DELTA);
    let whole = one(&mut state, chunk(SESSION, "agent_message", "all at once"));
    assert_eq!(whole.kind, kind::ASSISTANT_TEXT);

    let with_id = one(
        &mut state,
        update(
            SESSION,
            json!({ "sessionUpdate": "agent_message_chunk", "messageId": "m-7", "content": { "type": "text", "text": "x" } }),
        ),
    );
    assert_eq!(with_id.message_id.as_deref(), Some("m-7"));

    let call = one(
        &mut state,
        update(
            SESSION,
            json!({ "sessionUpdate": "tool_call", "toolCallId": "tc-1", "title": "Run ls", "kind": "execute", "status": "pending" }),
        ),
    );
    assert_eq!(call.kind, kind::TOOL_CALL);
    assert_eq!(call.tool_use_id.as_deref(), Some("tc-1"));
    let running = one(
        &mut state,
        update(
            SESSION,
            json!({ "sessionUpdate": "tool_call_update", "toolCallId": "tc-1", "status": "in_progress" }),
        ),
    );
    assert_eq!(running.kind, kind::TOOL_CALL);

    let big = "y".repeat(200_000);
    let raw = line(update(
        SESSION,
        json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "tc-1", "status": "completed",
            "content": [{ "type": "content", "content": { "type": "text", "text": big } }]
        }),
    ));
    let done = classify_with(Direction::In, &raw, 5_000, &[], &mut state).remove(0);
    assert_eq!(done.kind, kind::TOOL_RESULT);
    assert_eq!(done.tool_use_id.as_deref(), Some("tc-1"));
    assert_eq!(done.payload, raw, "the whole line is the payload");
    assert!(done.payload.len() > 200_000);

    let closed = one(
        &mut state,
        json!({
            "jsonrpc": "2.0", "id": 4,
            "result": { "stopReason": "end_turn", "usage": { "inputTokens": 90, "outputTokens": 12, "cachedReadTokens": 30 } }
        }),
    );
    assert_eq!(closed.kind, kind::USAGE);
    assert_eq!(
        (
            closed.usage.input,
            closed.usage.output,
            closed.usage.cache_read
        ),
        (Some(90), Some(12), Some(30))
    );

    let cancelled = one(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 5, "result": { "stopReason": "cancelled" } }),
    );
    assert_eq!(cancelled.kind, kind::INTERRUPT);
    let refused = one(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 6, "result": { "stopReason": "refusal" } }),
    );
    assert_eq!(refused.kind, kind::ERROR);
    let failed = one(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 7, "error": { "code": -32000, "message": "no" } }),
    );
    assert_eq!(failed.kind, kind::ERROR);

    let stamped = one(
        &mut state,
        update(
            SESSION,
            json!({ "sessionUpdate": "agent_message_chunk", "timestamp": "2023-11-14T22:13:20Z", "content": { "type": "text", "text": "t" } }),
        ),
    );
    assert_eq!(stamped.at_source, "stream");
    assert_eq!(stamped.at_ms, 1_700_000_000_000);
    assert_eq!(
        whole.at_source, "received",
        "a line with no time takes the time it was received"
    );
    assert_eq!(whole.at_ms, 5_000);
}

/// Loading a session makes the agent send its history again; between the request and its answer
/// every update is `replay`, so a resumed chat does not log its old reply as new, and after the
/// answer the same kind of update is the agent speaking again.
/// FAILS if history is stored as fresh text, or the first reply after a load is taken for history.
#[test]
fn history_sent_while_a_session_loads_is_replay() {
    let mut state = LineState::default();
    let load = sent(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 11, "method": "session/load", "params": { "sessionId": SESSION, "cwd": "/repo" } }),
        &[],
    );
    assert_eq!(load[0].kind, kind::SYSTEM);
    assert_eq!(load[0].provider_session_id.as_deref(), Some(SESSION));

    let old_reply = one(
        &mut state,
        chunk(SESSION, "agent_message_chunk", "yesterday's answer"),
    );
    assert_eq!(old_reply.kind, kind::REPLAY);
    let old_prompt = one(
        &mut state,
        chunk(SESSION, "user_message_chunk", "yesterday's question"),
    );
    assert_eq!(old_prompt.kind, kind::REPLAY);
    let old_payload: Value = serde_json::from_str(&old_reply.payload).unwrap();
    assert_eq!(
        old_payload["params"]["update"]["content"]["text"], "yesterday's answer",
        "kept whole"
    );

    let loaded = one(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 11, "result": {} }),
    );
    assert_eq!(loaded.kind, kind::SYSTEM);
    let fresh = one(&mut state, chunk(SESSION, "agent_message_chunk", "today"));
    assert_eq!(fresh.kind, kind::ASSISTANT_DELTA);

    // The owner's words echoed outside a load are an echo, never a prompt.
    let echo = one(
        &mut state,
        chunk(SESSION, "user_message_chunk", "fix the build"),
    );
    assert_eq!(echo.kind, kind::REPLAY);
}

/// An update that names another session is a sub-agent's, and says so.
/// FAILS if a sub-agent's row looks like the chat's own, or the chat's own row has a parent.
#[test]
fn a_sub_agents_update_names_its_session() {
    let mut state = state_in_session();
    let own = one(&mut state, chunk(SESSION, "agent_message_chunk", "a"));
    assert_eq!(own.parent_tool_use_id, None);
    let child = one(&mut state, chunk(OTHER_SESSION, "agent_message_chunk", "b"));
    assert_eq!(child.kind, kind::ASSISTANT_DELTA);
    assert_eq!(child.parent_tool_use_id.as_deref(), Some(OTHER_SESSION));
}

/// What Watchman sends is a prompt only by its marks (the owner's words are the owner's, what it
/// added is automated, an unmarked write is automated); a steer is a prompt too; a compaction is
/// Watchman's; an answer to a permission or a question carries who decided; a cancel is an
/// interrupt.
/// FAILS if any text Watchman added is a user prompt, or an unmarked write is taken for the owner's.
#[test]
fn sent_lines_carry_who_wrote_or_decided_them() {
    let mut state = state_in_session();
    let prompt = |text: &str| {
        json!({ "jsonrpc": "2.0", "id": 21, "method": "session/prompt",
                "params": { "sessionId": SESSION, "prompt": [{ "type": "text", "text": text }] } })
    };

    let owner = sent(&mut state, prompt("fix the build"), &[mark("owner", None)]);
    assert_eq!(
        (owner[0].kind, owner[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("owner"))
    );
    assert_eq!(owner[0].provider_session_id.as_deref(), Some(SESSION));

    let packet = "<memory>the record</memory>\n\n";
    let words = "now add a test";
    let mixed = sent(
        &mut state,
        prompt(&format!("{packet}{words}")),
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

    let unmarked = sent(&mut state, prompt("who knows"), &[]);
    assert_eq!(
        (unmarked[0].kind, unmarked[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:unmarked"))
    );

    let steer = sent(
        &mut state,
        json!({ "jsonrpc": "2.0", "method": "_session/steer", "params": { "sessionId": SESSION, "prompt": [] } }),
        &[mark("owner", None)],
    );
    assert_eq!(
        (steer[0].kind, steer[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("owner"))
    );

    let compact = sent(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 22, "method": "_x.ai/compact_conversation", "params": { "sessionId": SESSION } }),
        &[mark("automated:compaction", None)],
    );
    assert_eq!(
        (compact[0].kind, compact[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:compaction"))
    );

    for who in ["owner", "proxy"] {
        let answer = sent(
            &mut state,
            json!({ "jsonrpc": "2.0", "id": 30, "result": { "outcome": { "outcome": "selected", "optionId": "allow-once" } } }),
            &[mark(who, None)],
        );
        assert_eq!(
            (answer[0].kind, answer[0].origin.as_deref()),
            (kind::SYSTEM, Some(who))
        );
    }
    let automatic = sent(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 31, "result": { "outcome": { "outcome": "selected", "optionId": "allow-once" } } }),
        &[],
    );
    assert_eq!(
        automatic[0].origin, None,
        "an answer nobody named has no origin"
    );

    let stop = sent(
        &mut state,
        json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": SESSION } }),
        &[],
    );
    assert_eq!(stop[0].kind, kind::INTERRUPT);
}

/// What the agent asks Watchman to decide is a row too, with the tool call it is about.
/// FAILS if a permission request is dropped or loses its tool call id.
#[test]
fn a_permission_request_is_kept_with_its_tool_call() {
    let mut state = state_in_session();
    let asked = one(
        &mut state,
        json!({
            "jsonrpc": "2.0", "id": 40, "method": "session/request_permission",
            "params": { "sessionId": SESSION, "toolCall": { "toolCallId": "tc-9" }, "options": [{ "optionId": "allow-once" }] }
        }),
    );
    assert_eq!(asked.kind, kind::SYSTEM);
    assert_eq!(asked.tool_use_id.as_deref(), Some("tc-9"));
}

/// A line that is not an ACP line is still what the agent printed.
/// FAILS if text on the agent's output is lost.
#[test]
fn text_that_is_not_json_is_kept_as_other() {
    let mut state = LineState::default();
    let drafts = classify_with(
        Direction::In,
        "warming up the model",
        5_000,
        &[],
        &mut state,
    );
    assert_eq!(
        (drafts[0].kind, drafts[0].payload.as_str()),
        (kind::OTHER, "warming up the model")
    );
    assert!(classify_with(Direction::In, "   ", 5_000, &[], &mut state).is_empty());
}
