// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub(crate) const DEFAULT_PROVIDER_ACCOUNT_ID: &str = "default";

/// A named account's own config folder, made if missing: what its CLI runs with
/// as `CODEX_HOME` / `CLAUDE_CONFIG_DIR` / Antigravity `HOME`. The UI hands it
/// to the memory engine, which installs Incord's hooks and memory into it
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
    if provider == "antigravity" {
        if let Some(real_home) = crate::dirs_home() {
            prepare_antigravity_profile(&dir, Path::new(&real_home))?;
        } else {
            let cli_dir = dir.join(".gemini").join("antigravity-cli");
            std::fs::create_dir_all(&cli_dir).map_err(|error| {
                format!(
                    "Could not create the antigravity CLI directory {}: {error}",
                    cli_dir.display()
                )
            })?;
        }
    }
    Ok(Some(dir))
}

/// Prepare an isolated home directory for a named Antigravity (`agy`) account:
/// - `<profile>/.gemini/antigravity-cli` is ALWAYS a real directory (never a
///   symlink/junction to host), so `antigravity-oauth-token` is strictly isolated.
/// - `<profile>/.gemini/config` links to host `~/.gemini/config` when present.
/// - `<profile>/.ssh` links to host `~/.ssh` when present.
/// - `<profile>/.gitconfig` links/copies host `~/.gitconfig` when present.
pub(crate) fn prepare_antigravity_profile(
    profile_dir: &Path,
    real_home: &Path,
) -> Result<(), String> {
    let gemini_dir = profile_dir.join(".gemini");
    let cli_dir = gemini_dir.join("antigravity-cli");
    if is_link_or_reparse(&cli_dir) {
        return Err(format!(
            "Antigravity account CLI directory must not be a symlink or junction: {}",
            cli_dir.display()
        ));
    }
    std::fs::create_dir_all(&cli_dir).map_err(|error| {
        format!(
            "Could not create the antigravity CLI directory {}: {error}",
            cli_dir.display()
        )
    })?;

    if profile_dir == real_home {
        return Ok(());
    }

    let host_config = real_home.join(".gemini").join("config");
    let profile_config = gemini_dir.join("config");
    if host_config.is_dir() && !path_exists_no_follow(&profile_config) {
        link_shared_dir(&profile_config, &host_config)?;
    }

    let host_ssh = real_home.join(".ssh");
    let profile_ssh = profile_dir.join(".ssh");
    if host_ssh.is_dir() && !path_exists_no_follow(&profile_ssh) {
        if let Err(error) = link_shared_dir(&profile_ssh, &host_ssh) {
            eprintln!("[watchman] could not link .ssh into antigravity profile: {error}");
        }
    }

    let host_gitconfig = real_home.join(".gitconfig");
    let profile_gitconfig = profile_dir.join(".gitconfig");
    if host_gitconfig.is_file() && !path_exists_no_follow(&profile_gitconfig) {
        if let Err(error) = link_shared_file(&profile_gitconfig, &host_gitconfig) {
            eprintln!("[watchman] could not link .gitconfig into antigravity profile: {error}");
        }
    }

    Ok(())
}

pub(crate) fn path_exists_no_follow(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

pub(crate) fn is_link_or_reparse(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    is_meta_link_or_reparse(&meta)
}

pub(crate) fn is_meta_link_or_reparse(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        meta.file_type().is_symlink()
            || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Create a directory link at `link` pointing to existing directory `target`:
/// NTFS directory junction on Windows (no admin privileges required), symlink on Unix.
pub(crate) fn link_shared_dir(link: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = link.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            format!(
                "Could not create parent directory {}: {error}",
                parent.display()
            )
        })?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let comspec = std::env::var("ComSpec")
            .ok()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| r"C:\Windows\System32\cmd.exe".to_string());
        let link_str = link.to_string_lossy().replace('/', "\\");
        let target_str = target.to_string_lossy().replace('/', "\\");
        let raw = format!("/d /s /c \"mklink /J \"{link_str}\" \"{target_str}\"\"");
        let output = std::process::Command::new(comspec)
            .raw_arg(&raw)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| {
                format!(
                    "Could not create directory junction {}: {error}",
                    link.display()
                )
            })?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr);
            let stdout = String::from_utf8_lossy(&output.stdout);
            return Err(format!(
                "Could not create directory junction {} -> {}: {} {}",
                link.display(),
                target.display(),
                detail.trim(),
                stdout.trim()
            ));
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).map_err(|error| {
            format!(
                "Could not create directory symlink {} -> {}: {error}",
                link.display(),
                target.display()
            )
        })
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = (link, target);
        Err("Directory links are not supported on this platform".into())
    }
}

fn link_shared_file(link: &Path, target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        if std::fs::hard_link(target, link).is_ok() {
            return Ok(());
        }
        std::fs::copy(target, link).map(|_| ()).map_err(|error| {
            format!(
                "Could not copy {} to {}: {error}",
                target.display(),
                link.display()
            )
        })
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).map_err(|error| {
            format!(
                "Could not create file symlink {} -> {}: {error}",
                link.display(),
                target.display()
            )
        })
    }
    #[cfg(not(any(windows, unix)))]
    {
        std::fs::copy(target, link).map(|_| ()).map_err(|error| {
            format!(
                "Could not copy {} to {}: {error}",
                target.display(),
                link.display()
            )
        })
    }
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
    if provider != "claude" && provider != "codex" && provider != "antigravity" {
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
    use super::{
        is_link_or_reparse, prepare_antigravity_profile, validate_provider_account,
        DEFAULT_PROVIDER_ACCOUNT_ID,
    };

    #[test]
    fn account_ids_are_validated_like_profile_dirs() {
        assert!(validate_provider_account("claude", "account-1_A").is_ok());
        assert!(validate_provider_account("codex", "account-1").is_ok());
        assert!(validate_provider_account("antigravity", "account-1").is_ok());
        for (provider, id) in [
            ("claude", DEFAULT_PROVIDER_ACCOUNT_ID),
            ("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID),
            ("claude", ""),
            ("antigravity", ""),
            ("claude", "../x"),
            ("antigravity", "../x"),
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

    #[test]
    fn prepare_antigravity_profile_isolates_cli_dir_and_links_shared_resources() {
        let base = std::env::temp_dir().join(format!(
            "watchman agy profile test {}",
            uuid::Uuid::new_v4()
        ));
        let host = base.join("host home");
        let profile = base.join("profile home");

        std::fs::create_dir_all(host.join(".gemini").join("config")).unwrap();
        std::fs::create_dir_all(host.join(".gemini").join("antigravity-cli")).unwrap();
        std::fs::create_dir_all(host.join(".ssh")).unwrap();
        std::fs::write(
            host.join(".gemini").join("config").join("mcp_config.json"),
            r#"{"mcpServers":{}}"#,
        )
        .unwrap();
        std::fs::write(
            host.join(".gemini")
                .join("antigravity-cli")
                .join("antigravity-oauth-token"),
            "host-token",
        )
        .unwrap();
        std::fs::write(host.join(".ssh").join("known_hosts"), "example.com").unwrap();
        std::fs::write(host.join(".gitconfig"), "[user]\nname = Test\n").unwrap();

        prepare_antigravity_profile(&profile, &host).unwrap();
        // Idempotent when invoked again.
        prepare_antigravity_profile(&profile, &host).unwrap();

        let profile_cli = profile.join(".gemini").join("antigravity-cli");
        assert!(profile_cli.is_dir());
        assert!(
            !is_link_or_reparse(&profile_cli),
            "antigravity-cli must be a real directory, never a symlink or junction"
        );
        assert!(
            !profile_cli.join("antigravity-oauth-token").exists(),
            "host token must not leak into isolated profile"
        );
        std::fs::write(profile_cli.join("antigravity-oauth-token"), "profile-token").unwrap();
        assert_eq!(
            std::fs::read_to_string(
                host.join(".gemini")
                    .join("antigravity-cli")
                    .join("antigravity-oauth-token")
            )
            .unwrap(),
            "host-token"
        );

        let profile_config = profile.join(".gemini").join("config");
        assert!(is_link_or_reparse(&profile_config));
        assert_eq!(
            std::fs::read_to_string(profile_config.join("mcp_config.json")).unwrap(),
            r#"{"mcpServers":{}}"#
        );

        let profile_ssh = profile.join(".ssh");
        assert!(is_link_or_reparse(&profile_ssh));
        assert_eq!(
            std::fs::read_to_string(profile_ssh.join("known_hosts")).unwrap(),
            "example.com"
        );
        assert_eq!(
            std::fs::read_to_string(profile.join(".gitconfig")).unwrap(),
            "[user]\nname = Test\n"
        );

        // Clean up safely (detach links before removing temp dir).
        crate::harness::accounts::remove_profile_dir("antigravity", &profile).unwrap();
        assert!(host
            .join(".gemini")
            .join("config")
            .join("mcp_config.json")
            .is_file());
        let _ = std::fs::remove_dir_all(&base);
    }
}
