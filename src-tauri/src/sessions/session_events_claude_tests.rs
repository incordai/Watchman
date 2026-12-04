// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Claude's stream-json lines as the event log classifies them. The lines are made up in the
//! shape of the stream, never copied from a real conversation.

use super::classify as classify_with;
use crate::session_events::{kind, Direction, EventDraft, PromptPart};
use serde_json::{json, Value};

/// The first event of a line, for a line that is one event; what Watchman sent unmarked.
fn classify(direction: Direction, raw: &str, received_ms: i64) -> Option<EventDraft> {
    classify_with(direction, raw, received_ms, &[])
        .into_iter()
        .next()
}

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

fn received(raw: &str) -> EventDraft {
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
        stored["message"]["content"][0]["content"]
            .as_str()
            .unwrap()
            .len(),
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
    let plain = received(&assistant(
        "u1",
        "m1",
        json!([{ "type": "text", "text": "hi" }]),
        None,
    ));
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

    let result = received(&tool_result(
        "u-sub-res",
        "toolu_inner",
        "found",
        Some("toolu_parent"),
    ));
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
    let first = received(&assistant(
        "u1",
        "msg_a",
        json!([{ "type": "text", "text": "one" }]),
        None,
    ));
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
    let text = assistant(
        "u2",
        "m2",
        json!([{ "type": "text", "text": "done" }]),
        None,
    );
    assert_eq!(received(&text).kind, kind::ASSISTANT_TEXT);
    let thinking = assistant(
        "u3",
        "m3",
        json!([{ "type": "thinking", "thinking": "hm" }]),
        None,
    );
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
        assert!(
            classify(Direction::In, &raw, RECEIVED).is_some(),
            "{subtype}"
        );
    }
    let hook = received(&line(
        json!({ "type": "system", "subtype": "hook_started", "session_id": "hook-own" }),
    ));
    assert_eq!(
        hook.provider_session_id, None,
        "a hook's id is not the conversation's"
    );
}

fn sent_prompt(text: &str) -> String {
    line(json!({
        "type": "user", "session_id": "", "parent_tool_use_id": null,
        "message": { "role": "user", "content": [{ "type": "text", "text": text }] }
    }))
}

fn mark(origin: &str, text: Option<&str>) -> PromptPart {
    PromptPart {
        origin: origin.to_string(),
        text: text.map(str::to_string),
    }
}

/// A prompt that says nothing about who wrote it is never taken for the owner's.
/// FAILS if an unmarked write, or one with an origin that is not a plain reason, is a user prompt.
#[test]
fn an_unmarked_prompt_is_automated() {
    let prompt = sent_prompt("fix the build");
    let draft = classify(Direction::Out, &prompt, RECEIVED).unwrap();
    assert_eq!(draft.kind, kind::AUTOMATED_PROMPT);
    assert_eq!(draft.origin.as_deref(), Some("automated:unmarked"));
    assert_eq!(draft.payload, prompt);

    for odd in ["", "Owner", "automated:", "automated:Has Space", "user"] {
        let drafts = classify_with(Direction::Out, &prompt, RECEIVED, &[mark(odd, None)]);
        assert_eq!(drafts.len(), 1, "{odd}");
        assert_eq!(drafts[0].kind, kind::AUTOMATED_PROMPT, "{odd}");
        assert_eq!(
            drafts[0].origin.as_deref(),
            Some("automated:unmarked"),
            "{odd}"
        );
    }
}

/// A prompt written by one hand is one event, with the line as written.
/// FAILS if the owner's prompt is not a user prompt, or an automated one is.
#[test]
fn a_marked_prompt_takes_its_origin() {
    let prompt = sent_prompt("fix the build");
    let owner = classify_with(Direction::Out, &prompt, RECEIVED, &[mark("owner", None)]);
    assert_eq!(owner.len(), 1);
    assert_eq!(owner[0].kind, kind::USER_PROMPT);
    assert_eq!(owner[0].origin.as_deref(), Some("owner"));
    assert_eq!(owner[0].payload, prompt);

    let auto = classify_with(
        Direction::Out,
        &prompt,
        RECEIVED,
        &[mark("automated:compaction", None)],
    );
    assert_eq!(auto[0].kind, kind::AUTOMATED_PROMPT);
    assert_eq!(auto[0].origin.as_deref(), Some("automated:compaction"));
}

/// The owner's words with a memory packet before them and instructions after are one write and
/// three events: the owner's text once as a user prompt, the rest automated with their reasons.
/// FAILS if the packet is inside the user prompt, the owner's text is lost or repeated, or the
/// order is not the order in the write.
#[test]
fn a_prompt_of_several_hands_is_split_by_origin() {
    let packet = "<incord_memory>what is remembered</incord_memory>\n\n";
    let words = "now fix the build";
    let tail = "\n\nYou have Watchman's terminal.";
    let prompt = sent_prompt(&format!("{packet}{words}{tail}"));
    let marks = [
        mark("automated:handoff", Some(packet)),
        mark("owner", Some(words)),
        mark("automated:watchman_instructions", Some(tail)),
    ];
    let drafts = classify_with(Direction::Out, &prompt, RECEIVED, &marks);
    let kinds: Vec<&str> = drafts.iter().map(|d| d.kind).collect();
    assert_eq!(
        kinds,
        vec!["automated_prompt", "user_prompt", "automated_prompt"]
    );
    let origins: Vec<&str> = drafts
        .iter()
        .map(|d| d.origin.as_deref().unwrap())
        .collect();
    assert_eq!(
        origins,
        vec![
            "automated:handoff",
            "owner",
            "automated:watchman_instructions"
        ]
    );
    let texts: Vec<String> = drafts
        .iter()
        .map(|d| {
            serde_json::from_str::<Value>(&d.payload).unwrap()["text"]
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
    assert_eq!(texts, vec![packet, words, tail]);

    // Parts that cannot be split are not guessed at.
    let unsplit = classify_with(
        Direction::Out,
        &prompt,
        RECEIVED,
        &[mark("owner", Some(words)), mark("automated:handoff", None)],
    );
    assert_eq!(unsplit.len(), 1);
    assert_eq!(unsplit[0].kind, kind::AUTOMATED_PROMPT);
}

/// Claude's own compaction summary comes back as a user-role line and is not the owner's, and a
/// replayed line is not logged again as what it was.
/// FAILS if either is a user prompt.
#[test]
fn a_compact_summary_and_a_replay_are_not_user_prompts() {
    let summary = received(&line(json!({
        "type": "user", "uuid": "u-sum", "session_id": SESSION, "isCompactSummary": true,
        "message": { "role": "user", "content": [{ "type": "text", "text": "This session is being continued..." }] }
    })));
    assert_eq!(summary.kind, kind::COMPACTION_SUMMARY);
    let replay = received(&line(json!({
        "type": "user", "uuid": "u-old", "session_id": SESSION, "isReplay": true,
        "message": { "role": "user", "content": [{ "type": "text", "text": "an earlier question" }] }
    })));
    assert_eq!(replay.kind, kind::REPLAY);
}

/// The owner's prompt and an interrupt are logged as sent, since Claude does not echo them.
/// FAILS if a prompt is not a user prompt, or an interrupt request is only a system line.
#[test]
fn what_watchman_sends_is_logged_as_sent() {
    let prompt = sent_prompt("fix the build");
    let draft = classify_with(Direction::Out, &prompt, RECEIVED, &[mark("owner", None)])
        .into_iter()
        .next()
        .unwrap();
    assert_eq!(draft.kind, kind::USER_PROMPT);
    assert_eq!(draft.payload, prompt);
    assert_eq!(draft.provider_session_id, None);

    let interrupt = line(json!({
        "type": "control_request", "request_id": "watchman_4", "request": { "subtype": "interrupt" }
    }));
    assert_eq!(
        classify(Direction::Out, &interrupt, RECEIVED).unwrap().kind,
        kind::INTERRUPT
    );
    let answer = line(json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "allow" } }
    }));
    assert_eq!(
        classify(Direction::Out, &answer, RECEIVED).unwrap().kind,
        kind::SYSTEM
    );
}

fn answer_origin(raw: &str, who: Option<&str>) -> Option<String> {
    let marks: Vec<PromptPart> = who.into_iter().map(|origin| mark(origin, None)).collect();
    let drafts = classify_with(Direction::Out, raw, RECEIVED, &marks);
    assert_eq!(drafts.len(), 1);
    drafts[0].origin.clone()
}

/// The proxy answers as the owner and memory counts both, so each is marked by who decided:
/// a permission answer, a review's verdict (it reaches the agent as that same answer) and an
/// option chosen for a question, each with either decider.
/// FAILS if an answer lacks who gave it, the proxy's is marked as the owner's or as
/// Watchman's, or one that does not say is given an origin.
#[test]
fn an_approval_a_verdict_and_a_chosen_option_are_marked_by_who_decided() {
    let permission = line(json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "allow", "updatedInput": {} } }
    }));
    let denied = line(json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": "r2", "response": { "behavior": "deny", "message": "no" } }
    }));
    let option = line(json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": "r3",
                      "response": { "behavior": "allow", "updatedInput": { "answers": { "Which?": "Second" } } } }
    }));
    for raw in [&permission, &denied, &option] {
        assert_eq!(answer_origin(raw, Some("owner")).as_deref(), Some("owner"));
        assert_eq!(answer_origin(raw, Some("proxy")).as_deref(), Some("proxy"));
        assert_eq!(answer_origin(raw, None), None);
        assert_eq!(
            classify_with(Direction::Out, raw, RECEIVED, &[mark("proxy", None)])[0].kind,
            kind::SYSTEM
        );
    }
}

/// Words the proxy sends the agent in the owner's place are a user prompt, marked proxy and
/// apart from the owner's, and the sentence Watchman puts around them is automated.
/// FAILS if the proxy's words are an automated prompt, are marked owner, or the wrapper is not
/// split off.
#[test]
fn what_the_proxy_says_is_a_user_prompt_marked_proxy() {
    let prompt = sent_prompt("Your proxy answered your question: Second");
    let one = classify_with(Direction::Out, &prompt, RECEIVED, &[mark("proxy", None)]);
    assert_eq!(one[0].kind, kind::USER_PROMPT);
    assert_eq!(one[0].origin.as_deref(), Some("proxy"));

    let parts = [
        mark(
            "automated:reply_ask",
            Some("Your proxy answered your question: "),
        ),
        mark("proxy", Some("Second")),
    ];
    let split = classify_with(Direction::Out, &prompt, RECEIVED, &parts);
    let origins: Vec<&str> = split.iter().map(|d| d.origin.as_deref().unwrap()).collect();
    assert_eq!(origins, vec!["automated:reply_ask", "proxy"]);
    assert_eq!(split[1].kind, kind::USER_PROMPT);
}
