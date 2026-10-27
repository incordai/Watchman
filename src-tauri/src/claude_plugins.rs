//! The plugin library (Settings › Plugins): Claude Code plugins from
//! Anthropic's official marketplace, `claude-plugins-official`, and nothing
//! else (the owner, 2026-10-27: "all official only"; the whole marketplace,
//! partner plugins included and marked as such).
//!
//! Watchman installs nothing itself: it drives Claude Code's own CLI,
//! `claude plugin list --json --available` and `claude plugin
//! install|uninstall|enable|disable|update <name>@claude-plugins-official`,
//! found as every Claude session finds it (`harness.rs` resolve_claude) and run
//! with no shell (`harness.rs` exec_output). The window names a plugin and an
//! action; the arguments are built here from a fixed shape and a name that
//! must match `valid_name`, and the marketplace is pinned, so nothing the
//! window sends reaches the command line as written.
//!
//! The CLI's list has no author, category or homepage, so they are read from
//! the marketplace's own catalog Claude Code keeps on disk
//! (`<claude config>/plugins/marketplaces/claude-plugins-official/.claude-plugin/marketplace.json`),
//! read only; without it the list still shows.
//!
//! Called from the window: `claude_plugins_list` and `claude_plugin_action`
//! (`src/features/plugins/model/pluginLibrary.ts`, shown by
//! `src/features/plugins/ui/PluginLibrary.tsx`).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

const MARKETPLACE: &str = "claude-plugins-official";
const LIST_TIMEOUT: Duration = Duration::from_secs(60);
/// An install clones a partner's repository, so it gets longer than a list.
const ACTION_TIMEOUT: Duration = Duration::from_secs(300);
const ACTIONS: &[&str] = &["install", "uninstall", "enable", "disable", "update"];

/// One plugin of the official marketplace, as the library shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialPlugin {
    pub name: String,
    pub description: String,
    pub version: Option<String>,
    pub install_count: Option<u64>,
    pub author: Option<String>,
    pub category: Option<String>,
    pub homepage: Option<String>,
    /// Where a partner's plugin installs from; `None` when it lives in
    /// Anthropic's marketplace repository itself.
    pub partner_repo: Option<String>,
    pub installed: bool,
    pub enabled: bool,
}

/// A plugin name: lowercase letters, digits and dashes, starting with a letter
/// or digit, at most 64 long. Every one of the marketplace's 315 fits.
fn valid_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// The arguments for `action` on `name`, or why there are none.
fn action_args(name: &str, action: &str) -> Result<Vec<String>, String> {
    if !valid_name(name) {
        return Err("That is not a plugin name.".into());
    }
    if !ACTIONS.contains(&action) {
        return Err(format!("Unknown plugin action: {action}"));
    }
    Ok(vec![
        "plugin".into(),
        action.into(),
        format!("{name}@{MARKETPLACE}"),
    ])
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

/// A partner plugin's repository: a catalog `source` that is an object (`url`
/// or `repo`). A path string is Anthropic's own repository.
fn partner_repo(source: Option<&Value>) -> Option<String> {
    let source = source?.as_object()?;
    source
        .get("url")
        .or_else(|| source.get("repo"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// `name@claude-plugins-official` → `name`; anything else → `None`.
fn official_name(id: &str) -> Option<&str> {
    id.strip_suffix(&format!("@{MARKETPLACE}"))
}

fn blank(name: &str) -> OfficialPlugin {
    OfficialPlugin {
        name: name.to_string(),
        description: String::new(),
        version: None,
        install_count: None,
        author: None,
        category: None,
        homepage: None,
        partner_repo: None,
        installed: false,
        enabled: false,
    }
}

/// The library's list: the CLI's `list` (installed and available, every
/// marketplace) kept to the official one, with author, category and homepage
/// from the marketplace's catalog when there is one. Sorted by name.
pub(crate) fn official_plugins(list: &Value, catalog: Option<&Value>) -> Vec<OfficialPlugin> {
    let mut plugins: BTreeMap<String, OfficialPlugin> = BTreeMap::new();

    if let Some(entries) = catalog.and_then(|c| c.get("plugins")).and_then(Value::as_array) {
        for entry in entries {
            let Some(name) = text(entry, "name").filter(|n| valid_name(n)) else {
                continue;
            };
            let plugin = plugins.entry(name.clone()).or_insert_with(|| blank(&name));
            plugin.description = text(entry, "description").unwrap_or_default();
            plugin.author = entry.get("author").and_then(|a| text(a, "name"));
            plugin.category = text(entry, "category");
            plugin.homepage = text(entry, "homepage");
            plugin.partner_repo = partner_repo(entry.get("source"));
        }
    }

    for entry in list.get("available").and_then(Value::as_array).into_iter().flatten() {
        let Some(name) = text(entry, "pluginId")
            .as_deref()
            .and_then(official_name)
            .filter(|n| valid_name(n))
            .map(str::to_string)
        else {
            continue;
        };
        let plugin = plugins.entry(name.clone()).or_insert_with(|| blank(&name));
        if plugin.description.is_empty() {
            plugin.description = text(entry, "description").unwrap_or_default();
        }
        plugin.version = text(entry, "version");
        plugin.install_count = entry.get("installCount").and_then(Value::as_u64);
        if plugin.partner_repo.is_none() {
            plugin.partner_repo = partner_repo(entry.get("source"));
        }
    }

    for entry in list.get("installed").and_then(Value::as_array).into_iter().flatten() {
        let Some(name) = text(entry, "id")
            .as_deref()
            .and_then(official_name)
            .filter(|n| valid_name(n))
            .map(str::to_string)
        else {
            continue;
        };
        let plugin = plugins.entry(name.clone()).or_insert_with(|| blank(&name));
        plugin.installed = true;
        plugin.enabled = entry.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        if plugin.version.is_none() {
            plugin.version = text(entry, "version");
        }
    }

    plugins.into_values().collect()
}

fn claude() -> Result<PathBuf, String> {
    crate::harness::resolve_claude()
        .ok_or_else(|| "Claude Code is not installed, so its plugins cannot be managed.".into())
}

fn run(args: &[String], timeout: Duration) -> Result<String, String> {
    let binary = claude()?;
    let output = crate::harness::exec_output(&binary.to_string_lossy(), args, None, timeout)?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let reason = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() };
    Err(if reason.is_empty() {
        format!("claude {} failed", args.join(" "))
    } else {
        reason.to_string()
    })
}

fn read_catalog() -> Option<Value> {
    let path = crate::agents_live::claude_config_dir()?
        .join("plugins")
        .join("marketplaces")
        .join(MARKETPLACE)
        .join(".claude-plugin")
        .join("marketplace.json");
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// Every official plugin, installed or not.
#[tauri::command(async)]
pub fn claude_plugins_list() -> Result<Vec<OfficialPlugin>, String> {
    let raw = run(
        &["plugin".into(), "list".into(), "--json".into(), "--available".into()],
        LIST_TIMEOUT,
    )?;
    let list: Value =
        serde_json::from_str(&raw).map_err(|e| format!("Claude Code's plugin list was unreadable: {e}"))?;
    Ok(official_plugins(&list, read_catalog().as_ref()))
}

/// Installs, uninstalls, enables, disables or updates one official plugin.
#[tauri::command(async)]
pub fn claude_plugin_action(name: String, action: String) -> Result<(), String> {
    let args = action_args(&name, &action)?;
    run(&args, ACTION_TIMEOUT).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_plain_plugin_names_reach_the_command_line() {
        assert!(valid_name("agent-sdk-dev"));
        assert!(valid_name("42crunch-api-security-testing"));
        for bad in ["", "-x", "Agent", "a b", "a;rm", "a@other", "../x", &"a".repeat(65)] {
            assert!(!valid_name(bad), "{bad:?} must be refused");
        }
    }

    #[test]
    fn an_action_pins_the_official_marketplace() {
        assert_eq!(
            action_args("security-guidance", "install").unwrap(),
            ["plugin", "install", "security-guidance@claude-plugins-official"]
        );
        assert!(action_args("security-guidance", "marketplace").is_err());
        assert!(action_args("x; del", "install").is_err());
    }

    #[test]
    fn the_list_keeps_the_official_marketplace_and_merges_its_catalog() {
        let list = json!({
            "installed": [
                {"id": "agent-sdk-dev@claude-plugins-official", "enabled": true, "version": "41f6"},
                {"id": "skills@anthropic-plugin-directory", "enabled": true}
            ],
            "available": [
                {"pluginId": "agentforce-adlc@claude-plugins-official", "name": "agentforce-adlc",
                 "description": "Agentforce ADLC", "installCount": 1536, "version": "1.0",
                 "source": {"source": "url", "url": "https://github.com/SalesforceAIResearch/agentforce-adlc.git"}},
                {"pluginId": "other@anthropic-plugin-directory", "name": "other"}
            ]
        });
        let catalog = json!({"plugins": [
            {"name": "agent-sdk-dev", "description": "Agent SDK kit", "author": {"name": "Anthropic"},
             "category": "development", "homepage": "https://example.test/sdk", "source": "./plugins/agent-sdk-dev"},
            {"name": "agentforce-adlc", "description": "Agentforce", "category": "development",
             "source": {"source": "url", "url": "https://github.com/SalesforceAIResearch/agentforce-adlc.git"}}
        ]});
        let plugins = official_plugins(&list, Some(&catalog));
        assert_eq!(
            plugins.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
            ["agent-sdk-dev", "agentforce-adlc"],
            "other marketplaces are left out"
        );
        let sdk = &plugins[0];
        assert!(sdk.installed && sdk.enabled);
        assert_eq!(sdk.author.as_deref(), Some("Anthropic"));
        assert_eq!(sdk.partner_repo, None, "Anthropic's own repository");
        let adlc = &plugins[1];
        assert!(!adlc.installed);
        assert_eq!(adlc.install_count, Some(1536));
        assert_eq!(
            adlc.partner_repo.as_deref(),
            Some("https://github.com/SalesforceAIResearch/agentforce-adlc.git")
        );
    }

    #[test]
    fn the_list_still_shows_without_the_catalog() {
        let list = json!({"available": [
            {"pluginId": "code-review@claude-plugins-official", "description": "Review code"}
        ]});
        let plugins = official_plugins(&list, None);
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].description, "Review code");
    }
}
