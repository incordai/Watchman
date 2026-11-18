// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Access tokens for the issue-tracker integrations (Linear, GitLab, Jira,
//! Azure DevOps), kept in the OS credential store beside the provider keys
//! (`provider_keys.rs`) instead of in their settings files. A settings file
//! keeps only what is not secret, such as the server address; its token lives
//! in the store under the integration's name.
//!
//! Earlier versions wrote the token into the file. The first read moves it to
//! the store and rewrites the file without it. If the store can't take it, the
//! file keeps the token and it is used from there, so a connection never stops
//! working over the move.
//!
//! Reads, saves and removals run one at a time ([`serialized`]): the move on
//! first read must not land over a save or a disconnect made meanwhile.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Mutex;

use keyring_core::Error;
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::provider_keys::{credential, locked, save, store_available};

const SERVICE: &str = "Watchman integration tokens";

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

fn serialized<T>(op: impl FnOnce() -> T) -> T {
    // The guard protects no data, so a panic under it leaves nothing torn.
    let _guard = SETTINGS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    op()
}

/// Settings saved with a token. The token field must be `#[serde(default,
/// skip_serializing)]`: read from files an earlier version wrote, never
/// written back.
pub(crate) trait TokenSettings: Serialize + DeserializeOwned {
    fn token(&self) -> &str;
    fn set_token(&mut self, token: String);
}

/// The token saved for `name`, if any. A platform with no credential store
/// can't have one saved, so that reads as nothing saved rather than an error.
pub(crate) fn read(name: &str) -> Result<Option<String>, String> {
    if !store_available() {
        return Ok(None);
    }
    let entry = credential(SERVICE, name)?;
    match locked(|| entry.get_password()) {
        Ok(token) if token.trim().is_empty() => Ok(None),
        Ok(token) => Ok(Some(token)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Couldn't read the saved {name} token: {e}")),
    }
}

/// Save `token` for `name`, confirming the store kept it.
pub(crate) fn write(name: &str, token: &str) -> Result<(), String> {
    save(&credential(SERVICE, name)?, token)
}

/// Forget the token saved for `name`; none saved is not an error.
fn delete(name: &str) -> Result<(), String> {
    if !store_available() {
        return Ok(());
    }
    let entry = credential(SERVICE, name)?;
    match locked(|| entry.delete_credential()) {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Couldn't remove the saved {name} token: {e}")),
    }
}

/// The settings at `path` with their token filled in, or `None` when nothing
/// is saved. `invalid` is the message for a file that doesn't parse.
pub(crate) fn load<T: TokenSettings>(
    path: &Path,
    name: &str,
    invalid: &str,
) -> Result<Option<T>, String> {
    serialized(|| {
        let raw = match fs::read_to_string(path) {
            Ok(raw) => raw,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        let mut settings: T = serde_json::from_str(&raw).map_err(|_| invalid.to_string())?;
        let legacy = settings.token().trim().to_string();
        if !legacy.is_empty() {
            settings.set_token(legacy);
            if let Err(e) = store_settings(path, name, &settings) {
                eprintln!("[watchman] couldn't move the {name} token to the credential store: {e}");
            }
            return Ok(Some(settings));
        }
        settings.set_token(read(name)?.unwrap_or_default());
        Ok(Some(settings))
    })
}

/// Save `settings`: the token to the store first, then the rest to `path`,
/// so the file never drops a token the store doesn't hold.
pub(crate) fn store<T: TokenSettings>(path: &Path, name: &str, settings: &T) -> Result<(), String> {
    serialized(|| store_settings(path, name, settings))
}

fn store_settings<T: TokenSettings>(path: &Path, name: &str, settings: &T) -> Result<(), String> {
    write(name, settings.token())?;
    let value = serde_json::to_string(settings).map_err(|e| e.to_string())?;
    write_private_file(path, &value)
}

/// Forget the token saved for `name`, then the settings at `path`. The file
/// goes only once the token is gone, so a disconnect that fails still shows
/// as connected and can be tried again.
pub(crate) fn remove(path: &Path, name: &str) -> Result<(), String> {
    serialized(|| {
        delete(name)?;
        remove_file(path)
    })
}

/// The token for an integration whose only settings are its token
/// (Linear's). An earlier version kept it in a file at `legacy`; that is
/// moved into the store and deleted, and its token is used either way.
pub(crate) fn load_token(legacy: &Path, name: &str) -> Result<Option<String>, String> {
    serialized(|| {
        let token = match fs::read_to_string(legacy) {
            Ok(raw) => raw.trim().to_string(),
            Err(e) if e.kind() == ErrorKind::NotFound => return read(name),
            Err(e) => return Err(e.to_string()),
        };
        if token.is_empty() {
            forget_file(legacy);
            return read(name);
        }
        match write(name, &token) {
            Ok(()) => forget_file(legacy),
            Err(e) => {
                eprintln!("[watchman] couldn't move the {name} token to the credential store: {e}")
            }
        }
        Ok(Some(token))
    })
}

/// Save the token for a token-only integration, dropping any `legacy` file.
pub(crate) fn save_token(legacy: &Path, name: &str, token: &str) -> Result<(), String> {
    serialized(|| {
        write(name, token)?;
        forget_file(legacy);
        Ok(())
    })
}

/// Forget the token for a token-only integration, and any `legacy` file.
pub(crate) fn remove_token(legacy: &Path, name: &str) -> Result<(), String> {
    serialized(|| {
        delete(name)?;
        remove_file(legacy)
    })
}

/// Delete a legacy token file whose token the store now holds. A file that
/// won't go is only reported: the store's copy is the one in use.
fn forget_file(path: &Path) {
    if let Err(e) = remove_file(path) {
        eprintln!(
            "[watchman] couldn't delete the old token file {}: {e}",
            path.display()
        );
    }
}

fn remove_file(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Written readable by this user only, where the platform allows it, and
/// whole or not at all: a sibling file renamed over `path`, so a crash or a
/// full disk can't leave half a settings file behind.
fn write_private_file(path: &Path, value: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("{} has no folder", path.display()))?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let file_name = path
        .file_name()
        .ok_or_else(|| format!("{} has no file name", path.display()))?;
    let mut temp_name = file_name.to_os_string();
    temp_name.push(format!(".{}.tmp", std::process::id()));
    let temp = parent.join(temp_name);
    let written = write_new_private_file(&temp, value).and_then(|()| {
        // Replaces an existing file on every platform std supports.
        fs::rename(&temp, path).map_err(|e| e.to_string())
    });
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

fn write_new_private_file(path: &Path, value: &str) -> Result<(), String> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.create(true).write(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|e| e.to_string())?;
    file.write_all(value.as_bytes())
        .map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Serialize, Deserialize)]
    struct Settings {
        url: String,
        #[serde(default, skip_serializing)]
        token: String,
    }

    impl TokenSettings for Settings {
        fn token(&self) -> &str {
            &self.token
        }
        fn set_token(&mut self, token: String) {
            self.token = token;
        }
    }

    /// A store name and folder of its own, so a run never touches the real
    /// integrations' tokens or settings.
    fn scratch() -> (String, std::path::PathBuf) {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let name = format!("test-{}-{nanos}", std::process::id());
        let dir = std::env::temp_dir().join(format!("watchman-integration-tokens-{name}"));
        fs::create_dir_all(&dir).unwrap();
        (name, dir)
    }

    #[test]
    fn a_token_is_never_written_to_the_settings_file() {
        let settings = Settings {
            url: "https://example.test".into(),
            token: "probe-token".into(),
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert_eq!(json, r#"{"url":"https://example.test"}"#);
        // A file an earlier version wrote still yields its token.
        let legacy: Settings =
            serde_json::from_str(r#"{"url":"https://example.test","token":"old"}"#).unwrap();
        assert_eq!(legacy.token, "old");
        let current: Settings = serde_json::from_str(r#"{"url":"https://example.test"}"#).unwrap();
        assert_eq!(current.token, "");
    }

    /// Against the real OS store: a file holding a token is moved into the
    /// store and rewritten without it, then read back from the store and
    /// removed. Opt-in (`cargo test --lib integration_tokens -- --ignored`).
    #[test]
    #[ignore = "writes a probe token to the real OS credential store"]
    fn a_legacy_settings_file_moves_its_token_to_the_store() {
        let (name, dir) = scratch();
        let path = dir.join("settings.json");
        fs::write(
            &path,
            r#"{"url":"https://example.test","token":"probe-token"}"#,
        )
        .unwrap();

        let first: Settings = load(&path, &name, "invalid").unwrap().expect("settings");
        let file = fs::read_to_string(&path).unwrap();
        let again: Settings = load(&path, &name, "invalid").unwrap().expect("settings");
        let stored = read(&name).unwrap();
        remove(&path, &name).unwrap();

        assert_eq!(first.token, "probe-token");
        assert!(
            !file.contains("probe-token"),
            "the file kept the token: {file}"
        );
        assert_eq!(again.token, "probe-token");
        assert_eq!(stored.as_deref(), Some("probe-token"));
        assert!(!path.exists());
        assert_eq!(read(&name).unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Against the real OS store: Linear's old token file is moved into the
    /// store and deleted. Opt-in (`-- --ignored`).
    #[test]
    #[ignore = "writes a probe token to the real OS credential store"]
    fn a_legacy_token_file_moves_to_the_store_and_is_deleted() {
        let (name, dir) = scratch();
        let path = dir.join("token");
        fs::write(&path, "  probe-token\n").unwrap();

        let taken = load_token(&path, &name).unwrap();
        let stored = read(&name).unwrap();
        let gone = !path.exists();
        let again = load_token(&path, &name).unwrap();
        remove_token(&path, &name).unwrap();

        assert_eq!(taken.as_deref(), Some("probe-token"));
        assert_eq!(stored.as_deref(), Some("probe-token"));
        assert!(gone, "the token file was left behind");
        assert_eq!(again.as_deref(), Some("probe-token"));
        assert_eq!(load_token(&path, &name).unwrap(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_are_replaced_whole_and_leave_no_temp_file() {
        let (_, dir) = scratch();
        let path = dir.join("settings.json");
        write_private_file(&path, r#"{"url":"https://old.test"}"#).unwrap();
        write_private_file(&path, r#"{"url":"https://new.test"}"#).unwrap();

        let content = fs::read_to_string(&path).unwrap();
        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(content, r#"{"url":"https://new.test"}"#);
        assert_eq!(entries, ["settings.json"], "a temp file was left behind");
    }
}
