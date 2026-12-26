//! Paired devices store (`runtime/devices.rs` pure-Rust port).
//! Never stores plaintext device tokens — only a salted 64-bit FNV-1a hex digest.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::current_unix_ms;
use crate::providers::watchman_data_dir;

const DEVICES_FILE: &str = "runtime-devices.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceAccess {
    Read,
    Full,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairedDevice {
    pub id: String,
    pub name: String,
    pub access: DeviceAccess,
    pub token_digest: String,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DevicesStore {
    #[serde(default)]
    pub devices: Vec<PairedDevice>,
}

fn devices_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(DEVICES_FILE))
}

pub(crate) fn digest_token(salt: &str, token: &str) -> String {
    let mut material = Vec::with_capacity(salt.len() + 1 + token.len());
    material.extend_from_slice(salt.as_bytes());
    material.push(b':');
    material.extend_from_slice(token.as_bytes());
    crate::providers::sha256_hex(&material)
}

pub(crate) fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn load_devices() -> DevicesStore {
    devices_path()
        .and_then(|p| load_devices_in(&p).ok())
        .unwrap_or_default()
}

pub(crate) fn load_devices_in(path: &Path) -> Result<DevicesStore, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

pub fn save_devices(store: &DevicesStore) -> Result<(), String> {
    let p = devices_path().ok_or("Watchman data directory unavailable")?;
    save_devices_in(&p, store)
}

pub(crate) fn save_devices_in(path: &Path, store: &DevicesStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("json.tmp.{}", std::process::id()));
    fs::write(&tmp, &body).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

pub fn add_paired_device(name: &str, access: DeviceAccess, raw_token: &str) -> Result<PairedDevice, String> {
    let p = devices_path().ok_or("Watchman data directory unavailable")?;
    add_paired_device_in(&p, name, access, raw_token)
}

pub(crate) fn add_paired_device_in(
    path: &Path,
    name: &str,
    access: DeviceAccess,
    raw_token: &str,
) -> Result<PairedDevice, String> {
    let clean = name.trim();
    if clean.is_empty() || raw_token.len() < 16 {
        return Err("Device name and a token of at least 16 characters are required.".into());
    }
    let mut store = if path.is_file() {
        load_devices_in(path)?
    } else {
        DevicesStore::default()
    };
    if store.devices.len() >= 32 {
        return Err("Maximum of 32 paired devices reached.".into());
    }
    let now = current_unix_ms();
    let id = format!("dev-{now}");
    let rec = PairedDevice {
        id: id.clone(),
        name: clean.to_string(),
        access,
        token_digest: digest_token(&id, raw_token),
        created_at_ms: now,
    };
    store.devices.push(rec.clone());
    save_devices_in(path, &store)?;
    Ok(rec)
}

pub fn revoke_paired_device(id: &str) -> Result<bool, String> {
    let p = devices_path().ok_or("Watchman data directory unavailable")?;
    let mut store = load_devices_in(&p).unwrap_or_default();
    let before = store.devices.len();
    store.devices.retain(|d| d.id != id);
    if store.devices.len() == before {
        return Ok(false);
    }
    save_devices_in(&p, &store)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_only_token_digest_and_validates_token_length() {
        let p = std::env::temp_dir()
            .join(format!("watchman-devices-test-{}.json", std::process::id()));
        let _ = fs::remove_file(&p);
        assert!(add_paired_device_in(&p, "Phone", DeviceAccess::Read, "short").is_err());
        let dev = add_paired_device_in(
            &p,
            "Phone",
            DeviceAccess::Read,
            "secret-device-token-12345",
        )
        .unwrap();
        assert!(!dev.token_digest.contains("secret-device-token"));
        assert_eq!(load_devices_in(&p).unwrap().devices.len(), 1);
        let _ = fs::remove_file(&p);
    }
}
