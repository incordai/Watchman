//! Full 1:1 Rust port of Watchman's Haru intake pipeline, hidden `Topic:` header utilities,
//! deterministic topic hashing, Chat request reader, Chat memory recall/save, pre-warm cache,
//! isolated chat workspace, and Stage 3 Haru voice classifier:
//! - `memoryTopic.ts` (`REPLY_TOPIC_RULE`, `topic_rule_line`, `reply_topic`, `without_reply_topic`,
//!   `strip_topic_lines_for_speech`)
//! - `topicMemory.ts` (`topic_id_for`, `session_topic_id`)
//! - `haruIntake.ts` (`is_local_passthrough_prompt`, `request_haru_intake`,
//!   `format_intake_envelope`, `format_direct_answer_message`, `update_haru_compact_state`,
//!   `classify_busy_followup_local`, `request_haru_busy_route`)
//! - `chatRequestRead.ts` (`fetch_chat_request_block`)
//! - `chatMemory.ts` + `chatTopics.ts` (`recall_chat_topic_memory`, `save_chat_turn_to_memory`)
//! - `chat_workspace.rs` (`watchman_chat_workspace_dir`)
//! - `haruQueuePrewarm.ts` (`prewarm_chat_turn_bg`, `consume_prewarmed_chat_turn`)
//! - `haruVoiceFilter.ts` Stage 3 (`classify_voice_with_haru_llm`)

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agents::is_computer_use_prompt;
use crate::app::app_log_line;
use crate::engine_api;
use crate::memory_engine::{AiKbHitRecord, query_ai_kb_full};
use crate::providers::{sha256_hex, watchman_data_dir};
use crate::usage::current_unix_ms;
use crate::{client_with_timeout, get_json, post_json, read_owner_token};

/// The longest topic name, as the engine cuts one (`memoryTopic.ts`).
pub const TOPIC_NAME_CHARS: usize = 60;
const REPLY_TOPIC_LINES: usize = 3;

/// Exact engine wording (`code_index::tools::REPLY_TOPIC_RULE` / `chatPrompt.ts`).
pub const REPLY_TOPIC_RULE: &str = "Open every reply with one line `Topic: <the subject, in a few words>`: the same name as before when you continue a subject, a new short name when the subject changed. Memory files the conversation by it.";

/// Exact `Inmem/src/cli/hooks_session.rs` `topic_rule_line` prompt block.
pub fn topic_rule_line(last_topic: Option<&str>) -> String {
    let named = match last_topic.map(str::trim).filter(|s| !s.is_empty()) {
        Some(t) => format!(
            " Your last reply's topic was `{t}`: write exactly that when this continues it."
        ),
        None => " Name the subject in a few words (`ball physics`, `voice playback`), not the request's own wording."
            .to_string(),
    };
    format!("REPLY FORMAT: {REPLY_TOPIC_RULE}{named}")
}

/// Normalizes a topic name: whitespace collapsed, lower-cased, capped at `TOPIC_NAME_CHARS` (60).
pub fn topic_name(text: &str) -> Option<String> {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = collapsed.to_lowercase();
    let cut: String = lower.chars().take(TOPIC_NAME_CHARS).collect();
    let clean = cut.trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

/// Strips markdown emphasis marks and leading heading/quote/list prefixes as `memoryTopic.ts` does.
fn plain_topic_line(line: &str) -> String {
    let stripped: String = line
        .trim()
        .chars()
        .filter(|&c| c != '*' && c != '`' && c != '_')
        .collect();
    stripped
        .trim_start_matches(|c: char| c == '#' || c == '>' || c == '-' || c.is_whitespace())
        .to_string()
}

/// Parses `^topic\s*:\s*(.*)$` case-insensitively on a plain line, returning the trimmed value.
fn parse_topic_prefix(plain: &str) -> Option<&str> {
    let head = plain.get(..5)?;
    if !head.eq_ignore_ascii_case("topic") {
        return None;
    }
    let rest = plain[5..].trim_start();
    let after_colon = rest.strip_prefix(':')?;
    Some(after_colon.trim())
}

/// Extracts the stated `Topic: ...` from the first 3 non-blank lines of a reply (`memoryTopic.ts`).
pub fn reply_topic(reply: &str) -> Option<String> {
    let mut seen = 0usize;
    for raw in reply.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        seen += 1;
        let plain = plain_topic_line(trimmed);
        if let Some(after) = parse_topic_prefix(&plain) {
            let without_dot = after.trim_end_matches('.');
            if let Some(name) = topic_name(without_dot) {
                return Some(name);
            }
        }
        if seen >= REPLY_TOPIC_LINES {
            break;
        }
    }
    None
}

/// Exact 1:1 port of `memoryTopic.ts::withoutReplyTopic`:
/// - Fence-aware (` ``` ` / ` ~~~ `): NEVER strips `Topic:` inside code blocks.
/// - Streaming holdback: returns `""` while the first non-blank line is a partial prefix of `"topic:"`.
/// - Removes standalone `Topic: <name>` outside code blocks, or bare `Topic:` in the first 3 non-blank
///   lines, plus 1 immediately following blank line.
/// - Trims leading newlines.
pub fn without_reply_topic(reply: &str, streaming: bool) -> String {
    let lines: Vec<&str> = reply
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut out: Vec<&str> = Vec::with_capacity(lines.len());
    let mut in_fence = false;
    let mut non_blank_seen = 0usize;

    let mut i = 0usize;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out.push(line);
            i += 1;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            out.push(line);
            i += 1;
            continue;
        }
        non_blank_seen += 1;
        let plain = plain_topic_line(line);
        let is_last = i + 1 == lines.len();

        // Streaming holdback: hold partial "To", "Topic", "Topic:" on first line so it never flashes.
        if streaming
            && is_last
            && non_blank_seen == 1
            && !plain.is_empty()
            && "topic:".starts_with(&plain.to_ascii_lowercase())
        {
            return String::new();
        }

        if let Some(after_colon) = parse_topic_prefix(&plain)
            && (!after_colon.is_empty() || non_blank_seen <= REPLY_TOPIC_LINES)
        {
            // Also drop one immediately following blank line so no awkward leading gap remains.
            if i + 1 < lines.len() && lines[i + 1].trim().is_empty() {
                i += 1;
            }
            i += 1;
            continue;
        }

        out.push(line);
        i += 1;
    }

    out.join("\n").trim_start_matches('\n').to_string()
}

/// Strips every `Topic: ...` metadata line for TTS playback (`speakable.ts::TOPIC_LINE`).
pub fn strip_topic_lines_for_speech(text: &str) -> String {
    let mut kept = Vec::new();
    for line in text.lines() {
        let plain = plain_topic_line(line);
        if parse_topic_prefix(&plain).is_some() {
            continue;
        }
        kept.push(line);
    }
    kept.join("\n")
}

/// Deterministic topic id matching `inmem`'s `topics.rs::topic_id_for` and `topicMemory.ts::topicIdFor`:
/// `"t-" + sha256("topic\0" + collapsed_lower)[..24]`.
pub fn topic_id_for(label: &str) -> String {
    let normal = label
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let payload = format!("topic\0{normal}");
    let hex = sha256_hex(payload.as_bytes());
    let prefix: String = hex.chars().take(24).collect();
    format!("t-{prefix}")
}

/// Deterministic session/conversation topic id matching `topicMemory.ts::sessionTopicId`.
pub fn session_topic_id(conv_id: &str) -> String {
    topic_id_for(&format!("session {conv_id}"))
}

/* ── Session Haru Intake (`haruIntake.ts`) ──────────────────────────────────────────────── */

pub const INTAKE_JSON_MARKER: &str = "<incord_intake_json>";
pub const INTAKE_JSON_END: &str = "</incord_intake_json>";
pub const MAX_INLINE_INTAKE_BYTES: usize = 3_600;
const INTAKE_TIMEOUT_MS: u64 = 6_000;
const STATE_SYNC_TIMEOUT_MS: u64 = 250;
const BUSY_ROUTE_TIMEOUT_MS: u64 = 1_500;

const QUESTION_STARTERS: &[&str] = &[
    "where",
    "what",
    "which",
    "why",
    "how",
    "explain",
    "summarize",
];

fn has_file_mention(text: &str) -> bool {
    let bytes = text.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'@' && (i == 0 || bytes[i - 1].is_ascii_whitespace())
            && let Some(&next) = bytes.get(i + 1)
                && (next.is_ascii_alphanumeric()
                    || matches!(next, b'_' | b'.' | b'/' | b'\\' | b'-'))
            {
                return true;
            }
    }
    false
}

/// Fast client-side check matching `haruIntake.ts::isLocalPassthroughPrompt` so trivial replies
/// (`ok`, `go`, `yes continue`, `looks good`) take 0 ms.
pub fn is_local_passthrough_prompt(prompt: &str) -> bool {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.contains('?')
        || lower.contains("http://")
        || lower.contains("https://")
        || has_file_mention(trimmed)
    {
        return false;
    }
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() <= 4 {
        let first = words[0].to_ascii_lowercase();
        return !QUESTION_STARTERS.contains(&first.as_str());
    }
    false
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct HaruIntakeResult {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub route: String,
    #[serde(default)]
    pub skipped: Option<String>,
    #[serde(default)]
    pub original_message: String,
    #[serde(default)]
    pub rewritten_request: String,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub compact_state: Option<String>,
    #[serde(default)]
    pub direct_answer: Option<String>,
    #[serde(default)]
    pub can_escalate: Option<bool>,
    #[serde(default)]
    pub packet: Option<Value>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub elapsed_ms: Option<u64>,
}

fn is_valid_intake_route(route: &str) -> bool {
    matches!(
        route,
        "passthrough" | "answer_directly" | "code_locate" | "memory_delta" | "research_links"
    )
}

/// Extracts `@path/to/file` mentions from a prompt for Haru intake (`haruIntake.ts`).
pub fn extract_mentioned_files(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for tok in text.split_whitespace() {
        if let Some(rest) = tok.strip_prefix('@') {
            let clean = rest.trim_matches(|c: char| matches!(c, ',' | ';' | ')' | ']' | '"' | '\''));
            if clean.len() >= 2 && (clean.contains('/') || clean.contains('\\') || clean.contains('.'))
                && !out.iter().any(|x| x == clean) {
                    out.push(clean.to_string());
                }
        }
    }
    out.truncate(12);
    out
}

/// Dispatch-time Haru intake (`POST engine_api::memory::intake_pack()`, 6000 ms timeout, fail-soft).
pub fn request_haru_intake(
    session_id: &str,
    cwd: &str,
    message: &str,
    force_coder: bool,
) -> Option<HaruIntakeResult> {
    let clean = message.trim();
    if clean.is_empty() || is_local_passthrough_prompt(clean) {
        return None;
    }
    let mentioned = extract_mentioned_files(clean);
    let client = client_with_timeout(INTAKE_TIMEOUT_MS);
    let tok = read_owner_token();
    let val = post_json(
        &client,
        &engine_api::memory::intake_pack(),
        json!({
            "session_id": session_id,
            "cwd": cwd,
            "prompt": clean,
            "force_coder": force_coder,
            "mentioned_files": mentioned,
        }),
        tok.as_deref(),
    )
    .ok()?;
    let parsed: HaruIntakeResult = serde_json::from_value(val).ok()?;
    if !parsed.ok || !is_valid_intake_route(&parsed.route) {
        return None;
    }
    Some(parsed)
}

/// Evicts rolling Station RAM state from `inmem` immediately on session clear/compact/delete.
pub fn clear_station_ram_state(session_id: &str, cwd: &str) -> bool {
    if session_id.trim().is_empty() {
        return false;
    }
    let client = client_with_timeout(STATE_SYNC_TIMEOUT_MS);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::memory::intake_state(),
        json!({
            "session_id": session_id,
            "cwd": cwd,
            "clear": true,
        }),
        tok.as_deref(),
    )
    .is_ok()
}

fn contains_word_ci(haystack_lower: &str, words: &[&str]) -> bool {
    for token in haystack_lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '.') {
        if words.contains(&token) {
            return true;
        }
    }
    false
}

fn needs_surgical_doc_guard(original_message: &str) -> bool {
    let low = original_message.to_ascii_lowercase();
    const EDIT_WORDS: &[&str] = &[
        "edit",
        "fix",
        "update",
        "change",
        "revise",
        "tweak",
        "correct",
        "section",
        "panel",
        "paragraph",
    ];
    const DOC_WORDS: &[&str] = &[
        "doc",
        "document",
        "page",
        "note",
        "markdown",
        "readme",
        "report",
        "spec",
        "proposal",
        "widget",
        "explainer",
    ];
    let has_edit = contains_word_ci(&low, EDIT_WORDS);
    let has_doc = contains_word_ci(&low, DOC_WORDS)
        || low.contains(".md")
        || low.contains(".html");
    let wants_full = contains_word_ci(&low, &["entire", "whole"])
        || low.contains("full doc")
        || low.contains("from scratch");
    has_edit && has_doc && !wants_full
}

/// Formats `<incord_intake_json>...</incord_intake_json>` strictly budgeted to `<= 3600` bytes
/// by trimming `research -> links -> memory -> topics -> code -> compact_state`.
pub fn format_intake_envelope(packet: &Value, user_msg: &str) -> String {
    let mut clone = packet.clone();
    if let Some(obj) = clone.as_object_mut() {
        let orig_empty = obj
            .get("original_message")
            .and_then(Value::as_str)
            .map(str::trim)
            .is_none_or(str::is_empty);
        if orig_empty {
            obj.insert("original_message".into(), json!(user_msg));
        }

        const TRIM_ORDER: [&str; 5] = ["research", "links", "memory", "topics", "code"];
        for key in TRIM_ORDER {
            loop {
                let len = serde_json::to_string(&Value::Object(obj.clone()))
                    .map(|s| s.len())
                    .unwrap_or(0);
                if len <= MAX_INLINE_INTAKE_BYTES {
                    break;
                }
                let popped = obj
                    .get_mut(key)
                    .and_then(Value::as_array_mut)
                    .and_then(Vec::pop);
                if popped.is_none() {
                    break;
                }
            }
        }

        let len = serde_json::to_string(&Value::Object(obj.clone()))
            .map(|s| s.len())
            .unwrap_or(0);
        if len > MAX_INLINE_INTAKE_BYTES
            && let Some(cs) = obj.get("compact_state").and_then(Value::as_str)
            && cs.chars().count() > 120
        {
            let clipped: String = cs.chars().take(119).collect();
            obj.insert("compact_state".into(), json!(format!("{clipped}…")));
        }
    }

    let orig_msg = clone
        .get("original_message")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(user_msg);
    let serialized = serde_json::to_string(&clone).unwrap_or_else(|_| "{}".into());

    let mut lines = vec![
        String::new(),
        INTAKE_JSON_MARKER.to_string(),
        "// Pre-processed by Watchman/Haru intake. `original_message` is authoritative if it ever differs from `rewritten_request`.".to_string(),
        "// Option A/B/C Disambiguation Rule: If >= 2 valid targets/paths exist and guessing risks picking the wrong one, ask with crisp Option A / Option B [/ Option C] choices so the user can answer effortlessly by voice or text.".to_string(),
    ];
    if needs_surgical_doc_guard(orig_msg) {
        lines.push("// Surgical Doc Edit Guard (Haru): Edit ONLY the requested section/part via minimal Edit/diff hunks; NEVER rewrite or re-emit untouched sections.".to_string());
    }
    lines.push(serialized);
    lines.push(INTAKE_JSON_END.to_string());
    lines.join("\n")
}

/// Exact `haruIntake.ts::formatDirectAnswerMessage`.
pub fn format_direct_answer_message(direct_answer: &str, model: &str) -> String {
    let via = if model.trim().is_empty() {
        "Haru".to_string()
    } else {
        format!("Haru ({})", model.trim())
    };
    format!(
        "{}\n\n> *Answered directly by {via} (read-only · saved 1 coding-model turn). Reply or re-run with Coder if you want code edits.*",
        direct_answer.trim()
    )
}

/// Syncs rolling compact state to Inmem RAM right as a turn settles (`250ms` timeout, fail-soft).
pub fn update_haru_compact_state(
    session_id: &str,
    cwd: &str,
    topic: Option<&str>,
    reply_summary: Option<&str>,
    recent_files: &[String],
) -> bool {
    if session_id.trim().is_empty() {
        return false;
    }
    let summary: Option<String> = reply_summary
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(380).collect());
    let files: Vec<String> = recent_files.iter().take(8).cloned().collect();
    let client = client_with_timeout(STATE_SYNC_TIMEOUT_MS);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::memory::intake_state(),
        json!({
            "session_id": session_id,
            "cwd": cwd,
            "topic": topic,
            "compact_state": summary,
            "touched_files": files,
            "clear": false,
        }),
        tok.as_deref(),
    )
    .is_ok()
}

const BUSY_QUEUE_CUES: &[&str] = &[
    "after this",
    "once done",
    "once you finish",
    "when finished",
    "when done",
    "next task",
    "now the next",
    "next let's",
    "next lets",
    "separate task",
    "afterwards",
    "afterward",
    "then commit and push",
    "then push",
];

const BUSY_STEER_CUES: &[&str] = &[
    "remember ",
    "remeber ",
    "wait ",
    "wait,",
    "hold on",
    "don't ",
    "dont ",
    "do not ",
    "never use ",
    "make sure",
    "keep in mind",
    "instead of ",
    "not glass",
    "for this task",
    "in this task",
    "same task",
    "actually ",
    "actually,",
    "change that",
    "stop using",
    "use ghost",
];

/// Zero-latency local heuristic matching `haruIntake.ts::classifyBusyFollowUpLocal`.
/// Returns `Some("steer")` | `Some("queue")` | `None` (ambiguous -> ask Haru).
pub fn classify_busy_followup_local(text: &str, recent_files: &[String]) -> Option<&'static str> {
    let clean = text.trim();
    if clean.is_empty() {
        return Some("queue");
    }
    let low = clean.to_ascii_lowercase();
    if BUSY_QUEUE_CUES.iter().any(|cue| low.contains(cue)) {
        return Some("queue");
    }
    if BUSY_STEER_CUES.iter().any(|cue| low.contains(cue)) {
        return Some("steer");
    }
    for path in recent_files {
        let base = path
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if base.len() >= 5 && low.contains(&base) {
            return Some("steer");
        }
    }
    None
}

/// Smart busy follow-up router: 0 ms local check, then `POST engine_api::memory::intake_busy_route()`
/// (`1500ms` timeout, fail-soft `"queue"`).
pub fn request_haru_busy_route(
    session_id: &str,
    cwd: &str,
    text: &str,
    recent_files: &[String],
) -> String {
    if let Some(local) = classify_busy_followup_local(text, recent_files) {
        return local.to_string();
    }
    let client = client_with_timeout(BUSY_ROUTE_TIMEOUT_MS);
    let tok = read_owner_token();
    if let Ok(val) = post_json(
        &client,
        &engine_api::memory::intake_busy_route(),
        json!({
            "session_id": session_id,
            "cwd": cwd,
            "prompt": text.trim(),
            "active_orchestrator": false,
        }),
        tok.as_deref(),
    ) && val.get("ok").and_then(Value::as_bool) == Some(true)
        && let Some(action) = val.get("action").and_then(Value::as_str)
        && (action == "steer" || action == "queue")
    {
        return action.to_string();
    }
    "queue".to_string()
}

/* ── Chat Request Read, Recall, Save & Isolated Workspace ───────────────────────────────── */

pub const USER_CHAT_HOME: &str = "personal";
pub const CHAT_ID_PREFIX: &str = "wchat-";
const CHAT_READ_TIMEOUT_MS: u64 = 7_000;
const CHAT_MEMORY_BUDGET_CHARS: usize = 4_000;
const CHAT_HIT_CHARS: usize = 700;
const CHAT_RECALL_LIMIT: usize = 6;
const CHAT_LABELLED_TOPICS: usize = 4;

/// Formats `POST engine_api::memory::prompt_read()` exactly like `chatRequestRead.ts::chatRequestBlock`.
pub fn fetch_chat_request_block(project: &str, prompt: &str) -> Option<String> {
    let proj = project.trim();
    let clean = prompt.trim();
    if proj.is_empty() || clean.is_empty() {
        return None;
    }
    let client = client_with_timeout(CHAT_READ_TIMEOUT_MS);
    let tok = read_owner_token();
    let val = match post_json(
        &client,
        &engine_api::memory::prompt_read(),
        json!({ "project": proj, "prompt": clean }),
        tok.as_deref(),
    ) {
        Ok(v) => v,
        Err(e) => {
            app_log_line("chat.read", &format!("failed: {e}"));
            return None;
        }
    };
    let topic = val.get("topic").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let req = val.get("request").and_then(Value::as_str).map(str::trim).unwrap_or("");
    if topic.is_empty() || req.is_empty() {
        let skipped = val
            .get("skipped")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("no reading");
        app_log_line("chat.read", &format!("skipped {skipped}"));
        return None;
    }
    let related: Vec<String> = val
        .get("related")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let id = item.get("id")?.as_str()?;
            let label = item.get("label")?.as_str()?;
            Some(format!("`{id}` {label}"))
        })
        .collect();
    let mut lines = vec![
        "## The request, read for you — the owner's own words above stand where this differs"
            .to_string(),
        format!("Topic: {topic}"),
        format!("Request: {req}"),
    ];
    if !related.is_empty() {
        lines.push(format!(
            "Related topics (`topic_get <id>` opens one): {}",
            related.join(" · ")
        ));
    }
    app_log_line("chat.read", "read");
    Some(lines.join("\n"))
}

fn is_valid_topic_id(id: &str) -> bool {
    let Some(hex) = id.strip_prefix("t-") else {
        return false;
    };
    hex.len() == 24 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Recalls past chat memory grouped by topic (`chatMemory.ts` + `chatTopics.ts`), excluding
/// `current_conv_id` turns.
pub fn recall_chat_topic_memory(
    query: &str,
    current_conv_id: &str,
    space: Option<&str>,
) -> Option<String> {
    let q = query.trim();
    if q.is_empty() {
        return None;
    }
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();

    struct RawHit {
        conv_id: String,
        role: String,
        content: String,
        topic_id: Option<String>,
        space: Option<String>,
    }

    let mut raw_hits: Vec<RawHit> = Vec::new();
    let sp_clean = space.map(str::trim).filter(|s| !s.is_empty());
    if let Some(sp) = sp_clean {
        let val = post_json(
            &client,
            &engine_api::memory::search(),
            json!({
                "query": q,
                "top_k": CHAT_RECALL_LIMIT,
                "space": sp,
                "include_recent": false,
            }),
            tok.as_deref(),
        )
        .ok()?;
        for m in val
            .get("matches")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let content = m.get("content").and_then(Value::as_str).unwrap_or("");
            if content.trim().is_empty() {
                continue;
            }
            let tid = m
                .get("topic_ids")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .find(|s| is_valid_topic_id(s))
                })
                .map(String::from);
            raw_hits.push(RawHit {
                conv_id: m
                    .get("conv_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                role: m
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                content: content.to_string(),
                topic_id: tid,
                space: Some(sp.to_string()),
            });
        }
    } else {
        let url = engine_api::user_chat::search(q, CHAT_RECALL_LIMIT, true);
        let val = get_json(&client, &url, tok.as_deref()).ok()?;
        for h in val
            .get("hits")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let text = h.get("text").and_then(Value::as_str).unwrap_or("");
            if text.trim().is_empty() {
                continue;
            }
            let tid = h
                .get("topic_ids")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .find(|s| is_valid_topic_id(s))
                })
                .map(String::from);
            raw_hits.push(RawHit {
                conv_id: h
                    .get("conv_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                role: h
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                content: text.to_string(),
                topic_id: tid,
                space: None,
            });
        }
    }

    let mut group_order: Vec<String> = Vec::new();
    let mut group_lines: HashMap<String, Vec<String>> = HashMap::new();
    let mut group_spaces: HashMap<String, String> = HashMap::new();
    let mut used = 0usize;

    for hit in raw_hits {
        if !current_conv_id.is_empty() && hit.conv_id == current_conv_id {
            continue;
        }
        let collapsed: String = hit
            .content
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let clipped: String = collapsed.chars().take(CHAT_HIT_CHARS).collect();
        if clipped.is_empty() {
            continue;
        }
        used += clipped.len();
        if used > CHAT_MEMORY_BUDGET_CHARS {
            break;
        }
        let gid = hit.topic_id.unwrap_or_else(|| {
            if hit.conv_id.is_empty() {
                String::new()
            } else {
                session_topic_id(&hit.conv_id)
            }
        });
        if !group_lines.contains_key(&gid) {
            group_order.push(gid.clone());
        }
        if let Some(sp) = hit.space {
            group_spaces.entry(gid.clone()).or_insert(sp);
        }
        let role_lbl = if hit.role.trim().is_empty() {
            "note"
        } else {
            hit.role.trim()
        };
        group_lines
            .entry(gid)
            .or_default()
            .push(format!("  - ({role_lbl}) {clipped}"));
    }

    if group_order.is_empty() {
        return None;
    }

    // Resolve up to CHAT_LABELLED_TOPICS topic labels for project spaces.
    let mut labels: HashMap<String, String> = HashMap::new();
    let mut labelled_count = 0usize;
    for gid in &group_order {
        if labelled_count >= CHAT_LABELLED_TOPICS {
            break;
        }
        if gid.is_empty() {
            continue;
        }
        if let Some(sp) = group_spaces.get(gid) {
            labelled_count += 1;
            let url = engine_api::memory::topic_in_project(gid, sp, 6);
            if let Ok(v) = get_json(&client, &url, tok.as_deref()) {
                let lbl = v
                    .pointer("/topic/topic/label")
                    .or_else(|| v.pointer("/topic/label"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != gid.as_str());
                if let Some(l) = lbl {
                    labels.insert(gid.clone(), l.to_string());
                }
            }
        }
    }

    let mut out = Vec::new();
    for gid in group_order {
        let head = if gid.is_empty() {
            "- From an earlier chat:".to_string()
        } else if let Some(lbl) = labels.get(&gid) {
            format!("- Topic {gid} ({lbl}):")
        } else {
            format!("- Topic {gid}:")
        };
        out.push(head);
        if let Some(lines) = group_lines.get(&gid) {
            out.extend(lines.iter().cloned());
        }
    }
    Some(out.join("\n"))
}

/// Saves a Chat turn to `POST engine_api::memory::messages_batch()`, preserving the RAW
/// `Topic:` line verbatim so `inmem`'s labeller files it under the stated topic!
pub fn save_chat_turn_to_memory(
    conv_id: &str,
    user_msg: &str,
    assistant_raw: &str,
    space: Option<&str>,
) {
    let cid = conv_id.trim();
    if cid.is_empty() {
        return;
    }
    let now_s = current_unix_ms() / 1000;
    let mut messages = Vec::new();
    if !user_msg.trim().is_empty() {
        let h = &sha256_hex(format!("{cid}:u:{user_msg}").as_bytes())[..12];
        messages.push(json!({
            "role": "user",
            "content": user_msg,
            "client_msg_id": format!("{cid}:u-{now_s}-{h}"),
            "timestamp": now_s,
        }));
    }
    if !assistant_raw.trim().is_empty() {
        let h = &sha256_hex(format!("{cid}:a:{assistant_raw}").as_bytes())[..12];
        messages.push(json!({
            "role": "assistant",
            "content": assistant_raw,
            "client_msg_id": format!("{cid}:a-{now_s}-{h}"),
            "timestamp": now_s,
        }));
    }
    if messages.is_empty() {
        return;
    }
    let mut body = json!({
        "conv_id": cid,
        "messages": messages,
    });
    if let Some(sp) = space.map(str::trim).filter(|s| !s.is_empty()) {
        body["space"] = json!(sp);
    } else {
        body["user_chat"] = json!(true);
    }
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    if let Err(err) = post_json(
        &client,
        &engine_api::memory::messages_batch(),
        body,
        tok.as_deref(),
    ) {
        app_log_line("chat.memory.save", &format!("conv_id={cid} err={err}"));
    }
}

/* ── Isolated Chat Workspace (`chat_workspace.rs`) ──────────────────────────────────────── */

const CHAT_WORKSPACE_DIR_NAME: &str = "chat-workspace";

fn prepare_chat_workspace(base: &Path) -> Result<PathBuf, String> {
    let dir = base.join(CHAT_WORKSPACE_DIR_NAME);
    match fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(format!(
                "{} is a link, so chat won't run in it.",
                dir.display()
            ));
        }
        Ok(meta) if !meta.is_dir() => {
            return Err(format!(
                "{} is a file, so chat has no folder of its own.",
                dir.display()
            ));
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(&dir)
                .map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
        }
        Err(e) => return Err(format!("Couldn't check {}: {e}", dir.display())),
    }
    ensure_copilot_hooks_disabled(&dir);
    Ok(dir)
}

fn ensure_copilot_hooks_disabled(chat_dir: &Path) {
    let settings_dir = chat_dir.join(".github").join("copilot");
    if fs::create_dir_all(&settings_dir).is_err() {
        return;
    }
    let settings_path = settings_dir.join("settings.json");
    if !settings_path.exists() {
        let _ = fs::write(&settings_path, "{\n  \"disableAllHooks\": true\n}\n");
    }
}

/// Returns/creates the isolated empty `<app_data_dir>/chat-workspace` directory so CLI harnesses
/// run by Chat never touch user codebases and `inmem`'s `is_watchman_chat_workspace` skips coding hooks.
pub fn watchman_chat_workspace_dir() -> String {
    if let Some(base) = watchman_data_dir()
        && let Ok(dir) = prepare_chat_workspace(&base)
    {
        return dir.to_string_lossy().into_owned();
    }
    let fallback_base = std::env::temp_dir().join("watchman");
    match prepare_chat_workspace(&fallback_base) {
        Ok(dir) => dir.to_string_lossy().into_owned(),
        Err(_) => fallback_base.to_string_lossy().into_owned(),
    }
}

/* ── Chat Turn Pre-Warm Cache (`haruQueuePrewarm.ts`) ───────────────────────────────────── */

const PREWARM_TTL: Duration = Duration::from_secs(35);
const PREWARM_MAX_ENTRIES: usize = 16;

#[derive(Clone, Debug, Default)]
pub struct PrewarmedChatTurn {
    pub conv_id: String,
    pub space: Option<String>,
    pub computer_use: bool,
    pub kb_hits: Vec<AiKbHitRecord>,
    pub topic_memory: Option<String>,
}

struct PrewarmEntry {
    inserted_at: Instant,
    slot: Arc<(Mutex<Option<PrewarmedChatTurn>>, Condvar)>,
}

static CHAT_PREWARM_CACHE: OnceLock<Mutex<HashMap<String, PrewarmEntry>>> = OnceLock::new();

fn prewarm_key(raw: &str) -> String {
    raw.trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn prune_prewarm_locked(map: &mut HashMap<String, PrewarmEntry>) {
    let now = Instant::now();
    map.retain(|_, v| now.duration_since(v.inserted_at) <= PREWARM_TTL);
    while map.len() >= PREWARM_MAX_ENTRIES {
        let oldest = map
            .iter()
            .min_by_key(|(_, v)| v.inserted_at)
            .map(|(k, _)| k.clone());
        if let Some(k) = oldest {
            map.remove(&k);
        } else {
            break;
        }
    }
}

/// Kicks off background Haru AI-KB query + proactive topic recall for a queued Chat message
/// scoped to the real `conv_id` and active memory `space` (`Team`/`Proxy`/`Personal`)
/// (`35s` TTL, max `16` entries).
pub fn prewarm_chat_turn_with_context_bg(query: &str, conv_id: &str, space: Option<&str>) {
    let clean = query.trim();
    if clean.len() < 2 {
        return;
    }
    let key = prewarm_key(clean);
    let cache = CHAT_PREWARM_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let slot = {
        let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        prune_prewarm_locked(&mut guard);
        if guard.contains_key(&key) {
            return;
        }
        let slot = Arc::new((Mutex::new(None), Condvar::new()));
        guard.insert(
            key,
            PrewarmEntry {
                inserted_at: Instant::now(),
                slot: Arc::clone(&slot),
            },
        );
        slot
    };

    let query_owned = clean.to_string();
    let conv_owned = conv_id.trim().to_string();
    let space_owned = space
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    std::thread::spawn(move || {
        let computer_use = is_computer_use_prompt(&query_owned);
        let kb_hits = if computer_use {
            Vec::new()
        } else {
            query_ai_kb_full(&query_owned).unwrap_or_default()
        };
        let topic_memory =
            recall_chat_topic_memory(&query_owned, &conv_owned, space_owned.as_deref());
        let (lock, cvar) = &*slot;
        let mut res = lock.lock().unwrap_or_else(|e| e.into_inner());
        *res = Some(PrewarmedChatTurn {
            conv_id: conv_owned,
            space: space_owned,
            computer_use,
            kb_hits,
            topic_memory,
        });
        cvar.notify_all();
    });
}

/// Backwards-compatible wrapper for callers without `conv_id` / `space` context.
pub fn prewarm_chat_turn_bg(query: &str) {
    prewarm_chat_turn_with_context_bg(query, "", None);
}

/// Consumes any fresh (`<= 35s`) pre-warmed Haru KB & topic recall entry for `query`.
pub fn consume_prewarmed_chat_turn(query: &str) -> Option<PrewarmedChatTurn> {
    let key = prewarm_key(query);
    if key.is_empty() {
        return None;
    }
    let cache = CHAT_PREWARM_CACHE.get()?;
    let entry = {
        let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(&key)?
    };
    if entry.inserted_at.elapsed() > PREWARM_TTL {
        return None;
    }
    let (lock, cvar) = &*entry.slot;
    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(ready) = guard.clone() {
        return Some(ready);
    }
    let (guard, _) = cvar
        .wait_timeout(guard, Duration::from_millis(600))
        .unwrap_or_else(|e| e.into_inner());
    guard.clone()
}

/* ── Stage 3 Local Haru Voice Classifier (`haruVoiceFilter.ts`) ─────────────────────────── */

const HARU_VOICE_TIMEOUT_MS: u64 = 2_400;
const HARU_LLM_STATUS_CACHE_TTL: Duration = Duration::from_secs(15);

#[allow(clippy::type_complexity)]
static HARU_LLM_STATUS_CACHE: OnceLock<Mutex<Option<(Instant, Option<String>)>>> = OnceLock::new();

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HaruVoiceVerdict {
    pub addressed_to_ai: bool,
    pub reason: String,
}

/// Checks `GET /v1/memory/settings/jobs` to verify that the user actually configured the local
/// engine LLM in Settings (never silently invoking `incord-mini` when another agent or `"off"` is selected).
fn jobs_settings_allows_local_llm(v: &Value) -> bool {
    let mode = v
        .pointer("/settings/mode")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if mode == "off" {
        return false;
    }
    let configured_agent = v
        .pointer("/settings/agent")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let resolved_agent = v
        .pointer("/resolved/agent")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let local_model = v
        .pointer("/settings/local_model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    // Only allow local engine LLM if the user explicitly picked `"engine"` / `"local"` or set a local_model.
    (configured_agent == "engine" || configured_agent == "local" || !local_model.is_empty())
        && (resolved_agent.is_empty() || resolved_agent == "engine" || resolved_agent == "local")
}

/// Parses `GET engine_api::llm::status()` JSON to determine whether a fast GPU local model
/// is installed & ready, returning its exact reported model id (NEVER hardcoding `"incord-mini"`,
/// and skipping slow CPU-only fallback that always exceeds the 2.4s voice filter budget).
fn extract_ready_local_llm_model_id(v: &Value) -> Option<String> {
    if v.get("available").and_then(Value::as_bool) != Some(true)
        || v.get("loaded").and_then(Value::as_bool) == Some(false)
        || v.get("installed").and_then(Value::as_bool) == Some(false)
    {
        return None;
    }
    if let Some(device) = v.get("device").and_then(Value::as_str) {
        let d = device.trim().to_ascii_lowercase();
        if d == "cpu" || d.starts_with("cpu") {
            return None;
        }
    }
    if let Some(backend) = v
        .get("backend")
        .or_else(|| v.get("provider"))
        .and_then(Value::as_str)
    {
        let b = backend.trim().to_ascii_lowercase();
        if matches!(b.as_str(), "cli" | "none" | "disabled" | "cloud") {
            return None;
        }
    }
    if let Some(st) = v
        .get("status")
        .or_else(|| v.get("state"))
        .and_then(Value::as_str)
    {
        let low = st.trim().to_ascii_lowercase();
        if !matches!(
            low.as_str(),
            "ready" | "loaded" | "ok" | "running" | "idle" | "available"
        ) {
            return None;
        }
    }
    v.get("loaded_model")
        .or_else(|| v.get("model"))
        .or_else(|| v.get("active_model"))
        .or_else(|| v.get("model_id"))
        .or_else(|| v.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Returns the ready local Haru model id ONLY when Background Jobs settings enable local engine
/// AND `/v1/memory/llm/status` reports a fast (non-CPU) loaded model.
pub fn cached_local_haru_model_id() -> Option<String> {
    let cache = HARU_LLM_STATUS_CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((checked_at, ref model_id)) = *guard
            && checked_at.elapsed() < HARU_LLM_STATUS_CACHE_TTL
        {
            return model_id.clone();
        }
    }

    let client = client_with_timeout(800);
    let tok = read_owner_token();
    let jobs_ok = match get_json(&client, &engine_api::settings::jobs(), tok.as_deref()) {
        Ok(val) => jobs_settings_allows_local_llm(&val),
        Err(_) => false,
    };
    let probed = if !jobs_ok {
        app_log_line("voice.haru", "llm_status.skip reason=not_selected_in_settings");
        None
    } else {
        match get_json(&client, &engine_api::llm::status(), tok.as_deref()) {
            Ok(val) => {
                let id = extract_ready_local_llm_model_id(&val);
                if id.is_none() {
                    let dev = val.get("device").and_then(Value::as_str).unwrap_or("unknown");
                    app_log_line(
                        "voice.haru",
                        &format!("llm_status.skip reason=not_gpu_ready device={dev}"),
                    );
                }
                id
            }
            Err(err) => {
                app_log_line("voice.haru", &format!("llm_status.err err={err}"));
                None
            }
        }
    };

    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some((Instant::now(), probed.clone()));
    probed
}

pub fn parse_haru_voice_json(raw: &str) -> Option<HaruVoiceVerdict> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let slice = match (trimmed.find('{'), trimmed.rfind('}')) {
        (Some(s), Some(e)) if e > s => &trimmed[s..=e],
        _ => trimmed,
    };
    if let Ok(val) = serde_json::from_str::<Value>(slice)
        && let Some(addressed) = val.get("addressed_to_ai").and_then(Value::as_bool)
    {
        let raw_reason = val
            .get("reason")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let reason = match raw_reason.as_str() {
            "phone_call" | "side_conversation" | "on_topic" | "new_ai_request" => raw_reason,
            _ if addressed => "on_topic".into(),
            _ => "side_conversation".into(),
        };
        return Some(HaruVoiceVerdict {
            addressed_to_ai: addressed,
            reason,
        });
    }
    let low = trimmed.to_ascii_lowercase();
    if low.contains("phone_call")
        || low.contains("phone call")
        || low.contains("\"addressed_to_ai\":false")
        || low.contains("\"addressed_to_ai\": false")
    {
        let reason = if low.contains("phone_call") || low.contains("phone call") {
            "phone_call"
        } else {
            "side_conversation"
        };
        return Some(HaruVoiceVerdict {
            addressed_to_ai: false,
            reason: reason.into(),
        });
    }
    if low.contains("side_conversation") || low.contains("side conversation") {
        return Some(HaruVoiceVerdict {
            addressed_to_ai: false,
            reason: "side_conversation".into(),
        });
    }
    if low.contains("\"addressed_to_ai\":true") || low.contains("\"addressed_to_ai\": true") {
        let reason = if low.contains("new_ai_request") || low.contains("new ai request") {
            "new_ai_request"
        } else {
            "on_topic"
        };
        return Some(HaruVoiceVerdict {
            addressed_to_ai: true,
            reason: reason.into(),
        });
    }
    None
}

/// Stage 3 Haru local LLM classifier (`POST engine_api::llm::chat_completions()`, `2400ms` timeout,
/// fail-open returning `None` when local LLM is offline or not installed).
/// Probes `engine_api::llm::status()` (cached 15s) and passes explicit `"model": local_model_id`
/// ONLY when a local model is loaded so `inmem` never spawns a slow fallback CLI.
pub fn classify_voice_with_haru_llm(
    draft: &str,
    recent_turns: &[String],
) -> Option<HaruVoiceVerdict> {
    let clean = draft.trim();
    if clean.is_empty() {
        return None;
    }
    let Some(model_id) = cached_local_haru_model_id() else {
        app_log_line(
            "voice.haru",
            &format!("stage3.skip reason=no_local_llm chars={}", clean.len()),
        );
        return None;
    };

    let history_lines = if recent_turns.is_empty() {
        "(none yet)".to_string()
    } else {
        recent_turns
            .iter()
            .rev()
            .take(4)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .enumerate()
            .map(|(i, t)| format!("{}. {t}", i + 1))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let system = concat!(
        "You filter hands-free microphone input for Watchman (a desktop AI assistant with Computer Use, Operator, coding, personal life coaching, finance, research, email, calendar, weather, and chat). ",
        "CRITICAL: Users freely switch topics (e.g. from finance to personal life, coding to health, work to casual questions). A topic change is 100% VALID — ALWAYS set addressed_to_ai=true for topic switches, personal life talk, questions, feelings, ideas, commands, or tool calls! ",
        "Set addressed_to_ai=false ONLY when NEW_VOICE_INPUT is unmistakably a phone call, talking to another human in the room (e.g. 'bring me water', 'hey bro call me later', 'what's for dinner'), or unrelated background TV chatter. ",
        "When unsure whether the user is talking to the AI on a new topic, ALWAYS prefer addressed_to_ai=true so hands-free never blocks a real user! ",
        r#"Reply ONLY with JSON: {"addressed_to_ai":true|false,"reason":"on_topic"|"new_ai_request"|"phone_call"|"side_conversation"}"#
    );
    let user = format!("RECENT_USER_COMMANDS:\n{history_lines}\n\nNEW_VOICE_INPUT:\n{clean}");
    let client = client_with_timeout(HARU_VOICE_TIMEOUT_MS);
    let tok = read_owner_token();
    let val = match post_json(
        &client,
        &engine_api::llm::chat_completions(),
        json!({
            "model": model_id,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user },
            ],
            "max_tokens": 48,
            "stream": false,
        }),
        tok.as_deref(),
    ) {
        Ok(v) => v,
        Err(err) => {
            app_log_line(
                "voice.haru",
                &format!("stage3.err model={model_id} err={err}"),
            );
            return None;
        }
    };
    let content = val
        .pointer("/choices/0/message/content")
        .or_else(|| val.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("");
    match parse_haru_voice_json(content) {
        Some(verdict) => {
            app_log_line(
                "voice.haru",
                &format!(
                    "stage3.verdict model={model_id} allow={} reason={} chars={}",
                    verdict.addressed_to_ai,
                    verdict.reason,
                    clean.len()
                ),
            );
            Some(verdict)
        }
        None => {
            app_log_line(
                "voice.haru",
                &format!(
                    "stage3.parse_err model={model_id} raw_len={}",
                    content.len()
                ),
            );
            None
        }
    }
}

/// Checks whether a topic line is `[code omitted: N line(s)]` so session memory skips it.
pub(crate) fn is_omitted_code_line(line: &str) -> bool {
    let trimmed = line.trim();
    let Some(inner) = trimmed
        .strip_prefix("[code omitted: ")
        .and_then(|s| s.strip_suffix(']'))
    else {
        return false;
    };
    let mut parts = inner.split_whitespace();
    let Some(num) = parts.next() else {
        return false;
    };
    let Some(unit) = parts.next() else {
        return false;
    };
    parts.next().is_none()
        && !num.is_empty()
        && num.bytes().all(|b| b.is_ascii_digit())
        && (unit == "line" || unit == "lines")
}

/// Returns unique strings preserving insertion order.
pub(crate) fn dedupe_preserve_order(items: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        if !item.is_empty() && seen.insert(item.clone()) {
            out.push(item);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_reply_topic_handles_normal_markdown_streaming_and_fences() {
        // Normal Topic: header + blank line dropped cleanly
        assert_eq!(
            without_reply_topic("Topic: voice playback\n\nHello world!", false),
            "Hello world!"
        );

        // Bold/heading Topic: header stripped
        assert_eq!(
            without_reply_topic("**Topic:** Haru pipeline\n\nAll wired.", false),
            "All wired."
        );
        assert_eq!(
            without_reply_topic("## Topic: Memory topics\nBody line", false),
            "Body line"
        );
        assert_eq!(
            without_reply_topic("> `Topic:` ball physics\n\nDone.", false),
            "Done."
        );

        // Streaming holdback while first line is prefix of "topic:"
        assert_eq!(without_reply_topic("To", true), "");
        assert_eq!(without_reply_topic("Topic", true), "");
        assert_eq!(without_reply_topic("Topic:", true), "");
        assert_eq!(without_reply_topic("**To", true), "");
        assert_eq!(without_reply_topic("Hello", true), "Hello");

        // Fence-protected code block MUST keep `Topic: keep` intact!
        let fenced = "Topic: code docs\n\nHere is an example:\n```md\nTopic: keep\n```\nAfter.";
        let cleaned = without_reply_topic(fenced, false);
        assert_eq!(
            cleaned,
            "Here is an example:\n```md\nTopic: keep\n```\nAfter."
        );

        // Tilde fence also protected
        let tilde = "Topic: tilde test\n~~~\nTopic: keep tilde\n~~~";
        assert_eq!(
            without_reply_topic(tilde, false),
            "~~~\nTopic: keep tilde\n~~~"
        );
    }

    #[test]
    fn reply_topic_and_rule_line_match_engine_spec() {
        assert_eq!(
            reply_topic("Topic: Ball Physics.\n\nBounce fixed.").as_deref(),
            Some("ball physics")
        );
        assert_eq!(
            reply_topic("\n\n**Topic:** Voice   Playback.\nDone").as_deref(),
            Some("voice playback")
        );
        assert_eq!(reply_topic("No topic here\nSecond line\nThird\nTopic: too late"), None);

        // Caps at 60 chars
        let long = format!("Topic: {}", "a".repeat(80));
        assert_eq!(reply_topic(&long).unwrap().len(), 60);

        let no_last = topic_rule_line(None);
        assert!(no_last.contains(REPLY_TOPIC_RULE));
        assert!(no_last.contains("ball physics"));

        let with_last = topic_rule_line(Some("haru intake"));
        assert!(with_last.contains("Your last reply's topic was `haru intake`: write exactly that when this continues it."));

        // Speech stripper removes all Topic: lines anywhere
        assert_eq!(
            strip_topic_lines_for_speech("Topic: test\nHello\n**Topic:** mid\nWorld"),
            "Hello\nWorld"
        );
    }

    #[test]
    fn session_topic_id_matches_deterministic_sha256_format() {
        let a = session_topic_id("conv-123");
        let b = session_topic_id("  CONV-123  ");
        assert_eq!(a, b);
        assert!(a.starts_with("t-"));
        assert_eq!(a.len(), 26);
        assert!(a[2..].bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')));

        // Direct verification against sha256("topic\0session conv-123")
        let expected_hex = sha256_hex(b"topic\0session conv-123");
        assert_eq!(a, format!("t-{}", &expected_hex[..24]));
    }

    #[test]
    fn is_local_passthrough_prompt_matches_haru_rules() {
        assert!(is_local_passthrough_prompt(""));
        assert!(is_local_passthrough_prompt("ok"));
        assert!(is_local_passthrough_prompt("looks good ship it"));
        assert!(!is_local_passthrough_prompt("what is this"));
        assert!(!is_local_passthrough_prompt("why did it fail"));
        assert!(!is_local_passthrough_prompt("explain this"));
        assert!(!is_local_passthrough_prompt("ready?"));
        assert!(!is_local_passthrough_prompt("check https://example.com"));
        assert!(!is_local_passthrough_prompt("open @src/main.rs"));
        assert!(!is_local_passthrough_prompt("please fix the session prompt assembly now"));
    }

    #[test]
    fn format_intake_envelope_trims_to_3600_bytes_and_adds_surgical_guard() {
        let big_items: Vec<Value> = (0..30)
            .map(|i| {
                json!({
                    "title": format!("Item {i}"),
                    "source": "web",
                    "summary": "x".repeat(160),
                })
            })
            .collect();
        let pkt = json!({
            "route": "code_locate",
            "original_message": "update the architecture section in README.md",
            "rewritten_request": "Update architecture section in README.md",
            "topic": "readme docs",
            "compact_state": "s".repeat(300),
            "topics": [{ "id": "t-1", "label": "docs" }],
            "memory": [{ "kind": "fact", "text": "m".repeat(500) }],
            "files": [{ "path": "README.md" }],
            "code": [{ "path": "src/main.rs", "line": 10 }],
            "links": [{ "url": "https://example.com", "excerpt": "l".repeat(600) }],
            "research": big_items,
        });
        let env = format_intake_envelope(&pkt, "fallback");
        assert!(env.contains(INTAKE_JSON_MARKER));
        assert!(env.contains(INTAKE_JSON_END));
        assert!(env.contains("Option A/B/C Disambiguation Rule"));
        assert!(env.contains("Surgical Doc Edit Guard (Haru)"));

        // Extract JSON line right before closing marker and verify <= 3600 bytes
        let lines: Vec<&str> = env.lines().collect();
        let json_line = lines[lines.len() - 2];
        assert!(
            json_line.len() <= MAX_INLINE_INTAKE_BYTES,
            "serialized intake JSON exceeded 3600 bytes: {}",
            json_line.len()
        );
        let parsed: Value = serde_json::from_str(json_line).unwrap();
        assert_eq!(parsed["original_message"], "update the architecture section in README.md");
        assert_eq!(parsed["files"][0]["path"], "README.md");
    }

    #[test]
    fn classify_busy_followup_local_distinguishes_steer_queue_and_ambiguous() {
        let files = vec!["crates/watchman-ui/src/state/session.rs".to_string()];
        assert_eq!(classify_busy_followup_local("", &files), Some("queue"));
        assert_eq!(
            classify_busy_followup_local("after this also update the tests", &files),
            Some("queue")
        );
        assert_eq!(
            classify_busy_followup_local("wait, don't touch the sidebar styles", &files),
            Some("steer")
        );
        assert_eq!(
            classify_busy_followup_local("also check session.rs line 42", &files),
            Some("steer")
        );
        assert_eq!(
            classify_busy_followup_local("add dark mode toggle for charts", &files),
            None
        );
    }

    #[test]
    fn omitted_code_line_detection_works() {
        assert!(is_omitted_code_line("[code omitted: 1 line]"));
        assert!(is_omitted_code_line("[code omitted: 42 lines]"));
        assert!(!is_omitted_code_line("Normal memory line"));
        assert!(!is_omitted_code_line("[code omitted: abc lines]"));
    }
}
