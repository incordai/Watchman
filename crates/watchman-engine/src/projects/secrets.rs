//! Cross-platform OS native keychain per-project secrets (`projects/project_secrets.rs` port).
//! - macOS: `security add-generic-password` / `find-generic-password` / `delete-generic-password`
//! - Windows: per-user DPAPI encrypted `.dpapi` blobs (`System.Security.Cryptography.ProtectedData`)
//! - Linux: `secret-tool store/lookup/clear` (libsecret)
//! - Project metadata: `.incord/secrets.json` (names, kinds, envs — NEVER values)
//! - Project links & Server/SSH: `.incord/project-profile.json` (hosts, users, ports, URLs, cmds — NEVER passwords/keys)
//!
//! Secret values are NEVER logged or included in metadata listings.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::projects::prefs::normalize_project_key;
use crate::providers::watchman_data_dir;

#[cfg(any(target_os = "macos", target_os = "linux"))]
const KEYCHAIN_SERVICE: &str = "ai.incord.watchman.project-secrets";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSecretMeta {
    pub project_key: String,
    pub key: String,
    pub backend: String,
}

/// Persisted non-secret record inside `<project>/.incord/secrets.json` (compatible with old Watchman).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSecretRecord {
    pub name: String,
    #[serde(default = "default_secret_kind")]
    pub kind: String,
    #[serde(default)]
    pub file: String,
    #[serde(default)]
    pub line: usize,
    #[serde(default = "default_env_name")]
    pub env: String,
    /// Computed live from OS credential store presence; never stores or returns the value itself.
    #[serde(default)]
    pub has_value: bool,
}

fn default_secret_kind() -> String {
    "credential".into()
}

fn default_env_name() -> String {
    "default".into()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvFileSummary {
    pub file: String,
    pub env: String,
    pub count: usize,
    pub names: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvScanResult {
    pub total_keys: usize,
    pub files: Vec<EnvFileSummary>,
    pub has_production: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvImportResult {
    pub imported: usize,
    pub stripped_files: usize,
}

/// Non-secret Server / SSH target per environment stored in `<project>/.incord/project-profile.json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectServerConfig {
    #[serde(default = "default_env_name")]
    pub env: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub user: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    /// `"password"` (uses `SERVER_SSH_PASS`) or `"ssh_key"` (uses `SERVER_SSH_KEY`).
    #[serde(default = "default_ssh_auth")]
    pub auth: String,
    #[serde(default)]
    pub remote_path: String,
    /// Computed live from OS credential store; never serialized to `.incord/project-profile.json`.
    #[serde(skip_deserializing, default)]
    pub has_credential: bool,
}

fn default_ssh_port() -> u16 {
    22
}

fn default_ssh_auth() -> String {
    "password".into()
}

/// Non-secret per-project links, commands, and Server/SSH targets stored in `<project>/.incord/project-profile.json`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectProfile {
    #[serde(default)]
    pub github_url: String,
    #[serde(default)]
    pub live_url: String,
    #[serde(default)]
    pub staging_url: String,
    #[serde(default)]
    pub dev_url: String,
    #[serde(default)]
    pub build_cmd: String,
    #[serde(default)]
    pub test_cmd: String,
    #[serde(default)]
    pub deploy_cmd: String,
    #[serde(default)]
    pub servers: Vec<ProjectServerConfig>,
}

pub fn normalize_secret_env(env: Option<&str>) -> String {
    let raw = env.unwrap_or("default").trim().to_ascii_lowercase();
    if raw.is_empty() || raw == "default" {
        return "default".into();
    }
    let clean: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = clean.trim_matches('_');
    if trimmed.is_empty() {
        "default".into()
    } else {
        trimmed.to_string()
    }
}

pub fn normalize_secret_name(raw: &str) -> Result<String, String> {
    let mut out = String::new();
    let mut prev_lower = false;
    for c in raw.trim().chars() {
        if c.is_ascii_uppercase() && prev_lower {
            out.push('_');
        }
        prev_lower = c.is_ascii_lowercase() || c.is_ascii_digit();
        if c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.') {
            out.push(c.to_ascii_uppercase());
        } else {
            out.push('_');
        }
    }
    let clean = out.trim_matches('_').to_string();
    validate_key_name(&clean)?;
    Ok(clean)
}

pub fn scoped_secret_key(env: &str, name: &str) -> String {
    let norm_env = normalize_secret_env(Some(env));
    if norm_env == "default" {
        name.to_string()
    } else {
        format!("{norm_env}:{name}")
    }
}

pub fn secret_kind_of(name: &str) -> &'static str {
    let low = name.to_ascii_lowercase();
    if low.contains("private_key") || low.contains("ssh_key") {
        "private_key"
    } else if ["api_key", "apikey", "apitoken"]
        .iter()
        .any(|n| low.contains(n))
    {
        "api_key"
    } else if ["password", "passwd", "ssh_pass"]
        .iter()
        .any(|n| low.contains(n))
    {
        "password"
    } else if low.contains("token") {
        "token"
    } else if low.contains("secret") {
        "secret"
    } else {
        "credential"
    }
}

fn validate_key_name(key: &str) -> Result<&str, String> {
    let k = key.trim();
    if k.is_empty()
        || k.len() > 128
        || !k
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
    {
        return Err("Secret name must contain only letters, digits, _, -, or .".into());
    }
    Ok(k)
}

fn secret_account(project_path: &str, key: &str) -> String {
    let norm = normalize_project_key(project_path);
    let mut h: u64 = 0xcbf29ce484222325;
    for b in norm.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}:{key}")
}

fn meta_index_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("project-secrets").join("index.json"))
}

fn read_index() -> Vec<ProjectSecretMeta> {
    meta_index_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_index(rows: &[ProjectSecretMeta]) -> Result<(), String> {
    let p = meta_index_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(rows).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

pub fn active_keychain_backend() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos-keychain"
    } else if cfg!(windows) {
        "windows-dpapi"
    } else if cfg!(target_os = "linux") {
        "linux-secret-service"
    } else {
        "vault-fallback"
    }
}

#[cfg(windows)]
fn dpapi_blob_path(account: &str) -> Option<PathBuf> {
    let safe = account.replace(':', "_");
    Some(
        watchman_data_dir()?
            .join("project-secrets")
            .join("dpapi")
            .join(format!("{safe}.bin")),
    )
}

pub fn set_project_secret(project_path: &str, key: &str, value: &str) -> Result<(), String> {
    let k = validate_key_name(key)?;
    let acc = secret_account(project_path, k);
    store_os_secret(&acc, value)?;
    let pkey = normalize_project_key(project_path);
    let mut rows = read_index();
    rows.retain(|r| !(r.project_key == pkey && r.key == k));
    rows.push(ProjectSecretMeta {
        project_key: pkey,
        key: k.to_string(),
        backend: active_keychain_backend().into(),
    });
    write_index(&rows)
}

pub fn get_project_secret(project_path: &str, key: &str) -> Result<Option<String>, String> {
    let k = validate_key_name(key)?;
    let acc = secret_account(project_path, k);
    load_os_secret(&acc)
}

pub fn delete_project_secret(project_path: &str, key: &str) -> Result<(), String> {
    let k = validate_key_name(key)?;
    let acc = secret_account(project_path, k);
    delete_os_secret(&acc)?;
    let pkey = normalize_project_key(project_path);
    let mut rows = read_index();
    rows.retain(|r| !(r.project_key == pkey && r.key == k));
    write_index(&rows)
}

/// Lists ONLY metadata for `project_path` — never reads or returns secret values!
pub fn list_project_secrets(project_path: &str) -> Vec<ProjectSecretMeta> {
    let pkey = normalize_project_key(project_path);
    read_index()
        .into_iter()
        .filter(|r| r.project_key == pkey)
        .collect()
}

fn store_os_secret(account: &str, value: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let st = Command::new("security")
            .args(["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", account, "-w", value])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        return if st.success() { Ok(()) } else { Err("macOS Keychain write failed.".into()) };
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let path = dpapi_blob_path(account).ok_or("Watchman data directory unavailable")?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let script = r#"
Add-Type -AssemblyName System.Security
$bytes = [System.Text.Encoding]::UTF8.GetBytes($env:WM_SEC_VAL)
$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[System.IO.File]::WriteAllBytes($env:WM_SEC_PATH, $enc)
"#;
        let st = Command::new("powershell")
            .args(["-NoProfile", "-Command", script])
            .env("WM_SEC_VAL", value)
            .env("WM_SEC_PATH", &path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .map_err(|e| e.to_string())?;
        if st.success() { Ok(()) } else { Err("Windows DPAPI protect failed.".into()) }
    }
    #[cfg(target_os = "linux")]
    {
        use std::io::Write;
        let mut child = Command::new("secret-tool")
            .args(["store", "--label", "Watchman Project Secret", "service", KEYCHAIN_SERVICE, "account", account])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("secret-tool failed: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(value.as_bytes());
        }
        let st = child.wait().map_err(|e| e.to_string())?;
        return if st.success() { Ok(()) } else { Err("Linux secret-tool store failed.".into()) };
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        crate::integrations::vault::vault_set("project_secrets", account, value)
    }
}

fn load_os_secret(account: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("security")
            .args(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        return if out.status.success() {
            Ok(Some(String::from_utf8_lossy(&out.stdout).trim_end_matches('\n').to_string()))
        } else {
            Ok(None)
        };
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let path = dpapi_blob_path(account).ok_or("Watchman data directory unavailable")?;
        if !path.is_file() {
            return Ok(None);
        }
        let script = r#"
Add-Type -AssemblyName System.Security
$enc = [System.IO.File]::ReadAllBytes($env:WM_SEC_PATH)
$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($raw))
"#;
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", script])
            .env("WM_SEC_PATH", &path)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned()))
        } else {
            Err("Windows DPAPI unprotect failed.".into())
        }
    }
    #[cfg(target_os = "linux")]
    {
        let out = Command::new("secret-tool")
            .args(["lookup", "service", KEYCHAIN_SERVICE, "account", account])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        return if out.status.success() {
            Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned()))
        } else {
            Ok(None)
        };
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        crate::integrations::vault::vault_get("project_secrets", account)
    }
}

fn os_secret_exists(account: &str) -> bool {
    #[cfg(windows)]
    {
        dpapi_blob_path(account).is_some_and(|p| p.is_file())
    }
    #[cfg(not(windows))]
    {
        load_os_secret(account).ok().flatten().is_some()
    }
}

fn delete_os_secret(account: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("security")
            .args(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        return Ok(());
    }
    #[cfg(windows)]
    {
        if let Some(p) = dpapi_blob_path(account)
            && p.is_file()
        {
            fs::remove_file(p).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("secret-tool")
            .args(["clear", "service", KEYCHAIN_SERVICE, "account", account])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        crate::integrations::vault::vault_delete("project_secrets", account)
    }
}

// ---------------------------------------------------------------------------
// Project `.incord/secrets.json`, `.env*` scanning & import, and
// `.incord/project-profile.json` (Server / SSH + Links & Commands)
// ---------------------------------------------------------------------------

fn project_secrets_meta_path(project_path: &str) -> PathBuf {
    Path::new(project_path).join(".incord").join("secrets.json")
}

fn project_profile_path(project_path: &str) -> PathBuf {
    Path::new(project_path)
        .join(".incord")
        .join("project-profile.json")
}

fn read_project_secrets_file(project_path: &str) -> Vec<ProjectSecretRecord> {
    let p = project_secrets_meta_path(project_path);
    let Ok(raw) = fs::read_to_string(p) else {
        return Vec::new();
    };
    let mut rows: Vec<ProjectSecretRecord> = serde_json::from_str(&raw).unwrap_or_default();
    for r in &mut rows {
        r.env = normalize_secret_env(Some(&r.env));
    }
    rows
}

fn write_project_secrets_file(
    project_path: &str,
    rows: &[ProjectSecretRecord],
) -> Result<(), String> {
    let root = Path::new(project_path);
    if !root.is_dir() {
        return Ok(());
    }
    let p = project_secrets_meta_path(project_path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Strip runtime-only `has_value`? Keeping boolean is harmless & non-secret; values never exist here.
    let body = serde_json::to_string_pretty(rows).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

/// Lists ALL secrets for `project_path` across all environments, merging `.incord/secrets.json`
/// and the OS keychain index. Checks write-only value presence (`has_value`) without ever reading
/// or returning secret values.
pub fn list_project_secrets_full(project_path: &str) -> Vec<ProjectSecretRecord> {
    if project_path.trim().is_empty() {
        return Vec::new();
    }
    let mut map: BTreeMap<(String, String), ProjectSecretRecord> = BTreeMap::new();

    for mut rec in read_project_secrets_file(project_path) {
        let env = normalize_secret_env(Some(&rec.env));
        rec.env = env.clone();
        let scoped = scoped_secret_key(&env, &rec.name);
        let acc = secret_account(project_path, &scoped);
        rec.has_value = os_secret_exists(&acc);
        map.insert((env, rec.name.clone()), rec);
    }

    for meta in list_project_secrets(project_path) {
        let (env, name) = if let Some((e, n)) = meta.key.split_once(':') {
            (normalize_secret_env(Some(e)), n.to_string())
        } else {
            ("default".to_string(), meta.key.clone())
        };
        if name == "SERVER_SSH_PASS" || name == "SERVER_SSH_KEY" {
            continue;
        }
        let scoped = scoped_secret_key(&env, &name);
        let acc = secret_account(project_path, &scoped);
        let has_val = os_secret_exists(&acc);
        map.entry((env.clone(), name.clone()))
            .and_modify(|r| r.has_value = r.has_value || has_val)
            .or_insert_with(|| ProjectSecretRecord {
                kind: secret_kind_of(&name).into(),
                name,
                file: String::new(),
                line: 0,
                env,
                has_value: has_val,
            });
    }

    map.into_values().collect()
}

/// Saves a secret under `(project_path, env, name)` write-only in the OS credential store
/// and records its non-secret metadata in `.incord/secrets.json`.
pub fn set_project_secret_env(
    project_path: &str,
    name: &str,
    value: &str,
    env: Option<&str>,
) -> Result<ProjectSecretRecord, String> {
    let clean_name = normalize_secret_name(name)?;
    if value.trim().is_empty() {
        return Err("Secret value cannot be empty.".into());
    }
    let norm_env = normalize_secret_env(env);
    let scoped = scoped_secret_key(&norm_env, &clean_name);
    set_project_secret(project_path, &scoped, value)?;

    let mut rows = read_project_secrets_file(project_path);
    let rec = ProjectSecretRecord {
        name: clean_name.clone(),
        kind: secret_kind_of(&clean_name).into(),
        file: String::new(),
        line: 0,
        env: norm_env.clone(),
        has_value: true,
    };
    if let Some(existing) = rows
        .iter_mut()
        .find(|r| r.name == clean_name && normalize_secret_env(Some(&r.env)) == norm_env)
    {
        existing.has_value = true;
    } else {
        rows.push(rec.clone());
    }
    let _ = write_project_secrets_file(project_path, &rows);
    let path_bg = project_path.to_string();
    std::thread::spawn(move || {
        let _ = share_project_secrets_with_engine(&path_bg);
    });
    Ok(rec)
}

/// Removes a secret from both the OS credential store and `.incord/secrets.json`.
pub fn delete_project_secret_env(
    project_path: &str,
    name: &str,
    env: Option<&str>,
) -> Result<(), String> {
    let clean_name = normalize_secret_name(name)?;
    let norm_env = normalize_secret_env(env);
    let scoped = scoped_secret_key(&norm_env, &clean_name);
    delete_project_secret(project_path, &scoped)?;
    let mut rows = read_project_secrets_file(project_path);
    rows.retain(|r| !(r.name == clean_name && normalize_secret_env(Some(&r.env)) == norm_env));
    let _ = write_project_secrets_file(project_path, &rows);
    let path_bg = project_path.to_string();
    std::thread::spawn(move || {
        let _ = share_project_secrets_with_engine(&path_bg);
    });
    Ok(())
}

/// Pushes a project's stored secret values to `inmem`'s in-memory redaction vault
/// (`POST /v1/memory/secrets/values`, 1:1 with `project_secrets.rs::share_now`).
/// Values are never logged or written to disk.
pub fn share_project_secrets_with_engine(project_path: &str) -> Result<(), String> {
    let key = normalize_project_key(project_path);
    if key.is_empty() {
        return Ok(());
    }
    let records = list_project_secrets_full(project_path);
    let mut found: Vec<(String, String)> = Vec::new();
    for rec in records {
        if !rec.has_value {
            continue;
        }
        let scoped = scoped_secret_key(&rec.env, &rec.name);
        let acc = secret_account(project_path, &scoped);
        if let Ok(Some(val)) = load_os_secret(&acc)
            && !val.trim().is_empty()
        {
            found.push((rec.name, val));
        }
    }
    let _ = crate::sync_project_secret_values(&key, &found)?;
    Ok(())
}

/// Ensures a requested secret key exists as a metadata entry in `.incord/secrets.json`
/// (`Settings › Secrets`) so the owner can fill in its value without ever pasting secrets in chat
/// or creating `.env` files. Never stores or exposes secret values.
pub fn request_project_secret_key(
    project_path: &str,
    name: &str,
    env: Option<&str>,
) -> Result<ProjectSecretRecord, String> {
    let clean_name = normalize_secret_name(name)?;
    let norm_env = normalize_secret_env(env);
    let scoped = scoped_secret_key(&norm_env, &clean_name);
    let has_value = os_secret_exists(&secret_account(project_path, &scoped));

    let mut rows = read_project_secrets_file(project_path);
    let rec = ProjectSecretRecord {
        name: clean_name.clone(),
        kind: secret_kind_of(&clean_name).into(),
        file: String::new(),
        line: 0,
        env: norm_env.clone(),
        has_value,
    };
    if let Some(existing) = rows
        .iter_mut()
        .find(|r| r.name == clean_name && normalize_secret_env(Some(&r.env)) == norm_env)
    {
        existing.has_value = existing.has_value || has_value;
        let out = existing.clone();
        let _ = write_project_secrets_file(project_path, &rows);
        return Ok(out);
    }
    rows.push(rec.clone());
    let _ = write_project_secrets_file(project_path, &rows);
    Ok(rec)
}

/// Loads all saved `(KEY, VALUE)` secret pairs for a project from the OS credential store
/// (default + development scope) so Watchman terminals inherit them as runtime env vars
/// without ever revealing values to the coding agent.
/// Topic: project secrets
pub fn load_project_secret_env_for_terminal(project_path: &str) -> Vec<(String, String)> {
    let key = normalize_project_key(project_path);
    if key.is_empty() {
        return Vec::new();
    }
    let records = list_project_secrets_full(project_path);
    let mut out: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
    // Apply `default` first, then `development` overrides for local Watchman terminals.
    for target_env in ["default", "development"] {
        for rec in &records {
            if !rec.has_value || normalize_secret_env(Some(&rec.env)) != target_env {
                continue;
            }
            let scoped = scoped_secret_key(&rec.env, &rec.name);
            let acc = secret_account(project_path, &scoped);
            if let Ok(Some(val)) = load_os_secret(&acc)
                && !val.trim().is_empty()
            {
                out.insert(rec.name.clone(), val);
            }
        }
    }
    out.into_iter().collect()
}

/// Redacts any stored project secret values from terminal output before returning it to an agent.
/// Topic: project secrets
pub fn redact_project_secret_values(project_path: &str, text: &str) -> String {
    if text.is_empty() || project_path.trim().is_empty() {
        return text.to_string();
    }
    let pairs = load_project_secret_env_for_terminal(project_path);
    redact_secret_pairs(&pairs, text)
}

/// Replaces any matching secret values with `[REDACTED:<KEY>]` markers in terminal output.
/// Topic: project secrets
fn redact_secret_pairs(pairs: &[(String, String)], text: &str) -> String {
    let mut out = text.to_string();
    for (key, val) in pairs {
        if val.len() >= 4 && out.contains(val.as_str()) {
            out = out.replace(val.as_str(), &format!("[REDACTED:{key}]"));
        }
    }
    out
}

#[cfg(test)]
mod agent_secret_vault_tests {
    use super::*;

    #[test]
    fn request_key_creates_metadata_without_value_and_redaction_hides_values() {
        let dir = std::env::temp_dir().join(format!("wm-sec-req-{}", crate::current_unix_ms()));
        let _ = std::fs::create_dir_all(&dir);
        let dir_s = dir.to_string_lossy().to_string();
        let rec = request_project_secret_key(&dir_s, "STRIPE_API_KEY", None).expect("request ok");
        assert_eq!(rec.name, "STRIPE_API_KEY");
        assert!(!rec.has_value);
        let rows = read_project_secrets_file(&dir_s);
        assert!(rows.iter().any(|r| r.name == "STRIPE_API_KEY" && !r.has_value));

        let redacted = redact_secret_pairs(
            &[("STRIPE_API_KEY".into(), "sk_live_demo_999999".into())],
            "token=sk_live_demo_999999 ok",
        );
        assert_eq!(redacted, "token=[REDACTED:STRIPE_API_KEY] ok");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Maps a `.env*` filename to its environment scope (matches old Watchman `env_file_scope`).
pub fn env_file_scope(file_name: &str) -> Option<&'static str> {
    let low = file_name.to_ascii_lowercase();
    if low == ".env.example"
        || low == ".env.sample"
        || low == ".env.template"
        || low.ends_with(".example")
        || low.ends_with(".sample")
        || low.ends_with(".template")
    {
        return None;
    }
    if low == ".env" {
        return Some("default");
    }
    if low.starts_with(".env.production") || low.starts_with(".env.prod") || low == "prod.env" {
        return Some("production");
    }
    if low.starts_with(".env.staging") || low.starts_with(".env.stage") || low == "staging.env" {
        return Some("staging");
    }
    if low.starts_with(".env.development")
        || low.starts_with(".env.dev")
        || low == ".env.local"
        || low == "dev.env"
    {
        return Some("development");
    }
    if low.starts_with(".env.") || low.ends_with(".env") {
        return Some("default");
    }
    None
}

fn parse_env_line(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let body = trimmed
        .strip_prefix("export ")
        .or_else(|| trimmed.strip_prefix("export\t"))
        .unwrap_or(trimmed);
    let (k, v) = body.split_once('=')?;
    let key = normalize_secret_name(k.trim()).ok()?;
    let mut val = v.trim().to_string();
    if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
        || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
    {
        val = val[1..val.len() - 1].to_string();
    }
    if val.trim().is_empty() {
        return None;
    }
    Some((key, val))
}

/// Scans `.env*` files in the project root — returns ONLY variable names and counts (never values!).
pub fn scan_project_env_files(project_path: &str) -> EnvScanResult {
    let root = Path::new(project_path);
    let Ok(rd) = fs::read_dir(root) else {
        return EnvScanResult::default();
    };
    let mut files = Vec::new();
    let mut total_keys = 0usize;
    let mut has_production = false;

    let mut entries: Vec<_> = rd.flatten().collect();
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Some(fname) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(scope) = env_file_scope(fname) else {
            continue;
        };
        let Ok(content) = fs::read_to_string(&p) else {
            continue;
        };
        let mut names = BTreeSet::new();
        for line in content.lines() {
            if let Some((k, _)) = parse_env_line(line) {
                names.insert(k);
            }
        }
        if names.is_empty() {
            continue;
        }
        if scope == "production" {
            has_production = true;
        }
        let count = names.len();
        total_keys += count;
        files.push(EnvFileSummary {
            file: fname.to_string(),
            env: scope.to_string(),
            count,
            names: names.into_iter().collect(),
        });
    }

    EnvScanResult {
        total_keys,
        files,
        has_production,
    }
}

/// Imports secret values from root `.env*` files directly into the OS credential store and
/// `.incord/secrets.json`. When `strip_files` is true, replaces secret lines with safe placeholders.
pub fn import_project_env_files(
    project_path: &str,
    strip_files: bool,
    include_production: bool,
) -> Result<EnvImportResult, String> {
    let root = Path::new(project_path);
    let rd = fs::read_dir(root).map_err(|e| e.to_string())?;
    let mut imported = 0usize;
    let mut stripped_files = 0usize;

    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Some(fname) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(scope) = env_file_scope(fname) else {
            continue;
        };
        if scope == "production" && !include_production {
            continue;
        }
        let Ok(content) = fs::read_to_string(&p) else {
            continue;
        };
        let mut out_lines = Vec::new();
        let mut file_imported = 0usize;
        for line in content.lines() {
            if let Some((key, val)) = parse_env_line(line) {
                set_project_secret_env(project_path, &key, &val, Some(scope))?;
                imported += 1;
                file_imported += 1;
                if strip_files {
                    out_lines.push(format!("# {key}= (moved to Watchman Secrets [{scope}])"));
                }
            } else if strip_files {
                out_lines.push(line.to_string());
            }
        }
        if strip_files && file_imported > 0 {
            let new_body = format!("{}\n", out_lines.join("\n"));
            fs::write(&p, new_body).map_err(|e| e.to_string())?;
            stripped_files += 1;
        }
    }

    Ok(EnvImportResult {
        imported,
        stripped_files,
    })
}

/// Loads `<project>/.incord/project-profile.json` and computes live `has_credential` flags
/// from the OS credential store (without exposing credentials).
pub fn load_project_profile(project_path: &str) -> ProjectProfile {
    if project_path.trim().is_empty() {
        return ProjectProfile::default();
    }
    let p = project_profile_path(project_path);
    let mut profile: ProjectProfile = fs::read_to_string(p)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();

    for srv in &mut profile.servers {
        srv.env = normalize_secret_env(Some(&srv.env));
        let key_name = if srv.auth == "ssh_key" {
            "SERVER_SSH_KEY"
        } else {
            "SERVER_SSH_PASS"
        };
        let scoped = scoped_secret_key(&srv.env, key_name);
        srv.has_credential = os_secret_exists(&secret_account(project_path, &scoped));
    }
    profile
}

fn write_project_profile(project_path: &str, profile: &ProjectProfile) -> Result<(), String> {
    let root = Path::new(project_path);
    if !root.is_dir() {
        return Err("Project folder does not exist on disk.".into());
    }
    let p = project_profile_path(project_path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(profile).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

/// Updates non-secret project URLs and commands in `<project>/.incord/project-profile.json`
/// while preserving saved Server/SSH targets.
#[allow(clippy::too_many_arguments)]
pub fn save_project_profile_links(
    project_path: &str,
    github_url: &str,
    live_url: &str,
    staging_url: &str,
    dev_url: &str,
    build_cmd: &str,
    test_cmd: &str,
    deploy_cmd: &str,
) -> Result<ProjectProfile, String> {
    let mut profile = load_project_profile(project_path);
    profile.github_url = github_url.trim().to_string();
    profile.live_url = live_url.trim().to_string();
    profile.staging_url = staging_url.trim().to_string();
    profile.dev_url = dev_url.trim().to_string();
    profile.build_cmd = build_cmd.trim().to_string();
    profile.test_cmd = test_cmd.trim().to_string();
    profile.deploy_cmd = deploy_cmd.trim().to_string();
    write_project_profile(project_path, &profile)?;
    Ok(load_project_profile(project_path))
}

/// Saves a Server/SSH target in `<project>/.incord/project-profile.json` and, when `credential`
/// is non-empty, writes the password or private key write-only into the OS credential store under
/// `SERVER_SSH_PASS` or `SERVER_SSH_KEY` (scoped to `server.env`).
pub fn save_project_server(
    project_path: &str,
    mut server: ProjectServerConfig,
    credential: Option<&str>,
) -> Result<ProjectProfile, String> {
    server.host = server.host.trim().to_string();
    if server.host.is_empty() {
        return Err("Server IP or hostname is required.".into());
    }
    server.env = normalize_secret_env(Some(&server.env));
    server.user = server.user.trim().to_string();
    server.label = server.label.trim().to_string();
    server.remote_path = server.remote_path.trim().to_string();
    server.auth = if server.auth == "ssh_key" {
        "ssh_key".into()
    } else {
        "password".into()
    };
    if server.port == 0 {
        server.port = 22;
    }

    if let Some(cred) = credential
        && !cred.trim().is_empty()
    {
        let key_name = if server.auth == "ssh_key" {
            "SERVER_SSH_KEY"
        } else {
            "SERVER_SSH_PASS"
        };
        let scoped = scoped_secret_key(&server.env, key_name);
        set_project_secret(project_path, &scoped, cred)?;
    }

    let mut profile = load_project_profile(project_path);
    profile
        .servers
        .retain(|s| normalize_secret_env(Some(&s.env)) != server.env);
    profile.servers.push(server);
    write_project_profile(project_path, &profile)?;
    Ok(load_project_profile(project_path))
}

/// Removes a Server/SSH target for `env` from `.incord/project-profile.json` and wipes both
/// `SERVER_SSH_PASS` and `SERVER_SSH_KEY` for that environment from the OS credential store.
pub fn delete_project_server(
    project_path: &str,
    env: Option<&str>,
) -> Result<ProjectProfile, String> {
    let norm_env = normalize_secret_env(env);
    let _ = delete_project_secret(project_path, &scoped_secret_key(&norm_env, "SERVER_SSH_PASS"));
    let _ = delete_project_secret(project_path, &scoped_secret_key(&norm_env, "SERVER_SSH_KEY"));

    let mut profile = load_project_profile(project_path);
    profile
        .servers
        .retain(|s| normalize_secret_env(Some(&s.env)) != norm_env);
    write_project_profile(project_path, &profile)?;
    Ok(load_project_profile(project_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_secret_keys_and_deterministic_account_ids() {
        assert!(validate_key_name("STRIPE_KEY").is_ok());
        assert!(validate_key_name("../bad").is_err());
        assert_eq!(
            secret_account("D:\\Projects\\App", "API_KEY"),
            secret_account("D:/Projects/App/", "API_KEY")
        );
    }

    #[test]
    fn normalizes_envs_and_scoped_keys() {
        assert_eq!(normalize_secret_env(None), "default");
        assert_eq!(normalize_secret_env(Some("Production")), "production");
        assert_eq!(normalize_secret_env(Some("qa-east 1")), "qa-east_1");
        assert_eq!(scoped_secret_key("default", "API_KEY"), "API_KEY");
        assert_eq!(scoped_secret_key("staging", "API_KEY"), "staging:API_KEY");
        assert_eq!(env_file_scope(".env"), Some("default"));
        assert_eq!(env_file_scope(".env.production"), Some("production"));
        assert_eq!(env_file_scope(".env.staging"), Some("staging"));
        assert_eq!(env_file_scope(".env.local"), Some("development"));
        assert_eq!(env_file_scope(".env.example"), None);
    }

    #[test]
    fn scans_env_files_names_only_and_persists_profile_without_secrets() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-secrets-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(".env"),
            "# comment\nDATABASE_URL=postgres://user:pass@localhost/db\nexport STRIPE_KEY=\"sk_test_123\"\n",
        )
        .unwrap();
        fs::write(dir.join(".env.example"), "DATABASE_URL=example\n").unwrap();
        fs::write(dir.join(".env.production"), "PROD_TOKEN=super_secret_prod\n").unwrap();

        let scan = scan_project_env_files(dir.to_str().unwrap());
        assert_eq!(scan.total_keys, 3);
        assert!(scan.has_production);
        assert_eq!(scan.files.len(), 2);

        let prof = save_project_profile_links(
            dir.to_str().unwrap(),
            "https://github.com/incord/demo",
            "https://demo.incord.ai",
            "https://staging.incord.ai",
            "http://localhost:5173",
            "npm run build",
            "npm test",
            "npm run deploy",
        )
        .unwrap();
        assert_eq!(prof.github_url, "https://github.com/incord/demo");
        assert_eq!(prof.deploy_cmd, "npm run deploy");
        let raw = fs::read_to_string(dir.join(".incord/project-profile.json")).unwrap();
        assert!(!raw.contains("super_secret_prod"));
        let _ = fs::remove_dir_all(&dir);
    }
}
