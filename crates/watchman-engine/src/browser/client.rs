//! Verified pure-Rust HTTP client for Inbrowse capabilities (`inbrowse :9187` health probe +
//! verified `inagent :9186` `personal/inbrowse/*` HTTP proxy routes from `inagentClient.ts`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::address::validate_browser_url;
use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InbrowseSnapshot {
    pub url: String,
    pub title: String,
    pub text: String,
}

pub fn inbrowse_health() -> bool {
    let client = client_with_timeout(450);
    get_json(&client, &engine_api::inbrowse::health(), None).is_ok_and(|v| {
        v.get("ok").and_then(Value::as_bool) == Some(true)
            && v.get("service").and_then(Value::as_str) == Some("inbrowse")
    })
}

pub fn inbrowse_capabilities() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::inagent::inbrowse_capabilities(),
        tok.as_deref(),
    )
}

pub fn inbrowse_snapshot(url: &str) -> Result<InbrowseSnapshot, String> {
    let safe = validate_browser_url(url)?;
    let client = client_with_timeout(20_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::inbrowse_fetch(),
        json!({ "url": safe, "max_chars": 16_000 }),
        tok.as_deref(),
    )?;
    Ok(InbrowseSnapshot {
        url: v.get("url").and_then(Value::as_str).unwrap_or(&safe).into(),
        title: v.get("title").and_then(Value::as_str).unwrap_or("").into(),
        text: v
            .get("text")
            .or_else(|| v.get("content"))
            .or_else(|| v.get("markdown"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .into(),
    })
}

pub fn inbrowse_extract(kind: &str, target: &str) -> Result<Value, String> {
    let client = client_with_timeout(20_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::inbrowse_extract(),
        json!({ "kind": kind, "target": target }),
        tok.as_deref(),
    )
}

pub fn inbrowse_dork(query: &str, limit: usize) -> Result<Value, String> {
    let client = client_with_timeout(20_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::inbrowse_dork(),
        json!({ "query": query, "limit": limit.clamp(1, 50) }),
        tok.as_deref(),
    )
}

pub fn inbrowse_dork_text(query: &str, limit: usize) -> Result<String, String> {
    let v = inbrowse_dork(query, limit)?;
    Ok(serde_json::to_string_pretty(&v)
        .unwrap_or_else(|_| v.to_string())
        .chars()
        .take(3_200)
        .collect())
}
