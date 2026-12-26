//! Local Mailpit HTTP client (`agent_email/local.rs` pure-Rust port — nothing leaves localhost).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{client_with_timeout, delete_json_body, get_json};

pub const DEFAULT_MAILPIT_URL: &str = crate::memory_engine::config::DEFAULT_MAILPIT_URL;

pub fn mailpit_base_url() -> String {
    crate::mailpit_base_url_cfg()
}

pub fn mailpit_health() -> bool {
    let client = client_with_timeout(crate::DEFAULT_PROBE_TIMEOUT_MS);
    get_json(&client, &crate::engine_api::mailpit::info(), None).is_ok()
}

pub fn mailpit_list_messages(limit: usize) -> Result<Value, String> {
    let client = client_with_timeout(4_000);
    let url = format!("{}/api/v1/messages?limit={}", mailpit_base_url(), limit.clamp(1, 100));
    get_json(&client, &url, None)
}

/// Fetches the full message payload (`Text`, `HTML`, headers, links) for one Mailpit message ID
/// so `email.wait` returns the exact verification URL / OTP code for auth testing.
pub fn mailpit_get_message(id: &str) -> Result<Value, String> {
    let clean = id.trim();
    if clean.is_empty() || clean.contains('/') || clean.contains("..") {
        return Err("Invalid Mailpit message ID.".into());
    }
    let client = client_with_timeout(4_000);
    let url = format!("{}/api/v1/message/{}", mailpit_base_url(), clean);
    get_json(&client, &url, None)
}

/// Deletes one message from local Mailpit (`DELETE /api/v1/messages` with `{ "IDs": [id] }`).
pub fn mailpit_delete_message(id: &str) -> Result<Value, String> {
    let clean = id.trim();
    if clean.is_empty() || clean.contains('/') || clean.contains("..") {
        return Err("Invalid Mailpit message ID.".into());
    }
    let client = client_with_timeout(4_000);
    let url = format!("{}/api/v1/messages", mailpit_base_url());
    delete_json_body(&client, &url, json!({ "IDs": [clean] }), None)
}
