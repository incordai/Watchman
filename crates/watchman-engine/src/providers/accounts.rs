//! Multi-account provider profiles (`provider-accounts.json`), isolated Antigravity junctions,
//! real OAuth / API-key sign-in flows, and per-account identity & usage polling.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::api_pool::{remove_legacy_cli_key, save_legacy_cli_key};
use super::clis::load_providers_prefs;
use super::registry::{
    PROVIDER_ACCOUNT_PROVIDERS, harness_title, user_home, watchman_data_dir,
};
use crate::usage::{
    ProviderUsageItem, fetch_antigravity_models_for, fetch_antigravity_usage_for,
    fetch_claude_usage_for, fetch_codex_usage_for,
};
use crate::{client_with_timeout, post_json, read_owner_token};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderAccountRecord {
    pub id: String,
    pub provider: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth: Option<String>,
}

impl ProviderAccountRecord {
    pub fn is_default_profile(&self) -> bool {
        self.id == "default"
    }

    pub fn is_api_key(&self) -> bool {
        self.auth.as_deref() == Some("apiKey")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderAccountsFile {
    #[serde(default)]
    pub accounts: BTreeMap<String, Vec<ProviderAccountRecord>>,
    #[serde(default)]
    pub defaults: BTreeMap<String, String>,
    #[serde(default)]
    pub selections: BTreeMap<String, BTreeMap<String, String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AccountIdentity {
    pub signed_in: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub org: Option<String>,
}

impl ProviderAccountsFile {
    pub fn list_for(&self, provider: &str) -> Vec<ProviderAccountRecord> {
        let raw = self.accounts.get(provider);
        let mut default_label = "Default account".to_string();
        let mut extras = Vec::new();
        if let Some(entries) = raw {
            for e in entries {
                if e.id == "default" {
                    if !e.label.trim().is_empty() {
                        default_label = e.label.trim().to_string();
                    }
                } else if !e.id.trim().is_empty() && !e.label.trim().is_empty() {
                    extras.push(e.clone());
                }
            }
        }
        let mut out = Vec::with_capacity(1 + extras.len());
        out.push(ProviderAccountRecord {
            id: "default".into(),
            provider: provider.into(),
            label: default_label,
            auth: None,
        });
        out.extend(extras);
        out
    }

    pub fn default_id_for(&self, provider: &str) -> String {
        self.defaults
            .get(provider)
            .filter(|id| !id.trim().is_empty())
            .cloned()
            .unwrap_or_else(|| "default".into())
    }
}

pub fn load_provider_accounts() -> ProviderAccountsFile {
    let Some(dir) = watchman_data_dir() else {
        return ProviderAccountsFile::default();
    };
    let file_path = dir.join("provider-accounts.json");
    let mut state: ProviderAccountsFile = fs::read_to_string(&file_path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();

    // Reconcile any profile directories on disk (mirrors `harness/accounts.rs`).
    let profiles_root = dir.join("provider-accounts");
    for provider in PROVIDER_ACCOUNT_PROVIDERS {
        let Ok(entries) = fs::read_dir(profiles_root.join(provider)) else {
            continue;
        };
        let mut disk_ids: Vec<String> = entries
            .flatten()
            .filter_map(|e| {
                if !e.path().is_dir() {
                    return None;
                }
                let id = e.file_name().to_string_lossy().into_owned();
                if id == "default" || id.starts_with('.') {
                    return None;
                }
                Some(id)
            })
            .collect();
        disk_ids.sort();
        let list = state.accounts.entry(provider.to_string()).or_default();
        for id in disk_ids {
            if !list.iter().any(|x| x.id == id) {
                let n = list.iter().filter(|x| x.id != "default").count() + 2;
                list.push(ProviderAccountRecord {
                    id,
                    provider: provider.to_string(),
                    label: format!("Account {n}"),
                    auth: None,
                });
            }
        }
    }
    state
}

pub fn save_provider_accounts(state: &ProviderAccountsFile) -> Result<(), String> {
    let dir = watchman_data_dir().ok_or("No home/AppData folder for provider accounts")?;
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let path = dir.join("provider-accounts.json");
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{json}\n"))
        .map_err(|e| format!("Could not write {}: {e}", path.display()))
}

fn decode_base64url(input: &str) -> Option<Vec<u8>> {
    let mut buf = Vec::with_capacity(input.len() * 3 / 4);
    let mut val: u32 = 0;
    let mut bits: i32 = -8;
    for b in input.bytes() {
        let d = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return None,
        };
        val = (val << 6) | (d as u32);
        bits += 6;
        if bits >= 0 {
            buf.push(((val >> bits) & 0xFF) as u8);
            bits -= 8;
        }
    }
    Some(buf)
}

fn decode_jwt_payload(jwt: &str) -> Option<Value> {
    let payload_b64 = jwt.split('.').nth(1)?;
    let bytes = decode_base64url(payload_b64)?;
    serde_json::from_slice(&bytes).ok()
}

pub fn provider_account_profile_dir(provider: &str, account_id: &str) -> Result<Option<PathBuf>, String> {
    if account_id == "default" {
        return Ok(None);
    }
    if !PROVIDER_ACCOUNT_PROVIDERS.contains(&provider) {
        return Err(format!("Account profiles are not supported for {provider}."));
    }
    if account_id.is_empty()
        || account_id.len() > 80
        || !account_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid provider account id.".into());
    }
    let dir = watchman_data_dir()
        .ok_or("No AppData/home folder for provider accounts")?
        .join("provider-accounts")
        .join(provider)
        .join(account_id);
    Ok(Some(dir))
}

pub(crate) fn build_cli_command(bin: &Path, args: &[&str]) -> Command {
    let mut c = if cfg!(windows)
        && bin
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
    {
        let mut c = Command::new("cmd.exe");
        c.arg("/C").arg(bin).args(args);
        c
    } else if cfg!(windows)
        && bin
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("ps1"))
    {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(bin)
            .args(args);
        c
    } else {
        let mut c = Command::new(bin);
        c.args(args);
        c
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c
}

pub(crate) fn resolve_harness_executable(harness: &str) -> Option<PathBuf> {
    let prefs = load_providers_prefs();
    if let Some(custom) = prefs.binary_paths.get(harness) {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    super::clis::resolve_validated_harness_binary(harness)
}

fn host_incord_home_dir() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("INCORD_HOME").filter(|s| !s.is_empty()) {
        return Some(PathBuf::from(p));
    }
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    Some(home.join(".incord"))
}

fn ensure_isolated_agy_hooks(profile_dir: &Path) {
    let Some(host_home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    else {
        return;
    };
    let host_hooks = host_home
        .join(".gemini")
        .join("antigravity-cli")
        .join("hooks.json");
    if !host_hooks.is_file() {
        return;
    }
    let target_dir = profile_dir.join(".gemini").join("antigravity-cli");
    let target_hooks = target_dir.join("hooks.json");
    if target_hooks.is_file() {
        return;
    }
    if fs::create_dir_all(&target_dir).is_ok() {
        let _ = fs::copy(&host_hooks, &target_hooks);
    }
}

/// Applies isolated account profile environment variables and prepends Watchman's bundled tools to PATH.
/// Topic: provider accounts
pub(crate) fn apply_isolated_account_env(cmd: &mut Command, provider: &str, profile_dir: Option<&Path>) {
    // Prepend Watchman's bundled tool directory (containing `inmem.exe` and `watchman-cli.exe`)
    // onto PATH and export `INCORD_ENGINE_BIN` so every spawned agent (Lead & workers) can invoke
    // `inmem` directly without searching outside the project folder.
    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        let inmem_bin = exe_dir.join(format!("inmem{}", std::env::consts::EXE_SUFFIX));
        if inmem_bin.is_file() {
            cmd.env("INCORD_ENGINE_BIN", &inmem_bin);
        }
        let current_path = std::env::var_os("PATH").unwrap_or_default();
        let mut parts = vec![exe_dir];
        parts.extend(std::env::split_paths(&current_path));
        if let Ok(joined) = std::env::join_paths(parts) {
            cmd.env("PATH", joined);
        }
    }
    if provider == "claude" {
        cmd.env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .env_remove("CLAUDE_CODE_SSE_PORT");
    }
    let Some(dir) = profile_dir else {
        return;
    };
    // Ensure the isolated account directory exists for ALL providers before spawning any CLI
    // so Windows `mkdir` / config init never fails against uncreated or ungranted profile roots.
    let _ = fs::create_dir_all(dir);
    // CRITICAL: Preserve real host `INCORD_HOME` whenever `HOME`/`USERPROFILE` is redirected to an
    // isolated provider account profile, so `inmem hook pre-tool` (Risk Guard), `session-start`,
    // `code-edit`, and `capture` ALWAYS read the real `~/.incord` auth tokens & enforcement rules!
    let real_incord = host_incord_home_dir();
    match provider {
        "claude" => {
            let _ = fs::create_dir_all(dir.join("projects"));
            cmd.env("CLAUDE_CONFIG_DIR", dir)
                .env("CLAUDE_SECURESTORAGE_CONFIG_DIR", dir)
                .env_remove("ANTHROPIC_API_KEY")
                .env_remove("ANTHROPIC_AUTH_TOKEN")
                .env_remove("CLAUDE_CODE_OAUTH_TOKEN");
            if let Some(acct_id) = dir.file_name().and_then(|n| n.to_str())
                && let Some(key) = super::load_legacy_cli_key("claude-account", acct_id)
                && !key.trim().is_empty()
            {
                cmd.env("ANTHROPIC_API_KEY", key.trim());
            }
        }
        "codex" => {
            let _ = fs::create_dir_all(dir.join("sessions"));
            cmd.env("CODEX_HOME", dir)
                .env_remove("OPENAI_API_KEY")
                .env_remove("CODEX_API_KEY")
                .env_remove("CODEX_ACCESS_TOKEN");
        }
        "antigravity" => {
            let _ = fs::create_dir_all(dir.join(".gemini").join("antigravity-cli"));
            let _ = fs::create_dir_all(dir.join(".gemini").join("config").join("projects"));
            let _ = fs::create_dir_all(dir.join(".gemini").join("projects"));
            ensure_isolated_agy_hooks(dir);
            cmd.env("HOME", dir)
                .env("USERPROFILE", dir)
                .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
            if let Some(inc) = real_incord {
                cmd.env("INCORD_HOME", inc);
            }
        }
        "grok" => {
            let _ = fs::create_dir_all(dir.join(".config"));
            let _ = fs::create_dir_all(dir.join(".grok"));
            cmd.env("HOME", dir)
                .env("USERPROFILE", dir)
                .env_remove("XAI_API_KEY")
                .env_remove("GROK_CODE_XAI_API_KEY");
            if let Some(inc) = real_incord {
                cmd.env("INCORD_HOME", inc);
            }
            if let Some(acct_id) = dir.file_name().and_then(|n| n.to_str())
                && let Some(key) = super::load_legacy_cli_key("grok-account", acct_id)
                && !key.trim().is_empty()
            {
                cmd.env("XAI_API_KEY", key.trim());
            }
        }
        _ => {
            cmd.env("HOME", dir).env("USERPROFILE", dir);
            if let Some(inc) = real_incord {
                cmd.env("INCORD_HOME", inc);
            }
        }
    }
}

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Exact port of Watchman's `prepare_antigravity_profile` (`harness/account_id.rs`):
/// - `<profile>/.gemini/antigravity-cli` is ALWAYS a real isolated directory (never linked to host)
///   so `antigravity-oauth-token` stays strictly per-account.
/// - Links host `~/.gemini/config` and `~/.ssh` (NTFS junction on Windows, symlink on Unix) and
///   `~/.gitconfig` so MCP servers, SSH keys, and Git work in every Antigravity account.
fn is_reparse_or_symlink(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        meta.file_type().is_symlink() || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

fn unlink_entry(path: &Path, meta: &fs::Metadata) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0010;
        if (meta.file_attributes() & FILE_ATTRIBUTE_DIRECTORY) != 0 {
            return fs::remove_dir(path);
        }
        fs::remove_file(path)
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        fs::remove_file(path)
    }
}

fn detach_links_recursively(dir: &Path) -> std::io::Result<()> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse_or_symlink(&meta) {
            unlink_entry(&path, &meta)?;
        } else if meta.is_dir() {
            detach_links_recursively(&path)?;
        }
    }
    Ok(())
}

fn link_shared_dir(link: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = link.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let comspec = std::env::var("ComSpec")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| r"C:\Windows\System32\cmd.exe".to_string());
        let link_s = link.to_string_lossy().replace('/', "\\");
        let target_s = target.to_string_lossy().replace('/', "\\");
        let out = Command::new(comspec)
            .args(["/d", "/s", "/c"])
            .raw_arg(format!("\"mklink /J \"{link_s}\" \"{target_s}\"\""))
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).map_err(|e| e.to_string())
    }
}

pub fn prepare_antigravity_profile(profile_dir: &Path, real_home: &Path) -> Result<(), String> {
    let gemini_dir = profile_dir.join(".gemini");
    let cli_dir = gemini_dir.join("antigravity-cli");
    if let Ok(meta) = fs::symlink_metadata(&cli_dir)
        && is_reparse_or_symlink(&meta)
    {
        return Err("Antigravity CLI dir must not be a symlink or junction.".into());
    }
    fs::create_dir_all(&cli_dir).map_err(|e| e.to_string())?;
    if profile_dir == real_home {
        return Ok(());
    }
    let host_config = real_home.join(".gemini").join("config");
    let prof_config = gemini_dir.join("config");
    if host_config.is_dir() && fs::symlink_metadata(&prof_config).is_err() {
        let _ = link_shared_dir(&prof_config, &host_config);
    }
    let host_ssh = real_home.join(".ssh");
    let prof_ssh = profile_dir.join(".ssh");
    if host_ssh.is_dir() && fs::symlink_metadata(&prof_ssh).is_err() {
        let _ = link_shared_dir(&prof_ssh, &host_ssh);
    }
    let host_git = real_home.join(".gitconfig");
    let prof_git = profile_dir.join(".gitconfig");
    if host_git.is_file() && fs::symlink_metadata(&prof_git).is_err() {
        let _ = fs::hard_link(&host_git, &prof_git).or_else(|_| fs::copy(&host_git, &prof_git).map(|_| ()));
    }
    Ok(())
}

/// Prepares an isolated Antigravity account profile directory and returns `(agy_binary, env_overrides)`
/// so Watchman can run `/login` directly inside an in-app Top Bar terminal tab (never an external cmd popup).
pub fn prepare_antigravity_login(account_id: &str) -> Result<(PathBuf, Vec<(String, String)>), String> {
    let bin = resolve_harness_executable("antigravity").ok_or_else(|| {
        "Antigravity CLI (`agy`) not found on PATH. Install it or set its path in Settings › Providers › CLIs.".to_string()
    })?;
    let profile_dir = provider_account_profile_dir("antigravity", account_id)?;
    let mut env = Vec::new();
    if let Some(dir) = profile_dir.as_deref() {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Could not create account directory {}: {e}", dir.display()))?;
        if let Some(home) = user_home() {
            prepare_antigravity_profile(dir, &home)?;
        } else {
            fs::create_dir_all(dir.join(".gemini").join("antigravity-cli"))
                .map_err(|e| e.to_string())?;
        }
        let dir_str = dir.to_string_lossy().into_owned();
        env.push(("HOME".to_string(), dir_str.clone()));
        env.push(("USERPROFILE".to_string(), dir_str));
        env.push(("AGY_CLI_FORCE_FILE_TOKEN_STORAGE".to_string(), "1".to_string()));
    }
    Ok((bin, env))
}

/// Runs the REAL provider subscription login flow:
/// - `codex`: `codex login` (opens ChatGPT/Codex OAuth in browser, isolated by `CODEX_HOME`)
/// - `claude`: `claude auth login` (opens Anthropic OAuth in browser, isolated by `CLAUDE_CONFIG_DIR`)
/// - `antigravity`: prepares isolated `HOME` & opens interactive terminal with `agy` to run `/login`
pub fn login_provider_account_subscription(provider: &str, account_id: &str) -> Result<(), String> {
    let bin = resolve_harness_executable(provider).ok_or_else(|| {
        format!(
            "{} CLI not found on PATH. Install it or set its path in Settings › Providers › CLIs.",
            harness_title(provider)
        )
    })?;
    let profile_dir = provider_account_profile_dir(provider, account_id)?;
    if let Some(dir) = profile_dir.as_deref() {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Could not create account directory {}: {e}", dir.display()))?;
    }

    if provider == "antigravity" {
        if let Some(dir) = profile_dir.as_deref() {
            if let Some(home) = user_home() {
                prepare_antigravity_profile(dir, &home)?;
            } else {
                fs::create_dir_all(dir.join(".gemini").join("antigravity-cli"))
                    .map_err(|e| e.to_string())?;
            }
        }
        #[cfg(windows)]
        {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/C", "start", "Antigravity Sign In", "cmd.exe", "/K"])
                .arg(&bin);
            apply_isolated_account_env(&mut cmd, provider, profile_dir.as_deref());
            cmd.spawn()
                .map_err(|e| format!("Couldn't open Antigravity sign-in terminal: {e}"))?;
            return Ok(());
        }
        #[cfg(not(windows))]
        {
            return Err("Run `agy` in a terminal and execute `/login` to sign in.".into());
        }
    }

    let args: &[&str] = match provider {
        "codex" => &["login"],
        "claude" => &["auth", "login"],
        "grok" => &["login", "--oauth"],
        _ => {
            return Err(format!(
                "{} does not support browser sign-in here.",
                harness_title(provider)
            ));
        }
    };

    let mut cmd = build_cli_command(&bin, args);
    if let Some(dir) = profile_dir.as_deref() {
        cmd.current_dir(dir);
    } else if let Some(home) = user_home() {
        cmd.current_dir(home);
    }
    apply_isolated_account_env(&mut cmd, provider, profile_dir.as_deref());
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("Couldn't start {} sign-in: {e}", harness_title(provider)))?;
    if output.status.success() {
        return Ok(());
    }

    // Clean up empty newly-created profile dir if login failed/cancelled
    if account_id != "default"
        && let Some(dir) = profile_dir.as_deref()
    {
        let _ = fs::remove_dir_all(dir);
    }

    let stderr = strip_ansi(&String::from_utf8_lossy(&output.stderr));
    let stdout = strip_ansi(&String::from_utf8_lossy(&output.stdout));
    let detail = [stderr.trim(), stdout.trim()]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or("Sign-in did not complete.");
    Err(detail.chars().take(260).collect())
}

/// Signs a named account in with an API key (exact port of `codex_api_login.rs`):
/// - `codex`: runs `codex login --with-api-key` with `CODEX_HOME=<profile_dir>` piping key on stdin.
/// - `claude`: saves the key under `claude:account:<account_id>`.
pub fn login_provider_account_api_key(
    provider: &str,
    account_id: &str,
    api_key: &str,
) -> Result<(), String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("API key cannot be empty.".into());
    }
    let profile_dir = provider_account_profile_dir(provider, account_id)?
        .ok_or_else(|| "API-key sign-in requires a named account profile.".to_string())?;
    fs::create_dir_all(&profile_dir)
        .map_err(|e| format!("Could not create account directory: {e}"))?;

    if provider == "codex" {
        use std::io::Write;
        let bin = resolve_harness_executable("codex").ok_or_else(|| {
            "Codex CLI not found on PATH. Install Codex CLI first, then retry.".to_string()
        })?;
        let mut cmd = build_cli_command(&bin, &["login", "--with-api-key"]);
        cmd.current_dir(&profile_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        apply_isolated_account_env(&mut cmd, "codex", Some(&profile_dir));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Couldn't start Codex: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(key.as_bytes());
            let _ = stdin.write_all(b"\n");
        }
        let output = child
            .wait_with_output()
            .map_err(|e| format!("Codex API-key sign-in failed: {e}"))?;
        if output.status.success() {
            return Ok(());
        }
        let _ = fs::remove_dir_all(&profile_dir);
        let stderr = strip_ansi(&String::from_utf8_lossy(&output.stderr)).replace(key, "[key]");
        let stdout = strip_ansi(&String::from_utf8_lossy(&output.stdout)).replace(key, "[key]");
        let detail = [stderr.trim(), stdout.trim()]
            .into_iter()
            .find(|s| !s.is_empty())
            .unwrap_or("Codex API-key sign-in failed.");
        return Err(detail.chars().take(260).collect());
    }

    if provider == "claude" {
        return save_legacy_cli_key("claude-account", account_id, key);
    }

    if provider == "grok" {
        return save_legacy_cli_key("grok-account", account_id, key);
    }

    Err(format!(
        "{} accounts do not use API-key sign-in.",
        harness_title(provider)
    ))
}

pub fn remove_provider_account_credentials(provider: &str, account_id: &str) -> Result<(), String> {
    if account_id == "default" {
        return Err("The default provider account cannot be removed.".into());
    }
    if provider == "claude" {
        let _ = remove_legacy_cli_key("claude-account", account_id);
    } else if provider == "grok" {
        let _ = remove_legacy_cli_key("grok-account", account_id);
    }
    if let Some(dir) = provider_account_profile_dir(provider, account_id)?
        && fs::symlink_metadata(&dir).is_ok()
    {
        if provider == "antigravity" {
            detach_links_recursively(&dir)
                .map_err(|e| format!("Refused to remove {} until shared links detach cleanly: {e}", dir.display()))?;
        }
        fs::remove_dir_all(&dir)
            .map_err(|e| format!("Could not remove {}: {e}", dir.display()))?;
    }
    Ok(())
}

/// Fetches real live rate-limit usage for ANY specific account (`default` or isolated multi-account).
pub fn fetch_account_usage(provider: &str, account_id: &str) -> Option<ProviderUsageItem> {
    let profile_dir = if account_id == "default" {
        None
    } else {
        provider_account_profile_dir(provider, account_id).ok().flatten()
    };
    match provider {
        "codex" => fetch_codex_usage_for(profile_dir.as_deref()),
        "antigravity" => fetch_antigravity_usage_for(profile_dir.as_deref()),
        "claude" => {
            let client: ureq::Agent = ureq::Agent::config_builder()
                .timeout_global(Some(std::time::Duration::from_secs(5)))
                .http_status_as_error(false)
                .build()
                .into();
            fetch_claude_usage_for(&client, profile_dir.as_deref())
        }
        _ => None,
    }
}

/// Polls real live usage bars for EVERY configured account across Claude, Codex, and Antigravity concurrently.
pub fn poll_all_account_usages(
    accounts: &ProviderAccountsFile,
) -> BTreeMap<String, ProviderUsageItem> {
    let mut targets: Vec<(String, String)> = Vec::new();
    for provider in PROVIDER_ACCOUNT_PROVIDERS {
        for acc in accounts.list_for(provider) {
            if !acc.is_api_key() {
                targets.push((provider.to_string(), acc.id));
            }
        }
    }
    let mut map = BTreeMap::new();
    std::thread::scope(|s| {
        let handles: Vec<_> = targets
            .into_iter()
            .map(|(p, id)| {
                let key = format!("{p}:{id}");
                s.spawn(move || (key, fetch_account_usage(&p, &id)))
            })
            .collect();
        for h in handles {
            if let Ok((key, Some(usage))) = h.join() {
                map.insert(key, usage);
            }
        }
    });
    map
}

/// Fetches the live `agy models` list for a single Antigravity account (`default` or named profile).
pub fn fetch_account_models(provider: &str, account_id: &str) -> Option<Vec<crate::AgentModelInfo>> {
    if provider != "antigravity" {
        return None;
    }
    let profile_dir = if account_id == "default" {
        None
    } else {
        provider_account_profile_dir(provider, account_id).ok().flatten()
    };
    fetch_antigravity_models_for(profile_dir.as_deref())
}

/// Polls per-account model lists concurrently across all Antigravity accounts so switching
/// to an isolated profile (e.g. Ravi) immediately displays that account's real models
/// (including Claude Sonnet & GPT models that differ from the default account).
pub fn poll_all_account_models(
    accounts: &ProviderAccountsFile,
) -> BTreeMap<String, Vec<crate::AgentModelInfo>> {
    let targets: Vec<String> = accounts
        .list_for("antigravity")
        .into_iter()
        .filter(|a| !a.is_api_key())
        .map(|a| a.id)
        .collect();
    let mut map = BTreeMap::new();
    std::thread::scope(|s| {
        let handles: Vec<_> = targets
            .into_iter()
            .map(|id| {
                let key = format!("antigravity:{id}");
                s.spawn(move || (key, fetch_account_models("antigravity", &id)))
            })
            .collect();
        for h in handles {
            if let Ok((key, Some(models))) = h.join() {
                map.insert(key, models);
            }
        }
    });
    map
}

pub fn register_account_folder_with_inmem(provider: &str, account_id: &str) {
    let Ok(Some(dir)) = provider_account_profile_dir(provider, account_id) else {
        return;
    };
    let client = client_with_timeout(2_500);
    let tok = read_owner_token();
    let url = crate::engine_api::memory::provider_profiles(provider);
    let _ = post_json(
        &client,
        &url,
        json!({ "dir": dir.to_string_lossy() }),
        tok.as_deref(),
    );
}

fn probe_claude_identity_in(dir: &Path) -> Option<AccountIdentity> {
    let raw = fs::read_to_string(dir.join(".credentials.json")).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    let oauth = v.get("claudeAiOauth").unwrap_or(&v);
    let has_token = oauth
        .get("accessToken")
        .or_else(|| oauth.get("access_token"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    let email = oauth
        .get("email")
        .or_else(|| oauth.get("accountEmail"))
        .and_then(Value::as_str)
        .map(String::from);
    let plan = oauth
        .get("subscriptionType")
        .or_else(|| oauth.get("rateLimitTier"))
        .and_then(Value::as_str)
        .map(String::from);
    let org = oauth
        .get("organizationName")
        .and_then(Value::as_str)
        .map(String::from);
    if has_token || email.is_some() || plan.is_some() {
        Some(AccountIdentity {
            signed_in: has_token || email.is_some(),
            email,
            plan,
            org,
        })
    } else {
        None
    }
}

fn probe_codex_identity_in(dir: &Path) -> Option<AccountIdentity> {
    let raw = fs::read_to_string(dir.join("auth.json")).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    let auth_mode = v
        .get("auth_mode")
        .and_then(Value::as_str)
        .map(String::from);
    let has_api_key = v
        .get("OPENAI_API_KEY")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let has_access = v
        .pointer("/tokens/access_token")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    let jwt_claims = v
        .pointer("/tokens/id_token")
        .and_then(Value::as_str)
        .and_then(decode_jwt_payload);

    let email = jwt_claims
        .as_ref()
        .and_then(|c| c.get("email").and_then(Value::as_str))
        .or_else(|| v.get("email").and_then(Value::as_str))
        .map(String::from);
    let plan = jwt_claims
        .as_ref()
        .and_then(|c| {
            c.pointer("/https:~1~1api.openai.com~1auth/chatgpt_plan_type")
                .and_then(Value::as_str)
        })
        .map(|p| format!("ChatGPT {p}"))
        .or(auth_mode);
    let org = jwt_claims
        .as_ref()
        .and_then(|c| {
            c.pointer("/https:~1~1api.openai.com~1auth/organizations/0/title")
                .and_then(Value::as_str)
        })
        .map(String::from);

    if has_access || has_api_key || email.is_some() {
        Some(AccountIdentity {
            signed_in: true,
            email,
            plan,
            org,
        })
    } else {
        None
    }
}

/// Exact port of Watchman's `parse_antigravity_identity` (`account_identity.rs`):
/// supports optional `go-keyring-base64:` wrapper and JWT `id_token` email claims.
fn parse_antigravity_token_identity(raw: &str) -> Option<AccountIdentity> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let decoded_owned;
    let json_text = if let Some(b64) = trimmed.strip_prefix("go-keyring-base64:") {
        let bytes = decode_base64url(b64.trim())?;
        decoded_owned = String::from_utf8(bytes).ok()?;
        decoded_owned.as_str()
    } else {
        trimmed
    };
    let v: Value = serde_json::from_str(json_text).ok()?;
    let tok = v.get("token");
    let jwt_claims = v
        .get("id_token")
        .or_else(|| tok.and_then(|t| t.get("id_token")))
        .and_then(Value::as_str)
        .and_then(decode_jwt_payload);
    let email = v
        .get("id_token_email")
        .or_else(|| v.get("email"))
        .or_else(|| tok.and_then(|t| t.get("id_token_email").or_else(|| t.get("email"))))
        .or_else(|| jwt_claims.as_ref().and_then(|c| c.get("email")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    Some(AccountIdentity {
        signed_in: true,
        email,
        plan: Some("Google".into()),
        org: None,
    })
}

fn probe_antigravity_identity_in(home_dir: &Path) -> Option<AccountIdentity> {
    let cli_dir = home_dir.join(".gemini").join("antigravity-cli");
    let mut token_ident: Option<AccountIdentity> = None;
    let mut token_present = false;
    // Newer `agy` writes `antigravity-oauth-token-unified` (with top-level `id_token_email`);
    // older builds write `antigravity-oauth-token`. Check both and prefer one carrying an email.
    for filename in ["antigravity-oauth-token-unified", "antigravity-oauth-token"] {
        let token_path = cli_dir.join(filename);
        if !token_path.is_file() {
            continue;
        }
        token_present = true;
        if let Ok(raw) = fs::read_to_string(&token_path)
            && let Some(parsed) = parse_antigravity_token_identity(&raw)
        {
            if parsed.email.is_some() {
                return Some(parsed);
            }
            if token_ident.is_none() {
                token_ident = Some(parsed);
            }
        }
    }
    for rel in [".gemini/google_accounts.json", ".gemini/settings.json"] {
        if let Ok(raw) = fs::read_to_string(home_dir.join(rel))
            && let Ok(v) = serde_json::from_str::<Value>(&raw)
        {
            let email = v
                .get("active")
                .or_else(|| v.get("email"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            if email.is_some() || token_present {
                return Some(AccountIdentity {
                    signed_in: true,
                    email,
                    plan: Some("Google".into()),
                    org: None,
                });
            }
        }
    }
    if token_present {
        Some(token_ident.unwrap_or(AccountIdentity {
            signed_in: true,
            email: None,
            plan: Some("Google".into()),
            org: None,
        }))
    } else {
        None
    }
}

fn has_nonempty_env(name: &str) -> bool {
    std::env::var(name).ok().is_some_and(|v| !v.trim().is_empty())
}

fn has_any_file(base: &Path, rels: &[&str]) -> bool {
    rels.iter().any(|r| base.join(r).is_file())
}

/// Parses real `grok models` stdout (`You are not authenticated.`, `* grok-4.6 (default)`, `- grok-4.5`).
pub fn parse_grok_models_output(raw: &str) -> (bool, Vec<(String, String)>) {
    let clean = strip_ansi(raw);
    let authenticated = !clean.to_ascii_lowercase().contains("not authenticated");
    let mut models = Vec::new();
    for line in clean.lines() {
        let trimmed = line.trim();
        let rest = trimmed
            .strip_prefix("* ")
            .or_else(|| trimmed.strip_prefix("- "));
        let Some(rest) = rest else {
            continue;
        };
        let id = rest
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() || models.iter().any(|(v, _)| v == &id) {
            continue;
        }
        let label = format_grok_model_label(&id);
        models.push((id, label));
    }
    (authenticated, models)
}

fn format_grok_model_label(id: &str) -> String {
    id.split('-')
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) if first.is_ascii_alphabetic() => {
                    format!("{}{}", first.to_ascii_uppercase(), chars.as_str())
                }
                _ => part.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Runs the real installed `grok models` CLI command to read live auth status and available models.
pub fn fetch_grok_cli_models() -> Option<(bool, Vec<(String, String)>)> {
    let bin = resolve_harness_executable("grok")?;
    let mut cmd = build_cli_command(&bin, &["models"]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let output = cmd.output().ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let (auth, models) = parse_grok_models_output(&combined);
    if models.is_empty() && !output.status.success() {
        return None;
    }
    Some((auth, models))
}

fn probe_grok_identity_in(home_dir: &Path, is_default: bool) -> Option<AccountIdentity> {
    let has_env = is_default
        && (has_nonempty_env("XAI_API_KEY") || has_nonempty_env("GROK_CODE_XAI_API_KEY"));
    let has_file = has_any_file(
        home_dir,
        &[
            ".grok/auth.json",
            ".grok/credentials.json",
            ".grok/session.json",
            ".grok/oauth.json",
        ],
    );
    if has_env || has_file {
        return Some(AccountIdentity {
            signed_in: true,
            email: None,
            plan: Some(if has_env { "xAI API Key".into() } else { "xAI".into() }),
            org: None,
        });
    }
    if is_default
        && let Some((true, _)) = fetch_grok_cli_models()
    {
        return Some(AccountIdentity {
            signed_in: true,
            email: None,
            plan: Some("xAI".into()),
            org: None,
        });
    }
    None
}

/// Probes real local authentication/credential presence for ALL Watchman CLIs
/// (`claude`, `codex`, `antigravity`, `grok`, `copilot`, `opencode`, `fx`, `hermes`, `pi`, `omp`).
pub fn probe_all_account_identities(
    accounts: &ProviderAccountsFile,
) -> BTreeMap<String, AccountIdentity> {
    let mut out = BTreeMap::new();
    let Some(home) = user_home() else {
        return out;
    };

    // 1. Multi-account providers (Claude, Codex, Antigravity, Grok Build — default + every isolated account)
    for provider in PROVIDER_ACCOUNT_PROVIDERS {
        for acc in accounts.list_for(provider) {
            let is_default = acc.is_default_profile();
            let dir = if is_default {
                match provider {
                    "claude" => home.join(".claude"),
                    "codex" => home.join(".codex"),
                    "antigravity" | "grok" => home.clone(),
                    _ => continue,
                }
            } else {
                match provider_account_profile_dir(provider, &acc.id) {
                    Ok(Some(d)) => d,
                    _ => continue,
                }
            };
            let ident = match provider {
                "claude" => probe_claude_identity_in(&dir),
                "codex" => probe_codex_identity_in(&dir),
                "antigravity" => probe_antigravity_identity_in(&dir),
                "grok" => probe_grok_identity_in(&dir, is_default),
                _ => None,
            };
            if let Some(id) = ident {
                out.insert(format!("{provider}:{}", acc.id), id);
            }
        }
    }

    // 2. GitHub Copilot (`~/.copilot/config.json`, `~/.config/github-copilot/hosts.json`, `gh/hosts.yml`, `GITHUB_TOKEN`/`GH_TOKEN`)
    let copilot_ok = has_nonempty_env("GITHUB_TOKEN")
        || has_nonempty_env("GH_TOKEN")
        || has_nonempty_env("COPILOT_GITHUB_TOKEN")
        || has_any_file(
            &home,
            &[
                ".copilot/config.json",
                ".config/github-copilot/hosts.json",
                ".config/github-copilot/apps.json",
                ".config/gh/hosts.yml",
                "AppData/Local/github-copilot/hosts.json",
                "AppData/Local/github-copilot/apps.json",
                "AppData/Roaming/GitHub CLI/hosts.yml",
            ],
        );
    if copilot_ok {
        out.insert(
            "copilot:default".into(),
            AccountIdentity {
                signed_in: true,
                email: None,
                plan: Some("GitHub Copilot".into()),
                org: None,
            },
        );
    }

    // 3. OpenCode (`~/.config/opencode/opencode.json` or `~/.local/share/opencode/auth.json`)
    if has_any_file(
        &home,
        &[
            ".config/opencode/opencode.json",
            ".local/share/opencode/auth.json",
            "AppData/Local/opencode/auth.json",
        ],
    ) {
        out.insert(
            "opencode:default".into(),
            AccountIdentity {
                signed_in: true,
                email: None,
                plan: Some("OpenCode".into()),
                org: None,
            },
        );
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probes_antigravity_unified_token_email_without_legacy_file() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-agy-unified-ident-{}",
            std::process::id()
        ));
        let cli_dir = dir.join(".gemini").join("antigravity-cli");
        fs::create_dir_all(&cli_dir).unwrap();
        fs::write(
            cli_dir.join("antigravity-oauth-token-unified"),
            r#"{"token":{"access_token":"tok","token_type":"Bearer"},"auth_method":"oauth","unified":true,"id_token_email":"ravi@example.com"}"#,
        )
        .unwrap();

        let ident = probe_antigravity_identity_in(&dir).expect("should detect unified token");
        assert!(ident.signed_in);
        assert_eq!(ident.email.as_deref(), Some("ravi@example.com"));
        assert_eq!(ident.plan.as_deref(), Some("Google"));

        let _ = fs::remove_dir_all(&dir);
    }

    /// `apply_isolated_account_env` must pre-create isolated profile directories across
    /// all CLI providers (Claude, Codex, Antigravity, Grok, and generic providers) before
    /// spawning any subprocess.
    /// Topic: tests
    #[test]
    fn precreates_isolated_profile_dirs_for_all_providers() {
        let base = std::env::temp_dir().join(format!(
            "watchman-multi-prov-prof-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);

        let claude = base.join("claude");
        let mut cmd = Command::new("claude");
        apply_isolated_account_env(&mut cmd, "claude", Some(&claude));
        assert!(claude.join("projects").is_dir());

        let codex = base.join("codex");
        let mut cmd = Command::new("codex");
        apply_isolated_account_env(&mut cmd, "codex", Some(&codex));
        assert!(codex.join("sessions").is_dir());

        let agy = base.join("antigravity");
        let mut cmd = Command::new("agy");
        apply_isolated_account_env(&mut cmd, "antigravity", Some(&agy));
        assert!(agy.join(".gemini").join("antigravity-cli").is_dir());
        assert!(agy.join(".gemini").join("config").join("projects").is_dir());
        assert!(agy.join(".gemini").join("projects").is_dir());

        let grok = base.join("grok");
        let mut cmd = Command::new("grok");
        apply_isolated_account_env(&mut cmd, "grok", Some(&grok));
        assert!(grok.join(".config").is_dir());
        assert!(grok.join(".grok").is_dir());

        let copilot = base.join("copilot");
        let mut cmd = Command::new("copilot");
        apply_isolated_account_env(&mut cmd, "copilot", Some(&copilot));
        assert!(copilot.is_dir());

        let _ = fs::remove_dir_all(&base);
    }
}

