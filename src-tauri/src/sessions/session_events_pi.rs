// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Pi and Omp (`pi --mode rpc`, `omp --mode rpc`: one JSON object per line on stdin and stdout),
//! classified for the session event log (`session_events.rs`). The two speak the same protocol,
//! so one classifier serves both under their own agent names. The line itself is stored whole.
//! The names are the ones `piProtocol.ts` and `piFamily.ts` read on the window's side.
//!
//! WHAT IS STORED, AND THE DELTAS: Pi streams a reply as `message_update` lines, and every one of
//! them repeats the whole message so far (`message`), so storing them would store the reply
//! again for each token. They are NOT stored. The finished message arrives as `message_end`
//! with all of its content (text, thinking, tool calls) and its usage, and a message that was
//! stopped is still ended, with its partial content and `stopReason: "aborted"`; that row is
//! the record. The same goes for `tool_execution_update`, which repeats the output so far:
//! `tool_execution_end` carries the whole result and is the `tool_result` row. `agent_end` and
//! `turn_end` are not stored either: they repeat the messages and results already stored one
//! by one, and `agent_settled` closes a run. Everything else Pi writes is stored.
//!   - `message_end` of the assistant: `tool_call` when it holds a tool call, else
//!     `assistant_text`, else `reasoning`; `error` when it stopped with `stopReason: "error"`.
//!     It carries the model and the usage (`usage.input`, `output`, `cacheRead`, `cacheWrite`).
//!   - `tool_execution_end`: `tool_result`, `tool_use_id` the call's id. The `toolResult`
//!     message that follows holds the same result and is a `system` row, as is
//!     `tool_execution_start`, which the assistant's message already named.
//!   - `message_start` and `message_end` of the owner's prompt, which Pi echoes back, are `replay`.
//!
//! Omp's `custom` messages (an advisor's notes, an extension's) are `system` rows.
//!
//! IDS AND TIMES: Pi puts no id on its lines, so no row has an event id; `message_id` is the
//! message's own `id` or `responseId` when it has one. The agent's session id (`sessionId`) comes
//! from the answer to `get_state` (and to a fork, and Omp's `session_info_update`), or from the
//! spawn when it resumed one. The time is the message's own `timestamp` when the line has one,
//! else when Watchman received it.

use serde_json::Value;

use crate::session_events::{kind, Direction, EventDraft, PromptPart, Usage};
use crate::session_events_common::{
    field, fill_text, first_number, gather_text, join_text, other_line, parse, received,
    sent_draft, sent_prompts, some_text, text, time_ms, tool_summary, LineState,
};

pub(crate) fn classify(
    direction: Direction,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
    _state: &mut LineState,
) -> Vec<EventDraft> {
    match direction {
        Direction::Out => classify_sent(raw, received_ms, marks),
        _ => classify_received(raw, received_ms).into_iter().collect(),
    }
}

/// The blocks of a message's content that are of `block_type`.
fn has_block(message: &Value, block_type: &str) -> bool {
    message
        .get("content")
        .and_then(Value::as_array)
        .is_some_and(|blocks| {
            blocks
                .iter()
                .any(|block| text(block, "type") == Some(block_type))
        })
}

/// The id of the first tool call a message holds.
fn first_call_id(message: &Value) -> Option<String> {
    message
        .get("content")
        .and_then(Value::as_array)?
        .iter()
        .filter(|block| text(block, "type") == Some("toolCall"))
        .find_map(|block| text(block, "id"))
        .map(str::to_string)
}

fn classify_received(raw: &str, received_ms: i64) -> Option<EventDraft> {
    let Some(rec) = parse(raw) else {
        return other_line(raw, received_ms);
    };
    let line_type = text(&rec, "type").unwrap_or("");
    match line_type {
        // Each repeats the whole message or output so far; the end of it is stored.
        "message_update" | "tool_execution_update" | "agent_end" | "turn_end" => return None,
        _ => {}
    }
    let message = field(&rec, "message");
    let mut draft = received(kind::SYSTEM, raw, received_ms, None);
    match line_type {
        "message_start" | "message_end" => {
            let role = text(message, "role").unwrap_or("");
            let at = time_ms(&[message, &rec]);
            draft = received(kind::SYSTEM, raw, received_ms, at);
            draft.message_id = text(message, "id")
                .or_else(|| text(message, "responseId"))
                .map(str::to_string);
            let ended = line_type == "message_end";
            draft.kind = match role {
                "user" => kind::REPLAY,
                "assistant" if ended => {
                    draft.model = text(message, "model").map(str::to_string);
                    let usage = field(message, "usage");
                    draft.usage = Usage {
                        input: first_number(usage, &["input", "inputTokens"]),
                        output: first_number(usage, &["output", "outputTokens"]),
                        cache_read: first_number(usage, &["cacheRead", "cacheReadTokens"]),
                        cache_creation: first_number(usage, &["cacheWrite", "cacheWriteTokens"]),
                    };
                    draft.tool_use_id = first_call_id(message);
                    if text(message, "stopReason") == Some("error") {
                        kind::ERROR
                    } else if draft.tool_use_id.is_some() {
                        kind::TOOL_CALL
                    } else if has_block(message, "text") {
                        kind::ASSISTANT_TEXT
                    } else if has_block(message, "thinking") {
                        kind::REASONING
                    } else {
                        kind::ASSISTANT_TEXT
                    }
                }
                "toolResult" => {
                    draft.tool_use_id = text(message, "toolCallId").map(str::to_string);
                    kind::SYSTEM
                }
                _ => kind::SYSTEM,
            };
        }
        "tool_execution_start" => {
            draft.tool_use_id = text(&rec, "toolCallId").map(str::to_string);
        }
        "tool_execution_end" => {
            draft.kind = kind::TOOL_RESULT;
            draft.tool_use_id = text(&rec, "toolCallId").map(str::to_string);
        }
        "compaction_start" | "compaction_end" => draft.kind = kind::COMPACTION,
        "auto_retry_start" => draft.kind = kind::ERROR,
        "response" => {
            let data = field(&rec, "data");
            draft.provider_session_id = text(data, "sessionId").map(str::to_string);
            if rec.get("success").and_then(Value::as_bool) == Some(false) {
                draft.kind = kind::ERROR;
            }
        }
        "session_info_update" => {
            draft.provider_session_id = text(&rec, "sessionId").map(str::to_string);
        }
        "agent_start"
        | "turn_start"
        | "agent_settled"
        | "auto_retry_end"
        | "extension_ui_request"
        | "config_update"
        | "command_output"
        | "prompt_result"
        | "available_commands_update"
        | "advisor_yielded" => {}
        _ => draft.kind = kind::OTHER,
    }
    draft.text = event_text(line_type, &rec, message, draft.kind);
    Some(draft)
}

/// The plain text of a line: what a finished assistant message said (its text, or its thinking
/// when that is all it holds, with its tool calls as name and input), a tool's result, an error's
/// message.
fn event_text(line_type: &str, rec: &Value, message: &Value, row_kind: &str) -> Option<String> {
    match row_kind {
        kind::ASSISTANT_TEXT | kind::REASONING | kind::TOOL_CALL if line_type == "message_end" => {
            let mut parts: Vec<String> = Vec::new();
            let blocks = message
                .get("content")
                .and_then(Value::as_array)
                .map_or(&[][..], |blocks| blocks.as_slice());
            for block in blocks {
                match text(block, "type").unwrap_or("") {
                    "text" if row_kind != kind::REASONING => {
                        parts.extend(some_text(text(block, "text")))
                    }
                    "thinking" if row_kind == kind::REASONING => {
                        parts.extend(some_text(text(block, "thinking")))
                    }
                    "toolCall" if row_kind == kind::TOOL_CALL => parts.push(tool_summary(
                        text(block, "name").unwrap_or("tool"),
                        match block.get("arguments") {
                            Some(arguments) => arguments,
                            None => field(block, "args"),
                        },
                    )),
                    _ => {}
                }
            }
            join_text(parts)
        }
        kind::TOOL_RESULT => gather_text(field(field(rec, "result"), "content")),
        kind::ERROR => some_text(text(message, "errorMessage"))
            .or_else(|| some_text(text(rec, "errorMessage")))
            .or_else(|| some_text(text(rec, "error"))),
        _ => None,
    }
}

/// What Watchman wrote to Pi: a prompt, a steer or a compaction it asked for, an abort, an
/// answer to a question or a confirmation (`extension_ui_response`), any other command. Pi does
/// not echo a prompt as a prompt, so this is where it is logged.
fn classify_sent(raw: &str, received_ms: i64, marks: &[PromptPart]) -> Vec<EventDraft> {
    let Some(rec) = parse(raw) else {
        return Vec::new();
    };
    match text(&rec, "type") {
        Some("prompt") | Some("steer") | Some("follow_up") => {
            let mut drafts = sent_prompts(raw, received_ms, marks);
            fill_text(&mut drafts, some_text(text(&rec, "message")));
            drafts
        }
        Some("compact") => sent_prompts(raw, received_ms, marks),
        Some("abort") => vec![sent_draft(kind::INTERRUPT, raw, received_ms, marks)],
        _ => vec![sent_draft(kind::SYSTEM, raw, received_ms, marks)],
    }
}

#[cfg(test)]
#[path = "session_events_pi_tests.rs"]
mod tests;
