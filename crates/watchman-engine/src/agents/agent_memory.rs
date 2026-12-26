//! Per-agent memory scoping, lesson writing, and recall (`agents/agent_memory.rs`, 0 MCP).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

/// Derives a concise non-empty memory topic from a lesson record or kind fallback.
/// Topic: agent memory
fn derive_lesson_topic(kind: &str, record: &Value) -> String {
    if let Some(topic) = record
        .get("topic")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return topic.to_string();
    }
    if let Some(title) = record
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return title.chars().take(64).collect();
    }
    format!("watchman-{kind}")
}

/// Records one typed lesson (`issue|finding|decision|convention|fact|preference|todo`) attributed
/// to an agent/session via `POST /v1/memory/lesson_write`.
pub fn write_agent_lesson(
    kind: &str,
    record: Value,
    cwd: &str,
    agent_id: Option<&str>,
    session_id: Option<&str>,
) -> Result<Value, String> {
    if !matches!(
        kind,
        "issue" | "finding" | "decision" | "convention" | "fact" | "preference" | "todo"
    ) {
        return Err(format!("Unsupported lesson kind `{kind}`."));
    }
    let topic = derive_lesson_topic(kind, &record);
    let mut body = json!({ "kind": kind, "record": record, "cwd": cwd, "topic": topic });
    if let Some(a) = agent_id.filter(|s| !s.trim().is_empty()) {
        body["agent_id"] = json!(a.chars().take(128).collect::<String>());
    }
    if let Some(s) = session_id.filter(|s| !s.trim().is_empty()) {
        body["session_id"] = json!(s.chars().take(128).collect::<String>());
    }
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::memory::lesson_write(), body, tok.as_deref())
}

/// Searches project/agent memory via `POST /v1/memory/search`.
pub fn recall_agent_memory(query: &str, cwd: &str, limit: usize) -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let mut body = json!({ "query": query, "top_k": limit.clamp(1, 50) });
    if !cwd.trim().is_empty() {
        body["folder"] = json!(cwd.trim());
    }
    post_json(
        &client,
        &engine_api::memory::search(),
        body,
        tok.as_deref(),
    )
}

/// Fetches topics relevant to `text` in `cwd` (`GET /v1/memory/topics_for`).
pub fn fetch_agent_topics_for(cwd: &str, text: &str) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::memory::topics_for(cwd, text),
        tok.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_required_lesson_topic_from_explicit_title_or_kind() {
        assert_eq!(derive_lesson_topic("decision", &json!({"topic": "deploy"})), "deploy");
        assert_eq!(derive_lesson_topic("decision", &json!({"title": "Auth flow"})), "Auth flow");
        assert_eq!(derive_lesson_topic("fact", &json!({})), "watchman-fact");
    }
}
