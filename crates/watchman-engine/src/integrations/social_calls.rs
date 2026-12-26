//! Connector-authenticated HTTPS social/developer API helpers (`integrations/social_calls.rs`).
//! Reads secrets strictly from `vault` on the native side — tokens never leave Rust into UI state.

#![deny(unsafe_code)]

use serde_json::Value;

use super::vault::vault_get;
use crate::{client_with_timeout, get_json};

/// Fetches authenticated GitHub user profile using the connector's `GITHUB_TOKEN` in `vault`.
pub fn github_connector_viewer(connector_id: &str) -> Result<Value, String> {
    let tok = vault_get("connectors", &format!("{connector_id}:GITHUB_TOKEN"))?
        .ok_or("GitHub connector token not found in vault.")?;
    let client = client_with_timeout(8_000);
    let mut resp = client
        .get("https://api.github.com/user")
        .header("Authorization", &format!("Bearer {}", tok.trim()))
        .header("User-Agent", "Watchman/0.1")
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("GitHub HTTP {}", resp.status().as_u16()));
    }
    resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())
}

/// Fetches authenticated X (Twitter) user info using `X_BEARER_TOKEN` in `vault`.
pub fn x_connector_user_by_username(connector_id: &str, username: &str) -> Result<Value, String> {
    let clean = username.trim().trim_start_matches('@');
    if clean.is_empty() || !clean.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        return Err("Invalid X username.".into());
    }
    let tok = vault_get("connectors", &format!("{connector_id}:X_BEARER_TOKEN"))?
        .ok_or("X connector token not found in vault.")?;
    let client = client_with_timeout(8_000);
    let url = format!("https://api.x.com/2/users/by/username/{clean}");
    get_json(&client, &url, Some(tok.trim()))
}

/// Fetches authenticated Discord bot identity using `DISCORD_BOT_TOKEN` in `vault`.
pub fn discord_connector_me(connector_id: &str) -> Result<Value, String> {
    let tok = vault_get("connectors", &format!("{connector_id}:DISCORD_BOT_TOKEN"))?
        .ok_or("Discord connector token not found in vault.")?;
    let client = client_with_timeout(8_000);
    let mut resp = client
        .get("https://discord.com/api/v10/users/@me")
        .header("Authorization", &format!("Bot {}", tok.trim()))
        .call()
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Discord HTTP {}", resp.status().as_u16()));
    }
    resp.body_mut().read_json::<Value>().map_err(|e| e.to_string())
}
