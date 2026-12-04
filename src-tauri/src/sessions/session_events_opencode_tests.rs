// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! OpenCode's event stream and the requests Watchman sends it, through the real classifier
//! (`session_events_opencode.rs`). Every line is made up in the shape `opencodeProtocol.ts` and
//! `opencodeV2Events.ts` read, never copied from a real conversation.

use super::{classify as classify_with, http_line};
use crate::session_events::{kind, Direction, EventDraft, PromptPart};
use crate::session_events_common::LineState;
use serde_json::{json, Value};

const SESSION: &str = "ses_main_1";
const CHILD: &str = "ses_child_1";
const STRANGER: &str = "ses_elsewhere_1";

fn line(value: Value) -> String {
    value.to_string()
}

fn received(state: &mut LineState, value: Value) -> Vec<EventDraft> {
    classify_with(Direction::In, &line(value), 5_000, &[], state)
}

fn one(state: &mut LineState, value: Value) -> EventDraft {
    let mut drafts = received(state, value);
    assert_eq!(drafts.len(), 1, "one event is one row");
    drafts.remove(0)
}

fn mark(origin: &str, text: Option<&str>) -> PromptPart {
    PromptPart {
        origin: origin.to_string(),
        text: text.map(str::to_string),
    }
}

fn in_session() -> LineState {
    LineState {
        session: Some(SESSION.to_string()),
        ..LineState::default()
    }
}

fn sent_http(
    method: &str,
    url: &str,
    body: Option<Value>,
    marks: &[PromptPart],
) -> Vec<EventDraft> {
    let body = body.map(|body| body.to_string());
    let raw = http_line(method, url, body.as_deref());
    classify_with(
        Direction::Out,
        &raw,
        6_000,
        marks,
        &mut LineState::default(),
    )
}

/// A 1.x turn: the owner's message and its echoed text, the reply as deltas and then whole parts,
/// a tool call and its result (a 200,000-character output stored whole), and the finished message
/// with its tokens. Deltas and whole parts share the part id.
/// FAILS if a kind is wrong, the owner's echo is taken for a reply, a delta is dropped, the
/// payload is not the event, or the usage is lost.
#[test]
fn a_turn_of_the_first_generation_is_classified() {
    let mut state = in_session();

    let user_message = one(
        &mut state,
        json!({ "type": "message.updated", "properties": { "info": { "id": "msg_u", "sessionID": SESSION, "role": "user", "time": { "created": 1_700_000_000_000i64 } } } }),
    );
    assert_eq!(user_message.kind, kind::SYSTEM);
    let echo = one(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "prt_u", "messageID": "msg_u", "sessionID": SESSION, "type": "text", "text": "fix it" } } }),
    );
    assert_eq!(
        echo.kind,
        kind::REPLAY,
        "the owner's words coming back are not a reply"
    );

    one(
        &mut state,
        json!({ "type": "message.updated", "properties": { "info": { "id": "msg_a", "sessionID": SESSION, "role": "assistant", "modelID": "test-model" } } }),
    );
    let started = one(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "prt_t", "messageID": "msg_a", "sessionID": SESSION, "type": "text", "text": "" } } }),
    );
    assert_eq!(started.kind, kind::ASSISTANT_TEXT);
    let delta = one(
        &mut state,
        json!({ "type": "message.part.delta", "properties": { "sessionID": SESSION, "messageID": "msg_a", "partID": "prt_t", "field": "text", "delta": "Done" } }),
    );
    assert_eq!(delta.kind, kind::ASSISTANT_DELTA);
    assert_eq!(delta.message_id.as_deref(), Some("prt_t"));
    let whole = one(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "prt_t", "messageID": "msg_a", "sessionID": SESSION, "type": "text", "text": "Done.", "time": { "start": 1_700_000_001_000i64, "end": 1_700_000_002_000i64 } } } }),
    );
    assert_eq!(whole.kind, kind::ASSISTANT_TEXT);
    assert_eq!(
        whole.message_id.as_deref(),
        Some("prt_t"),
        "the delta and the whole part share an id"
    );
    assert_eq!(
        (whole.at_ms, whole.at_source),
        (1_700_000_002_000, "stream")
    );

    let thought_part = one(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "prt_r", "messageID": "msg_a", "sessionID": SESSION, "type": "reasoning", "text": "hm" } } }),
    );
    assert_eq!(thought_part.kind, kind::REASONING);
    let thought_delta = one(
        &mut state,
        json!({ "type": "message.part.delta", "properties": { "sessionID": SESSION, "partID": "prt_r", "field": "text", "delta": "hm" } }),
    );
    assert_eq!(thought_delta.kind, kind::REASONING_DELTA);

    let call = one(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "prt_c", "messageID": "msg_a", "sessionID": SESSION, "type": "tool", "callID": "call_1", "tool": "bash", "state": { "status": "running", "input": { "command": "ls" } } } } }),
    );
    assert_eq!(call.kind, kind::TOOL_CALL);
    assert_eq!(call.tool_use_id.as_deref(), Some("call_1"));

    let big = "q".repeat(200_000);
    let raw = line(
        json!({ "type": "message.part.updated", "properties": { "part": {
        "id": "prt_c", "messageID": "msg_a", "sessionID": SESSION, "type": "tool", "callID": "call_1", "tool": "bash",
        "state": { "status": "completed", "input": { "command": "ls" }, "output": big } } } }),
    );
    let result = classify_with(Direction::In, &raw, 5_000, &[], &mut state).remove(0);
    assert_eq!(result.kind, kind::TOOL_RESULT);
    assert_eq!(result.tool_use_id.as_deref(), Some("call_1"));
    assert_eq!(result.payload, raw);
    assert!(result.payload.len() > 200_000);

    let finished = one(
        &mut state,
        json!({ "type": "message.updated", "properties": { "info": {
            "id": "msg_a", "sessionID": SESSION, "role": "assistant", "modelID": "test-model",
            "time": { "created": 1_700_000_000_500i64, "completed": 1_700_000_003_000i64 },
            "tokens": { "input": 120, "output": 30, "reasoning": 5, "cache": { "read": 80, "write": 10 } } } } }),
    );
    assert_eq!(finished.kind, kind::USAGE);
    assert_eq!(finished.model.as_deref(), Some("test-model"));
    assert_eq!(finished.message_id.as_deref(), Some("msg_a"));
    assert_eq!(
        (
            finished.usage.input,
            finished.usage.output,
            finished.usage.cache_read,
            finished.usage.cache_creation
        ),
        (Some(120), Some(30), Some(80), Some(10))
    );
    assert_eq!(finished.at_ms, 1_700_000_003_000);

    let errored = one(
        &mut state,
        json!({ "type": "message.updated", "properties": { "info": { "id": "msg_b", "sessionID": SESSION, "role": "assistant", "error": { "name": "ApiError" } } } }),
    );
    assert_eq!(errored.kind, kind::ERROR);
    let failed = one(
        &mut state,
        json!({ "type": "session.error", "properties": { "sessionID": SESSION, "error": { "message": "x" } } }),
    );
    assert_eq!(failed.kind, kind::ERROR);
}

/// A 2.x turn: text deltas and the ended event with the whole text, a tool called and finished,
/// a step that ends with tokens, an interrupted run. Rows carry the event's own id when it has
/// one.
/// FAILS if a kind is wrong, the deltas and the whole text do not share an id, or the ids are lost.
#[test]
fn a_turn_of_the_second_generation_is_classified() {
    let mut state = in_session();
    let delta = one(
        &mut state,
        json!({ "id": "evt_000000000001", "type": "session.text.delta", "data": { "sessionID": SESSION, "assistantMessageID": "am_1", "ordinal": 0, "delta": "Hel" } }),
    );
    assert_eq!(delta.kind, kind::ASSISTANT_DELTA);
    assert_eq!(delta.message_id.as_deref(), Some("am_1:text:0"));
    assert_eq!(delta.event_uid.as_deref(), Some("evt_000000000001"));
    let ended = one(
        &mut state,
        json!({ "id": "evt_000000000002", "type": "session.text.ended", "data": { "sessionID": SESSION, "assistantMessageID": "am_1", "ordinal": 0, "text": "Hello" } }),
    );
    assert_eq!(ended.kind, kind::ASSISTANT_TEXT);
    assert_eq!(ended.message_id.as_deref(), Some("am_1:text:0"));
    let thought = one(
        &mut state,
        json!({ "type": "session.reasoning.delta", "data": { "sessionID": SESSION, "assistantMessageID": "am_1", "ordinal": 1, "delta": "x" } }),
    );
    assert_eq!(thought.kind, kind::REASONING_DELTA);
    assert_eq!(
        thought.event_uid, None,
        "an id too short to be an event's is not used"
    );

    let called = one(
        &mut state,
        json!({ "type": "session.tool.called", "data": { "sessionID": SESSION, "assistantMessageID": "am_1", "id": "tool_1", "name": "bash", "input": { "command": "ls" } } }),
    );
    assert_eq!(
        (called.kind, called.tool_use_id.as_deref()),
        (kind::TOOL_CALL, Some("tool_1"))
    );
    let success = one(
        &mut state,
        json!({ "type": "session.tool.success", "data": { "sessionID": SESSION, "id": "tool_1", "content": [{ "type": "text", "text": "a.txt" }] } }),
    );
    assert_eq!(
        (success.kind, success.tool_use_id.as_deref()),
        (kind::TOOL_RESULT, Some("tool_1"))
    );

    let step_end = one(
        &mut state,
        json!({ "type": "session.step.ended", "data": { "sessionID": SESSION, "assistantMessageID": "am_1", "tokens": { "input": 50, "output": 9, "cache": { "read": 20, "write": 0 } } } }),
    );
    assert_eq!(step_end.kind, kind::USAGE);
    assert_eq!(
        (
            step_end.usage.input,
            step_end.usage.output,
            step_end.usage.cache_read
        ),
        (Some(50), Some(9), Some(20))
    );

    let interrupted = one(
        &mut state,
        json!({ "type": "session.execution.interrupted", "data": { "sessionID": SESSION } }),
    );
    assert_eq!(interrupted.kind, kind::INTERRUPT);
}

/// One server serves every session on the machine, so the stream holds other chats' events.
/// Only this chat's own and its sub-agents' are kept; a session created under this chat's is its
/// sub-agent; heartbeats and events naming no session are dropped.
/// FAILS if another session's event is stored, a sub-agent's is lost, or a sub-agent's row looks
/// like the chat's own.
#[test]
fn only_this_chats_sessions_are_kept() {
    let mut state = in_session();
    let other = received(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "p", "messageID": "m", "sessionID": STRANGER, "type": "text", "text": "private" } } }),
    );
    assert!(
        other.is_empty(),
        "another session's event is not this chat's"
    );
    assert!(received(
        &mut state,
        json!({ "type": "server.heartbeat", "properties": {} })
    )
    .is_empty());
    assert!(received(
        &mut state,
        json!({ "type": "file.watcher.updated", "properties": { "file": "a.txt" } })
    )
    .is_empty());

    let unrelated = received(
        &mut state,
        json!({ "type": "session.created", "properties": { "info": { "id": STRANGER, "parentID": "ses_not_ours" } } }),
    );
    assert!(unrelated.is_empty());
    let created = one(
        &mut state,
        json!({ "type": "session.created", "properties": { "info": { "id": CHILD, "parentID": SESSION } } }),
    );
    assert_eq!(created.kind, kind::SYSTEM);
    assert!(state.children.contains(CHILD));

    let child = one(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "pc", "messageID": "mc", "sessionID": CHILD, "type": "text", "text": "from the sub-agent" } } }),
    );
    assert_eq!(child.kind, kind::ASSISTANT_TEXT);
    assert_eq!(child.parent_tool_use_id.as_deref(), Some(CHILD));
    let own = one(
        &mut state,
        json!({ "type": "message.part.updated", "properties": { "part": { "id": "po", "messageID": "mo", "sessionID": SESSION, "type": "text", "text": "mine" } } }),
    );
    assert_eq!(own.parent_tool_use_id, None);

    // Until the chat's own session is known nothing can be told apart, so nothing is dropped.
    let mut unknown = LineState::default();
    assert_eq!(
        received(
            &mut unknown,
            json!({ "type": "message.part.updated", "properties": { "part": { "id": "p", "messageID": "m", "sessionID": STRANGER, "type": "text", "text": "x" } } }),
        )
        .len(),
        1
    );
}

/// What Watchman asks the server is recorded as a line with the method, path and body, and
/// classified by what it is: a prompt (by its marks), a steer, a compaction (Watchman's), an
/// abort, an answer that carries who decided. No header is in the line, and the query, which
/// holds the project folder, is not either.
/// FAILS if a prompt is the owner's without its mark, a header or the query reaches the line, or
/// an answer loses who gave it.
#[test]
fn what_watchman_asks_the_server_is_classified_by_its_marks() {
    let raw = http_line(
        "POST",
        "http://127.0.0.1:4096/session/ses_1/prompt_async?directory=%2Fsecret%2Frepo",
        Some(r#"{"parts":[{"type":"text","text":"fix it"}]}"#),
    );
    let parsed: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(parsed["http"]["path"], "/session/ses_1/prompt_async");
    assert_eq!(parsed["http"]["body"]["parts"][0]["text"], "fix it");
    assert!(!raw.contains("secret") && !raw.contains("Authorization"));
    assert!(
        http_line("GET", "http://localhost/x", None).contains("null"),
        "a request without a body says so"
    );

    let url = "http://127.0.0.1:4096/session/ses_1/prompt_async";
    let body = Some(json!({ "parts": [{ "type": "text", "text": "fix it" }] }));
    let owner = sent_http("POST", url, body.clone(), &[mark("owner", None)]);
    assert_eq!(
        (owner[0].kind, owner[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("owner"))
    );
    let unmarked = sent_http("POST", url, body.clone(), &[]);
    assert_eq!(
        (unmarked[0].kind, unmarked[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:unmarked"))
    );
    let proxy = sent_http(
        "POST",
        "http://127.0.0.1:4096/api/session/ses_1/prompt",
        body,
        &[mark("proxy", None)],
    );
    assert_eq!(
        (proxy[0].kind, proxy[0].origin.as_deref()),
        (kind::USER_PROMPT, Some("proxy"))
    );

    let compact = sent_http(
        "POST",
        "http://127.0.0.1:4096/session/ses_1/summarize",
        Some(json!({ "providerID": "p", "modelID": "m" })),
        &[mark("automated:compaction", None)],
    );
    assert_eq!(
        (compact[0].kind, compact[0].origin.as_deref()),
        (kind::AUTOMATED_PROMPT, Some("automated:compaction"))
    );

    let abort = sent_http(
        "POST",
        "http://127.0.0.1:4096/session/ses_1/abort",
        Some(json!({})),
        &[],
    );
    assert_eq!(abort[0].kind, kind::INTERRUPT);

    for who in ["owner", "proxy"] {
        let answer = sent_http(
            "POST",
            "http://127.0.0.1:4096/permission/per_1/reply",
            Some(json!({ "reply": "once" })),
            &[mark(who, None)],
        );
        assert_eq!(
            (answer[0].kind, answer[0].origin.as_deref()),
            (kind::SYSTEM, Some(who))
        );
    }
    let nobody = sent_http(
        "POST",
        "http://127.0.0.1:4096/permission/per_1/reply",
        Some(json!({ "reply": "once" })),
        &[],
    );
    assert_eq!(
        nobody[0].origin, None,
        "an answer nobody named has no origin"
    );
}
