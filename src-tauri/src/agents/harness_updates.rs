// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Updates for the agent CLIs Watchman runs, offered from our own packages.
//!
//! Every value is in `src-tauri/memory-engine.json`, under `watchman.harness_updates`
//! (which versions come from our own packages, never the makers': nothing is
//! offered until we publish a newer one; `{package}` and `{version}` in
//! `install` are the package and the version the registry names): the registry, the
//! package we publish for each tool, and the install command. A tool is
//! offered an update only when its package there has a newer version than
//! the one installed (`src/features/providers/model/harnessUpdates.ts`
//! compares them); a package that is not published answers 404, which the
//! window drops silently, so nothing is offered until we publish. Installing
//! puts exactly that version on the machine through npm, found on the user's
//! own PATH (`harness::resolve_gui_binary`), rather than the tool's own
//! updater, which would fetch its maker's latest instead of ours.
//!
//! Called from the window: `harness_update_check_claim`,
//! `harness_latest_version` (`harnessUpdates.ts`) and `harness_update`
//! (`integrations/harness/core/child.ts` updateHarnessCli).

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

use crate::harness::{exec_output, is_resolved_harness_binary, resolve_gui_binary};

#[derive(Debug, Deserialize)]
struct Settings {
    registry: String,
    user_agent: String,
    check_timeout_secs: u64,
    install_timeout_secs: u64,
    packages: BTreeMap<String, String>,
    install: Vec<String>,
}

fn settings() -> &'static Settings {
    static LOADED: OnceLock<Settings> = OnceLock::new();
    LOADED.get_or_init(|| {
        serde_json::from_value(crate::memory_engine::settings().watchman["harness_updates"].clone())
            .expect("memory-engine.json's watchman.harness_updates is valid")
    })
}

/// Our package for `provider`; `None` for a tool we publish nothing for.
fn package_for<'a>(settings: &'a Settings, provider: &str) -> Option<&'a str> {
    settings.packages.get(provider).map(String::as_str)
}

/// A version as a registry names one: digits, letters, dots, `-` and `+`.
/// Anything else is refused before it reaches a command line.
fn is_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
}

/// The install command for `package` at `version`: the program, then its
/// arguments with the placeholders filled in.
fn install_command(
    settings: &Settings,
    package: &str,
    version: &str,
) -> Option<(String, Vec<String>)> {
    let (program, args) = settings.install.split_first()?;
    let args = args
        .iter()
        .map(|a| {
            a.replace("{package}", package)
                .replace("{version}", version)
        })
        .collect();
    Some((program.clone(), args))
}

static LAUNCH_CHECK_CLAIMED: AtomicBool = AtomicBool::new(false);

/// True for the first caller per app process, so a window opened later in the
/// same run does not repeat the launch check.
#[tauri::command]
pub fn harness_update_check_claim() -> bool {
    !LAUNCH_CHECK_CLAIMED.swap(true, Ordering::SeqCst)
}

/// The newest version of our package for `provider`.
fn fetch_latest(settings: &Settings, package: &str) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(settings.check_timeout_secs))
        .build();
    let url = format!(
        "{}/{package}/latest",
        settings.registry.trim_end_matches('/')
    );
    let text = agent
        .get(&url)
        .set("User-Agent", &settings.user_agent)
        .set("Accept", "application/json")
        .call()
        .map_err(|error| format!("package registry request failed: {error}"))?
        .into_string()
        .map_err(|error| format!("package registry response unreadable: {error}"))?;
    let body: Value = serde_json::from_str(&text)
        .map_err(|error| format!("package registry returned invalid JSON: {error}"))?;
    let version =
        latest_version(&body).ok_or_else(|| "package registry returned no version".to_string())?;
    if !is_version(&version) {
        return Err(format!(
            "package registry returned an unusable version: {version:?}"
        ));
    }
    Ok(version)
}

#[tauri::command]
pub async fn harness_latest_version(provider: String) -> Result<String, String> {
    let settings = settings();
    let package = package_for(settings, &provider)
        .ok_or_else(|| format!("No update feed for harness: {provider}"))?
        .to_string();
    tauri::async_runtime::spawn_blocking(move || fetch_latest(settings, &package))
        .await
        .map_err(|e| e.to_string())?
}

/// Installs our newest version of the tool Watchman resolved for
/// `binary_provider`. stdin is closed, so an installer that stops to ask
/// fails instead of hanging.
#[tauri::command]
pub async fn harness_update(
    command: String,
    binary_provider: String,
    binary_path: Option<String>,
) -> Result<(), String> {
    let settings = settings();
    let package = package_for(settings, &binary_provider)
        .ok_or_else(|| format!("No update feed for harness: {binary_provider}"))?
        .to_string();
    tauri::async_runtime::spawn_blocking(move || {
        if !is_resolved_harness_binary(&command, Some(&binary_provider), binary_path.as_deref()) {
            return Err("harness_update: not a resolved harness CLI".to_string());
        }
        let version = fetch_latest(settings, &package)?;
        let (program, args) = install_command(settings, &package, &version).ok_or_else(|| {
            "memory-engine.json names no install command for agent updates".to_string()
        })?;
        let program = resolve_gui_binary(&program)
            .ok_or_else(|| format!("{program} was not found on this computer's PATH"))?;
        let program = program.to_string_lossy().into_owned();
        let output = exec_output(
            &program,
            &args,
            None,
            Duration::from_secs(settings.install_timeout_secs),
        )?;
        if output.status.success() {
            return Ok(());
        }
        Err(update_failure(&output.stdout, &output.stderr))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Installers print their reason to either stream; the last line is the one
/// that says what went wrong.
fn update_failure(stdout: &[u8], stderr: &[u8]) -> String {
    [stderr, stdout]
        .iter()
        .filter_map(|bytes| {
            String::from_utf8_lossy(bytes)
                .lines()
                .map(str::trim)
                .rfind(|line| !line.is_empty())
                .map(str::to_string)
        })
        .next()
        .unwrap_or_else(|| "Update failed".to_string())
}

fn latest_version(body: &Value) -> Option<String> {
    let version = body.get("version")?.as_str()?.trim();
    (!version.is_empty()).then(|| version.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn offers_only_our_own_packages() {
        let s = settings();
        // Every package Watchman reads versions from is ours.
        assert!(!s.packages.is_empty());
        for (provider, package) in &s.packages {
            assert!(package.starts_with("@incord/"), "{provider} -> {package}");
        }
        assert_eq!(package_for(s, "codex"), Some("@incord/codex"));
        assert_eq!(package_for(s, "cursor"), None);
        assert_eq!(package_for(s, "../../evil"), None);
    }

    #[test]
    fn installs_exactly_the_published_version_of_our_package() {
        let (program, args) = install_command(settings(), "@incord/codex", "0.162.1").unwrap();
        assert_eq!(program, "npm");
        assert_eq!(args, ["install", "--global", "@incord/codex@0.162.1"]);
    }

    #[test]
    fn refuses_a_version_that_is_not_one() {
        assert!(is_version("0.162.1"));
        assert!(is_version("1.19.0-beta.2+build.7"));
        assert!(!is_version(""));
        assert!(!is_version("1.0.0 & calc"));
        assert!(!is_version("1.0.0\"; rm"));
        assert!(!is_version(&"9".repeat(65)));
    }

    #[test]
    fn reports_the_last_line_an_updater_printed() {
        assert_eq!(
            update_failure(
                b"checking\n",
                b"npm ERR! code EACCES\nnpm ERR! permission denied\n\n"
            ),
            "npm ERR! permission denied"
        );
        assert_eq!(update_failure(b"no write access\n", b""), "no write access");
        assert_eq!(update_failure(b"", b""), "Update failed");
    }

    #[test]
    fn reads_version_from_registry_payload() {
        assert_eq!(
            latest_version(&json!({ "name": "@incord/opencode", "version": "1.18.33" })),
            Some("1.18.33".to_string())
        );
        assert_eq!(latest_version(&json!({ "version": " " })), None);
        assert_eq!(latest_version(&json!({})), None);
    }

    /// Against the real registry: a package we have not published yet gives
    /// no version, so the window offers nothing for it.
    #[test]
    #[ignore = "network: queries the live package registry"]
    fn an_unpublished_package_of_ours_offers_nothing() {
        let err = fetch_latest(settings(), "@incord/codex").unwrap_err();
        assert!(
            err.contains("404") || err.contains("request failed"),
            "{err}"
        );
    }
}
