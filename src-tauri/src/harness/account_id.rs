// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub(crate) const DEFAULT_PROVIDER_ACCOUNT_ID: &str = "default";

/// A named account's own config folder, made if missing: what its CLI runs with
/// as `CODEX_HOME` / `CLAUDE_CONFIG_DIR`. The UI hands it to the memory engine,
/// which installs Incord's hooks and memory into it
/// (`features/providers/model/accountFolders.ts`). `None` for the default account.
#[tauri::command]
pub fn provider_account_folder(
    app: AppHandle,
    provider: String,
    account_id: String,
) -> Result<Option<String>, String> {
    Ok(provider_account_dir(&app, &provider, Some(&account_id))?
        .map(|d| d.to_string_lossy().into_owned()))
}

pub(crate) fn provider_account_dir(
    app: &AppHandle,
    provider: &str,
    account_id: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let Some(account_id) = account_id.filter(|id| *id != DEFAULT_PROVIDER_ACCOUNT_ID) else {
        return Ok(None);
    };
    let dir = provider_account_path(app, provider, account_id)?;
    std::fs::create_dir_all(&dir).map_err(|error| {
        format!(
            "Could not create the {provider} account directory {}: {error}",
            dir.display()
        )
    })?;
    Ok(Some(dir))
}

pub(crate) fn provider_account_path(
    app: &AppHandle,
    provider: &str,
    account_id: &str,
) -> Result<PathBuf, String> {
    validate_provider_account(provider, account_id)?;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("provider-accounts")
        .join(provider)
        .join(account_id))
}

/// A named (non-default) account of a provider that has account profiles.
pub(crate) fn validate_provider_account(provider: &str, account_id: &str) -> Result<(), String> {
    if provider != "claude" && provider != "codex" {
        return Err("Provider account profiles are not supported for this provider".into());
    }
    if account_id == DEFAULT_PROVIDER_ACCOUNT_ID {
        return Err("The default provider account cannot be removed".into());
    }
    if account_id.is_empty()
        || account_id.len() > 80
        || !account_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Invalid provider account id".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_PROVIDER_ACCOUNT_ID, validate_provider_account};

    #[test]
    fn account_ids_are_validated_like_profile_dirs() {
        assert!(validate_provider_account("claude", "account-1_A").is_ok());
        assert!(validate_provider_account("codex", "account-1").is_ok());
        for (provider, id) in [
            ("claude", DEFAULT_PROVIDER_ACCOUNT_ID),
            ("claude", ""),
            ("claude", "../x"),
            ("claude", "a/b"),
            ("claude", "a.b"),
            ("grok", "account-1"),
        ] {
            assert!(
                validate_provider_account(provider, id).is_err(),
                "{provider}:{id:?}"
            );
        }
        assert!(validate_provider_account("claude", &"a".repeat(81)).is_err());
    }
}
