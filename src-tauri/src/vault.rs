// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Unified Single-Keychain Master Vault for Watchman.
//!
//! Previously Watchman created 7 separate OS Keychain services (and per-key items for
//! connectors, integration tokens, and orchestration runs), causing macOS Keychain to
//! prompt for the user's password multiple times on launch or reinstall.
//!
//! This module collapses ALL Watchman secrets (provider API keys, project secrets,
//! connector tokens, social session cookies, cloud OAuth session, integration tokens,
//! orchestration run tokens, and the local Privacy Vault) into ONE AES-256-GCM
//! encrypted file (`<app_data_dir>/vault.enc`, mode 0600 on Unix) unlocked by ONE
//! single 32-byte master key stored in the OS credential store under
//! `service = "Watchman"`, `user = "master-vault-key"`.
//!
//! Existing secrets stored in the legacy Keychain items are transparently migrated on
//! first access and their legacy Keychain entries removed so macOS never prompts for
//! them again.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use keyring_core::Error as KeyringError;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};

const MASTER_SERVICE: &str = "Watchman";
const MASTER_USER: &str = "master-vault-key";
const MAGIC: &[u8; 4] = b"WMV1";
const VAULT_FILENAME: &str = "vault.enc";

struct VaultState {
    key: [u8; 32],
    path: PathBuf,
    map: BTreeMap<String, String>,
}

static VAULT: Mutex<Option<VaultState>> = Mutex::new(None);

fn default_app_data_dir() -> Result<PathBuf, String> {
    if let Ok(raw) = std::env::var("WATCHMAN_APP_DATA_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME")
            .map_err(|_| "HOME is unset; cannot locate Watchman vault".to_string())?;
        Ok(PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("ai.incord.watchman"))
    }
    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var("APPDATA")
            .map_err(|_| "APPDATA is unset; cannot locate Watchman vault".to_string())?;
        Ok(PathBuf::from(appdata).join("ai.incord.watchman"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                return Ok(PathBuf::from(trimmed).join("ai.incord.watchman"));
            }
        }
        let home = std::env::var("HOME")
            .map_err(|_| "HOME is unset; cannot locate Watchman vault".to_string())?;
        Ok(PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("ai.incord.watchman"))
    }
}

fn slot_key(ns: &str, key: &str) -> String {
    format!("{ns}:{key}")
}

fn generate_master_key() -> Result<[u8; 32], String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "System CSPRNG unavailable for vault master key".to_string())?;
    Ok(bytes)
}

fn load_or_create_master_key() -> Result<[u8; 32], String> {
    let entry = crate::provider_keys::credential(MASTER_SERVICE, MASTER_USER)?;
    match crate::provider_keys::locked(|| entry.get_password()) {
        Ok(encoded) => {
            let decoded = STANDARD
                .decode(encoded.trim())
                .map_err(|_| "Stored Watchman vault key is malformed".to_string())?;
            if decoded.len() != 32 {
                return Err("Stored Watchman vault key has invalid length".to_string());
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&decoded);
            Ok(key)
        }
        Err(KeyringError::NoEntry) => {
            let key = generate_master_key()?;
            let encoded = STANDARD.encode(key);
            crate::provider_keys::save(&entry, &encoded)?;
            Ok(key)
        }
        Err(e) => Err(format!(
            "Could not unlock Watchman master vault key from the system credential store: {e}"
        )),
    }
}

fn seal_map(key: &[u8; 32], map: &BTreeMap<String, String>) -> Result<Vec<u8>, String> {
    let plaintext =
        serde_json::to_vec(map).map_err(|e| format!("Failed to encode vault data: {e}"))?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    SystemRandom::new()
        .fill(&mut nonce_bytes)
        .map_err(|_| "System CSPRNG unavailable for vault nonce".to_string())?;
    let unbound = UnboundKey::new(&AES_256_GCM, key)
        .map_err(|_| "Failed to initialize vault cipher".to_string())?;
    let aead_key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = plaintext;
    aead_key
        .seal_in_place_append_tag(nonce, Aad::from(MAGIC.as_slice()), &mut in_out)
        .map_err(|_| "Failed to encrypt Watchman vault".to_string())?;
    let mut out = Vec::with_capacity(MAGIC.len() + NONCE_LEN + in_out.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&in_out);
    Ok(out)
}

fn open_map(key: &[u8; 32], bytes: &[u8]) -> Result<BTreeMap<String, String>, String> {
    if bytes.len() < MAGIC.len() + NONCE_LEN + AES_256_GCM.tag_len() {
        return Err("Watchman vault file is truncated".to_string());
    }
    if &bytes[..MAGIC.len()] != MAGIC {
        return Err("Watchman vault file has unrecognized header".to_string());
    }
    let mut nonce_bytes = [0u8; NONCE_LEN];
    nonce_bytes.copy_from_slice(&bytes[MAGIC.len()..MAGIC.len() + NONCE_LEN]);
    let unbound = UnboundKey::new(&AES_256_GCM, key)
        .map_err(|_| "Failed to initialize vault cipher".to_string())?;
    let aead_key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = bytes[MAGIC.len() + NONCE_LEN..].to_vec();
    let plaintext = aead_key
        .open_in_place(nonce, Aad::from(MAGIC.as_slice()), &mut in_out)
        .map_err(|_| "Watchman vault authentication failed (wrong key or tampered file)".to_string())?;
    serde_json::from_slice::<BTreeMap<String, String>>(plaintext)
        .map_err(|e| format!("Watchman vault payload is invalid JSON: {e}"))
}

fn write_vault_file(path: &Path, key: &[u8; 32], map: &BTreeMap<String, String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let sealed = seal_map(key, map)?;
    let tmp = path.with_extension("enc.tmp");
    std::fs::write(&tmp, &sealed).map_err(|e| format!("Could not write Watchman vault: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("Could not finalize Watchman vault: {e}"))?;
    Ok(())
}

fn read_vault_file(path: &Path, key: &[u8; 32]) -> Result<BTreeMap<String, String>, String> {
    match std::fs::read(path) {
        Ok(bytes) => open_map(key, &bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("Could not read Watchman vault: {e}")),
    }
}

fn with_vault<T>(op: impl FnOnce(&mut VaultState) -> Result<T, String>) -> Result<T, String> {
    let mut guard = VAULT.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let key = load_or_create_master_key()?;
        let path = default_app_data_dir()?.join(VAULT_FILENAME);
        let map = read_vault_file(&path, &key)?;
        *guard = Some(VaultState { key, path, map });
    }
    op(guard.as_mut().expect("vault initialized"))
}

pub(crate) fn get(ns: &str, key: &str) -> Result<Option<String>, String> {
    with_vault(|v| Ok(v.map.get(&slot_key(ns, key)).cloned()))
}

pub(crate) fn set(ns: &str, key: &str, value: &str) -> Result<(), String> {
    with_vault(|v| {
        v.map.insert(slot_key(ns, key), value.to_string());
        write_vault_file(&v.path, &v.key, &v.map)
    })
}

pub(crate) fn delete(ns: &str, key: &str) -> Result<(), String> {
    with_vault(|v| {
        if v.map.remove(&slot_key(ns, key)).is_some() {
            write_vault_file(&v.path, &v.key, &v.map)?;
        }
        Ok(())
    })
}

pub(crate) fn list_namespace(ns: &str) -> Result<BTreeMap<String, String>, String> {
    let prefix = format!("{ns}:");
    with_vault(|v| {
        let mut out = BTreeMap::new();
        for (k, val) in &v.map {
            if let Some(rest) = k.strip_prefix(&prefix) {
                out.insert(rest.to_string(), val.clone());
            }
        }
        Ok(out)
    })
}

pub(crate) fn replace_namespace(ns: &str, entries: BTreeMap<String, String>) -> Result<(), String> {
    let prefix = format!("{ns}:");
    with_vault(|v| {
        v.map.retain(|k, _| !k.starts_with(&prefix));
        for (k, val) in entries {
            v.map.insert(format!("{prefix}{k}"), val);
        }
        write_vault_file(&v.path, &v.key, &v.map)
    })
}

/// Read `ns:key` from the unified vault; if not yet present and this legacy Keychain item
/// has never been checked, migrate it ONCE into the unified vault and delete the legacy
/// Keychain entry so macOS never prompts for it again.
pub(crate) fn get_or_migrate(
    ns: &str,
    key: &str,
    legacy_service: &str,
    legacy_user: &str,
) -> Result<Option<String>, String> {
    if let Some(val) = get(ns, key)? {
        return Ok(Some(val));
    }
    let marker = format!("checked:{legacy_service}:{legacy_user}");
    if get("_meta", &marker)?.is_some() {
        return Ok(None);
    }
    let entry = crate::provider_keys::credential(legacy_service, legacy_user)?;
    match crate::provider_keys::locked(|| entry.get_password()) {
        Ok(val) => {
            set(ns, key, &val)?;
            let _ = set("_meta", &marker, "1");
            let _ = crate::provider_keys::locked(|| entry.delete_credential());
            Ok(Some(val))
        }
        Err(KeyringError::NoEntry) => {
            let _ = set("_meta", &marker, "1");
            Ok(None)
        }
        Err(_) => {
            // If the user denied or legacy store errored, avoid nagging again on this item.
            Ok(None)
        }
    }
}

/// Delete a key from the unified vault and best-effort clean up any legacy Keychain item.
pub(crate) fn delete_with_legacy(
    ns: &str,
    key: &str,
    legacy_service: &str,
    legacy_user: &str,
) -> Result<(), String> {
    delete(ns, key)?;
    let marker = format!("checked:{legacy_service}:{legacy_user}");
    if get("_meta", &marker)?.is_none() {
        let _ = set("_meta", &marker, "1");
        if let Ok(entry) = crate::provider_keys::credential(legacy_service, legacy_user) {
            let _ = crate::provider_keys::locked(|| entry.delete_credential());
        }
    }
    Ok(())
}

/// One-time migration of a legacy JSON `BTreeMap<String, String>` Keychain bundle into
/// namespace `ns` of the unified vault, deleting the legacy item afterward.
pub(crate) fn migrate_legacy_json_bundle_once(
    ns: &str,
    legacy_service: &str,
    legacy_user: &str,
) -> Result<(), String> {
    let marker = format!("bundle:{ns}:{legacy_service}:{legacy_user}");
    if get("_meta", &marker)?.is_some() {
        return Ok(());
    }
    let entry = crate::provider_keys::credential(legacy_service, legacy_user)?;
    match crate::provider_keys::locked(|| entry.get_password()) {
        Ok(raw) => {
            let legacy_map =
                serde_json::from_str::<BTreeMap<String, String>>(&raw).unwrap_or_default();
            with_vault(|v| {
                for (k, val) in legacy_map {
                    v.map.entry(slot_key(ns, &k)).or_insert(val);
                }
                v.map.insert(slot_key("_meta", &marker), "1".to_string());
                write_vault_file(&v.path, &v.key, &v.map)
            })?;
            let _ = crate::provider_keys::locked(|| entry.delete_credential());
            Ok(())
        }
        Err(KeyringError::NoEntry) => {
            set("_meta", &marker, "1")?;
            Ok(())
        }
        Err(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_open_roundtrip_and_tamper_detection() {
        let key = generate_master_key().unwrap();
        let mut map = BTreeMap::new();
        map.insert("provider_keys:zai:ZAI_API_KEY".into(), "secret-123".into());
        map.insert("connectors:email:EMAIL_APP_PASSWORD".into(), "app-pass-xyz".into());

        let sealed = seal_map(&key, &map).unwrap();
        assert!(sealed.starts_with(MAGIC));
        assert!(!String::from_utf8_lossy(&sealed).contains("secret-123"));

        let opened = open_map(&key, &sealed).unwrap();
        assert_eq!(opened, map);

        // Tampering with ciphertext fails AES-256-GCM tag verification.
        let mut tampered = sealed.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xff;
        assert!(open_map(&key, &tampered).is_err());

        // Wrong key fails authentication.
        let other_key = generate_master_key().unwrap();
        assert!(open_map(&other_key, &sealed).is_err());
    }

    #[test]
    fn vault_file_persists_atomically_across_reloads() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-vault-test-{}",
            uuid::Uuid::new_v4()
        ));
        let path = dir.join(VAULT_FILENAME);
        let key = generate_master_key().unwrap();

        let mut map = BTreeMap::new();
        map.insert("privacy:OWNER_NAME".into(), "Ravi".into());
        write_vault_file(&path, &key, &map).unwrap();

        let reloaded = read_vault_file(&path, &key).unwrap();
        assert_eq!(reloaded.get("privacy:OWNER_NAME").map(String::as_str), Some("Ravi"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
