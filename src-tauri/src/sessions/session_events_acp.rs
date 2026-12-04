// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The Agent Client Protocol's lines (JSON-RPC 2.0 over the agent's stdin and stdout),
//! classified for the session event log (`session_events.rs`). One classifier serves every agent
//! that speaks it: Cursor, Grok, Hermes, Incode, Fx, and Antigravity's server. The line itself is
//! stored whole; this only reads what a reader needs to find it. The names are the ones
//! `antigravityProtocol.ts` `eventsFromAcpUpdate` and the other providers read.
//!
//! WHAT IS STORED, AND THE DELTAS: ACP has no finished message. An agent's reply and its
//! reasoning arrive only as chunks (`agent_message_chunk`, `agent_thought_chunk`) and nothing
//! afterwards repeats them whole, so the chunks are the record and every one is stored:
//!   - `assistant_text_delta` and `reasoning_delta`, one row per chunk, in arrival order.
//!   - The text of a reply is the `text` of `content` in each, joined in `seq` order. A message
//!     ends at the next row that is not a delta of its kind (a tool call, the turn's
//!     closing `usage`, an `interrupt`), or earlier where the chunks carry a `messageId`, which
//!     is then in `message_id` and changes between messages.
//!   - An agent that sends a whole message (`agent_message`, `agent_thought`) has it stored as
//!     `assistant_text` and `reasoning`.
//!
//! A tool call is a `tool_call` row, and each `tool_call_update` is a `tool_call` row while it
//! is running and a `tool_result` row once its status is completed, failed or cancelled; every
//! one holds the call's full content. A call that arrives already complete is still a
//! `tool_call`, with its result inside the payload. `tool_call_content_chunk` is
//! `tool_result_delta`.
//!
//! HISTORY: `session/load` and `session/resume` make the agent send the conversation again as
//! updates before it answers. The writer sees the request go and the answer come back, and
//! stores what lies between as `replay` (the text is whole in the payload), so a resumed chat
//! does not log its old reply a second time as new. A `user_message_chunk` is an echo of the
//! owner's words, never a prompt: it is `replay` too.
//!
//! IDS: ACP puts no id on an event, and an agent's tool call ids may restart with each turn or
//! each process, so no row has an event id and none can be skipped as a repeat. The agent's
//! session id is in `provider_session_id`: from the answer to `session/new`, from the request
//! that loads or resumes one, or from the spawn when it knew it. An update that names another
//! session is a sub-agent's; its row carries that session's id in `parent_tool_use_id`.
//!
//! TIMES: ACP carries none, so the time is the one Watchman received the line, unless an update
//! or its `_meta` carries a `timestamp`.

use serde_json::Value;

use crate::session_events::{kind, Direction, EventDraft, PromptPart};
use crate::session_events_common::{
    field, fill_text, gather_text, id_key, other_line, other_session, parse, received, sent_draft,
    sent_prompts, some_text, text, time_ms, tool_summary, usage_of, LineState,
};

pub(crate) fn classify(
    direction: Direction,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
    state: &mut LineState,
) -> Vec<EventDraft> {
    match direction {
        Direction::Out => classify_sent(raw, received_ms, marks, state),
        _ => classify_received(raw, received_ms, state)
            .into_iter()
            .collect(),
    }
}

/// An extension method with its leading underscore taken off (`_cursor/task` is `cursor/task`).
fn method_name(method: &str) -> &str {
    method.strip_prefix('_').unwrap_or(method)
}

fn classify_received(raw: &str, received_ms: i64, state: &mut LineState) -> Option<EventDraft> {
    let Some(rec) = parse(raw) else {
        return other_line(raw, received_ms);
    };
    let method = text(&rec, "method").map(method_name);
    let answered = rec.get("id").is_some_and(|id| !id.is_null());
    match (method, answered) {
        (Some(method), false) => Some(notification(method, &rec, raw, received_ms, state)),
        (Some(_), true) => Some(agent_request(&rec, raw, received_ms)),
        (None, true) => Some(response(&rec, raw, received_ms, state)),
        (None, false) => Some(received(kind::OTHER, raw, received_ms, None)),
    }
}

/// What the agent asks Watchman to decide or do (a permission, a question, a file or a
/// terminal): the answer is what Watchman sends back.
fn agent_request(rec: &Value, raw: &str, received_ms: i64) -> EventDraft {
    let params = field(rec, "params");
    let mut draft = received(
        kind::SYSTEM,
        raw,
        received_ms,
        time_ms(&[params, field(params, "_meta")]),
    );
    draft.tool_use_id = text(field(params, "toolCall"), "toolCallId")
        .or_else(|| text(params, "toolCallId"))
        .map(str::to_string);
    draft
}

/// The answer to something Watchman asked: the session a `session/new` made, the close of a
/// turn (`stopReason`), the end of a history replay, a failure.
fn response(rec: &Value, raw: &str, received_ms: i64, state: &mut LineState) -> EventDraft {
    let id = id_key(rec);
    if id.is_some() && state.replay_request == id {
        state.replay_request = None;
    }
    if rec.get("error").is_some_and(|error| !error.is_null()) {
        let mut draft = received(kind::ERROR, raw, received_ms, None);
        draft.text = some_text(text(field(rec, "error"), "message"));
        return draft;
    }
    let result = field(rec, "result");
    let meta = field(result, "_meta");
    let mut draft = match text(result, "stopReason") {
        // The turn's close is its usage; one that ended in a stop or a failure says so instead.
        Some("end_turn") => received(kind::USAGE, raw, received_ms, time_ms(&[result, meta])),
        Some("cancelled") => received(kind::INTERRUPT, raw, received_ms, time_ms(&[result, meta])),
        Some(_) => received(kind::ERROR, raw, received_ms, time_ms(&[result, meta])),
        None => received(kind::SYSTEM, raw, received_ms, None),
    };
    draft.usage = usage_of(result.get("usage").or_else(|| meta.get("usage")));
    draft.provider_session_id = text(result, "sessionId").map(str::to_string);
    draft
}

fn notification(
    method: &str,
    rec: &Value,
    raw: &str,
    received_ms: i64,
    state: &LineState,
) -> EventDraft {
    match method {
        "session/update" => session_update(rec, raw, received_ms, state),
        "cursor/task" => received(kind::SUBAGENT, raw, received_ms, None),
        "cursor/update_todos" => received(kind::SYSTEM, raw, received_ms, None),
        _ => received(kind::OTHER, raw, received_ms, None),
    }
}

fn session_update(rec: &Value, raw: &str, received_ms: i64, state: &LineState) -> EventDraft {
    let params = field(rec, "params");
    let update = params
        .get("update")
        .filter(|update| update.is_object())
        .unwrap_or(params);
    let at = time_ms(&[
        update,
        field(update, "_meta"),
        params,
        field(params, "_meta"),
    ]);
    let tool = text(update, "toolCallId")
        .or_else(|| text(update, "tool_call_id"))
        .or_else(|| text(field(update, "toolCall"), "toolCallId"))
        .map(str::to_string);
    let update_kind = text(update, "sessionUpdate")
        .or_else(|| text(update, "session_update"))
        .or_else(|| text(update, "type"))
        .unwrap_or("");
    let status = text(update, "status").unwrap_or("");

    let row_kind = if state.replay_request.is_some() {
        kind::REPLAY
    } else {
        match update_kind {
            "agent_message_chunk" => kind::ASSISTANT_DELTA,
            "agent_message" => kind::ASSISTANT_TEXT,
            "agent_thought_chunk" => kind::REASONING_DELTA,
            "agent_thought" => kind::REASONING,
            "user_message_chunk" | "user_message" => kind::REPLAY,
            "tool_call" => kind::TOOL_CALL,
            "tool_call_update" => {
                if matches!(status, "completed" | "failed" | "error" | "cancelled") {
                    kind::TOOL_RESULT
                } else {
                    kind::TOOL_CALL
                }
            }
            "tool_call_content_chunk" => kind::TOOL_RESULT_DELTA,
            "usage_update" => kind::USAGE,
            "plan"
            | "current_plan"
            | "available_commands_update"
            | "current_mode_update"
            | "config_option_update"
            | "session_info_update" => kind::SYSTEM,
            _ => kind::OTHER,
        }
    };

    let mut draft = received(row_kind, raw, received_ms, at);
    draft.message_id = text(update, "messageId")
        .or_else(|| text(update, "message_id"))
        .map(str::to_string);
    draft.tool_use_id = tool;
    if update_kind == "usage_update" {
        draft.usage = usage_of(update.get("usage").or(Some(update)));
    }
    draft.parent_tool_use_id = other_session(state, text(params, "sessionId"));
    draft.text = match row_kind {
        kind::ASSISTANT_DELTA | kind::ASSISTANT_TEXT | kind::REASONING_DELTA | kind::REASONING => {
            gather_text(field(update, "content")).or_else(|| some_text(text(update, "text")))
        }
        kind::TOOL_CALL => {
            let name = text(update, "title")
                .or_else(|| text(update, "kind"))
                .unwrap_or("tool");
            let given = [
                field(update, "rawInput"),
                field(update, "raw_input"),
                field(update, "input"),
            ]
            .into_iter()
            .find(|value| !value.is_null())
            .unwrap_or(&Value::Null)
            .clone();
            Some(tool_summary(name, &given))
        }
        kind::TOOL_RESULT | kind::TOOL_RESULT_DELTA => gather_text(field(update, "content"))
            .or_else(|| gather_text(field(update, "rawOutput"))),
        _ => None,
    };
    draft
}

/// What Watchman wrote to the agent: a prompt (to start a turn, or to steer a running one), a
/// cancel, a request to load or resume a session, an answer to something the agent asked.
/// The agent does not echo a prompt as a prompt, so this is where it is logged.
fn classify_sent(
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
    state: &mut LineState,
) -> Vec<EventDraft> {
    let Some(rec) = parse(raw) else {
        return Vec::new();
    };
    let params = field(&rec, "params");
    let provider = text(params, "sessionId").map(str::to_string);
    let method = text(&rec, "method").map(method_name);
    let drafts = match method {
        Some("session/prompt") | Some("session/steer") => {
            // A new turn: whatever replay was open has ended.
            state.replay_request = None;
            let mut drafts = sent_prompts(raw, received_ms, marks);
            fill_text(&mut drafts, params.get("prompt").and_then(gather_text));
            drafts
        }
        Some("session/cancel") => vec![sent_draft(kind::INTERRUPT, raw, received_ms, marks)],
        // A compaction Watchman asked for (`_x.ai/compact_conversation`): Watchman's own words.
        Some(method) if method.contains("compact") => sent_prompts(raw, received_ms, marks),
        Some("session/load") | Some("session/resume") => {
            state.replay_request = id_key(&rec);
            vec![sent_draft(kind::SYSTEM, raw, received_ms, marks)]
        }
        _ => vec![sent_draft(kind::SYSTEM, raw, received_ms, marks)],
    };
    drafts
        .into_iter()
        .map(|mut draft| {
            draft.provider_session_id = provider.clone();
            draft
        })
        .collect()
}

#[cfg(test)]
#[path = "session_events_acp_tests.rs"]
mod tests;
