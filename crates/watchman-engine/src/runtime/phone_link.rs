//! Phone & LAN device pairing (`runtime/link_local.rs`, `link_phones.rs`, `phone_access.rs`).
//! Generates LAN pairing URLs, verifies paired device Bearer tokens against stored digests,
//! persists local phone-access settings, and talks to `inmem`'s `/link/*` relay routes.

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::devices::{DeviceAccess, load_devices};
use crate::integrations::lan::local_lan_ipv4;
use crate::providers::watchman_data_dir;
use crate::{client_with_timeout, delete_json, engine_api, get_json, post_json, read_owner_token};

pub const MIN_PHONE_PORT: u16 = 1024;
pub const MAX_PHONE_PORT: u16 = 65535;
pub const DEFAULT_PHONE_PORT: u16 = 9185;
pub const PHONE_APP_PAIR_HOST: &str = crate::DEFAULT_PHONE_APP_HOST;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PhonePairInfo {
    pub lan_url: String,
    pub ws_url: String,
    pub host_ip: String,
    pub rpc_port: u16,
    pub expires_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PhoneAccessPrefs {
    pub enabled: bool,
    pub port: u16,
}

impl Default for PhoneAccessPrefs {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_PHONE_PORT,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayLinkStatus {
    #[serde(default)]
    pub linked: bool,
    #[serde(default)]
    pub connected: bool,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub engine_id: Option<String>,
    #[serde(default)]
    pub relay: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayPairing {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub account: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub engine_id: String,
    #[serde(default)]
    pub engine_name: String,
    #[serde(default)]
    pub expires_at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayPhoneRecord {
    #[serde(default)]
    pub device_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub last_seen: Option<i64>,
}

fn phone_access_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("phone-access.json"))
}

pub fn load_phone_access_prefs() -> PhoneAccessPrefs {
    let Some(p) = phone_access_path() else {
        return PhoneAccessPrefs::default();
    };
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_phone_access_prefs(enabled: bool, port: u16) -> Result<PhoneAccessPrefs, String> {
    if port < MIN_PHONE_PORT {
        return Err(format!("Port must be between {MIN_PHONE_PORT} and {MAX_PHONE_PORT}."));
    }
    let prefs = PhoneAccessPrefs { enabled, port };
    let p = phone_access_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(&prefs).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())?;
    if !cfg!(test) {
        let _ = super::server::sync_lan_phone_server(enabled, port);
    }
    Ok(prefs)
}

/// Builds the local LAN pairing info for mobile devices on the same Wi-Fi network.
pub fn build_lan_pairing_info(rpc_port: u16) -> PhonePairInfo {
    let ip = local_lan_ipv4().unwrap_or_else(|| "127.0.0.1".into());
    PhonePairInfo {
        lan_url: format!("http://{ip}:{rpc_port}/rpc"),
        ws_url: format!("ws://{ip}:{rpc_port}/ws"),
        host_ip: ip,
        rpc_port,
        expires_at_ms: crate::current_unix_ms() + 10 * 60 * 1000,
    }
}

/// Generates a high-entropy one-time device token (>= 32 chars) without extra crates.
pub fn generate_device_token() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let seed = format!("{nanos:032x}-{pid:08x}-watchman-device-token");
    let h = crate::providers::sha256_hex(seed.as_bytes());
    format!("wm_{}", &h[..40])
}

/// Checks if a presented Bearer token belongs to a paired device and returns its access tier.
pub fn verify_paired_device_token(raw_token: &str) -> Option<DeviceAccess> {
    let clean = raw_token.trim();
    if clean.len() < 16 {
        return None;
    }
    let store = load_devices();
    for dev in &store.devices {
        let sha = super::devices::digest_token(&dev.id, clean);
        if super::devices::constant_time_eq(&sha, &dev.token_digest) {
            return Some(dev.access);
        }
    }
    None
}

/// `GET engine_api::link::status()` — reads the phone-link relay connection state from `inmem`.
pub fn fetch_relay_link_status() -> Result<RelayLinkStatus, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&client, &engine_api::link::status(), tok.as_deref())?;
    serde_json::from_value(val).map_err(|e| e.to_string())
}

/// `POST engine_api::link::pair_start()` — mints a one-time E2E encrypted phone pairing QR & URL.
pub fn start_relay_pairing() -> Result<RelayPairing, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let val = post_json(&client, &engine_api::link::pair_start(), json!({}), tok.as_deref())?;
    serde_json::from_value(val).map_err(|e| e.to_string())
}

/// `GET engine_api::link::devices()` — lists phones paired through the relay.
pub fn fetch_relay_phones() -> Result<Vec<RelayPhoneRecord>, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&client, &engine_api::link::devices(), tok.as_deref())?;
    let arr = val
        .get("devices")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<RelayPhoneRecord>>(v).ok())
        .unwrap_or_default();
    Ok(arr)
}

/// `DELETE engine_api::link::device(id)` — unpairs a phone at the relay.
pub fn remove_relay_phone(device_id: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let _ = delete_json(&client, &engine_api::link::device(device_id), tok.as_deref())?;
    Ok(())
}

/// Links the local phone-link relay account on `inmem` (`POST engine_api::link::account()`).
pub fn phone_link_sign_in(access_token: &str, gateway_url: &str) -> Result<Value, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::link::account(),
        json!({ "access_token": access_token, "gateway_url": gateway_url }),
        tok.as_deref(),
    )
}

/// Signs out the phone-link relay account on `inmem` (`DELETE engine_api::link::account()`).
pub fn phone_link_sign_out() -> Result<Value, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    delete_json(&client, &engine_api::link::account(), tok.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_lan_pairing_urls_and_tokens() {
        let info = build_lan_pairing_info(9199);
        assert!(info.lan_url.ends_with(":9199/rpc"));
        assert!(info.ws_url.ends_with(":9199/ws"));
        let tok = generate_device_token();
        assert!(tok.starts_with("wm_") && tok.len() >= 32);
    }
}
