// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Codex's app-server lines (JSON-RPC without a version header, one JSON object per line),
//! classified for the session event log (`session_events.rs`). The line itself is stored whole;
//! this only reads what a reader needs to find it. The method and field names are the ones
//! `codexProtocol.ts` reads on the window's side.
//!
//! WHAT IS STORED, AND THE DELTAS: Codex streams an item's text as `item/.../delta`
//! notifications and then sends the finished item in `item/completed`, which carries the whole
//! text (an agent message), the whole summary (reasoning) or the whole output (a command). Both
//! are stored, told apart by kind, with the item's id in `message_id` (and `tool_use_id` for a
//! tool) on every one of them:
//!   - `assistant_text_delta`, `reasoning_delta`, `tool_result_delta`: one row per delta, in
//!     the order they arrived. These exist because an item that is cut off (the owner stops the
//!     turn, the process dies) never gets its `item/completed`, and its text would otherwise
//!     be lost.
//!   - `assistant_text`, `reasoning`, `tool_result`: the finished item, whole.
//!
//! A reader takes, for each `message_id`, the finished row when there is one and otherwise the
//! deltas of that id joined in `seq` order. Reading both would count the text twice.
//!
//! THE THREAD: the id comes from the response to `thread/start`, `thread/resume` and
//! `thread/fork`, which names the thread (`result.thread.id`), or from the spawn when it resumed
//! one. A notification that names another thread is a sub-agent's: its row keeps its kind and
//! carries that thread's id in `parent_tool_use_id`, because Codex names the thread and not the
//! call that started it.
//!
//! IDS AND TIMES: an item or a turn has an id that is unique, so `item:<id>:started`,
//! `item:<id>:completed` and `turn:<id>:started|completed|aborted` are the event ids and a
//! line seen twice is stored once. Deltas and requests have none. The time is the item's or
//! turn's own (`completedAt`, `startedAt`, `timestamp`) when the line carries one, else the time
//! Watchman received it.

use serde_json::Value;

use crate::session_events::{kind, Direction, EventDraft, PromptPart, Usage};
use crate::session_events_common::{
    field, fill_text, gather_text, join_text, number, other_line, other_session, parse, received,
    sent_draft, sent_prompts, some_text, text, time_ms, tool_summary, usage_of, LineState,
};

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

fn classify_received(raw: &str, received_ms: i64, state: &mut LineState) -> Option<EventDraft> {
    let Some(rec) = parse(raw) else {
        return other_line(raw, received_ms);
    };
    let method = text(&rec, "method");
    let answered = rec.get("id").is_some_and(|id| !id.is_null());
    match (method, answered) {
        (Some(method), false) => Some(notification(method, &rec, raw, received_ms, state)),
        (Some(_), true) => Some(server_request(&rec, raw, received_ms)),
        (None, true) => Some(response(&rec, raw, received_ms)),
        (None, false) => Some(received(kind::OTHER, raw, received_ms, None)),
    }
}

/// The answer to something Watchman asked: a failure, the thread a start or resume opened (a
/// resumed thread that comes back with its turns is the history sent again), or any other
/// result.
fn response(rec: &Value, raw: &str, received_ms: i64) -> EventDraft {
    if rec.get("error").is_some_and(|error| !error.is_null()) {
        let mut draft = received(kind::ERROR, raw, received_ms, None);
        draft.text = some_text(text(field(rec, "error"), "message"));
        return draft;
    }
    let thread = field(field(rec, "result"), "thread");
    let resent = thread
        .get("turns")
        .and_then(Value::as_array)
        .is_some_and(|turns| !turns.is_empty());
    let mut draft = received(
        if resent { kind::REPLAY } else { kind::SYSTEM },
        raw,
        received_ms,
        None,
    );
    draft.provider_session_id = text(thread, "id").map(str::to_string);
    draft
}

/// What Codex asks Watchman to decide: a command or an edit to approve, a question, a
/// permission. The answer is what Watchman sends back.
fn server_request(rec: &Value, raw: &str, received_ms: i64) -> EventDraft {
    let params = field(rec, "params");
    let mut draft = received(kind::SYSTEM, raw, received_ms, time_ms(&[params]));
    draft.tool_use_id = text(params, "itemId").map(str::to_string);
    draft
}

fn notification(
    method: &str,
    rec: &Value,
    raw: &str,
    received_ms: i64,
    state: &mut LineState,
) -> EventDraft {
    let params = field(rec, "params");
    let item = field(params, "item");
    let turn = field(params, "turn");
    let at = time_ms(&[item, turn, params]);

    let mut event_uid: Option<String> = None;
    let mut message_id: Option<String> = text(params, "itemId").map(str::to_string);
    let mut tool_use_id: Option<String> = None;
    let mut usage = Usage::default();

    let row_kind = match method {
        "item/started" | "item/completed" => {
            let completed = method == "item/completed";
            let (row_kind, tool) = item_kind(completed, item);
            if let Some(id) = text(item, "id") {
                event_uid = Some(format!(
                    "item:{id}:{}",
                    if completed { "completed" } else { "started" }
                ));
                message_id = Some(id.to_string());
            }
            tool_use_id = tool;
            row_kind
        }
        "item/fileChange/patchUpdated" => {
            tool_use_id = text(params, "itemId").map(str::to_string);
            kind::TOOL_CALL
        }
        "turn/started" | "turn/completed" | "turn/aborted" => {
            let turn_id = text(turn, "id").or_else(|| text(params, "turnId"));
            let stage = method.trim_start_matches("turn/");
            if let Some(id) = turn_id {
                event_uid = Some(format!("turn:{id}:{stage}"));
                message_id = Some(id.to_string());
            }
            match (method, text(turn, "status").unwrap_or("")) {
                ("turn/aborted", _) | (_, "interrupted") | (_, "cancelled") => kind::INTERRUPT,
                (_, "failed") => kind::ERROR,
                _ => kind::SYSTEM,
            }
        }
        "thread/tokenUsage/updated" => {
            message_id = text(params, "turnId").map(str::to_string);
            let token_usage = field(params, "tokenUsage");
            let total = number(field(token_usage, "total"), "totalTokens");
            // Codex sends a reading again when nothing has moved; the repeat is kept whole but
            // counts for nothing, as `addCodexTurnUsage` in the window decides too.
            if total.is_none() || total != state.last_total {
                usage = usage_of(token_usage.get("last"));
            }
            if total.is_some() {
                state.last_total = total;
            }
            kind::USAGE
        }
        "error" => kind::ERROR,
        "thread/compacted" => kind::COMPACTION,
        _ if method.starts_with("item/")
            && (method.ends_with("/delta") || method.ends_with("Delta")) =>
        {
            if method.contains("agentMessage") || method.contains("/plan/") {
                kind::ASSISTANT_DELTA
            } else if method.contains("reasoning") {
                kind::REASONING_DELTA
            } else {
                tool_use_id = text(params, "itemId").map(str::to_string);
                kind::TOOL_RESULT_DELTA
            }
        }
        _ if method.starts_with("item/")
            || method.starts_with("thread/")
            || method.starts_with("turn/")
            || method.starts_with("account/")
            || method.starts_with("mcpServer/")
            || method == "warning"
            || method == "configWarning" =>
        {
            kind::SYSTEM
        }
        _ => kind::OTHER,
    };

    let mut draft = received(row_kind, raw, received_ms, at);
    draft.event_uid = event_uid;
    draft.message_id = message_id;
    draft.tool_use_id = tool_use_id;
    draft.usage = usage;
    draft.parent_tool_use_id = other_session(state, text(params, "threadId"));
    draft.text = event_text(method, params, item, turn, row_kind);
    draft
}

/// The plain text of a notification: a delta's text, a finished reply, reasoning or tool output,
/// a tool call as its name and input, an error's message.
fn event_text(
    method: &str,
    params: &Value,
    item: &Value,
    turn: &Value,
    row_kind: &str,
) -> Option<String> {
    match row_kind {
        kind::ASSISTANT_DELTA | kind::REASONING_DELTA | kind::TOOL_RESULT_DELTA => {
            params.get("delta").and_then(gather_text)
        }
        kind::ASSISTANT_TEXT => {
            some_text(text(item, "text")).or_else(|| some_text(text(item, "review")))
        }
        kind::REASONING => join_text(
            [field(item, "summary"), field(item, "content")]
                .into_iter()
                .filter_map(gather_text)
                .collect(),
        ),
        kind::TOOL_CALL if method == "item/started" => {
            Some(match text(item, "type").unwrap_or("") {
                "commandExecution" => tool_summary("shell", field(item, "command")),
                "mcpToolCall" => tool_summary(
                    &format!(
                        "{}:{}",
                        text(item, "server").unwrap_or(""),
                        text(item, "tool").unwrap_or("")
                    ),
                    field(item, "arguments"),
                ),
                "webSearch" => tool_summary("web_search", field(item, "query")),
                "fileChange" => tool_summary("file_change", field(item, "changes")),
                other => tool_summary(other, &Value::Null),
            })
        }
        kind::TOOL_RESULT => some_text(text(item, "aggregatedOutput"))
            .or_else(|| some_text(text(item, "output")))
            .or_else(|| gather_text(field(item, "result")))
            .or_else(|| gather_text(field(item, "error"))),
        kind::ERROR => some_text(text(field(params, "error"), "message"))
            .or_else(|| some_text(text(field(turn, "error"), "message")))
            .or_else(|| some_text(text(params, "message"))),
        _ => None,
    }
}

/// The kind of a thread item and the tool call it is, when it is one.
fn item_kind(completed: bool, item: &Value) -> (&'static str, Option<String>) {
    let id = text(item, "id").map(str::to_string);
    let item_type = text(item, "type").unwrap_or("");
    match item_type {
        // What Watchman sent, echoed back: the prompt was logged when it was sent.
        "userMessage" => (kind::REPLAY, None),
        "agentMessage" | "plan" | "exitedReviewMode" => (
            if completed {
                kind::ASSISTANT_TEXT
            } else {
                kind::SYSTEM
            },
            None,
        ),
        "reasoning" => (
            if completed {
                kind::REASONING
            } else {
                kind::SYSTEM
            },
            None,
        ),
        "enteredReviewMode" => (kind::SYSTEM, None),
        "contextCompaction" => (kind::COMPACTION, None),
        "collabAgentToolCall" | "subAgentActivity" => (kind::SUBAGENT, id),
        other if other.ends_with("ToolCall") || TOOL_ITEMS.contains(&other) => (
            if completed {
                kind::TOOL_RESULT
            } else {
                kind::TOOL_CALL
            },
            id,
        ),
        _ => (kind::OTHER, None),
    }
}

const TOOL_ITEMS: [&str; 6] = [
    "commandExecution",
    "fileChange",
    "mcpToolCall",
    "webSearch",
    "imageGeneration",
    "imageView",
];

/// What Watchman wrote to Codex: a turn's prompt (to start it or to steer it), a compaction it
/// asked for, an interrupt, an answer to something Codex asked, any other request. Codex does
/// not echo a prompt as a prompt, so this is where it is logged.
fn classify_sent(raw: &str, received_ms: i64, marks: &[PromptPart]) -> Vec<EventDraft> {
    let Some(rec) = parse(raw) else {
        return Vec::new();
    };
    let params = field(&rec, "params");
    let provider = text(params, "threadId").map(str::to_string);
    let drafts = match text(&rec, "method") {
        Some("turn/start") | Some("turn/steer") => {
            let mut drafts = sent_prompts(raw, received_ms, marks);
            fill_text(&mut drafts, params.get("input").and_then(gather_text));
            drafts
        }
        Some("thread/compact/start") => sent_prompts(raw, received_ms, marks),
        Some("turn/interrupt") => vec![sent_draft(kind::INTERRUPT, raw, received_ms, marks)],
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
#[path = "session_events_codex_tests.rs"]
mod tests;
