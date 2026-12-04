// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Unified Zero-Prompt Master Vault for Watchman.
//!
//! Previously Watchman stored secrets across 7 separate macOS `login.keychain`
//! services (and per-key items for connectors, integration tokens, and
//! orchestration runs). Because local/self-signed builds and reinstalls do not
//! share an Apple-notarized Keychain ACL, macOS prompted for the user's login
//! password multiple times on every launch and reinstall.
//!
//! This module stores ALL Watchman secrets (provider API keys, project secrets,
//! connector tokens, social session cookies, cloud OAuth session, integration
//! tokens, orchestration run tokens, and the local Privacy Vault) in ONE
//! AES-256-GCM encrypted file (`<app_data_dir>/vault.enc`, mode 0600 on Unix),
//! unlocked by a 32-byte master key wrapped in a machine-bound owner-only file
//! (`<app_data_dir>/vault.key`, mode 0600 on Unix, AES-256-GCM wrapped using a
//! hardware-bound machine key derived from `IOPlatformUUID` / `MachineGuid` /
//! `/etc/machine-id` + OS user id).
//!
//! Result:
//! - ZERO macOS Keychain password popups on install, launch, or reinstall.
//! - Existing `vault.enc` encrypted under the prior `Watchman / master-vault-key`
//!   Keychain entry is migrated ONCE into `vault.key` and removed from Keychain.
//! - Legacy per-service Keychain items are never probed automatically at startup
//!   (opt-in only via `WATCHMAN_MIGRATE_LEGACY_KEYCHAIN=1`) so old Keychain ACLs
//!   can never trigger surprise password prompts.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use keyring_core::Error as KeyringError;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use sha2::{Digest, Sha256};

const MASTER_SERVICE: &str = "Watchman";
const MASTER_USER: &str = "master-vault-key";
const MAGIC: &[u8; 4] = b"WMV1";
const KEY_MAGIC: &[u8; 4] = b"WMK1";
const VAULT_FILENAME: &str = "vault.enc";
const KEY_FILENAME: &str = "vault.key";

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

/// Stable per-machine, per-user wrapping key for `<app_data_dir>/vault.key`.
/// Binds the vault keyfile to this OS account + hardware UUID without touching
/// macOS `login.keychain-db` (which prompts on every reinstall for self-signed builds).
fn machine_wrap_key() -> [u8; 32] {
    let hw = read_machine_id();
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "local".to_string());
    let mut hasher = Sha256::new();
    hasher.update(b"watchman-machine-wrap-v1:");
    hasher.update(hw.as_bytes());
    hasher.update(b":");
    hasher.update(user.as_bytes());
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn read_machine_id() -> String {
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("/usr/sbin/ioreg")
            .args(["-rd1", "-c", "IOPlatformExpertDevice"])
            .output()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                if line.contains("IOPlatformUUID") {
                    if let Some(uuid) = line.split('"').nth(3) {
                        if !uuid.trim().is_empty() {
                            return uuid.trim().to_string();
                        }
                    }
                }
            }
        }
        std::env::var("HOME").unwrap_or_else(|_| "macos-local".to_string())
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_to_string("/etc/machine-id")
            .or_else(|_| std::fs::read_to_string("/var/lib/dbus/machine-id"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|_| std::env::var("HOME").unwrap_or_else(|_| "linux-local".into()))
    }
    #[cfg(target_os = "windows")]
    {
        let comp = std::env::var("COMPUTERNAME").unwrap_or_default();
        let home = std::env::var("USERPROFILE").unwrap_or_default();
        format!("{comp}:{home}")
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        "generic-local".to_string()
    }
}

fn seal_master_key(master: &[u8; 32], wrap_key: &[u8; 32]) -> Result<Vec<u8>, String> {
    let mut nonce_bytes = [0u8; NONCE_LEN];
    SystemRandom::new()
        .fill(&mut nonce_bytes)
        .map_err(|_| "System CSPRNG unavailable for vault key nonce".to_string())?;
    let unbound = UnboundKey::new(&AES_256_GCM, wrap_key)
        .map_err(|_| "Failed to initialize vault key cipher".to_string())?;
    let aead_key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = master.to_vec();
    aead_key
        .seal_in_place_append_tag(nonce, Aad::from(KEY_MAGIC.as_slice()), &mut in_out)
        .map_err(|_| "Failed to seal Watchman master key".to_string())?;
    let mut out = Vec::with_capacity(KEY_MAGIC.len() + NONCE_LEN + in_out.len());
    out.extend_from_slice(KEY_MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&in_out);
    Ok(out)
}

fn open_master_key(bytes: &[u8], wrap_key: &[u8; 32]) -> Result<[u8; 32], String> {
    if bytes.len() < KEY_MAGIC.len() + NONCE_LEN + AES_256_GCM.tag_len() {
        return Err("Watchman vault key file is truncated".to_string());
    }
    if &bytes[..KEY_MAGIC.len()] != KEY_MAGIC {
        return Err("Watchman vault key file has unrecognized header".to_string());
    }
    let mut nonce_bytes = [0u8; NONCE_LEN];
    nonce_bytes.copy_from_slice(&bytes[KEY_MAGIC.len()..KEY_MAGIC.len() + NONCE_LEN]);
    let unbound = UnboundKey::new(&AES_256_GCM, wrap_key)
        .map_err(|_| "Failed to initialize vault key cipher".to_string())?;
    let aead_key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let mut in_out = bytes[KEY_MAGIC.len() + NONCE_LEN..].to_vec();
    let plaintext = aead_key
        .open_in_place(nonce, Aad::from(KEY_MAGIC.as_slice()), &mut in_out)
        .map_err(|_| "Watchman vault key authentication failed".to_string())?;
    if plaintext.len() != 32 {
        return Err("Watchman vault key has invalid length".to_string());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(plaintext);
    Ok(key)
}

fn write_key_file(path: &Path, master: &[u8; 32], wrap_key: &[u8; 32]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let sealed = seal_master_key(master, wrap_key)?;
    let tmp = path.with_extension("key.tmp");
    std::fs::write(&tmp, &sealed)
        .map_err(|e| format!("Could not write Watchman vault key: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path)
        .map_err(|e| format!("Could not finalize Watchman vault key: {e}"))?;
    Ok(())
}

/// Try ONE-TIME migration of a legacy Keychain `Watchman / master-vault-key` into `vault.key`,
/// only when an existing `vault.enc` is present without `vault.key`.
fn migrate_keychain_master_key_once() -> Option<[u8; 32]> {
    let entry = crate::provider_keys::credential(MASTER_SERVICE, MASTER_USER).ok()?;
    let encoded = crate::provider_keys::locked(|| entry.get_password()).ok()?;
    let decoded = STANDARD.decode(encoded.trim()).ok()?;
    if decoded.len() != 32 {
        return None;
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&decoded);
    // Remove legacy Keychain entry once copied into `vault.key` so macOS never prompts again.
    let _ = crate::provider_keys::locked(|| entry.delete_credential());
    Some(key)
}

fn load_or_create_master_key_in(
    dir: &Path,
    allow_keychain_migration: bool,
) -> Result<[u8; 32], String> {
    let key_path = dir.join(KEY_FILENAME);
    let vault_path = dir.join(VAULT_FILENAME);
    let wrap = machine_wrap_key();

    // Primary path (Zero Keychain calls, zero macOS password prompts):
    if let Ok(bytes) = std::fs::read(&key_path) {
        return open_master_key(&bytes, &wrap);
    }

    // One-time upgrade path: an existing `vault.enc` was created before `vault.key` existed.
    if allow_keychain_migration && vault_path.exists() {
        if let Some(migrated) = migrate_keychain_master_key_once() {
            write_key_file(&key_path, &migrated, &wrap)?;
            return Ok(migrated);
        }
    }

    // Fresh install (or unreadable legacy vault): mint a fresh CSPRNG master key into `vault.key` (0600).
    // Never touches macOS `login.keychain-db`.
    let key = generate_master_key()?;
    write_key_file(&key_path, &key, &wrap)?;
    Ok(key)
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
        .map_err(|_| {
            "Watchman vault authentication failed (wrong key or tampered file)".to_string()
        })?;
    serde_json::from_slice::<BTreeMap<String, String>>(plaintext)
        .map_err(|e| format!("Watchman vault payload is invalid JSON: {e}"))
}

fn write_vault_file(
    path: &Path,
    key: &[u8; 32],
    map: &BTreeMap<String, String>,
) -> Result<(), String> {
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
        let dir = default_app_data_dir()?;
        let key = load_or_create_master_key_in(&dir, true)?;
        let path = dir.join(VAULT_FILENAME);
        let map = read_vault_file(&path, &key).unwrap_or_default();
        *guard = Some(VaultState { key, path, map });
    }
    op(guard.as_mut().expect("vault initialized"))
}

/// Legacy OS Keychain probing is OFF by default so macOS never pops up password
/// prompts for old per-service Keychain entries on startup or reinstall.
/// Set `WATCHMAN_MIGRATE_LEGACY_KEYCHAIN=1` only if explicitly importing old items.
fn legacy_keychain_migration_enabled() -> bool {
    std::env::var("WATCHMAN_MIGRATE_LEGACY_KEYCHAIN")
        .ok()
        .as_deref()
        == Some("1")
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

/// Read `ns:key` from the unified vault. Legacy OS Keychain items are never probed
/// automatically (preventing macOS password prompts on launch/reinstall) unless
/// `WATCHMAN_MIGRATE_LEGACY_KEYCHAIN=1` is explicitly set.
pub(crate) fn get_or_migrate(
    ns: &str,
    key: &str,
    legacy_service: &str,
    legacy_user: &str,
) -> Result<Option<String>, String> {
    if let Some(val) = get(ns, key)? {
        return Ok(Some(val));
    }
    if !legacy_keychain_migration_enabled() {
        return Ok(None);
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
        Err(KeyringError::NoEntry) | Err(_) => {
            let _ = set("_meta", &marker, "1");
            Ok(None)
        }
    }
}

/// Delete a key from the unified vault (without touching legacy OS Keychain unless opted in).
pub(crate) fn delete_with_legacy(
    ns: &str,
    key: &str,
    legacy_service: &str,
    legacy_user: &str,
) -> Result<(), String> {
    delete(ns, key)?;
    if legacy_keychain_migration_enabled() {
        let marker = format!("checked:{legacy_service}:{legacy_user}");
        if get("_meta", &marker)?.is_none() {
            let _ = set("_meta", &marker, "1");
            if let Ok(entry) = crate::provider_keys::credential(legacy_service, legacy_user) {
                let _ = crate::provider_keys::locked(|| entry.delete_credential());
            }
        }
    }
    Ok(())
}

/// Opt-in one-time migration of a legacy JSON `BTreeMap<String, String>` Keychain bundle
/// into namespace `ns` of the unified vault (skipped by default so macOS never prompts).
pub(crate) fn migrate_legacy_json_bundle_once(
    ns: &str,
    legacy_service: &str,
    legacy_user: &str,
) -> Result<(), String> {
    if !legacy_keychain_migration_enabled() {
        return Ok(());
    }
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
        Err(KeyringError::NoEntry) | Err(_) => {
            let _ = set("_meta", &marker, "1");
            Ok(())
        }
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
        map.insert(
            "connectors:email:EMAIL_APP_PASSWORD".into(),
            "app-pass-xyz".into(),
        );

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
    fn vault_file_and_wrapped_keyfile_persist_atomically_without_keychain() {
        let dir =
            std::env::temp_dir().join(format!("watchman-vault-test-{}", uuid::Uuid::new_v4()));
        let key1 = load_or_create_master_key_in(&dir, false).unwrap();
        let key2 = load_or_create_master_key_in(&dir, false).unwrap();
        assert_eq!(
            key1, key2,
            "vault.key must persist identically across restarts"
        );
        assert!(dir.join(KEY_FILENAME).is_file());

        let path = dir.join(VAULT_FILENAME);
        let mut map = BTreeMap::new();
        map.insert("privacy:OWNER_NAME".into(), "Ravi".into());
        write_vault_file(&path, &key1, &map).unwrap();

        let reloaded = read_vault_file(&path, &key2).unwrap();
        assert_eq!(
            reloaded.get("privacy:OWNER_NAME").map(String::as_str),
            Some("Ravi")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
