//! Claude Code's stream-json lines, classified for the session event log
//! (`session_events.rs`). The line itself is stored whole; this only reads what a reader needs
//! to find it: the kind, Claude's ids, the time, the model and the tokens.
//!
//! The field names are the ones `claudeProtocol.ts` reads on the window's side.

use serde_json::Value;

use crate::session_events::{
    clean_origin, kind, prompt_kind, Direction, EventDraft, PromptPart, Usage, UNMARKED,
};

/// The kind and the columns of one line, or None for a line that is not logged: `keep_alive`,
/// which says nothing, and `stream_event`, the token-by-token partial messages whose text and
/// tool inputs the complete `assistant` message repeats whole.
///
/// A line Watchman sent is one event, or one per part when `marks` says its text was written by
/// different hands (the owner's words with a memory packet before them): see `classify_sent`.
pub(crate) fn classify(direction: Direction, raw: &str, received_ms: i64, marks: &[PromptPart]) -> Vec<EventDraft> {
    match direction {
        Direction::Out => classify_sent(raw, received_ms, marks),
        _ => classify_received(raw, received_ms).into_iter().collect(),
    }
}

fn parse(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    serde_json::from_str::<Value>(trimmed)
        .ok()
        .filter(|value| value.is_object())
}

/// A string field that is not empty.
fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str).filter(|text| !text.is_empty())
}

fn number(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(Value::as_i64)
}

fn content(rec: &Value) -> &[Value] {
    rec.get("message")
        .and_then(|message| message.get("content"))
        .and_then(Value::as_array)
        .map(|blocks| blocks.as_slice())
        .unwrap_or(&[])
}

fn blocks_of<'a>(rec: &'a Value, types: &'a [&'a str]) -> impl Iterator<Item = &'a Value> + 'a {
    content(rec)
        .iter()
        .filter(move |block| block.get("type").and_then(Value::as_str).is_some_and(|t| types.contains(&t)))
}

const TOOL_USE_BLOCKS: [&str; 3] = ["tool_use", "server_tool_use", "mcp_tool_use"];

/// The event's own time, when the line carries one: an RFC 3339 string or a number of
/// milliseconds (or seconds) in `timestamp`.
fn stream_time_ms(rec: &Value) -> Option<i64> {
    let stamp = rec.get("timestamp")?;
    if let Some(text) = stamp.as_str() {
        let date = time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339).ok()?;
        return i64::try_from(date.unix_timestamp_nanos() / 1_000_000).ok();
    }
    let value = stamp.as_f64()?;
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    // Below 10^11 it is seconds (that is year 5138 in milliseconds).
    Some(if value < 1e11 { (value * 1000.0) as i64 } else { value as i64 })
}

fn usage_of(usage: Option<&Value>) -> Usage {
    let Some(usage) = usage.filter(|usage| usage.is_object()) else {
        return Usage::default();
    };
    Usage {
        input: number(usage, "input_tokens"),
        output: number(usage, "output_tokens"),
        cache_read: number(usage, "cache_read_input_tokens"),
        cache_creation: number(usage, "cache_creation_input_tokens"),
    }
}

/// Claude's own session id on a line, by the rule the window uses (`claudeProtocol.ts`
/// `sessionIdFromMessage`): not a hook's line and not a sub-agent's, which can carry an id of
/// their own that is not the conversation's.
fn provider_session_id(rec: &Value) -> Option<String> {
    if text(rec, "type") == Some("system") && text(rec, "subtype").is_some_and(|s| s.starts_with("hook_")) {
        return None;
    }
    if text(rec, "parent_tool_use_id").is_some() {
        return None;
    }
    text(rec, "session_id").map(str::to_string)
}

fn classify_received(raw: &str, received_ms: i64) -> Option<EventDraft> {
    let Some(rec) = parse(raw) else {
        // Not JSON: still something the agent printed on its output.
        if raw.trim().is_empty() {
            return None;
        }
        return Some(EventDraft::new(kind::OTHER, Direction::In, received_ms, raw));
    };
    let line_type = text(&rec, "type").unwrap_or("");
    if line_type == "keep_alive" || line_type == "stream_event" {
        return None;
    }
    let (kind, tool_use_id) = if rec.get("isReplay").and_then(Value::as_bool) == Some(true) {
        // Sent again when a session is resumed; the first time it was logged as what it was.
        (kind::REPLAY, None)
    } else if line_type == "user" && rec.get("isCompactSummary").and_then(Value::as_bool) == Some(true) {
        // Claude's own summary of the conversation, which it writes back as a user-role line:
        // not something the owner said.
        (kind::COMPACTION_SUMMARY, None)
    } else {
        kind_of(line_type, &rec)
    };
    let stream_time = stream_time_ms(&rec);
    let mut draft = EventDraft::new(kind, Direction::In, stream_time.unwrap_or(received_ms), raw);
    if stream_time.is_some() {
        draft.at_source = "stream";
    }
    draft.event_uid = text(&rec, "uuid").map(str::to_string);
    draft.provider_session_id = provider_session_id(&rec);
    draft.parent_tool_use_id = text(&rec, "parent_tool_use_id").map(str::to_string);
    draft.tool_use_id = tool_use_id;
    match line_type {
        "assistant" => {
            let message = rec.get("message");
            draft.message_id = message.and_then(|m| text(m, "id")).map(str::to_string);
            draft.model = message.and_then(|m| text(m, "model")).map(str::to_string);
            draft.usage = usage_of(message.and_then(|m| m.get("usage")));
        }
        "result" => draft.usage = usage_of(rec.get("usage")),
        _ => {}
    }
    Some(draft)
}

/// What a line is, and the tool call it is about when it names one.
fn kind_of(line_type: &str, rec: &Value) -> (&'static str, Option<String>) {
    match line_type {
        "assistant" => {
            let tool = blocks_of(rec, &TOOL_USE_BLOCKS)
                .find_map(|block| text(block, "id"))
                .map(str::to_string);
            if text(rec, "error").is_some() {
                return (kind::ERROR, tool);
            }
            if tool.is_some() {
                return (kind::TOOL_CALL, tool);
            }
            if blocks_of(rec, &["text"]).next().is_some() {
                return (kind::ASSISTANT_TEXT, None);
            }
            if blocks_of(rec, &["thinking", "redacted_thinking"]).next().is_some() {
                return (kind::REASONING, None);
            }
            (kind::ASSISTANT_TEXT, None)
        }
        "user" => {
            let tool = blocks_of(rec, &["tool_result"])
                .find_map(|block| text(block, "tool_use_id"))
                .map(str::to_string);
            if tool.is_some() {
                return (kind::TOOL_RESULT, tool);
            }
            // The marker Claude writes when the owner stops it (`sessionSaver.ts` `isMeta`).
            let interrupted = content(rec).iter().any(|block| {
                text(block, "text").is_some_and(|t| t.starts_with("[Request interrupted by user"))
            });
            (if interrupted { kind::INTERRUPT } else { kind::SYSTEM }, None)
        }
        "result" => (result_kind(rec), None),
        "system" => {
            let subtype = text(rec, "subtype").unwrap_or("");
            let tool = text(rec, "tool_use_id").map(str::to_string);
            let kind = match subtype {
                _ if subtype.starts_with("compact") => kind::COMPACTION,
                "task_started" | "task_progress" | "task_updated" | "task_notification"
                | "background_tasks_changed" => kind::SUBAGENT,
                "api_retry" => kind::ERROR,
                _ => kind::SYSTEM,
            };
            (kind, tool)
        }
        "tool_progress" => (kind::SYSTEM, text(rec, "tool_use_id").map(str::to_string)),
        "control_request" | "sdk_control_request" | "control_response" | "control_cancel_request"
        | "rate_limit_event" => (kind::SYSTEM, None),
        _ => (kind::OTHER, None),
    }
}

/// A turn's closing line is its usage; one that ended in a stop or a failure says so instead
/// (`claudeProtocol.ts` `turnStatusFromResult`). The usage is on the row either way.
fn result_kind(rec: &Value) -> &'static str {
    if text(rec, "subtype") == Some("success") && rec.get("is_error").and_then(Value::as_bool) != Some(true) {
        return kind::USAGE;
    }
    let terminal = text(rec, "terminal_reason").unwrap_or("");
    let errors = rec
        .get("errors")
        .and_then(Value::as_array)
        .map(|errors| {
            errors
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase()
        })
        .unwrap_or_default();
    if terminal == "aborted_tools" || terminal == "aborted_streaming" || errors.contains("interrupt") {
        kind::INTERRUPT
    } else {
        kind::ERROR
    }
}

/// What Watchman wrote to Claude's stdin: the owner's prompt, an answer to a permission
/// request, a request such as an interrupt. Claude does not echo any of them.
///
/// A prompt is the owner's only when its `marks` say so: the owner's own text is a
/// `user_prompt` and everything Watchman wrote is an `automated_prompt` with its origin. A write
/// that says nothing is automated.
fn classify_sent(raw: &str, received_ms: i64, marks: &[PromptPart]) -> Vec<EventDraft> {
    let Some(rec) = parse(raw) else {
        return Vec::new();
    };
    let parent = text(&rec, "parent_tool_use_id").map(str::to_string);
    let provider = provider_session_id(&rec);
    let drafts = if text(&rec, "type") == Some("user") {
        sent_prompts(raw, received_ms, marks)
    } else {
        vec![classify_sent_request(&rec, raw, received_ms, marks)]
    };
    drafts
        .into_iter()
        .map(|mut draft| {
            draft.parent_tool_use_id = parent.clone();
            draft.provider_session_id = provider.clone();
            draft
        })
        .collect()
}

/// The events of a prompt Watchman sent. One part, or none, is one event holding the line as
/// written. Several parts are one event each holding that part's text (the line would put the
/// owner's words and the memory packet in one row, and a reader cannot tell them apart); a
/// part without its text, which cannot be split, makes the whole write one automated event.
fn sent_prompts(raw: &str, received_ms: i64, marks: &[PromptPart]) -> Vec<EventDraft> {
    let whole = |origin: String| {
        let mut draft = EventDraft::new(prompt_kind(&origin), Direction::Out, received_ms, raw);
        draft.origin = Some(origin);
        vec![draft]
    };
    match marks {
        [] => whole(UNMARKED.to_string()),
        [only] => whole(clean_origin(&only.origin)),
        parts if parts.iter().any(|part| part.text.is_none()) => whole(UNMARKED.to_string()),
        parts => {
            let split: Vec<EventDraft> = parts
                .iter()
                .filter_map(|part| {
                    let part_text = part.text.as_deref().filter(|text| !text.is_empty())?;
                    let origin = clean_origin(&part.origin);
                    let payload = serde_json::json!({ "text": part_text }).to_string();
                    let mut draft = EventDraft::new(prompt_kind(&origin), Direction::Out, received_ms, &payload);
                    draft.origin = Some(origin);
                    Some(draft)
                })
                .collect();
            if split.is_empty() {
                whole(UNMARKED.to_string())
            } else {
                split
            }
        }
    }
}

/// A request or an answer Watchman sent. An answer (a permission decision, an option chosen)
/// carries who gave it when the write says: `owner` at the prompt, or `proxy`, which answers as
/// the owner. An answer that does not say has no origin; only prompts are presumed automated.
fn classify_sent_request(rec: &Value, raw: &str, received_ms: i64, marks: &[PromptPart]) -> EventDraft {
    let kind = match text(rec, "type").unwrap_or("") {
        "control_request" => {
            let subtype = rec.get("request").and_then(|request| text(request, "subtype"));
            if subtype == Some("interrupt") {
                kind::INTERRUPT
            } else {
                kind::SYSTEM
            }
        }
        "control_response" => kind::SYSTEM,
        _ => kind::OTHER,
    };
    let mut draft = EventDraft::new(kind, Direction::Out, received_ms, raw);
    if let [only] = marks {
        draft.origin = Some(clean_origin(&only.origin));
    }
    draft
}

#[cfg(test)]
#[path = "session_events_claude_tests.rs"]
mod tests;
