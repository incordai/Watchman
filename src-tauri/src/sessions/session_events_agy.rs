// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Antigravity, which Watchman runs two ways: as an ACP server (`session_events_acp.rs`) and,
//! where that server does not exist (always so on Windows), through the `agy` CLI's stream-json
//! mode, whose lines this classifies for the session event log (`session_events.rs`). The line
//! itself is stored whole. The names are the ones `antigravityCliProtocol.ts` reads on the
//! window's side. Both come here as agent `antigravity`; a line with a top-level `event` is the
//! CLI's and anything else is handed to the ACP classifier.
//!
//! WHAT IS STORED, AND THE DELTAS: agy writes a reply as `step_update` lines of step type
//! `agent_response`, each with a `text_delta`, and closes the turn with a `result` line whose
//! `result.response` is the whole reply. Both are stored, told apart by kind, with the turn in
//! `message_id` (`agy-turn-<n>`, counted from the prompts Watchman sent) on every one:
//!   - `assistant_text_delta`: one row per fragment, in order. A turn that is cut off (agy has
//!     no cancel message, only a kill) never gets its `result`.
//!   - `usage` (or `error`, `interrupt`): the turn's `result`, which holds `result.response`
//!     whole and the turn's token numbers.
//!
//! A reader takes `result.response` of the `message_id` when its `result` is there and the
//! fragments joined in `seq` order when it is not; reading both counts the text twice. When agy
//! streamed nothing, the `result` is the only row of the reply.
//!
//! TOOLS: a `tool` step is sent when it starts (state ACTIVE) and again when it ends (DONE or
//! ERROR): a `tool_call` row and a `tool_result` row, both with the same `tool_use_id`
//! (`agy-<turn>-<step_index>`, the id the window gives it), each holding the step whole.
//! A step that announces sub-agents is a `subagent` row.
//!
//! IDS AND TIMES: agy puts no unique id on a line, so no row has an event id. The conversation
//! id (`conversation_id`) is the agent's session id and is on every line that names it. The
//! time is the one Watchman received the line unless the line carries a `timestamp`.

use serde_json::Value;

use crate::session_events::{kind, Direction, EventDraft, PromptPart};
use crate::session_events_common::{
    field, fill_text, gather_text, parse, received, sent_draft, sent_prompts, some_text, text,
    time_ms, tool_summary, usage_of, LineState,
};

pub(crate) fn classify(
    direction: Direction,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
    state: &mut LineState,
) -> Vec<EventDraft> {
    let rec = parse(raw);
    let is_cli = rec.as_ref().is_some_and(|rec| text(rec, "event").is_some());
    // What Watchman sent to the CLI is `{"event":"user",...}`; the ACP server never sees that.
    if !is_cli {
        return crate::session_events_acp::classify(direction, raw, received_ms, marks, state);
    }
    let Some(rec) = rec else {
        return Vec::new();
    };
    match direction {
        Direction::Out => classify_sent(&rec, raw, received_ms, marks, state),
        _ => classify_received(&rec, raw, received_ms, state)
            .into_iter()
            .collect(),
    }
}

/// The turn a line belongs to, as the id the window uses.
fn turn_id(state: &LineState) -> String {
    format!("agy-turn-{}", state.turn)
}

/// A conversation id as agy writes it, which is also what Watchman accepts as one.
fn conversation_id(rec: &Value) -> Option<String> {
    let step = field(rec, "step_update");
    let result = field(rec, "result");
    [
        text(rec, "conversation_id"),
        text(step, "conversation_id"),
        text(result, "conversation_id"),
    ]
    .into_iter()
    .flatten()
    .find(|id| {
        id.len() <= 128
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    })
    .map(str::to_string)
}

fn classify_received(
    rec: &Value,
    raw: &str,
    received_ms: i64,
    state: &LineState,
) -> Option<EventDraft> {
    let at = time_ms(&[rec, field(rec, "step_update"), field(rec, "result")]);
    let mut draft = match text(rec, "event").unwrap_or("") {
        "step_update" => step_update(rec, raw, received_ms, at, state),
        "result" => result(rec, raw, received_ms, at, state),
        "init" => received(kind::SYSTEM, raw, received_ms, at),
        _ => received(kind::OTHER, raw, received_ms, at),
    };
    draft.provider_session_id = conversation_id(rec);
    draft.text = event_text(rec, draft.kind);
    Some(draft)
}

/// The plain text of a line: a fragment of the reply, a tool call as its name and input, a
/// tool's output or error, the turn's whole reply (or its error).
fn event_text(rec: &Value, row_kind: &str) -> Option<String> {
    let step = field(rec, "step_update");
    let info = field(step, "tool_info");
    let result = field(rec, "result");
    match row_kind {
        kind::ASSISTANT_DELTA => some_text(text(step, "text_delta")),
        kind::TOOL_CALL => {
            let name = text(info, "name")
                .or_else(|| text(step, "tool_name"))
                .unwrap_or("tool");
            Some(tool_summary(name, field(info, "parameters")))
        }
        kind::TOOL_RESULT => {
            some_text(text(info, "output")).or_else(|| match field(info, "error") {
                Value::String(message) => some_text(Some(message.as_str())),
                other => some_text(text(other, "message")),
            })
        }
        kind::USAGE => some_text(text(result, "response")),
        kind::ERROR => some_text(text(result, "error")),
        _ => None,
    }
}

fn step_update(
    rec: &Value,
    raw: &str,
    received_ms: i64,
    at: Option<i64>,
    state: &LineState,
) -> EventDraft {
    let step = field(rec, "step_update");
    let step_type = text(step, "step_type").unwrap_or("");
    let has_subagents = field(field(step, "subagent_info"), "subagents")
        .as_array()
        .is_some_and(|subagents| !subagents.is_empty());
    let tool_id = || {
        format!(
            "agy-{}-{}",
            state.turn,
            step.get("step_index")
                .and_then(Value::as_i64)
                .map_or("x".to_string(), |n| n.to_string())
        )
    };
    if has_subagents {
        return received(kind::SUBAGENT, raw, received_ms, at);
    }
    if step_type == "agent_response" {
        let has_text = text(step, "text_delta").is_some();
        let mut draft = received(
            if has_text {
                kind::ASSISTANT_DELTA
            } else {
                kind::SYSTEM
            },
            raw,
            received_ms,
            at,
        );
        draft.message_id = Some(turn_id(state));
        return draft;
    }
    if step_type == "tool" {
        let settled = matches!(text(step, "state"), Some(step_state) if step_state != "ACTIVE");
        let mut draft = received(
            if settled {
                kind::TOOL_RESULT
            } else {
                kind::TOOL_CALL
            },
            raw,
            received_ms,
            at,
        );
        draft.tool_use_id = Some(tool_id());
        return draft;
    }
    received(kind::SYSTEM, raw, received_ms, at)
}

/// The turn's end: its reply and numbers, a failure, or a cancel.
fn result(
    rec: &Value,
    raw: &str,
    received_ms: i64,
    at: Option<i64>,
    state: &LineState,
) -> EventDraft {
    let result = field(rec, "result");
    let status = text(result, "status").unwrap_or("").to_uppercase();
    let row_kind = match status.as_str() {
        "CANCELED" | "CANCELLED" | "INTERRUPTED" => kind::INTERRUPT,
        "ERROR" | "INVALID" => kind::ERROR,
        _ => kind::USAGE,
    };
    let mut draft = received(row_kind, raw, received_ms, at);
    draft.message_id = Some(turn_id(state));
    draft.usage = usage_of(result.get("usage"));
    draft
}

/// What Watchman wrote to the CLI: a turn's prompt (agy takes a line per turn, and `/compact`
/// is one), logged here because agy does not echo it. It also numbers the turn.
fn classify_sent(
    rec: &Value,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
    state: &mut LineState,
) -> Vec<EventDraft> {
    if text(rec, "event") == Some("user") {
        state.turn += 1;
        let mut drafts = sent_prompts(raw, received_ms, marks);
        fill_text(
            &mut drafts,
            field(rec, "message").get("content").and_then(gather_text),
        );
        return drafts;
    }
    vec![sent_draft(kind::SYSTEM, raw, received_ms, marks)]
}

#[cfg(test)]
#[path = "session_events_agy_tests.rs"]
mod tests;
