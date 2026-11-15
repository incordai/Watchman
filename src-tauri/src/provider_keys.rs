//! API keys saved for provider CLIs (Settings › Providers › API keys).
//!
//! Kept in the OS credential store — Credential Manager on Windows, Keychain on
//! macOS, the Secret Service on Linux — never in a settings file. A key is
//! written and removed from the UI but never read back to it: the UI only
//! learns whether one is set. It reaches exactly one place, the environment of
//! the CLI that uses it, when Watchman starts that CLI (see `apply`).
//!
//! Only the variables a provider actually reads can be stored, so this can't
//! be used to plant arbitrary environment variables in a child process. Claude
//! Code and Codex are deliberately absent: an `ANTHROPIC_API_KEY` in Claude's
//! environment would switch it from the user's subscription to API billing
//! (`apply_provider_account` strips it for the same reason).
//!
//! The one exception is an account the user chose to run on an API key
//! (Settings › Providers › Accounts): its key is kept here under that
//! account's own name and reaches only that account's Claude (see
//! `account_key`). Codex API-key accounts keep their key in Codex's own
//! profile, so nothing is stored here for them.
//!
//! Chat Research's paid web search keeps its keys here too, under
//! `search-<provider>` (Settings › Research › Web search). No CLI reads them:
//! `web_search_api.rs` reads one (`saved_key`) to make the request itself.

use std::process::Command;
use std::sync::{LazyLock, Mutex};

use keyring_core::{Entry, Error};
use serde::Serialize;

const SERVICE: &str = "Watchman provider keys";
/// Longer than any real API key; a bound on what the store is asked to hold.
const MAX_VALUE_LEN: usize = 8192;

static STORE: LazyLock<Result<(), String>> = LazyLock::new(init_store);

/// Every read, write and delete goes through this. Windows Credential Manager
/// loses writes made concurrently from several threads of one process: a
/// `set_password` that returned Ok could read back as no entry (seen in about
/// 1 of 160 writes across 8 threads). Commands run on the blocking pool, so
/// without this two key saves, or a save beside a spawn's read, can overlap.
static STORE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn locked<T>(op: impl FnOnce() -> T) -> T {
    // The guard protects no data, so a panic under it leaves nothing torn.
    let _guard = STORE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    op()
}

/// Save `value` and confirm the store kept it, so a lost write is reported
/// rather than shown as saved.
pub(crate) fn save(entry: &Entry, value: &str) -> Result<(), String> {
    locked(|| {
        entry
            .set_password(value)
            .map_err(|e| format!("Couldn't save the key: {e}"))?;
        match entry.get_password() {
            Ok(read) if read == value => Ok(()),
            Ok(_) | Err(Error::NoEntry) => Err(
                "Couldn't save the key: the system credential store did not keep it. Try again."
                    .into(),
            ),
            Err(e) => Err(format!("Couldn't confirm the key was saved: {e}")),
        }
    })
}

/// The platform's credential store as keyring-core's default, set up once.
/// Mirrors the `keyring` crate's own `v1` store setup (keyring 4.2.0).
fn init_store() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let store = windows_native_keyring_store::Store::new();
    #[cfg(target_os = "macos")]
    let store = apple_native_keyring_store::keychain::Store::new();
    #[cfg(target_os = "linux")]
    let store = zbus_secret_service_keyring_store::Store::new();
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        let store =
            store.map_err(|e| format!("The system credential store is unavailable: {e}"))?;
        keyring_core::set_default_store(store);
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    Err("This platform has no credential store Watchman can keep keys in.".to_string())
}

/// The variables `provider` reads its API keys from.
fn key_names(provider: &str) -> Result<Vec<String>, String> {
    let names = match provider {
        // Incord Code names its own: `key_env` of each `api_models` entry.
        "incode" => incode_key_envs()?,
        // What `apply_fx_env` / `apply_grok_env` already forward from the shell.
        "fx" => vec!["AI_GATEWAY_API_KEY".to_string()],
        "grok" => vec!["XAI_API_KEY".to_string()],
        // Chat Research's paid web search (`web_search_api.rs`): read there
        // for the request only; `apply` never runs for these, as no CLI is named so.
        other if other.starts_with("search-") => {
            let provider = other
                .strip_prefix("search-")
                .and_then(|id| crate::web_search_api::Provider::parse(id).ok())
                .ok_or_else(|| format!("{other} does not take API keys here."))?;
            let mut names = vec![provider.key_name().to_string()];
            if provider == crate::web_search_api::Provider::Google {
                names.push(crate::web_search_api::GOOGLE_ENGINE_ID.to_string());
            }
            names
        }
        // The research APIs a coding agent reads (`research_api.rs`): read
        // there for the request only, like the web search keys.
        other if other.starts_with("research-") => {
            let name = other
                .strip_prefix("research-")
                .and_then(|id| crate::research_api::Api::parse(id).ok())
                .and_then(crate::research_api::Api::key_name)
                .ok_or_else(|| format!("{other} does not take API keys here."))?;
            vec![name.to_string()]
        }
        other => return Err(format!("{other} does not take API keys here.")),
    };
    Ok(names)
}

/// `key_env` names from Incord Code's `admin.json` (`INCODE_DIR`, else
/// `~/.incode`). No file means no API models configured, so no keys to ask for.
fn incode_key_envs() -> Result<Vec<String>, String> {
    let dir = std::env::var_os("INCODE_DIR")
        .map(std::path::PathBuf::from)
        .or_else(|| crate::dirs_home().map(|home| std::path::PathBuf::from(home).join(".incode")));
    let Some(path) = dir.map(|dir| dir.join("admin.json")) else {
        return Ok(Vec::new());
    };
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Couldn't read {}: {e}", path.display())),
    };
    let admin: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("{} is not valid JSON: {e}", path.display()))?;
    let mut names: Vec<String> = Vec::new();
    for model in admin
        .get("api_models")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
    {
        if let Some(name) = model.get("key_env").and_then(|v| v.as_str()).map(str::trim) {
            if is_env_name(name) && !names.iter().any(|n| n == name) {
                names.push(name.to_string());
            }
        }
    }
    Ok(names)
}

/// An environment variable name as providers spell them: `ABC_DEF_1`.
fn is_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_uppercase())
        && name.len() <= 64
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

fn entry(provider: &str, name: &str) -> Result<Entry, String> {
    credential(SERVICE, &format!("{provider}:{name}"))
}

/// Whether the platform's credential store could be set up at all. When it
/// can't, nothing can have been saved in it during this run or any other.
pub(crate) fn store_available() -> bool {
    STORE.is_ok()
}

/// An entry in the OS credential store, for any secret Watchman keeps there
/// (the cloud sign-in uses it too, `cloud_session.rs`). Read, write and
/// delete it through [`locked`].
pub(crate) fn credential(service: &str, user: &str) -> Result<Entry, String> {
    STORE.as_ref().map_err(Clone::clone)?;
    Entry::new(service, user).map_err(|e| e.to_string())
}

/// `name` if `provider` reads it, else why not.
fn allowed(provider: &str, name: &str) -> Result<(), String> {
    if key_names(provider)?.iter().any(|n| n == name) {
        Ok(())
    } else {
        Err(format!("{provider} does not read {name}."))
    }
}

/// A key saved for `provider` under `name`, for Rust code that makes the call
/// itself (`web_search_api.rs`); refused for a name the provider doesn't read.
pub(crate) fn saved_key(provider: &str, name: &str) -> Result<Option<String>, String> {
    allowed(provider, name)?;
    stored(provider, name)
}

fn stored(provider: &str, name: &str) -> Result<Option<String>, String> {
    let entry = entry(provider, name)?;
    match locked(|| entry.get_password()) {
        Ok(value) => Ok(Some(value)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[derive(Serialize)]
pub struct ProviderKeyStatus {
    name: String,
    set: bool,
}

/// Which of `provider`'s key variables have a saved key. Never the keys.
#[tauri::command(async)]
pub fn provider_keys_status(provider: String) -> Result<Vec<ProviderKeyStatus>, String> {
    key_names(&provider)?
        .into_iter()
        .map(|name| {
            let set = stored(&provider, &name)?.is_some();
            Ok(ProviderKeyStatus { name, set })
        })
        .collect()
}

/// `value` trimmed, if it can be an API key at all.
pub(crate) fn clean_key(value: &str) -> Result<&str, String> {
    let value = value.trim();
    if value.is_empty() {
        return Err("The key is empty.".into());
    }
    if value.len() > MAX_VALUE_LEN || value.contains(['\r', '\n', '\0']) {
        return Err(
            "That doesn't look like an API key: it is too long or spans several lines.".into(),
        );
    }
    Ok(value)
}

#[tauri::command(async)]
pub fn provider_key_set(provider: String, name: String, value: String) -> Result<(), String> {
    allowed(&provider, &name)?;
    let value = clean_key(&value)?;
    save(&entry(&provider, &name)?, value)
}

#[tauri::command(async)]
pub fn provider_key_delete(provider: String, name: String) -> Result<(), String> {
    allowed(&provider, &name)?;
    let entry = entry(&provider, &name)?;
    match locked(|| entry.delete_credential()) {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Couldn't remove the key: {e}")),
    }
}

/// The store entry for one account's API key. Only Claude accounts keep one
/// here; Codex keeps an account's key in that account's own profile.
fn account_entry(provider: &str, account_id: &str) -> Result<Entry, String> {
    crate::harness::validate_provider_account(provider, account_id)?;
    if provider != "claude" {
        return Err(format!(
            "{provider} keeps an account's API key in its own profile."
        ));
    }
    STORE.as_ref().map_err(Clone::clone)?;
    Entry::new(SERVICE, &format!("account:{provider}:{account_id}")).map_err(|e| e.to_string())
}

/// The API key saved for this account, if it runs on one.
pub(crate) fn account_key(provider: &str, account_id: &str) -> Result<Option<String>, String> {
    let entry = account_entry(provider, account_id)?;
    match locked(|| entry.get_password()) {
        Ok(value) => Ok(Some(value)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command(async)]
pub fn provider_account_key_set(
    provider: String,
    account_id: String,
    key: String,
) -> Result<(), String> {
    let key = clean_key(&key)?;
    save(&account_entry(&provider, &account_id)?, key)
}

/// Whether this account has a saved key. Never the key.
#[tauri::command(async)]
pub fn provider_account_key_status(provider: String, account_id: String) -> Result<bool, String> {
    Ok(account_key(&provider, &account_id)?.is_some())
}

#[tauri::command(async)]
pub fn provider_account_key_delete(provider: String, account_id: String) -> Result<(), String> {
    delete_account_key(&provider, &account_id)
}

/// Remove this account's saved key; none saved is not an error. When the
/// store itself is unavailable nothing can be read from it into a child
/// either, so removing the account is not blocked on it.
pub(crate) fn delete_account_key(provider: &str, account_id: &str) -> Result<(), String> {
    crate::harness::validate_provider_account(provider, account_id)?;
    if STORE.is_err() {
        return Ok(());
    }
    let entry = account_entry(provider, account_id)?;
    match locked(|| entry.delete_credential()) {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Couldn't remove this account's API key: {e}")),
    }
}

/// Put `provider`'s saved keys into the environment of its CLI. A saved key
/// wins over one inherited from the shell: it is the one chosen in Watchman.
/// A store that can't be read leaves the environment as it was, and says so.
pub(crate) fn apply(cmd: &mut Command, provider: &str) {
    let names = match key_names(provider) {
        Ok(names) => names,
        Err(_) => return,
    };
    for name in names {
        match stored(provider, &name) {
            Ok(Some(value)) => {
                cmd.env(&name, value);
            }
            Ok(None) => {}
            Err(e) => eprintln!("[watchman] couldn't read the saved {name} for {provider}: {e}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_real_env_names_pass() {
        for ok in ["ANTHROPIC_API_KEY", "ZAI_API_KEY", "X1", "INCORD_KEY"] {
            assert!(is_env_name(ok), "{ok}");
        }
        for bad in [
            "",
            "lower_key",
            "1ABC",
            "A B",
            "A-B",
            "PATH=x",
            &"A".repeat(65),
        ] {
            assert!(!is_env_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn claude_and_codex_take_no_keys_here() {
        // Their keys would switch a subscription sign-in to API billing.
        assert!(key_names("claude").is_err());
        assert!(key_names("codex").is_err());
        assert_eq!(key_names("grok").unwrap(), ["XAI_API_KEY"]);
    }

    #[test]
    fn web_search_providers_keep_their_keys_here_too() {
        assert_eq!(key_names("search-exa").unwrap(), ["EXA_API_KEY"]);
        assert_eq!(
            key_names("search-google").unwrap(),
            ["GOOGLE_SEARCH_API_KEY", "GOOGLE_SEARCH_ENGINE_ID"]
        );
        assert!(key_names("search-nope").is_err());
        assert!(allowed("search-brave", "XAI_API_KEY").is_err());
    }

    /// Fails if the research keys Settings › Research saves (`research_api.rs`)
    /// stop being storable, or a source with no key, or another name, can be.
    #[test]
    fn research_sources_keep_their_two_keys_here() {
        assert_eq!(key_names("research-semantic-scholar").unwrap(), ["SEMANTIC_SCHOLAR_API_KEY"]);
        assert_eq!(key_names("research-openalex").unwrap(), ["OPENALEX_API_KEY"]);
        for keyless in ["research-arxiv", "research-npm", "research-github-repos", "research-nope"] {
            assert!(key_names(keyless).is_err(), "{keyless}");
        }
        assert!(allowed("research-openalex", "SEMANTIC_SCHOLAR_API_KEY").is_err());
    }

    /// Against the real OS store: save, hand to a child, read back, remove.
    /// Opt-in (`cargo test --lib provider_keys -- --ignored`) — it writes a
    /// dummy credential for the duration of the test.
    #[test]
    #[ignore = "writes a dummy key to the real OS credential store"]
    fn a_saved_key_reaches_only_the_child_and_is_removed() {
        let dummy = "watchman-test-not-a-real-key";
        provider_key_set("grok".into(), "XAI_API_KEY".into(), dummy.into()).expect("save");
        assert!(provider_keys_status("grok".into())
            .unwrap()
            .iter()
            .any(|s| s.name == "XAI_API_KEY" && s.set));

        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.args(["/C", "echo %XAI_API_KEY%"]);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = Command::new("sh");
            c.args(["-c", "printf %s \"$XAI_API_KEY\""]);
            c
        };
        cmd.env_remove("XAI_API_KEY");
        apply(&mut cmd, "grok");
        let out = cmd.output().expect("child ran");
        let seen = String::from_utf8_lossy(&out.stdout).trim().to_string();

        provider_key_delete("grok".into(), "XAI_API_KEY".into()).expect("remove");
        assert_eq!(seen, dummy, "the child did not get the saved key");
        assert!(provider_keys_status("grok".into())
            .unwrap()
            .iter()
            .all(|s| !s.set));
        println!(
            "incode key names from admin.json: {:?}",
            key_names("incode")
        );
    }

    /// A per-run value that is plainly not a real key.
    fn placeholder_key() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        format!("probe-{nanos}")
    }

    #[test]
    fn account_keys_are_validated_before_the_store_is_touched() {
        let key = placeholder_key();
        // Only named Claude accounts, with ids a profile directory accepts.
        for (provider, id) in [
            ("claude", "default"),
            ("claude", ""),
            ("claude", "../escape"),
            ("claude", "a b"),
            ("claude", &"a".repeat(81)),
            ("codex", "account-1"),
            ("grok", "account-1"),
        ] {
            assert!(
                provider_account_key_set(provider.into(), id.into(), key.clone()).is_err(),
                "{provider}:{id:?}"
            );
            if provider != "codex" {
                assert!(
                    delete_account_key(provider, id).is_err(),
                    "{provider}:{id:?}"
                );
            }
        }
        // Keys that can't be API keys never reach the store.
        let long = "k".repeat(MAX_VALUE_LEN + 1);
        let multiline = format!("{key}\n{key}");
        for bad in ["", "   ", multiline.as_str(), long.as_str(), "a\0b"] {
            assert!(
                provider_account_key_set("claude".into(), "account-1".into(), bad.into()).is_err(),
                "{bad:?}"
            );
        }
        assert_eq!(clean_key(&format!("  {key} ")).unwrap(), key);
    }

    /// Against the real OS store: save an account key, read it back as a
    /// spawn would, remove it. Opt-in (`-- --ignored`).
    #[test]
    #[ignore = "writes a placeholder key to the real OS credential store"]
    fn an_account_key_round_trips_and_is_removed() {
        let id = format!("account-test-{}", std::process::id());
        let key = placeholder_key();
        provider_account_key_set("claude".into(), id.clone(), key.clone()).expect("save");
        assert!(provider_account_key_status("claude".into(), id.clone()).unwrap());
        let read = account_key("claude", &id).expect("read");
        provider_account_key_delete("claude".into(), id.clone()).expect("remove");
        assert_eq!(read.as_deref(), Some(key.as_str()));
        assert!(!provider_account_key_status("claude".into(), id.clone()).unwrap());
        // Removing again (account removal after a manual delete) is fine.
        delete_account_key("claude", &id).expect("remove twice");
    }

    /// Against the real OS store: saves from many threads at once are all
    /// kept. Without `STORE_LOCK`, Credential Manager lost about 1 in 160.
    /// Opt-in (`-- --ignored`).
    #[test]
    #[ignore = "writes many placeholder keys to the real OS credential store"]
    fn concurrent_saves_are_all_kept() {
        let pid = std::process::id();
        let handles: Vec<_> = (0..8)
            .map(|thread| {
                std::thread::spawn(move || {
                    let mut lost = 0;
                    for i in 0..20 {
                        let id = format!("account-concurrent-{pid}-{thread}-{i}");
                        let saved = provider_account_key_set(
                            "claude".into(),
                            id.clone(),
                            placeholder_key(),
                        );
                        if saved.is_err() || account_key("claude", &id).expect("read").is_none() {
                            lost += 1;
                        }
                        delete_account_key("claude", &id).expect("remove");
                    }
                    lost
                })
            })
            .collect();
        let lost: usize = handles.into_iter().map(|h| h.join().unwrap()).sum();
        assert_eq!(lost, 0, "saves lost under concurrency");
    }

    #[test]
    fn a_name_the_provider_does_not_read_is_refused() {
        assert!(allowed("grok", "PATH").is_err());
        assert!(allowed("grok", "ANTHROPIC_API_KEY").is_err());
        assert!(provider_key_set("grok".into(), "PATH".into(), "x".into()).is_err());
    }
}
