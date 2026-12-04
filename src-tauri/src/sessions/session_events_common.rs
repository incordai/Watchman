// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! What the agents' classifiers for the session event log share (`session_events.rs`): reading
//! a line, the event's own time, token numbers, the prompts Watchman sent, and what a
//! classifier remembers between the lines of one run.
//!
//! A classifier turns one line into the events it stands for. Claude's is
//! `session_events_claude.rs`; the others are `session_events_codex.rs`, `session_events_acp.rs`
//! (Cursor, Grok, Hermes, Incode, Fx, and Antigravity's server), `session_events_agy.rs`
//! (Antigravity's CLI), `session_events_opencode.rs` and `session_events_pi.rs` (Pi and Omp).
//! An agent this log has no classifier for is kept by `classify_other`, so a harness added later
//! loses nothing while its classifier is written.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::session_events::{
    clean_origin, kind, prompt_kind, Direction, EventDraft, PromptPart, Usage, UNMARKED,
};

/// A JSON null to hand back for a field that is not there, so a path of lookups needs no
/// `Option` at every step.
static NULL: Value = Value::Null;

/// Most message and part ids one run remembers; past it the map starts over rather than grow.
const MAX_REMEMBERED: usize = 4096;

/// What a classifier remembers between the lines of one agent run. The writer owns one per
/// running agent, sets `session` before each line, and drops it when the run ends.
#[derive(Default)]
pub(crate) struct LineState {
    /// The agent's session id as far as the log knows it. A line that names another session
    /// belongs to something the agent started (a sub-agent), not to the chat itself.
    pub session: Option<String>,
    /// ACP: the id of a `session/load` or `session/resume` request not yet answered. The agent
    /// sends the conversation's history again as updates in between; those are `replay`.
    pub replay_request: Option<String>,
    /// Prompts sent to this run so far, which number the turns of an agent whose lines do not.
    pub turn: u64,
    /// Codex: the thread total of the last token reading, because Codex repeats a reading that
    /// has not moved and a repeat must not count again.
    pub last_total: Option<i64>,
    /// OpenCode: sessions that are the chat's own sub-agents, learned from their parent id.
    pub children: HashSet<String>,
    /// OpenCode: the role of each message and the type of each part seen, so a delta or a
    /// snapshot of a part can be told from the owner's echoed prompt.
    pub roles: HashMap<String, String>,
    pub parts: HashMap<String, String>,
}

impl LineState {
    pub(crate) fn remember_role(&mut self, message_id: &str, role: &str) {
        if self.roles.len() >= MAX_REMEMBERED {
            self.roles.clear();
        }
        self.roles.insert(message_id.to_string(), role.to_string());
    }

    pub(crate) fn remember_part(&mut self, part_id: &str, part_type: &str) {
        if self.parts.len() >= MAX_REMEMBERED {
            self.parts.clear();
        }
        self.parts
            .insert(part_id.to_string(), part_type.to_string());
    }

    pub(crate) fn remember_child(&mut self, session_id: &str) {
        if self.children.len() >= MAX_REMEMBERED {
            self.children.clear();
        }
        self.children.insert(session_id.to_string());
    }
}

/// A line as a JSON object, or None for anything else.
pub(crate) fn parse(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    serde_json::from_str::<Value>(trimmed)
        .ok()
        .filter(|value| value.is_object())
}

/// A field, or JSON null when it is not there.
pub(crate) fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&NULL)
}

/// A string field that is not empty.
pub(crate) fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

/// A whole number, also when the agent wrote it as a float.
pub(crate) fn number(value: &Value, key: &str) -> Option<i64> {
    let found = value.get(key)?;
    found.as_i64().or_else(|| {
        found
            .as_f64()
            .filter(|number| number.is_finite())
            .map(|number| number as i64)
    })
}

/// The first of `keys` that holds a number.
pub(crate) fn first_number(value: &Value, keys: &[&str]) -> Option<i64> {
    keys.iter().find_map(|key| number(value, key))
}

/// A JSON-RPC id, which is a number or a string, as text.
pub(crate) fn id_key(value: &Value) -> Option<String> {
    match value.get("id")? {
        Value::String(text) if !text.is_empty() => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

/// A time in the agent's own words: an RFC 3339 string, or a number of milliseconds or seconds.
pub(crate) fn stamp_ms(stamp: &Value) -> Option<i64> {
    if let Some(text) = stamp.as_str() {
        let date =
            time::OffsetDateTime::parse(text, &time::format_description::well_known::Rfc3339)
                .ok()?;
        return i64::try_from(date.unix_timestamp_nanos() / 1_000_000).ok();
    }
    let value = stamp.as_f64()?;
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    // Below 10^11 it is seconds (that is year 5138 in milliseconds).
    Some(if value < 1e11 {
        (value * 1000.0) as i64
    } else {
        value as i64
    })
}

const TIME_KEYS: [&str; 8] = [
    "timestamp",
    "completedAt",
    "completed_at",
    "createdAt",
    "created_at",
    "startedAt",
    "started_at",
    "time",
];

/// The event's own time, from the first of `places` (the line's parts, nearest first) that
/// carries one under a name the agents use for it.
pub(crate) fn time_ms(places: &[&Value]) -> Option<i64> {
    places.iter().find_map(|place| {
        TIME_KEYS
            .iter()
            .find_map(|key| place.get(key).and_then(stamp_ms))
    })
}

/// A draft of a line the agent wrote, with the time it carried or else the time it was received.
pub(crate) fn received(
    kind: &'static str,
    raw: &str,
    received_ms: i64,
    at: Option<i64>,
) -> EventDraft {
    let mut draft = EventDraft::new(kind, Direction::In, at.unwrap_or(received_ms), raw);
    if at.is_some() {
        draft.at_source = "stream";
    }
    draft
}

/// A line the agent printed that is not one of its protocol's lines (or not JSON at all): still
/// something it said, kept as `other`. Blank lines say nothing.
pub(crate) fn other_line(raw: &str, received_ms: i64) -> Option<EventDraft> {
    if raw.trim().is_empty() {
        return None;
    }
    let mut draft = EventDraft::new(kind::OTHER, Direction::In, received_ms, raw);
    draft.text = Some(raw.trim().to_string());
    Some(draft)
}

/// Token numbers under the names the agents use, as the agent reported them. The columns are
/// what one agent counts as input, and an agent that counts cached input inside it (Codex) does
/// so here too; the payload says which.
pub(crate) fn usage_of(value: Option<&Value>) -> Usage {
    let Some(value) = value.filter(|value| value.is_object()) else {
        return Usage::default();
    };
    Usage {
        input: first_number(
            value,
            &[
                "inputTokens",
                "input_tokens",
                "promptTokens",
                "prompt_tokens",
                "input",
            ],
        ),
        output: first_number(
            value,
            &[
                "outputTokens",
                "output_tokens",
                "completionTokens",
                "completion_tokens",
                "output",
            ],
        ),
        cache_read: first_number(
            value,
            &[
                "cachedReadTokens",
                "cacheReadTokens",
                "cache_read_tokens",
                "cache_read_input_tokens",
                "cachedInputTokens",
                "cacheRead",
            ],
        ),
        cache_creation: first_number(
            value,
            &[
                "cachedWriteTokens",
                "cacheWriteTokens",
                "cache_write_tokens",
                "cache_creation_input_tokens",
                "cacheWriteInputTokens",
                "cacheWrite",
            ],
        ),
    }
}

/// The session a line names when it is not the chat's own (a sub-agent's), else None.
pub(crate) fn other_session(state: &LineState, line_session: Option<&str>) -> Option<String> {
    match (state.session.as_deref(), line_session) {
        (Some(own), Some(named)) if own != named => Some(named.to_string()),
        _ => None,
    }
}

/// What Watchman wrote to an agent that is not a prompt: a request, an interrupt, an answer.
/// An answer carries who gave it when the write says (`owner` at the prompt, or `proxy`); only
/// prompts are presumed automated.
pub(crate) fn sent_draft(
    kind: &'static str,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
) -> EventDraft {
    let mut draft = EventDraft::new(kind, Direction::Out, received_ms, raw);
    if let [only] = marks {
        draft.origin = Some(clean_origin(&only.origin));
    }
    draft
}

/// The events of a prompt Watchman sent. One part, or none, is one event holding the line as
/// written. Several parts are one event each holding that part's text (the line would put the
/// owner's words and the memory packet in one row, and a reader cannot tell them apart); a
/// part without its text, which cannot be split, makes the whole write one automated event.
/// Used by every agent's classifier, so a prompt is marked the same way whichever agent it went
/// to.
pub(crate) fn sent_prompts(raw: &str, received_ms: i64, marks: &[PromptPart]) -> Vec<EventDraft> {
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
                    let mut draft = EventDraft::new(
                        prompt_kind(&origin),
                        Direction::Out,
                        received_ms,
                        &payload,
                    );
                    draft.origin = Some(origin);
                    draft.text = Some(part_text.to_string());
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

/// The longest a tool call's summary is (name and input). The summary is a reading for a reader
/// that does not know the agent; the whole input is in the payload.
const MAX_SUMMARY: usize = 4_000;

/// The plain text in a piece of a line: a string; the `text` of an object, else what is in its
/// `content`; the pieces of an array one to a line. None when there is none.
pub(crate) fn gather_text(value: &Value) -> Option<String> {
    let found = match value {
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .filter_map(gather_text)
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(map) => match map.get("text") {
            Some(Value::String(text)) => text.clone(),
            _ => map.get("content").and_then(gather_text).unwrap_or_default(),
        },
        _ => String::new(),
    };
    if found.is_empty() {
        None
    } else {
        Some(found)
    }
}

/// A non-empty string as the text of an event.
pub(crate) fn some_text(text: Option<&str>) -> Option<String> {
    text.filter(|text| !text.is_empty()).map(str::to_string)
}

/// A tool call as its name and what it was given: `name {"command":"ls"}`, cut at `MAX_SUMMARY`.
pub(crate) fn tool_summary(name: &str, input: &Value) -> String {
    let given = match input {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        other => other.to_string(),
    };
    let mut summary = if given.is_empty() {
        name.to_string()
    } else {
        format!("{name} {given}")
    };
    if summary.len() > MAX_SUMMARY {
        let mut end = MAX_SUMMARY;
        while !summary.is_char_boundary(end) {
            end -= 1;
        }
        summary.truncate(end);
    }
    summary
}

/// Several pieces of text as one, one to a line; None when there are none.
pub(crate) fn join_text(parts: Vec<String>) -> Option<String> {
    let parts: Vec<String> = parts.into_iter().filter(|part| !part.is_empty()).collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
}

/// Gives the events of a prompt the text of the line they were made from, where they have none of
/// their own (a prompt split by origin keeps each part's own text).
pub(crate) fn fill_text(drafts: &mut [EventDraft], text: Option<String>) {
    for draft in drafts {
        if draft.text.is_none() {
            draft.text = text.clone();
        }
    }
}

#[cfg(test)]
#[path = "session_events_text_tests.rs"]
mod tests;

/// An agent this log has no classifier for: every line it wrote is kept as `other`, and what
/// Watchman sent is a prompt (by its marks) when the write carried marks and `other` when it did
/// not, since without a classifier there is no telling a prompt from a request.
pub(crate) fn classify_other(
    direction: Direction,
    raw: &str,
    received_ms: i64,
    marks: &[PromptPart],
) -> Vec<EventDraft> {
    match direction {
        Direction::Out if !marks.is_empty() => {
            // Without a classifier the text of a prompt is the line itself.
            let mut drafts = sent_prompts(raw, received_ms, marks);
            fill_text(&mut drafts, some_text(Some(raw.trim())));
            drafts
        }
        Direction::Out => {
            if raw.trim().is_empty() {
                Vec::new()
            } else {
                let mut draft = EventDraft::new(kind::OTHER, Direction::Out, received_ms, raw);
                draft.text = some_text(Some(raw.trim()));
                vec![draft]
            }
        }
        _ => other_line(raw, received_ms).into_iter().collect(),
    }
}
