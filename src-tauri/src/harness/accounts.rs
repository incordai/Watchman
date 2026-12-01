// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use super::account_id::{
    is_meta_link_or_reparse, provider_account_dir, provider_account_path, validate_provider_account,
    DEFAULT_PROVIDER_ACCOUNT_ID,
};
use super::{HarnessAccount, HarnessHost};

const ACCOUNTS_REGISTRY_FILE: &str = "provider-accounts.json";
const ACCOUNT_PROVIDERS: [&str; 3] = ["claude", "codex", "antigravity"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderAccountRecord {
    pub id: String,
    pub provider: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderAccountsFile {
    #[serde(default)]
    pub accounts: BTreeMap<String, Vec<ProviderAccountRecord>>,
    #[serde(default)]
    pub defaults: BTreeMap<String, String>,
    #[serde(default)]
    pub selections: BTreeMap<String, BTreeMap<String, String>>,
}

/// Loads `<app_data_dir>/provider-accounts.json` and reconciles it with any existing
/// `<app_data_dir>/provider-accounts/<provider>/<account-id>` profile folders on disk.
/// Ensures multi-account profiles (Claude, Codex, Antigravity) survive app reinstalls
/// and WebKit localStorage resets without ever being lost.
pub(crate) fn load_and_reconcile_accounts(app_data_dir: &Path) -> Result<ProviderAccountsFile, String> {
    let file_path = app_data_dir.join(ACCOUNTS_REGISTRY_FILE);
    let mut state: ProviderAccountsFile = match std::fs::read_to_string(&file_path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => ProviderAccountsFile::default(),
        Err(err) => return Err(format!("Could not read {}: {err}", file_path.display())),
    };

    let mut recovered_any = false;
    let profiles_root = app_data_dir.join("provider-accounts");
    for provider in ACCOUNT_PROVIDERS {
        let provider_dir = profiles_root.join(provider);
        let Ok(entries) = std::fs::read_dir(&provider_dir) else {
            continue;
        };
        let mut disk_ids: Vec<String> = entries
            .flatten()
            .filter_map(|entry| {
                let meta = std::fs::symlink_metadata(entry.path()).ok()?;
                if !meta.is_dir() || is_meta_link_or_reparse(&meta) {
                    return None;
                }
                let id = entry.file_name().to_string_lossy().into_owned();
                if id == DEFAULT_PROVIDER_ACCOUNT_ID {
                    return None;
                }
                validate_provider_account(provider, &id).ok()?;
                Some(id)
            })
            .collect();
        disk_ids.sort();

        if disk_ids.is_empty() {
            continue;
        }
        let list = state.accounts.entry(provider.to_string()).or_default();
        for id in disk_ids {
            if list.iter().any(|existing| existing.id == id) {
                continue;
            }
            let next_num = list
                .iter()
                .filter(|existing| existing.id != DEFAULT_PROVIDER_ACCOUNT_ID)
                .count()
                + 2;
            list.push(ProviderAccountRecord {
                id,
                provider: provider.to_string(),
                label: format!("Account {next_num}"),
                auth: None,
            });
            recovered_any = true;
        }
    }

    if recovered_any {
        let _ = save_accounts_file(app_data_dir, &state);
    }
    Ok(state)
}

pub(crate) fn save_accounts_file(
    app_data_dir: &Path,
    state: &ProviderAccountsFile,
) -> Result<(), String> {
    std::fs::create_dir_all(app_data_dir)
        .map_err(|err| format!("Could not create {}: {err}", app_data_dir.display()))?;
    let file_path = app_data_dir.join(ACCOUNTS_REGISTRY_FILE);
    let tmp_path = app_data_dir.join(format!("{ACCOUNTS_REGISTRY_FILE}.tmp"));
    let json = serde_json::to_string_pretty(state)
        .map_err(|err| format!("Could not serialize provider accounts: {err}"))?;
    std::fs::write(&tmp_path, format!("{json}\n"))
        .map_err(|err| format!("Could not write {}: {err}", tmp_path.display()))?;
    std::fs::rename(&tmp_path, &file_path).or_else(|_| {
        let res = std::fs::write(&file_path, format!("{json}\n"));
        let _ = std::fs::remove_file(&tmp_path);
        res.map_err(|err| format!("Could not save {}: {err}", file_path.display()))
    })
}

#[tauri::command(async)]
pub fn provider_accounts_load(app: AppHandle) -> Result<ProviderAccountsFile, String> {
    let dir = app.path().app_data_dir().map_err(|err| err.to_string())?;
    load_and_reconcile_accounts(&dir)
}

#[tauri::command(async)]
pub fn provider_accounts_save(
    app: AppHandle,
    state: ProviderAccountsFile,
) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|err| err.to_string())?;
    save_accounts_file(&dir, &state)
}

#[tauri::command(async)]
pub fn provider_account_remove(
    app: AppHandle,
    host: State<'_, HarnessHost>,
    provider: String,
    account_id: String,
) -> Result<(), String> {
    let dir = provider_account_path(&app, &provider, &account_id)?;
    host.kill_account(&provider, &account_id);

    #[cfg(target_os = "macos")]
    if provider == "claude" {
        crate::rate_limits::delete_claude_keychain_credentials(&dir)?;
    }
    // An API-key account's key lives in the OS store, not in the profile.
    // (Codex keeps its own in the profile's auth.json, removed below.)
    if provider == "claude" {
        crate::provider_keys::delete_account_key(&provider, &account_id)?;
    }

    if provider == "antigravity" {
        if let Ok(chat_home) =
            crate::memory_engine::chat_board::agy_account_chat_home(&app, &account_id)
        {
            remove_profile_dir("antigravity", &chat_home)?;
        }
    }

    remove_profile_dir(&provider, &dir)
}

/// Safely remove an account profile directory. For `"antigravity"`, every
/// symlink and Windows NTFS directory junction inside `dir` (such as
/// `.gemini/config`, `.ssh`, `.gitconfig`, or a chat home's `.gemini/antigravity-cli`)
/// is detached BEFORE calling `remove_dir_all`, so deletion can NEVER traverse
/// into the user's real host home directories.
pub(crate) fn remove_profile_dir(provider: &str, dir: &Path) -> Result<(), String> {
    let metadata = match std::fs::symlink_metadata(dir) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(format!(
                "Could not inspect the {provider} account directory {}: {error}",
                dir.display()
            ));
        }
    };
    if is_meta_link_or_reparse(&metadata) || metadata.is_file() {
        return unlink_entry(dir, &metadata).map_err(|error| {
            format!(
                "Could not remove the {provider} account directory {}: {error}",
                dir.display()
            )
        });
    }
    if provider == "antigravity" {
        detach_links_recursively(dir).map_err(|error| {
            format!(
                "Could not detach shared links in the {provider} account directory {}: {error}",
                dir.display()
            )
        })?;
    }
    std::fs::remove_dir_all(dir).map_err(|error| {
        format!(
            "Could not remove the {provider} account directory {}: {error}",
            dir.display()
        )
    })
}

/// Walk `dir` without following symlinks or Windows reparse points (junctions),
/// detaching every link entry encountered so a subsequent `remove_dir_all` can
/// never touch linked targets outside `dir`.
fn detach_links_recursively(dir: &Path) -> std::io::Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        let meta = match std::fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if is_meta_link_or_reparse(&meta) {
            unlink_entry(&path, &meta)?;
        } else if meta.is_dir() {
            detach_links_recursively(&path)?;
        }
    }
    Ok(())
}

fn unlink_entry(path: &Path, meta: &std::fs::Metadata) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x0010;
        if (meta.file_attributes() & FILE_ATTRIBUTE_DIRECTORY) != 0 {
            // On Windows, `remove_dir` removes a directory junction or directory
            // symlink itself without touching its target's contents.
            return std::fs::remove_dir(path);
        }
        std::fs::remove_file(path)
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        std::fs::remove_file(path)
    }
}

/// Environment overrides that isolate an Antigravity (`agy`) process to `dir`.
pub(crate) fn antigravity_account_env(dir: &Path) -> Vec<(&'static str, String)> {
    let home = dir.to_string_lossy().into_owned();
    #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
    let mut env = vec![
        ("HOME", home.clone()),
        ("USERPROFILE", home),
        ("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1".to_string()),
    ];
    #[cfg(target_os = "linux")]
    env.push(("DBUS_SESSION_BUS_ADDRESS", String::new()));
    env
}

pub(super) fn apply_provider_account(
    app: &AppHandle,
    cmd: &mut Command,
    account: Option<&HarnessAccount>,
) -> Result<(), String> {
    let Some(account) = account else {
        return Ok(());
    };
    let Some(dir) = provider_account_dir(app, &account.provider, Some(&account.id))? else {
        return Ok(());
    };
    let api_key = account_api_key(&account.provider, &account.id);
    apply_account_env(cmd, &account.provider, &dir, api_key.as_deref());
    Ok(())
}

/// The key a Claude API-key account runs on. Codex keeps its own in the
/// profile, so it has none here. A store that can't be read leaves the
/// account on its profile's sign-in, and says so.
fn account_api_key(provider: &str, account_id: &str) -> Option<String> {
    if provider != "claude" {
        return None;
    }
    crate::provider_keys::account_key(provider, account_id).unwrap_or_else(|e| {
        eprintln!("[watchman] couldn't read the API key for this Claude account: {e}");
        None
    })
}

/// Point a provider CLI at an account profile. `api_key` is the account's own
/// key (Claude API-key accounts): it goes in after the inherited credentials
/// are stripped, so it is the only one Claude sees.
fn apply_account_env(cmd: &mut Command, provider: &str, dir: &Path, api_key: Option<&str>) {
    match provider {
        "claude" => {
            // Claude scopes both its ordinary config and its macOS Keychain
            // credential to these exact strings. Setting both keeps profiles
            // isolated on every supported platform.
            cmd.env("CLAUDE_CONFIG_DIR", dir)
                .env("CLAUDE_SECURESTORAGE_CONFIG_DIR", dir)
                .env_remove("ANTHROPIC_API_KEY")
                .env_remove("ANTHROPIC_AUTH_TOKEN")
                .env_remove("CLAUDE_CODE_OAUTH_TOKEN");
            if let Some(key) = api_key {
                cmd.env("ANTHROPIC_API_KEY", key);
            }
        }
        "codex" => {
            cmd.env("CODEX_HOME", dir)
                .env_remove("OPENAI_API_KEY")
                .env_remove("CODEX_API_KEY")
                .env_remove("CODEX_ACCESS_TOKEN");
        }
        "antigravity" => {
            cmd.env("HOME", dir)
                .env("USERPROFILE", dir)
                .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
            #[cfg(target_os = "linux")]
            cmd.env("DBUS_SESSION_BUS_ADDRESS", "");
        }
        _ => unreachable!("provider_account_dir validates the provider"),
    }
}

#[cfg(test)]
mod provider_account_env_tests {
    use super::*;
    use crate::harness::env::prepare_child;
    use crate::harness::resolve::resolve_claude;
    use std::ffi::OsStr;
    use std::process::Stdio;

    /// `Some(None)`: removed; `Some(Some(v))`: set; `None`: left alone.
    fn env_of<'a>(cmd: &'a Command, name: &str) -> Option<Option<&'a OsStr>> {
        cmd.get_envs()
            .find(|(key, _)| *key == OsStr::new(name))
            .map(|(_, value)| value)
    }

    fn placeholder_key() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        format!("probe-{nanos}")
    }

    #[test]
    fn provider_accounts_file_survives_and_recovers_disk_profiles() {
        let base = std::env::temp_dir().join(format!(
            "watchman-acct-registry-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let agy_dir = base.join("provider-accounts").join("antigravity");
        std::fs::create_dir_all(agy_dir.join("account-aaa")).unwrap();
        std::fs::create_dir_all(agy_dir.join("account-bbb")).unwrap();

        // Even with no JSON file yet (simulating wiped WebKit localStorage on macOS reinstall),
        // existing isolated profile directories on disk are automatically recovered and persisted.
        let loaded = load_and_reconcile_accounts(&base).unwrap();
        let agy = loaded.accounts.get("antigravity").expect("antigravity recovered");
        assert_eq!(agy.len(), 2);
        assert_eq!(agy[0].id, "account-aaa");
        assert_eq!(agy[1].id, "account-bbb");
        assert!(base.join(ACCOUNTS_REGISTRY_FILE).exists());

        // Custom labels saved to disk are preserved and never duplicated on reload.
        let mut custom = loaded;
        custom.accounts.get_mut("antigravity").unwrap()[0].label = "Work Agy".to_string();
        custom.defaults.insert("antigravity".to_string(), "account-aaa".to_string());
        save_accounts_file(&base, &custom).unwrap();

        let reloaded = load_and_reconcile_accounts(&base).unwrap();
        let agy2 = reloaded.accounts.get("antigravity").unwrap();
        assert_eq!(agy2.len(), 2);
        assert_eq!(agy2[0].label, "Work Agy");
        assert_eq!(reloaded.defaults.get("antigravity").map(String::as_str), Some("account-aaa"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn claude_gets_an_api_key_only_when_the_account_has_one() {
        let dir = Path::new("profile");
        let mut subscription = Command::new("claude");
        apply_account_env(&mut subscription, "claude", dir, None);
        // Stripped and never set: the profile's own sign-in is all it sees.
        assert_eq!(env_of(&subscription, "ANTHROPIC_API_KEY"), Some(None));
        assert_eq!(
            env_of(&subscription, "CLAUDE_CONFIG_DIR"),
            Some(Some(dir.as_os_str()))
        );

        let key = placeholder_key();
        let mut api = Command::new("claude");
        apply_account_env(&mut api, "claude", dir, Some(&key));
        assert_eq!(
            env_of(&api, "ANTHROPIC_API_KEY"),
            Some(Some(OsStr::new(&key)))
        );
        assert_eq!(env_of(&api, "ANTHROPIC_AUTH_TOKEN"), Some(None));
        assert_eq!(env_of(&api, "CLAUDE_CODE_OAUTH_TOKEN"), Some(None));
        assert_eq!(
            env_of(&api, "CLAUDE_CONFIG_DIR"),
            Some(Some(dir.as_os_str()))
        );
    }

    #[test]
    fn codex_accounts_never_get_a_key_from_the_environment() {
        let mut cmd = Command::new("codex");
        apply_account_env(
            &mut cmd,
            "codex",
            Path::new("profile"),
            Some(&placeholder_key()),
        );
        assert_eq!(env_of(&cmd, "OPENAI_API_KEY"), Some(None));
        assert_eq!(env_of(&cmd, "CODEX_API_KEY"), Some(None));
        assert_eq!(env_of(&cmd, "ANTHROPIC_API_KEY"), None);
        assert_eq!(account_api_key("codex", "account-1"), None);
    }

    #[test]
    fn antigravity_account_env_isolates_home_and_forces_file_token_storage() {
        let dir = Path::new("agy-profile");
        let mut cmd = Command::new("agy");
        apply_account_env(&mut cmd, "antigravity", dir, None);
        assert_eq!(env_of(&cmd, "HOME"), Some(Some(dir.as_os_str())));
        assert_eq!(env_of(&cmd, "USERPROFILE"), Some(Some(dir.as_os_str())));
        assert_eq!(
            env_of(&cmd, "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"),
            Some(Some(OsStr::new("1")))
        );
        #[cfg(target_os = "linux")]
        assert_eq!(
            env_of(&cmd, "DBUS_SESSION_BUS_ADDRESS"),
            Some(Some(OsStr::new("")))
        );
        assert_eq!(account_api_key("antigravity", "account-1"), None);
    }

    #[test]
    fn removing_antigravity_profile_preserves_linked_host_files() {
        let base = std::env::temp_dir().join(format!(
            "watchman-agy-remove-safety-{}",
            uuid::Uuid::new_v4()
        ));
        let host = base.join("host");
        let profile = base.join("profile");

        let host_config_file = host.join(".gemini").join("config").join("sentinel.json");
        let host_ssh_file = host.join(".ssh").join("sentinel_key");
        let host_gitconfig = host.join(".gitconfig");

        std::fs::create_dir_all(host_config_file.parent().unwrap()).unwrap();
        std::fs::create_dir_all(host_ssh_file.parent().unwrap()).unwrap();
        std::fs::write(&host_config_file, "host-config-sentinel").unwrap();
        std::fs::write(&host_ssh_file, "host-ssh-sentinel").unwrap();
        std::fs::write(&host_gitconfig, "host-gitconfig-sentinel").unwrap();

        crate::harness::account_id::prepare_antigravity_profile(&profile, &host).unwrap();
        std::fs::write(
            profile
                .join(".gemini")
                .join("antigravity-cli")
                .join("antigravity-oauth-token"),
            "account-secret-token",
        )
        .unwrap();

        remove_profile_dir("antigravity", &profile).unwrap();

        assert!(!profile.exists(), "profile directory must be removed");
        assert_eq!(
            std::fs::read_to_string(&host_config_file).unwrap(),
            "host-config-sentinel",
            "host .gemini/config sentinel file must survive profile removal"
        );
        assert_eq!(
            std::fs::read_to_string(&host_ssh_file).unwrap(),
            "host-ssh-sentinel",
            "host .ssh sentinel file must survive profile removal"
        );
        assert_eq!(
            std::fs::read_to_string(&host_gitconfig).unwrap(),
            "host-gitconfig-sentinel",
            "host .gitconfig sentinel file must survive profile removal"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Live: a placeholder key stored for a throwaway account reaches Claude
    /// through the same lookup and env a spawn uses, and Claude rejects it as
    /// an invalid API key — so the key, not a sign-in, is what it ran on.
    /// Opt-in (`-- --ignored`); calls the Anthropic API with the placeholder.
    #[test]
    #[ignore = "live: needs the Claude Code CLI installed; calls its API with a placeholder key"]
    fn a_stored_account_key_reaches_claude() {
        let claude = resolve_claude().expect("claude installed");
        let id = format!("account-probe-{}", std::process::id());
        let dir =
            std::env::temp_dir().join(format!("watchman-claude-apikey-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::provider_keys::provider_account_key_set(
            "claude".into(),
            id.clone(),
            placeholder_key(),
        )
        .expect("save");

        let mut cmd = Command::new(&claude);
        cmd.args(["-p", "hi", "--output-format", "json"])
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare_child(&mut cmd, &claude.to_string_lossy());
        let api_key = account_api_key("claude", &id);
        let had_key = api_key.is_some();
        apply_account_env(&mut cmd, "claude", &dir, api_key.as_deref());
        let out = cmd.output();

        crate::provider_keys::delete_account_key("claude", &id).expect("remove");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(had_key, "the stored key was read back for the spawn");
        let out = out.expect("claude ran");
        let stdout = String::from_utf8_lossy(&out.stdout);
        let reply: serde_json::Value = serde_json::from_str(stdout.trim()).expect("json reply");
        println!(
            "claude -> is_error: {}, result: {}",
            reply["is_error"], reply["result"]
        );
        assert_eq!(reply["is_error"], true);
        assert!(
            reply["result"]
                .as_str()
                .unwrap_or("")
                .contains("Invalid API key")
        );
        assert!(!crate::provider_keys::provider_account_key_status("claude".into(), id).unwrap());
    }
}
