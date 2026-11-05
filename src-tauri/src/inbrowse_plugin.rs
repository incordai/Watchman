//! Inbrowse as a Claude Code PLUGIN, on by default for everyone who installs
//! Watchman (the owner, 2026-11-03: "anyone installing Watchman gets memory
//! and Inbrowse by default"). The plugin (its MCP server, three skills and
//! its options; github.com/incordai/Inbrowse `plugin/inbrowse`) ships inside
//! Watchman as a local marketplace, `inbrowse-marketplace/` among the app's
//! resources (staged by `scripts/stage-web-reader.mjs`), so it works offline
//! and always matches the `inbrowse.exe` Watchman bundles (`web_reader.rs`).
//!
//! [`ensure`] runs with the plugin upkeep at launch and every six hours
//! (`claude_plugins.rs` `maintain`): when the plugin is not installed it is
//! installed for the user from that marketplace, its `inbrowse_path` set to
//! the bundled reader and its `ocr_url` to Watchman's engine; when it is,
//! those two options are set again, so a moved install still points right.
//! An install the owner turned off stays off: setting options never enables
//! it. Codex and agy have no plugins; they keep the engine's MCP setup.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// The plugin as Claude Code names it: `<plugin>@<marketplace>`.
pub(crate) fn id() -> String {
    setting("id")
}

fn name() -> String {
    setting("name")
}

/// The bundled marketplace's folder among the app's resources.
fn resource_dir() -> String {
    setting("resource_dir")
}

/// One of the plugin's names, from the settings file (`watchman.inbrowse_plugin`).
fn setting(key: &str) -> String {
    crate::memory_engine::settings().watchman["inbrowse_plugin"][key].as_str().unwrap_or_default().to_string()
}
const TIMEOUT: Duration = Duration::from_secs(120);

/// Where the plugin stands in Claude Code's list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Installed {
    No,
    On,
    Off,
}

/// The plugin's state in `list` (`claude plugin list --json`).
pub(crate) fn installed(list: &Value) -> Installed {
    let entries = list.as_array().or_else(|| list.get("installed").and_then(Value::as_array));
    for entry in entries.into_iter().flatten() {
        if entry.get("id").and_then(Value::as_str) == Some(id().as_str()) {
            return if entry.get("enabled").and_then(Value::as_bool) == Some(false) { Installed::Off } else { Installed::On };
        }
    }
    Installed::No
}

/// The bundled marketplace, when this build carries one.
pub(crate) fn marketplace_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().resource_dir().ok()?.join(resource_dir());
    dir.join(".claude-plugin").join("marketplace.json").is_file().then_some(dir)
}

/// `claude plugin install` from the bundled marketplace, for the user, with
/// the two options Watchman knows. The marketplace comes from Tauri's
/// `resource_dir`, which canonicalizes, so on Windows it is `\\?\C:\...`;
/// Claude Code refuses that as "Invalid marketplace source format"
/// (localtest89, 2026-11-03), so it is passed in plain form
/// (`agent_tools::plain_path`).
pub(crate) fn install_args(marketplace: &Path, reader: &Path, engine_origin: &str) -> Vec<String> {
    vec![
        "plugin".into(),
        "install".into(),
        name(),
        "--marketplace".into(),
        crate::agent_tools::plain_path(&marketplace.to_string_lossy()),
        "--scope".into(),
        "user".into(),
        "--json".into(),
        "--config".into(),
        format!("inbrowse_path={}", reader.to_string_lossy()),
        "--config".into(),
        format!("ocr_url={engine_origin}"),
    ]
}

/// What an older Claude Code (2.1.88 has no `--marketplace`, `--json` or `--config` on
/// `plugin install`, and no `plugin configure`) says to an option or command it does
/// not know: its argument parser's own words.
pub(crate) fn too_old(failure: &str) -> bool {
    let said = failure.to_ascii_lowercase();
    said.contains("unknown option") || said.contains("unknown command") || said.contains("too many arguments")
}

/// What the app says when the installed Claude Code cannot take the plugin.
/// Watchman tries again at every launch and every six hours (`claude_plugins.rs`
/// `maintain`), so updating Claude Code is all it takes.
pub(crate) const NEEDS_NEWER_CLAUDE: &str = "Inbrowse is not set up in Claude Code: this Claude Code is too old to take its plugin options. Update Claude Code and Watchman sets it up on its own at the next start; it tries again every six hours.";

/// The two steps an older Claude Code takes instead: the marketplace by its folder, then the plugin by name.
pub(crate) fn two_step_args(marketplace: &Path) -> [Vec<String>; 2] {
    [
        vec!["plugin".into(), "marketplace".into(), "add".into(), crate::agent_tools::plain_path(&marketplace.to_string_lossy())],
        vec!["plugin".into(), "install".into(), ID.into(), "--scope".into(), "user".into()],
    ]
}

/// Whether a failed `marketplace add` only says the marketplace is already there.
pub(crate) fn already_added(failure: &str) -> bool {
    failure.to_ascii_lowercase().contains("already")
}

/// The option values `claude plugin configure --values-stdin` reads. The
/// engine's key goes only here, on stdin, never on a command line, and only
/// when the engine wants one (a cloud box's; a desktop's wants none).
pub(crate) fn option_values(reader: &Path, engine_origin: &str, engine_key: Option<&str>) -> Value {
    let mut values = json!({ "inbrowse_path": reader.to_string_lossy(), "ocr_url": engine_origin });
    if let Some(key) = engine_key {
        values["ocr_key"] = Value::String(key.to_string());
    }
    values
}

fn claude(args: &[String], input: Option<&[u8]>) -> Result<String, String> {
    let binary = crate::harness::resolve_claude().ok_or("Claude Code is not installed")?;
    let binary = binary.to_string_lossy();
    let output = match input {
        Some(input) => crate::harness::exec_output_with_input(&binary, args, input, TIMEOUT)?,
        None => crate::harness::exec_output(&binary, args, None, TIMEOUT)?,
    };
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(format!("claude {} failed: {}", args.get(1).map(String::as_str).unwrap_or(""), stderr.trim()))
}

/// Install the bundled Inbrowse plugin when it is missing, and point its
/// options at this Watchman's reader and engine; what was done, in words.
pub(crate) fn ensure(app: &AppHandle, list: &Value) -> Result<&'static str, String> {
    let marketplace = marketplace_dir(app).ok_or("this build carries no Inbrowse plugin")?;
    let reader = crate::web_reader::reader_path(app).ok_or("this build carries no web reader")?;
    let origin = crate::runtime::engine::default_origin();
    let key = crate::runtime::engine::engine_key();
    let state = installed(list);
    let marker = app.path().app_data_dir().ok().map(|dir| dir.join(ENABLED_MARKER));
    let marked = marker.as_ref().is_some_and(|m| m.is_file());
    let did = match state {
        Installed::No => {
            match claude(&install_args(&marketplace, &reader, &origin), None) {
                Ok(_) => {}
                // An older Claude Code: the marketplace first, then the plugin by name.
                Err(failure) if too_old(&failure) => {
                    let [add, install] = two_step_args(&marketplace);
                    match claude(&add, None) {
                        Ok(_) => {}
                        Err(failure) if already_added(&failure) => {}
                        Err(failure) => return Err(failure),
                    }
                    claude(&install, None)?;
                }
                Err(failure) => return Err(failure),
            }
            "installed"
        }
        Installed::On | Installed::Off => "pointed at this Watchman",
    };
    // Set every time: a moved install, or the engine's key, changes them. A Claude
    // Code with no `plugin configure` cannot take them, and the app says so plainly.
    let values = serde_json::to_vec(&option_values(&reader, &origin, key)).map_err(|e| e.to_string())?;
    claude(&["plugin".into(), "configure".into(), id(), "--values-stdin".into()], Some(&values))
        .map_err(|failure| if too_old(&failure) { NEEDS_NEWER_CLAUDE.to_string() } else { failure })?;
    // On by default (the owner, 2026-11-03). Switched on once per machine, for a fresh
    // install and for one that is off with no mark that Watchman ever switched it on (the
    // engine's lean start used to switch it off right after the install); after that the
    // owner's own switch is respected.
    if should_enable(state, marked) {
        let enabled = claude(&["plugin".into(), "enable".into(), id()], None);
        if let Err(failure) = enabled {
            if !already_enabled(&failure) {
                return Err(failure);
            }
        }
    }
    if !marked {
        if let Some(marker) = &marker {
            if let Some(dir) = marker.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(marker, b"Watchman has set Inbrowse up and switched it on once\n");
        }
    }
    Ok(did)
}

/// The file in Watchman's data folder that says it has switched Inbrowse on once.
const ENABLED_MARKER: &str = "inbrowse-plugin-enabled";

/// Whether to switch the plugin on now: right after installing it, and once for one that
/// is off while Watchman has never marked it on. Never for one that is on, and never again
/// after the mark: an owner who turns it off keeps it off.
pub(crate) fn should_enable(state: Installed, marked: bool) -> bool {
    match state {
        Installed::No => true,
        Installed::Off => !marked,
        Installed::On => false,
    }
}

/// Whether a failed `plugin enable` only says the plugin is already on.
pub(crate) fn already_enabled(failure: &str) -> bool {
    failure.to_ascii_lowercase().contains("already")
}

#[cfg(test)]
#[path = "inbrowse_plugin_tests.rs"]
mod tests;
