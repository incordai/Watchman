// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! OpenCode, classified for the session event log (`session_events.rs`). OpenCode does not run
//! as a child process whose output Watchman reads: its server speaks HTTP, and the window gets
//! what the agent says from a server-sent event stream. Both go through `harness.rs`, which
//! logs there, in Rust, and not in the window:
//!   - the stream: `harness_sse_open` reads it, and each event's JSON (`data:`) is one line
//!     here, in direction `in`;
//!   - what Watchman sends: `harness_http` writes a line made by `http_line`
//!     (`{"http":{"method","path","body"}}`) for a request the window marks for the log (a
//!     prompt, a steer, a compaction, an abort, a permission or question answer), in direction
//!     `out`. No header is in it, so the server's password never is. The names are the ones
//!     `opencodeProtocol.ts`, `opencodeV2Events.ts` and `opencodeClient.ts` use.
//!
//! WHICH EVENTS: one OpenCode server serves every session on the machine, so its stream carries
//! other chats' and the owner's own terminal sessions. Only events of this chat's session (its
//! id is `provider_session_id`, known when the stream is opened) and of the sub-agents it
//! started (sessions whose parent is this one, learned from `session.created`) are kept; an
//! event that names no session (server heartbeats, file watchers) is dropped.
//!
//! WHAT IS STORED, AND THE DELTAS: OpenCode 1.x streams a text or reasoning part as
//! `message.part.delta` events and sends the part again, whole, as `message.part.updated`, which
//! has the text so far and, when the part is finished, all of it. OpenCode 2.x sends
//! `session.text.delta` and then `session.text.ended` with the whole `text`. Both are stored,
//! told apart by kind, with the part in `message_id` (1.x: the part id; 2.x:
//! `<assistantMessageID>:text|reasoning:<ordinal>`) on every row:
//!   - `assistant_text_delta`, `reasoning_delta`: one row per delta, in order.
//!   - `assistant_text`, `reasoning`: the part as sent whole (1.x: every `part.updated` snapshot,
//!     the last of an id the fullest; 2.x: the `.ended` event).
//!
//! A reader takes, for each `message_id`, the last whole row when there is one and otherwise the
//! deltas joined in `seq` order. A part that is cut off never gets its end, so its deltas are the
//! only record of it.
//!
//! TOOLS AND USAGE: a tool part is a `tool_call` row while it is pending or running and a
//! `tool_result` row when completed or failed (2.x: `session.tool.*`), `tool_use_id` the call's
//! id, each holding the part whole. A finished assistant message (1.x `message.updated` with
//! `time.completed`; 2.x `session.step.ended`) is the `usage` row with its tokens and model.
//! The owner's prompt comes back as a user message and its text part: those are `replay`.
//!
//! IDS AND TIMES: 2.x events carry a top-level `id`, used as the event id when it looks like one
//! (twelve characters or more); 1.x has none, so no 1.x row has an event id. The time is the
//! part's or message's own (`time.end`, `time.completed`, `time.start`, `time.created`) or the
//! event's `timestamp`, else when Watchman received it.

use serde_json::{json, Value};

use crate::session_events::{kind, Direction, EventDraft, PromptPart, Usage};
use crate::session_events_common::{
    field, fill_text, first_number, gather_text, other_line, parse, received, sent_draft,
    sent_prompts, some_text, stamp_ms, text, time_ms, tool_summary, LineState,
};

/// The line `harness_http` records for a request: the method, the path without its query (which
/// holds the project folder), and the body as JSON when it is JSON. Never a header.
pub(crate) fn http_line(method: &str, url: &str, body: Option<&str>) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let path = match rest.find('/') {
        Some(at) => &rest[at..],
        None => "/",
    };
    let path = path.split(['?', '#']).next().unwrap_or(path);
    let body = body.map(|body| {
        serde_json::from_str::<Value>(body).unwrap_or_else(|_| Value::String(body.to_string()))
    });
    json!({ "http": { "method": method, "path": path, "body": body } }).to_string()
}

pub(crate) fn classify(
    direction: Direction,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
    state: &mut LineState,
) -> Vec<EventDraft> {
    match direction {
        Direction::Out => classify_sent(raw, received_ms, marks),
        _ => classify_received(raw, received_ms, state)
            .into_iter()
            .collect(),
    }
}

/// The session an event is about, wherever its generation keeps it.
fn session_of(props: &Value) -> Option<String> {
    text(props, "sessionID")
        .or_else(|| text(props, "sessionId"))
        .or_else(|| text(field(props, "info"), "sessionID"))
        .or_else(|| text(field(props, "part"), "sessionID"))
        .or_else(|| text(field(props, "form"), "sessionID"))
        .or_else(|| text(field(props, "request"), "sessionID"))
        .map(str::to_string)
}

/// Whether a session is this chat's own or one of its sub-agents'. Before the chat's own id is
/// known nothing can be told apart, so nothing is dropped.
fn is_ours(state: &LineState, session: &str) -> bool {
    match state.session.as_deref() {
        None => true,
        Some(own) => own == session || state.children.contains(session),
    }
}

/// OpenCode's token counts: `{input, output, reasoning, cache: {read, write}}`.
fn tokens_of(tokens: &Value) -> Usage {
    let cache = field(tokens, "cache");
    Usage {
        input: first_number(tokens, &["input"]),
        output: first_number(tokens, &["output"]),
        cache_read: first_number(cache, &["read"]),
        cache_creation: first_number(cache, &["write"]),
    }
}

/// A part's or message's own time, from its `time` object: the end if it has one, else the start.
fn span_ms(time: &Value) -> Option<i64> {
    ["end", "completed", "start", "created"]
        .iter()
        .find_map(|key| time.get(key).and_then(stamp_ms))
}

fn classify_received(raw: &str, received_ms: i64, state: &mut LineState) -> Option<EventDraft> {
    let Some(rec) = parse(raw) else {
        return other_line(raw, received_ms);
    };
    let event_type = text(&rec, "type").unwrap_or("");
    if event_type == "server.heartbeat" || event_type == "server.connected" {
        return None;
    }
    let props = rec
        .get("properties")
        .filter(|props| props.is_object())
        .or_else(|| rec.get("data").filter(|data| data.is_object()))
        .unwrap_or(field(&rec, "none"));
    // A session's own creation names it as `info.id` (1.x) or `sessionID` (2.x). One created
    // under this chat's own is its sub-agent, and so are its events from then on.
    let session = if matches!(event_type, "session.created" | "session.updated") {
        let info = field(props, "info");
        let child = text(info, "id").or_else(|| text(props, "sessionID"));
        let parent = text(info, "parentID").or_else(|| text(props, "parentID"));
        if let (Some(child), Some(parent)) = (child, parent) {
            if state.session.is_some() && is_ours(state, parent) {
                state.remember_child(child);
            }
        }
        child.map(str::to_string)
    } else {
        session_of(props)
    };
    match session.as_deref() {
        Some(session) if !is_ours(state, session) => return None,
        None if state.session.is_some() => return None,
        _ => {}
    }

    let mut message_id: Option<String> = None;
    let mut tool_use_id: Option<String> = None;
    let mut usage = Usage::default();
    let mut model: Option<String> = None;
    let mut at: Option<i64> = time_ms(&[&rec, props]);

    let row_kind = match event_type {
        "message.updated" => {
            let info = {
                let info = field(props, "info");
                if info.is_object() {
                    info
                } else {
                    props
                }
            };
            let role = text(info, "role")
                .or_else(|| text(info, "type"))
                .unwrap_or("");
            let id = text(info, "id");
            message_id = id.map(str::to_string);
            if let Some(id) = id {
                state.remember_role(id, role);
            }
            at = span_ms(field(info, "time")).or(at);
            model = text(info, "modelID")
                .or_else(|| text(field(info, "model"), "id"))
                .map(str::to_string);
            if role == "user" {
                kind::SYSTEM
            } else if info.get("error").is_some_and(|error| !error.is_null()) {
                kind::ERROR
            } else if field(field(info, "time"), "completed").is_number() {
                usage = tokens_of(field(info, "tokens"));
                kind::USAGE
            } else {
                kind::SYSTEM
            }
        }
        "message.part.updated" => {
            let part = field(props, "part");
            let part_id = text(part, "id");
            let part_type = text(part, "type").unwrap_or("");
            message_id = part_id.map(str::to_string);
            if let Some(id) = part_id {
                state.remember_part(id, part_type);
            }
            at = span_ms(field(part, "time")).or(at);
            let from_owner = text(part, "messageID")
                .and_then(|id| state.roles.get(id))
                .is_some_and(|role| role == "user");
            match part_type {
                "text" if from_owner => kind::REPLAY,
                "text" => kind::ASSISTANT_TEXT,
                "reasoning" => kind::REASONING,
                "tool" => {
                    tool_use_id = text(part, "callID").or(part_id).map(str::to_string);
                    match text(field(part, "state"), "status") {
                        Some("completed") | Some("error") => kind::TOOL_RESULT,
                        _ => kind::TOOL_CALL,
                    }
                }
                "compaction" => kind::COMPACTION,
                _ => kind::SYSTEM,
            }
        }
        "message.part.delta" => {
            let part_id = text(props, "partID");
            message_id = part_id.map(str::to_string);
            let reasoning = part_id
                .and_then(|id| state.parts.get(id))
                .is_some_and(|part_type| part_type == "reasoning");
            if reasoning {
                kind::REASONING_DELTA
            } else {
                kind::ASSISTANT_DELTA
            }
        }
        "session.text.delta"
        | "session.reasoning.delta"
        | "session.text.ended"
        | "session.reasoning.ended"
        | "session.text.started"
        | "session.reasoning.started" => {
            let reasoning = event_type.starts_with("session.reasoning.");
            let ordinal = first_number(props, &["ordinal"]).unwrap_or(0);
            message_id = text(props, "assistantMessageID").map(|id| {
                format!(
                    "{id}:{}:{ordinal}",
                    if reasoning { "reasoning" } else { "text" }
                )
            });
            match (
                event_type.ends_with(".delta"),
                event_type.ends_with(".ended"),
                reasoning,
            ) {
                (true, _, true) => kind::REASONING_DELTA,
                (true, _, false) => kind::ASSISTANT_DELTA,
                (_, true, true) => kind::REASONING,
                (_, true, false) => kind::ASSISTANT_TEXT,
                _ => kind::SYSTEM,
            }
        }
        "session.tool.input.started" | "session.tool.called" | "session.tool.progress" => {
            tool_use_id = text(props, "id").map(str::to_string);
            message_id = text(props, "assistantMessageID").map(str::to_string);
            kind::TOOL_CALL
        }
        "session.tool.success" | "session.tool.failed" => {
            tool_use_id = text(props, "id").map(str::to_string);
            message_id = text(props, "assistantMessageID").map(str::to_string);
            kind::TOOL_RESULT
        }
        "session.step.ended" => {
            message_id = text(props, "assistantMessageID").map(str::to_string);
            usage = tokens_of(field(props, "tokens"));
            kind::USAGE
        }
        "session.step.started" => {
            message_id = text(props, "assistantMessageID").map(str::to_string);
            model = text(field(props, "model"), "id").map(str::to_string);
            kind::SYSTEM
        }
        "session.step.failed"
        | "session.error"
        | "session.execution.failed"
        | "session.retry.scheduled" => kind::ERROR,
        "session.execution.interrupted" => kind::INTERRUPT,
        t if t.starts_with("session.compaction.") => kind::COMPACTION,
        t if t.starts_with("session.")
            || t.starts_with("message.")
            || t.starts_with("permission.")
            || t.starts_with("question.")
            || t.starts_with("form.") =>
        {
            kind::SYSTEM
        }
        _ => kind::OTHER,
    };

    let mut draft = received(row_kind, raw, received_ms, at);
    draft.message_id = message_id;
    draft.tool_use_id = tool_use_id;
    draft.usage = usage;
    draft.model = model;
    draft.event_uid = text(&rec, "id")
        .filter(|id| id.len() >= 12)
        .map(str::to_string);
    draft.parent_tool_use_id = session.filter(|session| state.children.contains(session.as_str()));
    draft.text = event_text(event_type, props, row_kind);
    Some(draft)
}

/// The plain text of an event: a delta's text, a finished part's text, a tool call as its name and
/// input, a tool's output or error, an error's message. A message's echo of the owner's prompt
/// (`replay`) has none: the prompt was logged when it was sent.
fn event_text(event_type: &str, props: &Value, row_kind: &str) -> Option<String> {
    let part = field(props, "part");
    let state = field(part, "state");
    match row_kind {
        kind::ASSISTANT_DELTA | kind::REASONING_DELTA => some_text(text(props, "delta")),
        kind::ASSISTANT_TEXT | kind::REASONING => {
            some_text(text(part, "text")).or_else(|| some_text(text(props, "text")))
        }
        kind::TOOL_CALL if event_type == "message.part.updated" => Some(tool_summary(
            text(part, "tool").unwrap_or("tool"),
            field(state, "input"),
        )),
        kind::TOOL_CALL => Some(tool_summary(
            text(props, "name").unwrap_or("tool"),
            field(props, "input"),
        )),
        kind::TOOL_RESULT if event_type == "message.part.updated" => {
            some_text(text(state, "output")).or_else(|| error_message(field(state, "error")))
        }
        kind::TOOL_RESULT => {
            gather_text(field(props, "content")).or_else(|| error_message(field(props, "error")))
        }
        kind::ERROR => error_message(field(props, "error"))
            .or_else(|| error_message(field(field(props, "info"), "error"))),
        _ => None,
    }
}

/// The message of an error as OpenCode writes it: a string, or an object with the message in it
/// or in its `data`.
fn error_message(error: &Value) -> Option<String> {
    match error {
        Value::String(message) => some_text(Some(message.as_str())),
        Value::Object(_) => some_text(text(error, "message"))
            .or_else(|| some_text(text(field(error, "data"), "message"))),
        _ => None,
    }
}

/// What Watchman asked the server (the line `http_line` made): a prompt, a steer or a compaction
/// is a prompt, an abort is an interrupt, an answer to a permission or a question carries who
/// gave it, and any other request is a `system` row.
fn classify_sent(raw: &str, received_ms: i64, marks: &[PromptPart]) -> Vec<EventDraft> {
    let Some(rec) = parse(raw) else {
        return Vec::new();
    };
    let request = field(&rec, "http");
    let path = text(request, "path").unwrap_or("");
    let method = text(request, "method").unwrap_or("");
    let ends = |tail: &str| path.ends_with(tail);
    let prompt = method == "POST"
        && (ends("/prompt_async")
            || ends("/message")
            || ends("/prompt")
            || ends("/summarize")
            || ends("/compact"));
    if prompt {
        let body = field(request, "body");
        let said = ["parts", "prompt", "content", "input"]
            .iter()
            .find_map(|key| body.get(key).and_then(gather_text))
            .or_else(|| gather_text(body));
        let mut drafts = sent_prompts(raw, received_ms, marks);
        fill_text(&mut drafts, said);
        return drafts;
    }
    let row_kind = if ends("/abort") || ends("/interrupt") {
        kind::INTERRUPT
    } else {
        kind::SYSTEM
    };
    vec![sent_draft(row_kind, raw, received_ms, marks)]
}

#[cfg(test)]
#[path = "session_events_opencode_tests.rs"]
mod tests;
