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
    let did = match installed(list) {
        Installed::No => {
            claude(&install_args(&marketplace, &reader, &origin), None)?;
            "installed"
        }
        Installed::On | Installed::Off => "pointed at this Watchman",
    };
    // Set every time: a moved install, or the engine's key, changes them.
    let values = serde_json::to_vec(&option_values(&reader, &origin, key)).map_err(|e| e.to_string())?;
    claude(&["plugin".into(), "configure".into(), id(), "--values-stdin".into()], Some(&values))?;
    Ok(did)
}

#[cfg(test)]
#[path = "inbrowse_plugin_tests.rs"]
mod tests;
