//! CLI harness version, live npm registry latest comparison & update runner
//! (`agents/harness_updates.rs` pure-Rust port).

#![deny(unsafe_code)]

use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::clis::inspect_cli_binary;
use super::registry::HARNESS_DEFS;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessVersionStatus {
    pub harness: String,
    pub label: String,
    pub installed: bool,
    pub current_version: Option<String>,
    #[serde(default)]
    pub latest_version: Option<String>,
    #[serde(default)]
    pub update_available: bool,
    pub update_hint: &'static str,
}

fn npm_package_for(id: &str) -> Option<&'static str> {
    match id {
        "claude" => Some("@anthropic-ai/claude-code"),
        "codex" => Some("@openai/codex"),
        "grok" => Some("@xai-official/grok"),
        "opencode" => Some("opencode-ai"),
        "copilot" => Some("@github/copilot"),
        _ => None,
    }
}

fn update_command_for(id: &str) -> &'static str {
    match id {
        "claude" => "npm update -g @anthropic-ai/claude-code",
        "codex" => "npm update -g @openai/codex",
        "grok" => "npm update -g @xai-official/grok",
        "opencode" => "npm update -g opencode-ai",
        "copilot" => "npm update -g @github/copilot",
        "antigravity" => "agy --update",
        _ => "Check provider CLI documentation",
    }
}

/// Extracts a normalized `(major, minor, patch)` semver triple from CLI output like `v2.1.4 (claude)`.
pub fn parse_semver_triple(raw: &str) -> Option<(u64, u64, u64)> {
    for tok in raw.split(|c: char| !(c.is_ascii_digit() || c == '.')) {
        let mut parts = tok.split('.');
        if let (Some(a), Some(b), Some(c)) = (parts.next(), parts.next(), parts.next())
            && let (Ok(maj), Ok(min), Ok(pat)) = (a.parse::<u64>(), b.parse::<u64>(), c.parse::<u64>())
        {
            return Some((maj, min, pat));
        }
    }
    None
}

fn fetch_npm_latest(pkg: &str) -> Option<String> {
    let client = crate::client_with_timeout(2_500);
    let url = format!("https://registry.npmjs.org/{pkg}/latest");
    let v = crate::get_json(&client, &url, None).ok()?;
    v.get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Checks currently installed versions for every registered harness CLI.
pub fn check_harness_versions() -> Vec<HarnessVersionStatus> {
    check_harness_versions_with_remote(false)
}

/// Checks installed versions and optionally compares against live npm registry latest versions.
pub fn check_harness_versions_with_remote(check_remote: bool) -> Vec<HarnessVersionStatus> {
    HARNESS_DEFS
        .iter()
        .map(|h| {
            let st = inspect_cli_binary(h.id, None);
            let latest = if check_remote && st.available {
                npm_package_for(h.id).and_then(fetch_npm_latest)
            } else {
                None
            };
            let update_available = match (
                st.version.as_deref().and_then(parse_semver_triple),
                latest.as_deref().and_then(parse_semver_triple),
            ) {
                (Some(cur), Some(lat)) => lat > cur,
                _ => false,
            };
            HarnessVersionStatus {
                harness: h.id.to_string(),
                label: h.title.to_string(),
                installed: st.available,
                current_version: st.version,
                latest_version: latest,
                update_available,
                update_hint: update_command_for(h.id),
            }
        })
        .collect()
}

/// Executes the real CLI updater for one supported harness (`claude`, `codex`, `grok`, `opencode`, `copilot`, `antigravity`).
pub fn run_harness_update(harness_id: &str) -> Result<String, String> {
    let norm = super::registry::normalize_provider_id(harness_id);
    let mut cmd = if norm == "antigravity" {
        let mut c = Command::new("agy");
        c.arg("--update");
        c
    } else if let Some(pkg) = npm_package_for(&norm) {
        #[cfg(windows)]
        let c = {
            let mut cc = Command::new("cmd.exe");
            cc.args(["/C", "npm", "install", "-g", &format!("{pkg}@latest")]);
            cc
        };
        #[cfg(not(windows))]
        let c = {
            let mut cc = Command::new("npm");
            cc.args(["install", "-g", &format!("{pkg}@latest")]);
            cc
        };
        c
    } else {
        return Err(format!("Automatic update is not configured for `{norm}`."));
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed starting updater for `{norm}`: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() {
        Ok(if stdout.is_empty() {
            format!("Updated `{norm}` successfully.")
        } else {
            stdout
        })
    } else {
        Err(if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("Updater for `{norm}` exited with {}", out.status)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_semver_triples_from_cli_banners() {
        assert_eq!(parse_semver_triple("claude v1.4.12 (stable)"), Some((1, 4, 12)));
        assert_eq!(parse_semver_triple("0.42.0"), Some((0, 42, 0)));
        assert_eq!(parse_semver_triple("no version"), None);
    }
}
