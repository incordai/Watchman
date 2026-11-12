//! Claude's stream-json lines as the event log classifies them. The lines are made up in the
//! shape of the stream, never copied from a real conversation.

use super::classify;
use crate::session_events::{kind, Direction};
use serde_json::{json, Value};

const SESSION: &str = "00000000-0000-4000-8000-0000000000a1";
const RECEIVED: i64 = 1_700_000_000_000;

fn line(value: Value) -> String {
    value.to_string()
}

fn assistant(uuid: &str, message_id: &str, content: Value, parent: Option<&str>) -> String {
    line(json!({
        "type": "assistant",
        "uuid": uuid,
        "session_id": SESSION,
        "parent_tool_use_id": parent,
        "message": {
            "id": message_id,
            "model": "claude-test-model",
            "content": content,
            "usage": {
                "input_tokens": 120,
                "output_tokens": 45,
                "cache_read_input_tokens": 9000,
                "cache_creation_input_tokens": 300
            }
        }
    }))
}

fn tool_result(uuid: &str, tool_use_id: &str, text: &str, parent: Option<&str>) -> String {
    line(json!({
        "type": "user",
        "uuid": uuid,
        "session_id": SESSION,
        "parent_tool_use_id": parent,
        "message": {
            "role": "user",
            "content": [{ "type": "tool_result", "tool_use_id": tool_use_id, "content": text }]
        }
    }))
}

fn received(raw: &str) -> crate::session_events::EventDraft {
    classify(Direction::In, raw, RECEIVED).expect("a logged line")
}

/// A tool result of 177,184 characters is the size one real session returned; the log keeps
/// the line byte for byte where the window's block keeps 8,000 characters of it.
/// FAILS if the payload is shorter than the line or the result is not tied to its call.
#[test]
fn a_177184_character_tool_result_is_stored_whole() {
    let big = "r".repeat(177_184);
    let raw = tool_result("u-res", "toolu_big", &big, None);
    let draft = received(&raw);
    assert_eq!(draft.kind, kind::TOOL_RESULT);
    assert_eq!(draft.tool_use_id.as_deref(), Some("toolu_big"));
    assert_eq!(draft.payload, raw);
    let stored: Value = serde_json::from_str(&draft.payload).unwrap();
    assert_eq!(
        stored["message"]["content"][0]["content"].as_str().unwrap().len(),
        177_184
    );
}

/// A Write or an Edit keeps the whole text it was given, which the window cuts to a six-line
/// excerpt with counts.
/// FAILS if the old or new text of an edit, or a written file, is not in the payload.
#[test]
fn a_large_write_and_an_edit_keep_their_whole_input() {
    let file = "line of a made-up file\n".repeat(20_000);
    let write = assistant(
        "u-write",
        "msg_1",
        json!([{ "type": "tool_use", "id": "toolu_w", "name": "Write",
                 "input": { "file_path": "/repo/a.txt", "content": file } }]),
        None,
    );
    let draft = received(&write);
    assert_eq!(draft.kind, kind::TOOL_CALL);
    assert_eq!(draft.tool_use_id.as_deref(), Some("toolu_w"));
    assert_eq!(draft.payload, write);
    assert!(draft.payload.len() > file.len());

    let old = "old text ".repeat(3_000);
    let new = "new text ".repeat(3_000);
    let edit = assistant(
        "u-edit",
        "msg_2",
        json!([{ "type": "tool_use", "id": "toolu_e", "name": "Edit",
                 "input": { "file_path": "/repo/a.txt", "old_string": old, "new_string": new } }]),
        None,
    );
    let stored: Value = serde_json::from_str(&received(&edit).payload).unwrap();
    let input = &stored["message"]["content"][0]["input"];
    assert_eq!(input["old_string"].as_str().unwrap(), old);
    assert_eq!(input["new_string"].as_str().unwrap(), new);
}

/// Every row has a time: the line's own when it carries one, else the receive time, and the
/// row says which.
/// FAILS if a line without a time gets none, or a stamped one is given the receive time.
#[test]
fn every_event_has_a_time_and_says_where_it_came_from() {
    let plain = received(&assistant("u1", "m1", json!([{ "type": "text", "text": "hi" }]), None));
    assert_eq!(plain.at_ms, RECEIVED);
    assert_eq!(plain.at_source, "received");

    let stamped = received(&line(json!({
        "type": "system", "subtype": "init", "session_id": SESSION,
        "timestamp": "2026-11-12T10:00:00.250Z"
    })));
    assert_eq!(stamped.at_ms, 1_794_477_600_250);
    assert_eq!(stamped.at_source, "stream");

    let seconds = received(&line(json!({
        "type": "system", "subtype": "init", "session_id": SESSION, "timestamp": 1_794_477_600
    })));
    assert_eq!(seconds.at_ms, 1_794_477_600_000);

    let not_json = received("a line that is not json");
    assert_eq!(not_json.kind, kind::OTHER);
    assert_eq!(not_json.at_ms, RECEIVED);
}

/// A sub-agent's messages are logged in full with the call that started it. They keep the kind
/// of what they are, so a reader counting tool calls finds them, and they do not rebind the
/// conversation's session id.
/// FAILS if the parent id is lost, the kind is not the content's, or a sub-agent's own session
/// id is taken for the conversation's.
#[test]
fn sub_agent_lines_carry_the_parent_id() {
    let raw = assistant(
        "u-sub",
        "msg_sub",
        json!([{ "type": "tool_use", "id": "toolu_inner", "name": "Grep", "input": { "pattern": "x" } }]),
        Some("toolu_parent"),
    );
    let draft = received(&raw);
    assert_eq!(draft.kind, kind::TOOL_CALL);
    assert_eq!(draft.parent_tool_use_id.as_deref(), Some("toolu_parent"));
    assert_eq!(draft.provider_session_id, None);
    assert_eq!(draft.payload, raw);

    let result = received(&tool_result("u-sub-res", "toolu_inner", "found", Some("toolu_parent")));
    assert_eq!(result.kind, kind::TOOL_RESULT);
    assert_eq!(result.parent_tool_use_id.as_deref(), Some("toolu_parent"));

    let task = received(&line(json!({
        "type": "system", "subtype": "task_started", "task_id": "t1",
        "tool_use_id": "toolu_parent", "session_id": SESSION
    })));
    assert_eq!(task.kind, kind::SUBAGENT);
    assert_eq!(task.tool_use_id.as_deref(), Some("toolu_parent"));
}

/// The compaction boundary keeps the numbers the window's status line drops.
/// FAILS if the line is not a compaction or its token counts are not in the payload.
#[test]
fn a_compact_boundary_keeps_its_numbers() {
    let raw = line(json!({
        "type": "system", "subtype": "compact_boundary", "uuid": "u-compact",
        "session_id": SESSION,
        "compact_metadata": { "trigger": "auto", "pre_tokens": 167_000, "post_tokens": 12_400 }
    }));
    let draft = received(&raw);
    assert_eq!(draft.kind, kind::COMPACTION);
    assert_eq!(draft.event_uid.as_deref(), Some("u-compact"));
    let stored: Value = serde_json::from_str(&draft.payload).unwrap();
    assert_eq!(stored["compact_metadata"]["pre_tokens"], 167_000);
    assert_eq!(stored["compact_metadata"]["post_tokens"], 12_400);
    assert_eq!(stored["compact_metadata"]["trigger"], "auto");
}

/// Usage is on every assistant line, with the model and the API call's id, so a reader can
/// total it per call where the window keeps one figure per turn.
/// FAILS if a token count, the model or the message id is missing from the row.
#[test]
fn usage_is_kept_per_api_call() {
    let first = received(&assistant("u1", "msg_a", json!([{ "type": "text", "text": "one" }]), None));
    assert_eq!(first.message_id.as_deref(), Some("msg_a"));
    assert_eq!(first.model.as_deref(), Some("claude-test-model"));
    assert_eq!(first.usage.input, Some(120));
    assert_eq!(first.usage.output, Some(45));
    assert_eq!(first.usage.cache_read, Some(9000));
    assert_eq!(first.usage.cache_creation, Some(300));

    let second = received(&line(json!({
        "type": "assistant", "uuid": "u2", "session_id": SESSION,
        "message": { "id": "msg_b", "model": "claude-test-model",
                     "content": [{ "type": "text", "text": "two" }],
                     "usage": { "input_tokens": 7, "output_tokens": 3 } }
    })));
    assert_eq!(second.message_id.as_deref(), Some("msg_b"));
    assert_eq!(second.usage.input, Some(7));
    assert_eq!(second.usage.cache_read, None);

    let turn = received(&line(json!({
        "type": "result", "subtype": "success", "is_error": false, "session_id": SESSION,
        "usage": { "input_tokens": 127, "output_tokens": 48 },
        "modelUsage": { "claude-test-model": { "inputTokens": 127 } }
    })));
    assert_eq!(turn.kind, kind::USAGE);
    assert_eq!(turn.usage.output, Some(48));
}

/// What a message holds decides its kind, a call before text before reasoning.
/// FAILS if a message with a tool call is not a tool call, or thinking alone is not reasoning.
#[test]
fn a_message_takes_the_kind_that_matters_most() {
    let mixed = assistant(
        "u1",
        "m1",
        json!([
            { "type": "thinking", "thinking": "plan" },
            { "type": "text", "text": "I will read it." },
            { "type": "tool_use", "id": "toolu_1", "name": "Read", "input": {} }
        ]),
        None,
    );
    assert_eq!(received(&mixed).kind, kind::TOOL_CALL);
    let text = assistant("u2", "m2", json!([{ "type": "text", "text": "done" }]), None);
    assert_eq!(received(&text).kind, kind::ASSISTANT_TEXT);
    let thinking = assistant("u3", "m3", json!([{ "type": "thinking", "thinking": "hm" }]), None);
    assert_eq!(received(&thinking).kind, kind::REASONING);
}

/// A turn's closing line is usage, an interrupt or an error by how it ended.
/// FAILS if a stopped turn is logged as an error or a failed one as usage.
#[test]
fn a_result_is_usage_an_interrupt_or_an_error() {
    let stopped = received(&line(json!({
        "type": "result", "subtype": "error_during_execution", "is_error": true,
        "terminal_reason": "aborted_tools", "session_id": SESSION, "errors": []
    })));
    assert_eq!(stopped.kind, kind::INTERRUPT);
    let failed = received(&line(json!({
        "type": "result", "subtype": "error_during_execution", "is_error": true,
        "session_id": SESSION, "errors": ["the request failed"]
    })));
    assert_eq!(failed.kind, kind::ERROR);
    let marker = received(&line(json!({
        "type": "user", "session_id": SESSION,
        "message": { "role": "user", "content": [{ "type": "text", "text": "[Request interrupted by user]" }] }
    })));
    assert_eq!(marker.kind, kind::INTERRUPT);
}

/// Partial-message deltas and keep-alives are the only lines not logged: the complete
/// message that follows holds all they carry.
/// FAILS if a delta is stored, or any other system line is dropped.
#[test]
fn only_partial_deltas_and_keep_alives_are_left_out() {
    let delta = line(json!({
        "type": "stream_event", "session_id": SESSION,
        "event": { "type": "content_block_delta", "delta": { "type": "text_delta", "text": "x" } }
    }));
    assert!(classify(Direction::In, &delta, RECEIVED).is_none());
    assert!(classify(Direction::In, r#"{"type":"keep_alive"}"#, RECEIVED).is_none());
    assert!(classify(Direction::In, "   ", RECEIVED).is_none());
    for subtype in ["init", "status", "api_retry", "hook_started"] {
        let raw = line(json!({ "type": "system", "subtype": subtype, "session_id": SESSION }));
        assert!(classify(Direction::In, &raw, RECEIVED).is_some(), "{subtype}");
    }
    let hook = received(&line(json!({ "type": "system", "subtype": "hook_started", "session_id": "hook-own" })));
    assert_eq!(hook.provider_session_id, None, "a hook's id is not the conversation's");
}

/// The owner's prompt and an interrupt are logged as sent, since Claude does not echo them.
/// FAILS if a prompt is not a user prompt, or an interrupt request is only a system line.
#[test]
fn what_watchman_sends_is_logged_as_sent() {
    let prompt = line(json!({
        "type": "user", "session_id": "", "parent_tool_use_id": null,
        "message": { "role": "user", "content": [{ "type": "text", "text": "fix the build" }] }
    }));
    let draft = classify(Direction::Out, &prompt, RECEIVED).unwrap();
    assert_eq!(draft.kind, kind::USER_PROMPT);
    assert_eq!(draft.payload, prompt);
    assert_eq!(draft.provider_session_id, None);

    let interrupt = line(json!({
        "type": "control_request", "request_id": "watchman_4", "request": { "subtype": "interrupt" }
    }));
    assert_eq!(classify(Direction::Out, &interrupt, RECEIVED).unwrap().kind, kind::INTERRUPT);
    let answer = line(json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "allow" } }
    }));
    assert_eq!(classify(Direction::Out, &answer, RECEIVED).unwrap().kind, kind::SYSTEM);
}
