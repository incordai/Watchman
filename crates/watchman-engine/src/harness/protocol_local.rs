//! Local Incord Mini SSE multi-round continuation runner (`localText.ts` + `localJobs.ts` 1:1).
//! Streams `/v1/memory/llm/chat/completions` (`model: "incord-mini"`, `max_tokens: 2048`, `stream: true`)
//! with automatic continuation up to `LOCAL_MAX_ROUNDS = 6` when `finish_reason == "length"`,
//! loop-guard stop on `incord_finish == "loop"`, and fast local session title generation.

#![deny(unsafe_code)]

use std::io::{BufRead, BufReader};

use serde_json::{Value, json};

use crate::sessions::reply_question::{
    GeneratedSessionTitle, build_thread_title_prompt, parse_generated_session_title,
};
use crate::{client_with_timeout, engine_api, read_owner_token};

pub const LOCAL_MAX_ROUNDS: usize = 6;
pub const LOCAL_TIMEOUT_MS: u64 = 310_000;
const TITLE_TIMEOUT_MS: u64 = 120_000;
const TITLE_MESSAGE_CHARS: usize = 3_000;

/// Runs a local Incord Mini prompt over SSE with up to `LOCAL_MAX_ROUNDS` length continuations.
pub fn run_local_text_prompt(
    prompt: &str,
    reasoning_effort: Option<&str>,
    timeout_ms: Option<u64>,
    mut on_delta: impl FnMut(&str),
) -> Result<String, String> {
    let client = client_with_timeout(timeout_ms.unwrap_or(LOCAL_TIMEOUT_MS));
    let tok = read_owner_token();
    let url = engine_api::llm::chat_completions();
    let mut messages: Vec<Value> = vec![json!({ "role": "user", "content": prompt })];
    let mut full_text = String::new();

    for _round in 0..LOCAL_MAX_ROUNDS {
        let mut body = json!({
            "model": "incord-mini",
            "messages": messages,
            "max_tokens": 2048,
            "stream": true,
        });
        if let Some(eff) = reasoning_effort
            && !eff.trim().is_empty()
            && let Some(obj) = body.as_object_mut()
        {
            obj.insert("reasoning_effort".into(), json!(eff.trim()));
        }

        let mut req = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream");
        if let Some(ref t) = tok {
            req = req.header("Authorization", &format!("Bearer {t}"));
        }
        let mut resp = req
            .send_json(body)
            .map_err(|e| format!("Incord Mini request failed: {e}"))?;

        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mut round_text = String::new();
        let mut finish_reason = String::new();
        let mut incord_finish = String::new();

        if content_type.contains("text/event-stream") {
            let reader = BufReader::new(resp.body_mut().as_reader());
            for line_res in reader.lines() {
                let Ok(line) = line_res else { break };
                let trimmed = line.trim();
                let Some(data) = trimmed.strip_prefix("data:") else {
                    continue;
                };
                let payload = data.trim();
                if payload == "[DONE]" {
                    break;
                }
                let Ok(v) = serde_json::from_str::<Value>(payload) else {
                    continue;
                };
                if let Some(inc) = v.get("incord_finish").and_then(Value::as_str) {
                    incord_finish = inc.to_string();
                }
                if let Some(choice) = v
                    .get("choices")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                {
                    if let Some(fr) = choice.get("finish_reason").and_then(Value::as_str) {
                        finish_reason = fr.to_string();
                    }
                    if let Some(delta) = choice
                        .get("delta")
                        .and_then(|d| d.get("content"))
                        .and_then(Value::as_str)
                        && !delta.is_empty()
                    {
                        round_text.push_str(delta);
                        full_text.push_str(delta);
                        on_delta(delta);
                    }
                }
            }
        } else {
            let v: Value = resp
                .body_mut()
                .read_json()
                .map_err(|e| format!("Incord Mini response parse failed: {e}"))?;
            if let Some(inc) = v.get("incord_finish").and_then(Value::as_str) {
                incord_finish = inc.to_string();
            }
            if let Some(choice) = v
                .get("choices")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
            {
                if let Some(fr) = choice.get("finish_reason").and_then(Value::as_str) {
                    finish_reason = fr.to_string();
                }
                if let Some(txt) = choice
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(Value::as_str)
                {
                    round_text.push_str(txt);
                    full_text.push_str(txt);
                    on_delta(txt);
                }
            }
        }

        if incord_finish == "loop" || finish_reason != "length" || round_text.trim().is_empty() {
            break;
        }
        messages.push(json!({ "role": "assistant", "content": round_text }));
        messages.push(json!({
            "role": "user",
            "content": "Continue directly from where you stopped without repeating."
        }));
    }

    Ok(full_text)
}

/// Generates a clean session title via local Incord Mini (`localJobs.ts::generateLocalSessionTitle`).
pub fn generate_local_session_title(message: &str) -> Result<Option<GeneratedSessionTitle>, String> {
    let trimmed: String = message.chars().take(TITLE_MESSAGE_CHARS).collect();
    let prompt = build_thread_title_prompt(&trimmed);
    let output = run_local_text_prompt(&prompt, Some("low"), Some(TITLE_TIMEOUT_MS), |_| {})?;
    Ok(parse_generated_session_title(&output, message))
}
