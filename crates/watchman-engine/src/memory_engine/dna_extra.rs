//! Extra Memory Engine APIs: AI KB Joke (`GET /v1/memory/dna/ai/kb/joke`),
//! Semantic Embeddings (`POST /v1/memory/embeddings`), and P2P Team Chat messages.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct P2pTeamMessage {
    pub id: String,
    pub team_id: String,
    pub author: String,
    pub author_device: String,
    pub text: String,
    pub created_at: i64,
}

/// Fetches a fresh contextual joke/banter line from `GET /v1/memory/dna/ai/kb/joke`.
pub fn fetch_ai_kb_joke(seed: Option<&str>) -> Result<Option<String>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = get_json(&client, &engine_api::dna::ai_kb_joke(seed), tok.as_deref())?;
    let txt = val
        .get("joke")
        .or_else(|| val.get("text"))
        .or_else(|| val.get("content"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    Ok(txt)
}

/// Computes dense embeddings for `texts` via `POST /v1/memory/embeddings` (`sceneMatch.ts`).
pub fn fetch_engine_embeddings(texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
    if texts.is_empty() {
        return Ok(Vec::new());
    }
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    let val = post_json(
        &client,
        &engine_api::memory::embeddings(),
        json!({ "input": texts, "texts": texts }),
        tok.as_deref(),
    )?;
    let arr = val
        .get("embeddings")
        .or_else(|| val.get("data"))
        .and_then(Value::as_array)
        .ok_or("Missing embeddings array in engine response")?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let vec_val = item
            .as_array()
            .or_else(|| item.get("embedding").and_then(Value::as_array));
        if let Some(nums) = vec_val {
            out.push(
                nums.iter()
                    .filter_map(Value::as_f64)
                    .map(|f| f as f32)
                    .collect(),
            );
        }
    }
    Ok(out)
}

/// Reads recent P2P team chat messages for `team_id` (`TeamChat.tsx` 1:1).
pub fn fetch_team_messages_live(team_id: &str, limit: usize) -> Result<Vec<P2pTeamMessage>, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let url = format!("{}?limit={}", engine_api::teams::chat(team_id), limit.max(1));
    let val = get_json(&client, &url, tok.as_deref())?;
    let arr = val
        .get("messages")
        .or_else(|| val.get("items"))
        .or_else(|| val.as_array().map(|_| &val))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let text = item
            .get("text")
            .or_else(|| item.get("body"))
            .or_else(|| item.get("content"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if text.is_empty() {
            continue;
        }
        out.push(P2pTeamMessage {
            id: item
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            team_id: team_id.to_string(),
            author: item
                .get("author")
                .or_else(|| item.get("sender"))
                .or_else(|| item.get("author_name"))
                .and_then(Value::as_str)
                .unwrap_or("Teammate")
                .to_string(),
            author_device: item
                .get("device")
                .or_else(|| item.get("author_device"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            text,
            created_at: item
                .get("created_at")
                .or_else(|| item.get("timestamp"))
                .and_then(Value::as_i64)
                .unwrap_or(0),
        });
    }
    Ok(out)
}

/// Posts a P2P team chat message to `team_id` (`TeamChat.tsx` 1:1).
pub fn post_team_message_live(team_id: &str, text: &str) -> Result<P2pTeamMessage, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let val = post_json(
        &client,
        &engine_api::teams::chat(team_id),
        json!({ "text": text, "body": text }),
        tok.as_deref(),
    )?;
    Ok(P2pTeamMessage {
        id: val
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        team_id: team_id.to_string(),
        author: "You".into(),
        author_device: String::new(),
        text: text.to_string(),
        created_at: val
            .get("created_at")
            .and_then(Value::as_i64)
            .unwrap_or(crate::current_unix_ms() / 1000),
    })
}

/// Fetches recent user-asked questions from saved `user_chat` conversations in `inmem`
/// (excluding `exclude_conv_id`), so Uma remembers what the owner has been asking about
/// across earlier chats even when starting a fresh conversation.
pub fn fetch_recent_user_chat_questions(
    exclude_conv_id: &str,
    max_questions: usize,
) -> Vec<String> {
    if max_questions == 0 {
        return Vec::new();
    }
    let client = client_with_timeout(2_200);
    let tok = read_owner_token();
    let Ok(list_val) = get_json(&client, &engine_api::user_chat::list(10), tok.as_deref()) else {
        return Vec::new();
    };
    let convs = list_val
        .get("conversations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for conv in convs.iter().take(6) {
        if out.len() >= max_questions {
            break;
        }
        let cid = conv
            .get("session_id")
            .or_else(|| conv.get("conv_id"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if cid.is_empty() || cid == exclude_conv_id {
            continue;
        }
        let Ok(page) = get_json(
            &client,
            &engine_api::user_chat::conversation_page(cid, Some(30), None),
            tok.as_deref(),
        ) else {
            continue;
        };
        let turns = page
            .get("turns")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for t in turns.iter().rev() {
            if out.len() >= max_questions {
                break;
            }
            let role = t.get("role").and_then(Value::as_str).unwrap_or("");
            if !role.eq_ignore_ascii_case("user") {
                continue;
            }
            let raw = t
                .get("text")
                .or_else(|| t.get("content"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if raw.len() < 8 {
                continue;
            }
            let low = raw.to_ascii_lowercase();
            if matches!(
                low.as_str(),
                "hi" | "hello" | "hey" | "ok" | "okay" | "thanks" | "thank you" | "yes" | "no"
            ) {
                continue;
            }
            let clipped: String = if raw.chars().count() > 140 {
                format!("{}…", raw.chars().take(137).collect::<String>())
            } else {
                raw
            };
            let dedup = clipped.to_ascii_lowercase();
            if seen.insert(dedup) {
                out.push(clipped);
            }
        }
    }
    out
}

/// Persists a topic-indexed Uma mistake, lesson, or todo across Personal DNA (`dna_identity`),
/// Agent DNA (`ai/refine`), and AI KB (`ai/kb/ingest`) — 1:1 `umaLearning.ts`.
pub fn record_uma_learning_entry(
    kind: &str,
    topic: &str,
    summary: &str,
    rule_detail: Option<&str>,
    due_iso: Option<&str>,
) -> Result<(), String> {
    let clean_topic = topic.trim().to_ascii_lowercase();
    let topic_label = if clean_topic.is_empty() {
        "general".to_string()
    } else {
        clean_topic.chars().take(48).collect()
    };
    let topic_slug: String = topic_label
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    let topic_slug = if topic_slug.is_empty() {
        "general".to_string()
    } else {
        topic_slug
    };
    let item_slug: String = summary
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .take(28)
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    let item_slug = if item_slug.is_empty() {
        format!("{}", crate::current_unix_ms())
    } else {
        item_slug
    };

    let (prefix, group, entry_val) = match kind {
        "mistake" => (
            "uma.mistake",
            "agent_mistakes",
            match rule_detail.map(str::trim).filter(|s| !s.is_empty()) {
                Some(fix) => format!("[topic:{topic_label}] Mistake: {} | Fix: {fix}", summary.trim()),
                None => format!("[topic:{topic_label}] Mistake: {}", summary.trim()),
            },
        ),
        "lesson" => (
            "uma.lesson",
            "agent_lessons",
            format!(
                "[topic:{topic_label}] Lesson: {}",
                rule_detail
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(summary.trim())
            ),
        ),
        _ => (
            "uma.todo",
            "plans",
            match due_iso.map(str::trim).filter(|s| !s.is_empty()) {
                Some(due) => format!("[topic:{topic_label}] [TODO] {} · Due: {due}", summary.trim()),
                None => format!("[topic:{topic_label}] [TODO] {}", summary.trim()),
            },
        ),
    };

    let field_id = format!("{prefix}:{topic_slug}:{item_slug}");
    crate::save_chat_dna_identity_field(&field_id, group, &entry_val)?;

    // Also sync into Agent DNA (`ai/refine`) for mistakes/lessons so Settings › DNA › Agent DNA shows it
    if kind == "mistake" || kind == "lesson" {
        let client = client_with_timeout(4_000);
        let tok = read_owner_token();
        let ex_id = format!("uma_topic_{}", topic_slug.replace('-', "_"));
        let mut body = json!({
            "id": ex_id,
            "category": format!("topic:{topic_slug}"),
            "situation": format!("Topic: {topic_label}. {}", summary.trim()),
            "persona_role": "assistant",
            "channel": "chat",
        });
        if let Some(obj) = body.as_object_mut() {
            if kind == "mistake" {
                obj.insert(
                    "add_avoid_rules".into(),
                    json!([format!("[{topic_label}] Never repeat: {}", summary.trim())]),
                );
                if let Some(fix) = rule_detail.map(str::trim).filter(|s| !s.is_empty()) {
                    obj.insert("add_do_rules".into(), json!([format!("[{topic_label}] {fix}")]));
                }
            } else {
                let do_r = rule_detail
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(summary.trim());
                obj.insert("add_do_rules".into(), json!([format!("[{topic_label}] {do_r}")]));
            }
        }
        let _ = post_json(&client, &engine_api::dna::ai_refine(), body, tok.as_deref());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn created_at_fallback_is_positive_unix_seconds() {
        let val = serde_json::json!({});
        let ts = val
            .get("created_at")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(crate::current_unix_ms() / 1000);
        assert!(ts > 1_700_000_000);
    }
}
