// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Antigravity's `agy` CLI stream-json lines through the real classifier
//! (`session_events_agy.rs`), and the hand-off of its ACP server's lines to the ACP classifier.
//! Every line is made up in the shape `antigravityCliProtocol.ts` reads, never copied from a real
//! conversation.

use super::classify as classify_with;
use crate::session_events::{kind, Direction, EventDraft, PromptPart};
use crate::session_events_common::LineState;
use serde_json::{json, Value};

const CONVERSATION: &str = "a75f353c-901a-49bc-86f6-2b6e9f52eeb1";

fn line(value: Value) -> String {
    value.to_string()
}

fn received(state: &mut LineState, value: Value) -> EventDraft {
    let mut drafts = classify_with(Direction::In, &line(value), 5_000, &[], state);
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

fn user_line(text: &str) -> Value {
    json!({ "event": "user", "message": { "content": text } })
}

fn step(index: i64, state: &str, step_type: &str, extra: Value) -> Value {
    let mut body = json!({ "conversation_id": CONVERSATION, "step_index": index, "state": state, "step_type": step_type });
    if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
        for (key, value) in extra {
            body.insert(key.clone(), value.clone());
        }
    }
    json!({ "event": "step_update", "step_update": body })
}

/// A turn: the prompt goes in, the reply streams as fragments, a tool starts and ends, the
/// result closes the turn with the whole reply and the tokens. Fragments, the tool's two rows
/// and the result share the turn's ids, and the big tool output is stored whole.
/// FAILS if a kind is wrong, the turn is not numbered, a fragment is dropped, or the payload is
/// not the line.
#[test]
fn a_turn_is_classified_numbered_and_its_text_kept_both_ways() {
    let mut state = LineState::default();

    let prompt = sent(&mut state, user_line("ping"), &[mark("owner", None)]);
    assert_eq!(
        (prompt[0].kind, prompt[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("owner"))
    );
    assert_eq!(state.turn, 1);

    let init = received(
        &mut state,
        json!({ "event": "init", "conversation_id": CONVERSATION }),
    );
    assert_eq!(init.kind, kind::SYSTEM);
    assert_eq!(init.provider_session_id.as_deref(), Some(CONVERSATION));

    let first = received(
        &mut state,
        step(2, "ACTIVE", "agent_response", json!({ "text_delta": "po" })),
    );
    let second = received(
        &mut state,
        step(2, "DONE", "agent_response", json!({ "text_delta": "ng\n" })),
    );
    assert_eq!(
        (first.kind, second.kind),
        (kind::ASSISTANT_DELTA, kind::ASSISTANT_DELTA)
    );
    assert_eq!(first.message_id.as_deref(), Some("agy-turn-1"));
    assert_eq!(first.event_uid, None);
    assert_eq!(first.provider_session_id.as_deref(), Some(CONVERSATION));

    let call = received(
        &mut state,
        step(
            3,
            "ACTIVE",
            "tool",
            json!({ "tool_info": { "name": "run_command", "parameters": { "CommandLine": "ls" } } }),
        ),
    );
    assert_eq!(call.kind, kind::TOOL_CALL);
    assert_eq!(call.tool_use_id.as_deref(), Some("agy-1-3"));

    let big = "z".repeat(200_000);
    let raw = line(step(
        3,
        "DONE",
        "tool",
        json!({ "tool_info": { "name": "run_command", "output": big } }),
    ));
    let result_row = classify_with(Direction::In, &raw, 5_000, &[], &mut state).remove(0);
    assert_eq!(result_row.kind, kind::TOOL_RESULT);
    assert_eq!(
        result_row.tool_use_id.as_deref(),
        Some("agy-1-3"),
        "the call and its result share an id"
    );
    assert_eq!(result_row.payload, raw);
    assert!(result_row.payload.len() > 200_000);
    let failed_tool = received(
        &mut state,
        step(
            4,
            "ERROR",
            "tool",
            json!({ "tool_info": { "name": "view_file", "error": "no such file" } }),
        ),
    );
    assert_eq!(failed_tool.kind, kind::TOOL_RESULT);

    let result = received(
        &mut state,
        json!({
            "event": "result", "timestamp": 1_700_000_000,
            "result": {
                "conversation_id": CONVERSATION, "status": "SUCCESS", "response": "pong\n",
                "usage": { "input_tokens": 10, "output_tokens": 3, "cache_read_tokens": 7 }
            }
        }),
    );
    assert_eq!(result.kind, kind::USAGE);
    assert_eq!(
        result.message_id.as_deref(),
        Some("agy-turn-1"),
        "the result and its fragments share the turn"
    );
    assert_eq!(
        (
            result.usage.input,
            result.usage.output,
            result.usage.cache_read
        ),
        (Some(10), Some(3), Some(7))
    );
    assert_eq!(
        (result.at_ms, result.at_source),
        (1_700_000_000_000, "stream")
    );
    assert!(
        result.payload.contains("pong"),
        "the whole reply is in the result"
    );
    assert_eq!(first.at_ms, 5_000);
}

/// A turn that failed or was stopped says so, and the next prompt starts the next turn.
/// FAILS if a failure or a stop is taken for a normal end, or the turns are not counted apart.
#[test]
fn failures_and_stops_are_told_apart_and_turns_are_counted() {
    let mut state = LineState::default();
    sent(&mut state, user_line("one"), &[]);
    let failed = received(
        &mut state,
        json!({ "event": "result", "result": { "status": "ERROR", "error": "quota" } }),
    );
    assert_eq!(failed.kind, kind::ERROR);
    sent(&mut state, user_line("two"), &[]);
    let stopped = received(
        &mut state,
        json!({ "event": "result", "result": { "status": "CANCELED" } }),
    );
    assert_eq!(stopped.kind, kind::INTERRUPT);
    assert_eq!(stopped.message_id.as_deref(), Some("agy-turn-2"));
}

/// A step that announces sub-agents is one, and what Watchman sends is a prompt only by its marks
/// (`/compact` is Watchman's, an unmarked write is automated).
/// FAILS if a sub-agent step is a tool call, or an unmarked or Watchman-written line is the owner's.
#[test]
fn sub_agents_and_sent_lines_are_marked() {
    let mut state = LineState::default();
    let sub = received(
        &mut state,
        step(
            5,
            "ACTIVE",
            "tool",
            json!({ "subagent_info": { "subagents": [{ "type_name": "explore", "conversation_id": "sub-1" }] } }),
        ),
    );
    assert_eq!(sub.kind, kind::SUBAGENT);

    let compact = sent(
        &mut state,
        user_line("/compact"),
        &[mark("automated:compaction", None)],
    );
    assert_eq!(
        (compact[0].kind, compact[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:compaction"))
    );
    let unmarked = sent(&mut state, user_line("who knows"), &[]);
    assert_eq!(
        (unmarked[0].kind, unmarked[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:unmarked"))
    );
    let packet = "<memory>x</memory>\n\n";
    let split = sent(
        &mut state,
        user_line(&format!("{packet}hello")),
        &[
            mark("automated:memory_packet", Some(packet)),
            mark("owner", Some("hello")),
        ],
    );
    assert_eq!(
        (split[0].origin.as_deref(), split[1].origin.as_deref()),
        (Some("automated:memory_packet"), Some("owner"))
    );
    assert_eq!(split[1].kind, kind::USER_PROMPT);
}

/// Antigravity's ACP server sends JSON-RPC lines, which go to the ACP classifier under the same
/// agent name.
/// FAILS if an ACP line is read as the CLI's, or an ACP prompt loses its marks.
#[test]
fn the_acp_servers_lines_are_handed_to_the_acp_classifier() {
    let mut state = LineState::default();
    let chunk = received(
        &mut state,
        json!({ "jsonrpc": "2.0", "method": "session/update",
                "params": { "sessionId": "s", "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "hi" } } } }),
    );
    assert_eq!(chunk.kind, kind::ASSISTANT_DELTA);
    let prompt = sent(
        &mut state,
        json!({ "jsonrpc": "2.0", "id": 3, "method": "session/prompt", "params": { "sessionId": "s", "prompt": [] } }),
        &[mark("owner", None)],
    );
    assert_eq!(
        (prompt[0].kind, prompt[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("owner"))
    );
    assert_eq!(state.turn, 0, "only the CLI's lines number turns");
}
