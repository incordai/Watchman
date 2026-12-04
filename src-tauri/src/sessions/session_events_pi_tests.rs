// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Pi's and Omp's rpc-mode lines through the real classifier (`session_events_pi.rs`). Every line
//! is made up in the shape `piProtocol.ts` reads, never copied from a real conversation.

use super::classify as classify_with;
use crate::session_events::{kind, Direction, EventDraft, PromptPart};
use crate::session_events_common::LineState;
use serde_json::{json, Value};

fn line(value: Value) -> String {
    value.to_string()
}

fn received(value: Value) -> Vec<EventDraft> {
    classify_with(
        Direction::In,
        &line(value),
        5_000,
        &[],
        &mut LineState::default(),
    )
}

fn one(value: Value) -> EventDraft {
    let mut drafts = received(value);
    assert_eq!(drafts.len(), 1, "one line is one event");
    drafts.remove(0)
}

fn sent(value: Value, marks: &[PromptPart]) -> Vec<EventDraft> {
    classify_with(
        Direction::Out,
        &line(value),
        6_000,
        marks,
        &mut LineState::default(),
    )
}

fn mark(origin: &str, text: Option<&str>) -> PromptPart {
    PromptPart {
        origin: origin.to_string(),
        text: text.map(str::to_string),
    }
}

/// A run: the session id comes with the state answer, the owner's prompt is echoed, the reply
/// ends as one message with its usage, a tool call and its result (a 200,000-character output
/// stored whole), a failed message and a stopped one. The token-by-token updates, which repeat
/// the whole message each time, are not stored.
/// FAILS if a kind is wrong, the model, tokens or time are lost, the payload is not the line, or
/// a `message_update` is stored.
#[test]
fn a_run_is_classified_and_streamed_updates_are_left_out() {
    let state = one(
        json!({ "type": "response", "id": "mc_1", "command": "get_state", "success": true, "data": { "sessionId": "pi-session-1" } }),
    );
    assert_eq!(state.kind, kind::SYSTEM);
    assert_eq!(state.provider_session_id.as_deref(), Some("pi-session-1"));
    let rejected = one(
        json!({ "type": "response", "id": "mc_2", "command": "prompt", "success": false, "error": "busy" }),
    );
    assert_eq!(rejected.kind, kind::ERROR);

    let echo = one(
        json!({ "type": "message_end", "message": { "role": "user", "content": [{ "type": "text", "text": "fix it" }] } }),
    );
    assert_eq!(
        echo.kind,
        kind::REPLAY,
        "the owner's words coming back are not a reply"
    );

    for update in ["text_delta", "thinking_delta", "toolcall_delta"] {
        let dropped = received(json!({
            "type": "message_update",
            "assistantMessageEvent": { "type": update, "delta": "x" },
            "message": { "role": "assistant", "content": [] }
        }));
        assert!(
            dropped.is_empty(),
            "{update} repeats the message so far and is not stored"
        );
    }
    assert!(received(
        json!({ "type": "tool_execution_update", "toolCallId": "t1", "partialResult": {} })
    )
    .is_empty());
    assert!(received(json!({ "type": "agent_end", "messages": [] })).is_empty());
    assert!(received(json!({ "type": "turn_end", "message": {}, "toolResults": [] })).is_empty());

    let reply = one(json!({
        "type": "message_end",
        "message": {
            "role": "assistant", "id": "resp_1", "model": "test-model", "timestamp": 1_700_000_000_000i64,
            "content": [{ "type": "thinking", "thinking": "hm" }, { "type": "text", "text": "Done." }],
            "usage": { "input": 120, "output": 30, "cacheRead": 80, "cacheWrite": 10 }, "stopReason": "stop"
        }
    }));
    assert_eq!(reply.kind, kind::ASSISTANT_TEXT);
    assert_eq!(reply.model.as_deref(), Some("test-model"));
    assert_eq!(reply.message_id.as_deref(), Some("resp_1"));
    assert_eq!(
        (
            reply.usage.input,
            reply.usage.output,
            reply.usage.cache_read,
            reply.usage.cache_creation
        ),
        (Some(120), Some(30), Some(80), Some(10))
    );
    assert_eq!(
        (reply.at_ms, reply.at_source),
        (1_700_000_000_000, "stream")
    );
    assert_eq!(reply.event_uid, None);

    let thinking_only = one(
        json!({ "type": "message_end", "message": { "role": "assistant", "content": [{ "type": "thinking", "thinking": "hm" }] } }),
    );
    assert_eq!(thinking_only.kind, kind::REASONING);

    let calling = one(json!({
        "type": "message_end",
        "message": { "role": "assistant", "content": [{ "type": "toolCall", "id": "call_1", "name": "bash", "arguments": { "command": "ls" } }] }
    }));
    assert_eq!(
        (calling.kind, calling.tool_use_id.as_deref()),
        (kind::TOOL_CALL, Some("call_1"))
    );

    let big = "w".repeat(200_000);
    let raw = line(json!({
        "type": "tool_execution_end", "toolCallId": "call_1", "toolName": "bash", "isError": false,
        "result": { "content": [{ "type": "text", "text": big }] }
    }));
    let result =
        classify_with(Direction::In, &raw, 5_000, &[], &mut LineState::default()).remove(0);
    assert_eq!(
        (result.kind, result.tool_use_id.as_deref()),
        (kind::TOOL_RESULT, Some("call_1"))
    );
    assert_eq!(result.payload, raw);
    assert!(result.payload.len() > 200_000);
    let started = one(
        json!({ "type": "tool_execution_start", "toolCallId": "call_1", "toolName": "bash", "args": {} }),
    );
    assert_eq!(
        started.kind,
        kind::SYSTEM,
        "the call was named by the assistant's message"
    );
    let duplicate = one(
        json!({ "type": "message_end", "message": { "role": "toolResult", "toolCallId": "call_1", "content": [] } }),
    );
    assert_eq!(
        duplicate.kind,
        kind::SYSTEM,
        "the result was stored by tool_execution_end"
    );

    let failed = one(
        json!({ "type": "message_end", "message": { "role": "assistant", "content": [], "stopReason": "error", "errorMessage": "quota" } }),
    );
    assert_eq!(failed.kind, kind::ERROR);
    let stopped = one(json!({
        "type": "message_end",
        "message": { "role": "assistant", "content": [{ "type": "text", "text": "partial" }], "stopReason": "aborted" }
    }));
    assert_eq!(
        stopped.kind,
        kind::ASSISTANT_TEXT,
        "a stopped message keeps its partial text"
    );

    let retry = one(json!({ "type": "auto_retry_start", "attempt": 1, "maxAttempts": 3 }));
    assert_eq!(retry.kind, kind::ERROR);
    let compacting = one(json!({ "type": "compaction_start" }));
    assert_eq!(compacting.kind, kind::COMPACTION);
    let settled = one(json!({ "type": "agent_settled" }));
    assert_eq!(settled.kind, kind::SYSTEM);
    let renamed = one(json!({ "type": "session_info_update", "sessionId": "omp-session-2" }));
    assert_eq!(
        renamed.provider_session_id.as_deref(),
        Some("omp-session-2")
    );
    let strange = one(json!({ "type": "something_new" }));
    assert_eq!(strange.kind, kind::OTHER);
}

/// What Watchman sends is a prompt only by its marks (the owner's words are the owner's, what it
/// added is automated, an unmarked write is automated); a steer and a compaction are prompts too;
/// an answer to an extension's question carries who decided; an abort is an interrupt.
/// FAILS if any text Watchman added is a user prompt, or an unmarked write is taken for the owner's.
#[test]
fn sent_lines_carry_who_wrote_or_decided_them() {
    let prompt = |text: &str| json!({ "type": "prompt", "id": "mc_turn_1", "message": text });

    let owner = sent(prompt("fix the build"), &[mark("owner", None)]);
    assert_eq!(
        (owner[0].kind, owner[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("owner"))
    );

    let packet = "<memory>the record</memory>\n\n";
    let words = "now add a test";
    let mixed = sent(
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

    let unmarked = sent(prompt("who knows"), &[]);
    assert_eq!(
        (unmarked[0].kind, unmarked[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:unmarked"))
    );

    let steer = sent(
        json!({ "type": "steer", "message": "also this" }),
        &[mark("proxy", None)],
    );
    assert_eq!(
        (steer[0].kind, steer[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("proxy"))
    );

    let compact = sent(
        json!({ "type": "compact", "id": "mc_3" }),
        &[mark("automated:compaction", None)],
    );
    assert_eq!(
        (compact[0].kind, compact[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:compaction"))
    );

    for who in ["owner", "proxy"] {
        let answer = sent(
            json!({ "type": "extension_ui_response", "id": "ui_1", "confirmed": true }),
            &[mark(who, None)],
        );
        assert_eq!(
            (answer[0].kind, answer[0].origin.as_deref()),
            (kind::SYSTEM, Some(who))
        );
    }
    let nobody = sent(
        json!({ "type": "extension_ui_response", "id": "ui_2", "confirmed": false }),
        &[],
    );
    assert_eq!(
        nobody[0].origin, None,
        "an answer nobody named has no origin"
    );

    let stop = sent(json!({ "type": "abort", "id": "mc_4" }), &[]);
    assert_eq!(stop[0].kind, kind::INTERRUPT);
    let state_request = sent(json!({ "type": "get_state", "id": "mc_5" }), &[]);
    assert_eq!(state_request[0].kind, kind::SYSTEM);
}
