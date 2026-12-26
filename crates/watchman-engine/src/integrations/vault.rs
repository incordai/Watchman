//! Unified Zero-Prompt AES-256-GCM Master Vault (`D:\Projects\watchman\src-tauri\src\integrations\vault.rs` 1:1).
//!
//! Stores ALL Watchman secrets in ONE AES-256-GCM encrypted file (`<app_data_dir>/vault.enc`,
//! magic `WMV1`, mode `0600` on Unix), unlocked by a 32-byte master key wrapped in a hardware-
//! and user-bound key file (`<app_data_dir>/vault.key`, magic `WMK1`, mode `0600` on Unix) using
//! `SHA-256("watchman-machine-wrap-v1:" || machine_id || ":" || user)` — 100% byte-for-byte
//! compatible with original Watchman's encrypted vault format.
//!
//! Also automatically migrates and deletes any legacy plaintext `vault/vault-secrets.json` file
//! from earlier Watchman-RUST builds so zero plaintext secrets ever remain on disk.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use ring::digest::{Context, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

/// Maximum allowed byte length of a single secret value stored in the vault.
/// Topic: vault
const MAX_SECRET_BYTES: usize = 8 * 1024;
/// Four-byte file header identifying AES-256-GCM Watchman vault payloads (`WMV1`).
/// Topic: vault
const MAGIC: &[u8; 4] = b"WMV1";
/// Four-byte file header identifying wrapped Watchman master key files (`WMK1`).
/// Topic: vault
const KEY_MAGIC: &[u8; 4] = b"WMK1";
/// Encrypted vault filename inside Watchman's app data directory.
/// Topic: vault
const VAULT_FILENAME: &str = "vault.enc";
/// Hardware-wrapped master key filename inside Watchman's app data directory.
/// Topic: vault
const KEY_FILENAME: &str = "vault.key";
/// Legacy plaintext vault filename migrated and removed on first load.
/// Topic: vault
const LEGACY_PLAINTEXT_FILE: &str = "vault-secrets.json";

/// Non-secret metadata describing a stored vault slot without exposing its value.
/// Topic: vault
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecretMeta {
    pub scope: String,
    pub key: String,
    pub present: bool,
    pub updated_at_ms: i64,
}

/// In-memory unlocked vault state holding the decrypted key, path, and secret map.
/// Topic: vault
struct VaultState {
    key: [u8; 32],
    path: PathBuf,
    map: BTreeMap<String, String>,
}

/// Process-wide mutex-guarded singleton caching the unlocked vault state.
/// Topic: vault
static VAULT: Mutex<Option<VaultState>> = Mutex::new(None);

/// Validates a vault scope or key segment against empty, oversized, or traversal characters.
/// Topic: vault
fn validate_segment(seg: &str) -> Result<&str, String> {
    let trimmed = seg.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':' | b'.'))
        || trimmed.contains("..")
    {
        return Err("Invalid vault scope or key.".into());
    }
    Ok(trimmed)
}

/// Formats a canonical `<scope>:<key>` lookup key inside the encrypted vault map.
/// Topic: vault
fn slot_key(scope: &str, key: &str) -> String {
    format!("{scope}:{key}")
}

/// Canonical Watchman app data directory matching original Tauri `ai.incord.watchman` path.
/// Topic: vault
pub fn watchman_app_data_dir() -> Result<PathBuf, String> {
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

/// Generates a fresh 32-byte AES-256 master key using the OS cryptographic RNG.
/// Topic: vault
fn generate_master_key() -> Result<[u8; 32], String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "System CSPRNG unavailable for vault master key".to_string())?;
    Ok(bytes)
}

/// Reads a stable per-machine identifier used to bind `vault.key` to the current host.
/// Topic: vault
fn read_machine_id() -> String {
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("/usr/sbin/ioreg")
            .args(["-rd1", "-c", "IOPlatformExpertDevice"])
            .output()
        {
            let text = String::from_utf8_lossy(&output.stdout);
            for line in text.lines() {
                if line.contains("IOPlatformUUID")
                    && let Some(uuid) = line.split('"').nth(3)
                    && !uuid.trim().is_empty()
                {
                    return uuid.trim().to_string();
                }
            }
        }
        std::env::var("HOME").unwrap_or_else(|_| "macos-local".to_string())
    }
    #[cfg(target_os = "linux")]
    {
        fs::read_to_string("/etc/machine-id")
            .or_else(|_| fs::read_to_string("/var/lib/dbus/machine-id"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| std::env::var("HOME").unwrap_or_else(|_| "linux-local".into()))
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

/// 1:1 wire-compatible per-machine, per-user wrapping key for `<app_data_dir>/vault.key`.
fn machine_wrap_key() -> [u8; 32] {
    let hw = read_machine_id();
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "local".to_string());
    let mut ctx = Context::new(&SHA256);
    ctx.update(b"watchman-machine-wrap-v1:");
    ctx.update(hw.as_bytes());
    ctx.update(b":");
    ctx.update(user.as_bytes());
    let digest = ctx.finish();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    out
}

/// Encrypts the 32-byte master key into the `WMK1` AES-256-GCM wire format.
/// Topic: vault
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

/// Authenticates and decrypts a `WMK1` master key blob using the machine wrap key.
/// Topic: vault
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

/// Atomically writes sensitive vault bytes to disk with owner-only `0600` permissions on Unix.
/// Topic: vault
fn write_atomic_0600(path: &Path, ext_tmp: &str, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(ext_tmp);
    fs::write(&tmp, data).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).or_else(|_| {
        let _ = fs::remove_file(&tmp);
        fs::write(path, data).map_err(|e| format!("Could not finalize {}: {e}", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    })
}

/// Loads an existing wrapped master key from `dir` or provisions and seals a new one.
/// Topic: vault
fn load_or_create_master_key_in(dir: &Path) -> Result<[u8; 32], String> {
    let key_path = dir.join(KEY_FILENAME);
    let wrap = machine_wrap_key();
    if let Ok(bytes) = fs::read(&key_path) {
        return open_master_key(&bytes, &wrap);
    }
    let key = generate_master_key()?;
    let sealed = seal_master_key(&key, &wrap)?;
    write_atomic_0600(&key_path, "key.tmp", &sealed)?;
    Ok(key)
}

/// Serializes and encrypts the full secret map into the `WMV1` AES-256-GCM format.
/// Topic: vault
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

/// Verifies and decrypts a `WMV1` vault payload back into its key-value secret map.
/// Topic: vault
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

/// Reads and decrypts `vault.enc` from disk, returning an empty map when absent.
/// Topic: vault
fn read_vault_file(path: &Path, key: &[u8; 32]) -> Result<BTreeMap<String, String>, String> {
    match fs::read(path) {
        Ok(bytes) => open_map(key, &bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("Could not read Watchman vault: {e}")),
    }
}

/// Seals and atomically persists the encrypted secret map to `vault.enc`.
/// Topic: vault
fn write_vault_file(
    path: &Path,
    key: &[u8; 32],
    map: &BTreeMap<String, String>,
) -> Result<(), String> {
    let sealed = seal_map(key, map)?;
    write_atomic_0600(path, "enc.tmp", &sealed)
}

/// One-time migration from legacy plaintext `vault/vault-secrets.json` into encrypted `vault.enc`,
/// removing the plaintext file once persisted securely.
fn migrate_legacy_plaintext_file(
    legacy_path: &Path,
    vault_path: &Path,
    key: &[u8; 32],
    map: &mut BTreeMap<String, String>,
) {
    let Ok(raw) = fs::read_to_string(legacy_path) else {
        return;
    };
    let Ok(nested) = serde_json::from_str::<BTreeMap<String, BTreeMap<String, String>>>(&raw)
    else {
        return;
    };
    let mut changed = false;
    for (scope, entries) in nested {
        for (k, v) in entries {
            let sk = slot_key(&scope, &k);
            if let std::collections::btree_map::Entry::Vacant(e) = map.entry(sk) {
                e.insert(v);
                changed = true;
            }
        }
    }
    if (!changed || write_vault_file(vault_path, key, map).is_ok()) && legacy_path.exists() {
        let _ = fs::remove_file(legacy_path);
    }
}

/// Acquires the process-wide vault mutex, lazily initializing and migrating legacy secrets.
/// Topic: vault
fn with_vault<T>(op: impl FnOnce(&mut VaultState) -> Result<T, String>) -> Result<T, String> {
    let mut guard = VAULT.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let dir = watchman_app_data_dir()?;
        let key = load_or_create_master_key_in(&dir)?;
        let path = dir.join(VAULT_FILENAME);
        let mut map = read_vault_file(&path, &key).unwrap_or_default();
        if let Some(legacy_dir) = watchman_data_dir() {
            let legacy = legacy_dir.join("vault").join(LEGACY_PLAINTEXT_FILE);
            migrate_legacy_plaintext_file(&legacy, &path, &key, &mut map);
        }
        *guard = Some(VaultState { key, path, map });
    }
    op(guard.as_mut().expect("vault initialized"))
}

/// Encrypts and stores a secret value under `(scope, key)` in the Watchman vault.
/// Topic: vault
pub fn vault_set(scope: &str, key: &str, value: &str) -> Result<(), String> {
    let s = validate_segment(scope)?;
    let k = validate_segment(key)?;
    if value.len() > MAX_SECRET_BYTES {
        return Err("Secret value exceeds maximum allowed size.".into());
    }
    with_vault(|st| {
        st.map.insert(slot_key(s, k), value.to_string());
        write_vault_file(&st.path, &st.key, &st.map)
    })
}

/// Retrieves a decrypted secret value for `(scope, key)` from the Watchman vault.
/// Topic: vault
pub fn vault_get(scope: &str, key: &str) -> Result<Option<String>, String> {
    let s = validate_segment(scope)?;
    let k = validate_segment(key)?;
    with_vault(|st| Ok(st.map.get(&slot_key(s, k)).cloned()))
}

/// Removes a secret slot `(scope, key)` from the Watchman vault and re-persists `vault.enc`.
/// Topic: vault
pub fn vault_delete(scope: &str, key: &str) -> Result<(), String> {
    let s = validate_segment(scope)?;
    let k = validate_segment(key)?;
    with_vault(|st| {
        if st.map.remove(&slot_key(s, k)).is_some() {
            write_vault_file(&st.path, &st.key, &st.map)?;
        }
        Ok(())
    })
}

/// Lists ONLY metadata (scope, key, present) — never returns secret values.
pub fn vault_list_meta(scope: &str) -> Result<Vec<SecretMeta>, String> {
    let s = validate_segment(scope)?;
    let prefix = format!("{s}:");
    let now = crate::current_unix_ms();
    with_vault(|st| {
        Ok(st
            .map
            .keys()
            .filter_map(|full| full.strip_prefix(&prefix))
            .map(|k| SecretMeta {
                scope: s.to_string(),
                key: k.to_string(),
                present: true,
                updated_at_ms: now,
            })
            .collect())
    })
}

/// Isolated directory-scoped helpers used by unit & differential tests.
#[cfg(test)]
pub(crate) fn vault_set_in(path: &Path, scope: &str, key: &str, value: &str) -> Result<(), String> {
    let s = validate_segment(scope)?;
    let k = validate_segment(key)?;
    if value.len() > MAX_SECRET_BYTES {
        return Err("Secret value exceeds maximum allowed size.".into());
    }
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let master = load_or_create_master_key_in(dir)?;
    let mut map = read_vault_file(path, &master)?;
    map.insert(slot_key(s, k), value.to_string());
    write_vault_file(path, &master, &map)
}

/// Isolated directory-scoped vault read helper used by unit and differential tests.
/// Topic: tests
#[cfg(test)]
pub(crate) fn vault_get_in(
    path: &Path,
    scope: &str,
    key: &str,
) -> Result<Option<String>, String> {
    let s = validate_segment(scope)?;
    let k = validate_segment(key)?;
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let master = load_or_create_master_key_in(dir)?;
    let map = read_vault_file(path, &master)?;
    Ok(map.get(&slot_key(s, k)).cloned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `WMV1`/`WMK1` AES-256-GCM encryption and ensures plaintext values never touch disk.
    /// Topic: tests
    #[test]
    fn encrypts_vault_with_wmv1_wmk1_and_never_writes_plaintext() {
        let dir = std::env::temp_dir().join(format!("wm-vault-enc-{}", crate::current_unix_ms()));
        let _ = fs::create_dir_all(&dir);
        let vault_path = dir.join(VAULT_FILENAME);
        let sample_value = "example-vault-roundtrip-value-01";

        vault_set_in(&vault_path, "connectors", "github_token", sample_value).unwrap();
        assert_eq!(
            vault_get_in(&vault_path, "connectors", "github_token")
                .unwrap()
                .as_deref(),
            Some(sample_value)
        );
        assert!(vault_set_in(&vault_path, "../bad", "k", "v").is_err());

        let raw_vault = fs::read(&vault_path).unwrap();
        assert_eq!(&raw_vault[..4], MAGIC);
        assert!(
            !String::from_utf8_lossy(&raw_vault).contains(sample_value),
            "secret must never appear in plaintext inside vault.enc"
        );
        let raw_key = fs::read(dir.join(KEY_FILENAME)).unwrap();
        assert_eq!(&raw_key[..4], KEY_MAGIC);

        let _ = fs::remove_dir_all(&dir);
    }

    /// Verifies legacy plaintext `vault-secrets.json` is migrated into `vault.enc` and deleted.
    /// Topic: tests
    #[test]
    fn migrates_and_deletes_legacy_plaintext_vault_json() {
        let dir = std::env::temp_dir().join(format!("wm-vault-mig-{}", crate::current_unix_ms()));
        let _ = fs::create_dir_all(&dir);
        let legacy = dir.join(LEGACY_PLAINTEXT_FILE);
        let vault_path = dir.join(VAULT_FILENAME);
        fs::write(
            &legacy,
            r#"{"linear":{"api_key":"sample-value"}}"#,
        )
        .unwrap();

        let key = load_or_create_master_key_in(&dir).unwrap();
        let mut map = BTreeMap::new();
        migrate_legacy_plaintext_file(&legacy, &vault_path, &key, &mut map);

        assert!(!legacy.exists(), "legacy plaintext file must be removed after migration");
        assert_eq!(
            map.get("linear:api_key").map(String::as_str),
            Some("sample-value")
        );
        assert_eq!(
            vault_get_in(&vault_path, "linear", "api_key").unwrap().as_deref(),
            Some("sample-value")
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
