// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Inbrowse as a Claude Code PLUGIN, on by default for everyone who installs
//! Watchman (the owner, 2026-11-03: "anyone installing Watchman gets memory
//! and Inbrowse by default"). The plugin (its MCP server, three skills and
//! its options) is published by github.com/incordai/Inbrowse, which is itself
//! a Claude Code marketplace; a copy of that marketplace as of the bundled
//! release (`tools.inbrowse.bundled_tag` in the settings) ships inside Watchman,
//! `inbrowse-marketplace/` among the app's resources, so it works offline.
//!
//! WHICH SOURCE (the owner, 2026-11-12: "install it from GitHub so it is
//! always new; if GitHub times out you still have the bundled version"). Both
//! marketplaces are named `inbrowse`, so Claude Code holds one of them at a
//! time. [`ensure`] runs with the plugin upkeep at launch and every six hours
//! (`claude_plugins.rs` `maintain`) and [`plan`] decides from what it finds:
//! - not installed: from GitHub when it can be reached, else from the bundled
//!   copy; a stale registration of the other source is removed first, which is
//!   safe because nothing is installed from it;
//! - installed from GitHub: `marketplace update` and `plugin update`, so Claude
//!   Code fetches the new plugin itself, unless the new plugin needs a newer
//!   Inbrowse than is in use (the engine updates the program on its own
//!   schedule; the plugin waits for it, [`waits_for_the_program`]);
//! - installed from the bundled copy: moved to GitHub, once, when it can be
//!   reached ([`switch_to_github`]); otherwise left as it is.
//!
//! GitHub being slow or down never takes the plugin away: every GitHub step has
//! a time limit, and what is installed stays installed. A plugin installed from
//! GitHub is never moved back to the bundled copy; the bundled copy is only for a
//! machine where the plugin is not installed at all and GitHub cannot be reached.
//!
//! THE SWITCH NEVER LEAVES THE PLUGIN UNINSTALLED. Claude Code refuses to add the
//! name from another source while it holds one (tried on the Mac, 2026-11-12), so
//! the marketplace is removed and added from GitHub. Removing it uninstalls the
//! plugin and deletes its saved options and secrets, so before that the owner's
//! non-secret options are read from Claude Code's `settings.json`
//! (`pluginConfigs`, [`carried_options`]) and passed back on the reinstall with
//! `--config`; a secret (the engine's key) cannot be carried and is set again by
//! Watchman from the engine, when the engine wants one. The install is repaired in
//! the same run: if GitHub then fails the bundled copy is added back, and in every
//! case the plugin is installed again and turned off again when the owner had it
//! off ([`restore`]). A failed run is tried again at the next launch and six hours
//! on, and a plugin that is missing is installed then.
//!
//! The plugin's two options are set every run: `inbrowse_path` is the Inbrowse
//! the engine uses (its updated download when it has one, else the bundled
//! reader; [`choose_reader`]) and `ocr_url` the engine. An install the owner
//! turned off stays off: setting options never enables it. Codex and agy have
//! no plugins; they keep the engine's MCP setup.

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

/// The GitHub repository that is the plugin's marketplace, `owner/repo`.
fn github() -> String {
    setting("github")
}

/// The marketplace's name, which both sources share.
fn marketplace_name() -> String {
    setting("marketplace")
}

/// One of the plugin's names, from the settings file (`watchman.inbrowse_plugin`).
fn setting(key: &str) -> String {
    crate::memory_engine::settings().watchman["inbrowse_plugin"][key]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

/// One of the plugin's limits in seconds, from the same place; `fallback` when it is not set.
fn seconds(key: &str, fallback: u64) -> Duration {
    let set = crate::memory_engine::settings().watchman["inbrowse_plugin"][key]
        .as_u64()
        .filter(|s| *s > 0);
    Duration::from_secs(set.unwrap_or(fallback))
}

/// Claude Code's own work on the plugin: listing, installing from the bundled copy, options.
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
    let entries = list
        .as_array()
        .or_else(|| list.get("installed").and_then(Value::as_array));
    for entry in entries.into_iter().flatten() {
        if entry.get("id").and_then(Value::as_str) == Some(id().as_str()) {
            return if entry.get("enabled").and_then(Value::as_bool) == Some(false) {
                Installed::Off
            } else {
                Installed::On
            };
        }
    }
    Installed::No
}

/// The bundled marketplace, when this build carries one.
pub(crate) fn marketplace_dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().resource_dir().ok()?.join(resource_dir());
    dir.join(".claude-plugin")
        .join("marketplace.json")
        .is_file()
        .then_some(dir)
}

/// Where the plugin can come from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Source {
    /// The repository, `owner/repo`: Claude Code fetches and updates it.
    Github(String),
    /// The marketplace bundled among Watchman's resources.
    Bundled(PathBuf),
}

impl Source {
    /// What Claude Code is told the marketplace is: the repository, or the
    /// folder. The folder comes from Tauri's `resource_dir`, which canonicalizes,
    /// so on Windows it is `\\?\C:\...`; Claude Code refuses that as "Invalid
    /// marketplace source format" (localtest89, 2026-11-03), so it is passed in
    /// plain form (`agent_tools::plain_path`).
    pub(crate) fn argument(&self) -> String {
        match self {
            Source::Github(repo) => repo.clone(),
            Source::Bundled(dir) => crate::agent_tools::plain_path(&dir.to_string_lossy()),
        }
    }
}

/// `claude plugin install` from `source`, for the user, with the two options
/// Watchman knows.
pub(crate) fn install_args(source: &Source, reader: &Path, engine_origin: &str) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "plugin".into(),
        "install".into(),
        name(),
        "--marketplace".into(),
        source.argument(),
    ];
    args.extend(install_options(reader, engine_origin));
    args
}

/// `claude plugin install` of the plugin from the marketplace Claude Code already holds,
/// with the options the owner had set (`carried`, [`carried_options`]) passed back
/// before the two Watchman sets, which win.
pub(crate) fn install_registered_args(
    reader: &Path,
    engine_origin: &str,
    carried: &[(String, String)],
) -> Vec<String> {
    let mut args: Vec<String> = vec!["plugin".into(), "install".into(), id()];
    args.extend(install_options(reader, engine_origin));
    for (key, value) in carried {
        args.push("--config".into());
        args.push(format!("{key}={value}"));
    }
    args
}

/// The options Watchman itself sets at every run; the owner's value for either is not carried.
const WATCHMAN_OPTIONS: [&str; 2] = ["inbrowse_path", "ocr_url"];

/// The plugin's saved options in the text of Claude Code's `settings.json`
/// (`pluginConfigs.<plugin id>.options`), as `KEY=VALUE` pairs in key order, apart
/// from the two Watchman sets. Claude Code keeps a plugin's secret options in the
/// system's credential store, never in this file, and this reads nothing else: a
/// secret cannot be carried. Text, true/false and numbers are carried; anything else
/// is left.
pub(crate) fn carried_options(settings_json: &str, plugin_id: &str) -> Vec<(String, String)> {
    let Ok(settings) = serde_json::from_str::<Value>(settings_json) else {
        return Vec::new();
    };
    let Some(options) = settings["pluginConfigs"][plugin_id]["options"].as_object() else {
        return Vec::new();
    };
    let mut carried: Vec<(String, String)> = options
        .iter()
        .filter(|(key, _)| {
            !WATCHMAN_OPTIONS.contains(&key.as_str()) && !key.is_empty() && !key.contains('=')
        })
        .filter_map(|(key, value)| match value {
            Value::String(text) => Some((key.clone(), text.clone())),
            Value::Bool(flag) => Some((key.clone(), flag.to_string())),
            Value::Number(number) => Some((key.clone(), number.to_string())),
            _ => None,
        })
        .collect();
    carried.sort();
    carried
}

/// The owner's saved non-secret options, read from Claude Code's `settings.json`
/// (in `CLAUDE_CONFIG_DIR`, else `~/.claude`).
fn saved_options() -> Vec<(String, String)> {
    crate::agents_live::claude_config_dir()
        .and_then(|dir| std::fs::read_to_string(dir.join("settings.json")).ok())
        .map(|text| carried_options(&text, &id()))
        .unwrap_or_default()
}

fn install_options(reader: &Path, engine_origin: &str) -> Vec<String> {
    vec![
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
    said.contains("unknown option")
        || said.contains("unknown command")
        || said.contains("too many arguments")
}

/// What the app says when the installed Claude Code cannot take the plugin.
/// Watchman tries again at every launch and every six hours (`claude_plugins.rs`
/// `maintain`), so updating Claude Code is all it takes.
pub(crate) const NEEDS_NEWER_CLAUDE: &str = "Inbrowse is not set up in Claude Code: this Claude Code is too old to take its plugin options. Update Claude Code and Watchman sets it up on its own at the next start; it tries again every six hours.";

/// The two steps an older Claude Code takes instead: the marketplace by its source, then the plugin by name.
pub(crate) fn two_step_args(source: &Source) -> [Vec<String>; 2] {
    [
        vec![
            "plugin".into(),
            "marketplace".into(),
            "add".into(),
            source.argument(),
        ],
        vec![
            "plugin".into(),
            "install".into(),
            id(),
            "--scope".into(),
            "user".into(),
        ],
    ]
}

fn marketplace_add_args(source: &Source) -> Vec<String> {
    vec![
        "plugin".into(),
        "marketplace".into(),
        "add".into(),
        source.argument(),
    ]
}

fn marketplace_remove_args() -> Vec<String> {
    vec![
        "plugin".into(),
        "marketplace".into(),
        "remove".into(),
        marketplace_name(),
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

/// Claude Code, as far as this module uses it. The real one runs the `claude`
/// program; tests answer for it.
pub(crate) trait Cli {
    /// `claude <args>` with `input` on stdin, stopped after `limit`: its output,
    /// or why it failed, in words.
    fn run(
        &mut self,
        args: &[String],
        input: Option<&[u8]>,
        limit: Duration,
    ) -> Result<String, String>;
}

struct Claude;

impl Cli for Claude {
    fn run(
        &mut self,
        args: &[String],
        input: Option<&[u8]>,
        limit: Duration,
    ) -> Result<String, String> {
        let binary = crate::harness::resolve_claude().ok_or("Claude Code is not installed")?;
        let binary = binary.to_string_lossy();
        let output = match input {
            Some(input) => crate::harness::exec_output_with_input(&binary, args, input, limit)?,
            None => crate::harness::exec_output(&binary, args, None, limit)?,
        };
        if output.status.success() {
            return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(format!(
            "claude {} failed: {}",
            args.get(1).map(String::as_str).unwrap_or(""),
            stderr.trim()
        ))
    }
}

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

/// Which marketplace Claude Code holds under the plugin's marketplace name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Registered {
    /// None, or a list this Claude Code could not give.
    Missing,
    /// The GitHub repository.
    Github,
    /// Any other source: the bundled folder.
    Local,
}

/// The marketplace of `name` in `list` (`claude plugin marketplace list --json`):
/// from GitHub when its entry mentions `repo`, else from somewhere else. The
/// list is read for the repository's name only, so a change in how Claude Code
/// words the rest of an entry does not matter. Accepts a list of entries or an
/// object keyed by marketplace name.
pub(crate) fn registered(list: &Value, name: &str, repo: &str) -> Registered {
    match marketplace_entry(list, name) {
        None => Registered::Missing,
        Some(entry) => {
            let same = |a: &str| !repo.is_empty() && a.eq_ignore_ascii_case(repo);
            // Claude Code's own words: `"source": "github", "repo": "owner/repo"` for a repository,
            // `"source": "directory", "path": ...` for a folder.
            let from_github = match entry.get("source") {
                Some(Value::String(kind)) => {
                    kind == "github" && entry.get("repo").and_then(Value::as_str).is_some_and(same)
                }
                // Another shape (an object source): the repository's name anywhere in the entry.
                _ => {
                    !repo.is_empty()
                        && entry
                            .to_string()
                            .to_ascii_lowercase()
                            .contains(&repo.to_ascii_lowercase())
                }
            };
            if from_github {
                Registered::Github
            } else {
                Registered::Local
            }
        }
    }
}

/// The entry of marketplace `name` in a `marketplace list --json` answer, whether
/// that is a list of entries each with a `name` or an object keyed by name.
fn marketplace_entry<'a>(list: &'a Value, name: &str) -> Option<&'a Value> {
    let named = |items: &'a Vec<Value>| {
        items
            .iter()
            .find(|e| e.get("name").and_then(Value::as_str) == Some(name))
    };
    match list {
        Value::Array(items) => named(items),
        Value::Object(map) => match map.get("marketplaces").and_then(Value::as_array) {
            Some(items) => named(items),
            None => map.get(name),
        },
        _ => None,
    }
}

/// One thing the upkeep may do about the plugin's source.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Step {
    /// Install from the GitHub marketplace Claude Code already holds, needing no network.
    InstallRegistered,
    /// Install from GitHub, replacing a stale registration of the bundled copy.
    InstallGithub,
    /// Install from the bundled copy, replacing a stale registration of GitHub.
    InstallBundled,
    /// Update the marketplace and the plugin from GitHub.
    UpdateFromGithub,
    /// Move an install of the bundled copy to GitHub ([`switch_to_github`]).
    SwitchToGithub,
    /// Leave it as it is.
    Keep,
}

/// What the upkeep does, from where the plugin stands. For a plugin that is not
/// installed the steps are alternatives, tried in order until one installs it; for
/// one that is, the single step.
/// An installed plugin is moved or updated only when GitHub answers; with GitHub
/// down it is left alone, and one that is not installed gets the bundled copy.
pub(crate) fn plan(
    state: Installed,
    registered: Registered,
    github_up: bool,
    has_bundled: bool,
) -> Vec<Step> {
    let mut steps = Vec::new();
    match (state, registered, github_up) {
        (Installed::No, Registered::Github, up) => {
            steps.push(Step::InstallRegistered);
            if up {
                steps.push(Step::InstallGithub);
            }
        }
        (Installed::No, _, true) => steps.push(Step::InstallGithub),
        (Installed::No, _, false) => {}
        (_, Registered::Github, true) => steps.push(Step::UpdateFromGithub),
        (_, Registered::Local, true) => steps.push(Step::SwitchToGithub),
        _ => steps.push(Step::Keep),
    }
    if state == Installed::No && has_bundled {
        steps.push(Step::InstallBundled);
    }
    steps
}

/// A version, `(major, minor, patch)`.
pub(crate) type Version = (u64, u64, u64);

/// The three numbers of `0.4.0`, `v0.4.0` or `0.4.0-dev+abc`; `None` otherwise.
pub(crate) fn version_of(text: &str) -> Option<Version> {
    let core = text
        .trim()
        .trim_start_matches('v')
        .split(['-', '+'])
        .next()?;
    let mut parts = core.split('.');
    let mut number = || parts.next()?.parse::<u64>().ok();
    let version = (number()?, number()?, number()?);
    parts.next().is_none().then_some(version)
}

/// The Inbrowse the engine says it uses, from the file it keeps in its home
/// folder (`tools.inbrowse.in_use_file`, written by the engine's `inbrowse_update.rs`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InUse {
    pub bin: PathBuf,
    pub version: Option<Version>,
}

/// `text` of that file as an [`InUse`], `None` when it does not name a program.
pub(crate) fn read_in_use(text: &str) -> Option<InUse> {
    let record: Value = serde_json::from_str(text).ok()?;
    let bin = record
        .get("bin")
        .and_then(Value::as_str)
        .filter(|b| !b.is_empty())?;
    Some(InUse {
        bin: PathBuf::from(bin),
        version: record
            .get("version")
            .and_then(Value::as_str)
            .and_then(version_of),
    })
}

fn in_use() -> Option<InUse> {
    let file = crate::memory_engine::settings().setup_sources["tools"]["inbrowse"]["in_use_file"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_string();
    if file.is_empty() {
        return None;
    }
    let path = crate::memory_engine::settings().incord_home.join(file);
    read_in_use(&std::fs::read_to_string(path).ok()?)
}

/// The program the plugin runs: the engine's own choice when that file is still
/// there (its updated download, or the bundled reader the engine found beside it),
/// else the reader bundled with this Watchman.
pub(crate) fn choose_reader(in_use: Option<&InUse>, bundled: &Path) -> PathBuf {
    match in_use {
        Some(used) if used.bin.is_file() => used.bin.clone(),
        _ => bundled.to_path_buf(),
    }
}

/// The version of the Inbrowse the plugin will run: what the engine says, else the
/// release Watchman bundles (`tools.inbrowse.bundled_tag`).
fn program_version(in_use: Option<&InUse>) -> Option<Version> {
    in_use.and_then(|used| used.version).or_else(|| {
        let tag = crate::memory_engine::settings().setup_sources["tools"]["inbrowse"]
            ["bundled_tag"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        version_of(&tag)
    })
}

/// Whether a plugin of version `plugin` must wait for the program: the plugin's
/// version is the Inbrowse release it ships with, so one newer than the program in
/// use may call what the program lacks. The engine updates the program on its own
/// schedule; the plugin follows at the next upkeep. With either version unknown
/// there is nothing to wait for.
pub(crate) fn waits_for_the_program(plugin: Option<Version>, program: Option<Version>) -> bool {
    matches!((plugin, program), (Some(plugin), Some(program)) if plugin > program)
}

/// The version of the plugin the marketplace on disk now offers, read from the
/// marketplace's own files: its `marketplace.json` names the plugin's folder, and
/// the folder's `plugin.json` its version. `list` is `marketplace list --json`.
pub(crate) fn available_version(list: &Value, marketplace: &str, plugin: &str) -> Option<Version> {
    let entry = marketplace_entry(list, marketplace)?;
    let root = ["installLocation", "install_location", "path", "location"]
        .iter()
        .find_map(|key| entry.get(*key).and_then(Value::as_str))?;
    let root = Path::new(root);
    let catalog: Value = serde_json::from_str(
        &std::fs::read_to_string(root.join(".claude-plugin").join("marketplace.json")).ok()?,
    )
    .ok()?;
    let source = catalog["plugins"]
        .as_array()?
        .iter()
        .find(|p| p["name"].as_str() == Some(plugin))?["source"]
        .as_str()?
        .to_string();
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(
            root.join(source.trim_start_matches("./"))
                .join(".claude-plugin")
                .join("plugin.json"),
        )
        .ok()?,
    )
    .ok()?;
    version_of(manifest["version"].as_str()?)
}

/// What the upkeep knows when it acts.
pub(crate) struct Ctx {
    pub reader: PathBuf,
    pub origin: String,
    pub bundled: Option<PathBuf>,
    pub github_limit: Duration,
    pub program: Option<Version>,
    /// The owner's saved non-secret options, read before the source is changed, because
    /// removing the marketplace deletes them ([`carried_options`]).
    pub carried: Vec<(String, String)>,
}

fn plugin_state(cli: &mut dyn Cli) -> Result<Installed, String> {
    let text = cli.run(&strings(&["plugin", "list", "--json"]), None, TIMEOUT)?;
    let list: Value = serde_json::from_str(&text)
        .map_err(|e| format!("Claude Code's plugin list was unreadable: {e}"))?;
    Ok(installed(&list))
}

/// `marketplace list --json`; `Null` when this Claude Code cannot give it.
fn marketplaces(cli: &mut dyn Cli) -> Value {
    cli.run(
        &strings(&["plugin", "marketplace", "list", "--json"]),
        None,
        TIMEOUT,
    )
    .ok()
    .and_then(|text| serde_json::from_str(&text).ok())
    .unwrap_or(Value::Null)
}

fn registered_now(cli: &mut dyn Cli) -> Registered {
    registered(&marketplaces(cli), &marketplace_name(), &github())
}

/// Install from `source`; an older Claude Code takes the two plain steps instead.
fn install_from(
    cli: &mut dyn Cli,
    ctx: &Ctx,
    source: &Source,
    limit: Duration,
) -> Result<(), String> {
    match cli.run(&install_args(source, &ctx.reader, &ctx.origin), None, limit) {
        Ok(_) => Ok(()),
        Err(failure) if too_old(&failure) => {
            let [add, install] = two_step_args(source);
            match cli.run(&add, None, limit) {
                Ok(_) => {}
                Err(failure) if already_added(&failure) => {}
                Err(failure) => return Err(failure),
            }
            cli.run(&install, None, limit).map(|_| ())
        }
        Err(failure) => Err(failure),
    }
}

/// Install from the marketplace Claude Code already holds.
fn install_registered(cli: &mut dyn Cli, ctx: &Ctx, limit: Duration) -> Result<(), String> {
    match cli.run(
        &install_registered_args(&ctx.reader, &ctx.origin, &ctx.carried),
        None,
        limit,
    ) {
        Ok(_) => Ok(()),
        Err(failure) if too_old(&failure) => cli
            .run(
                &strings(&["plugin", "install", &id(), "--scope", "user"]),
                None,
                limit,
            )
            .map(|_| ()),
        // An option Claude Code does not accept (the plugin's options changed) must not stop
        // the install: it goes without the carried ones and says so.
        Err(failure) if !ctx.carried.is_empty() => {
            crate::app_log::line(
                "plugins.inbrowse",
                &format!(
                    "the saved options were not accepted ({failure}); installing without them"
                ),
            );
            cli.run(
                &install_registered_args(&ctx.reader, &ctx.origin, &[]),
                None,
                limit,
            )
            .map(|_| ())
        }
        Err(failure) => Err(failure),
    }
}

/// Make the bundled copy the registered marketplace, taking out a GitHub one first.
fn register_bundled(cli: &mut dyn Cli, ctx: &Ctx) -> Result<(), String> {
    let dir = ctx
        .bundled
        .clone()
        .ok_or("this build carries no copy of the Inbrowse plugin")?;
    if registered_now(cli) == Registered::Github {
        // Removing a marketplace may uninstall its plugin; the caller installs it again.
        cli.run(&marketplace_remove_args(), None, TIMEOUT)?;
    }
    match cli.run(&marketplace_add_args(&Source::Bundled(dir)), None, TIMEOUT) {
        Ok(_) => Ok(()),
        Err(failure) if already_added(&failure) => Ok(()),
        Err(failure) => Err(failure),
    }
}

/// Install from the bundled copy whatever is registered now.
fn install_bundled(cli: &mut dyn Cli, ctx: &Ctx) -> Result<(), String> {
    let dir = ctx
        .bundled
        .clone()
        .ok_or("this build carries no copy of the Inbrowse plugin")?;
    if registered_now(cli) == Registered::Github {
        cli.run(&marketplace_remove_args(), None, TIMEOUT)?;
    }
    install_from(cli, ctx, &Source::Bundled(dir), TIMEOUT)
}

/// Install from GitHub, with the stale registration of the bundled copy taken out
/// first: nothing is installed from it, so nothing is lost.
fn install_github(cli: &mut dyn Cli, ctx: &Ctx, registered: Registered) -> Result<(), String> {
    if registered == Registered::Local {
        // A failure here shows when the install below is refused for the name.
        let _ = cli.run(&marketplace_remove_args(), None, TIMEOUT);
    }
    install_from(cli, ctx, &Source::Github(github()), ctx.github_limit)
}

/// Put the plugin back as the owner had it after its source changed: installed
/// (from the marketplace Claude Code holds now, else from the bundled copy), and
/// turned off again when it was off.
fn restore(cli: &mut dyn Cli, ctx: &Ctx, was_off: bool) -> Result<(), String> {
    if plugin_state(cli)? == Installed::No {
        let from_held = install_registered(cli, ctx, ctx.github_limit);
        if let Err(first) = from_held {
            // The marketplace held is not one the plugin can be had from: the bundled copy is.
            register_bundled(cli, ctx)
                .and_then(|()| install_registered(cli, ctx, TIMEOUT))
                .map_err(|second| format!("{first}; and from the bundled copy: {second}"))?;
        }
    }
    if was_off && plugin_state(cli)? == Installed::On {
        cli.run(&strings(&["plugin", "disable", &id()]), None, TIMEOUT)?;
    }
    Ok(())
}

/// Move an installed plugin from the bundled copy to GitHub, once, without leaving
/// it uninstalled. Claude Code will not add the name from another source while it
/// holds one, so the marketplace is removed, which uninstalls the plugin and deletes
/// its saved options; GitHub is added; and [`restore`] installs the plugin again with
/// the options carried in `ctx` and turns it off again if it was off. If GitHub
/// cannot be fetched after the removal the bundled copy is added back and installed
/// instead, and the next upkeep tries again.
fn switch_to_github(cli: &mut dyn Cli, ctx: &Ctx, state: Installed) -> Result<String, String> {
    let was_off = state == Installed::Off;
    if let Err(why) = cli.run(&marketplace_remove_args(), None, TIMEOUT) {
        // Nothing was changed: the bundled copy stays.
        return Ok(format!(
            "kept on the bundled copy: Claude Code would not take the marketplace out ({why})"
        ));
    }
    let kept: Vec<&str> = ctx.carried.iter().map(|(key, _)| key.as_str()).collect();
    crate::app_log::line(
        "plugins.inbrowse",
        &format!(
            "changing the plugin's source to GitHub: options carried over: [{}]; any secret option (the engine's key) was cleared by Claude Code and is set again from the engine when it wants one",
            kept.join(", ")
        ),
    );
    let mut how = "moved to GitHub; the plugin was installed again";
    if let Err(why) = cli.run(
        &marketplace_add_args(&Source::Github(github())),
        None,
        ctx.github_limit,
    ) {
        how = "kept on the bundled copy: GitHub could not be fetched";
        crate::app_log::line("plugins.inbrowse", &format!("GitHub did not answer after the marketplace was removed ({why}); the bundled copy is put back"));
        // A failure here is not final: `restore` below tries the bundled copy again and reports.
        let _ = register_bundled(cli, ctx);
    }
    restore(cli, ctx, was_off).map_err(|why| {
        format!("the plugin could not be put back after changing its source: {why}")
    })?;
    Ok(how.to_string())
}

/// Ask Claude Code to fetch the marketplace again and the plugin to update, unless
/// the new plugin needs a newer Inbrowse than is in use.
fn update_from_github(cli: &mut dyn Cli, ctx: &Ctx) -> Result<String, String> {
    let market = marketplace_name();
    if let Err(why) = cli.run(
        &strings(&["plugin", "marketplace", "update", &market]),
        None,
        ctx.github_limit,
    ) {
        return Ok(format!(
            "kept as it is: GitHub could not be fetched ({why})"
        ));
    }
    let offered = available_version(&marketplaces(cli), &market, &name());
    if waits_for_the_program(offered, ctx.program) {
        return Ok(
            "kept as it is: the newer plugin waits for the engine to update Inbrowse first"
                .to_string(),
        );
    }
    match cli.run(
        &strings(&["plugin", "update", &id()]),
        None,
        ctx.github_limit,
    ) {
        Ok(_) => Ok("updated from GitHub".to_string()),
        Err(why) => Ok(format!(
            "kept as it is: the plugin update did not finish ({why})"
        )),
    }
}

/// Act on [`plan`]: what was done, in words. For a plugin that is not installed the
/// steps are tried in turn, and the failure of every one is the error; for one that
/// is, a GitHub step that fails leaves it as it was and says so as a result, not an error.
pub(crate) fn converge(
    cli: &mut dyn Cli,
    ctx: &Ctx,
    state: Installed,
    github_up: bool,
) -> Result<String, String> {
    let held = registered_now(cli);
    let steps = plan(state, held, github_up, ctx.bundled.is_some());
    if state != Installed::No {
        return match steps.first() {
            Some(Step::UpdateFromGithub) => update_from_github(cli, ctx),
            Some(Step::SwitchToGithub) => switch_to_github(cli, ctx, state),
            _ => Ok("pointed at this Watchman".to_string()),
        };
    }
    let mut failures = Vec::new();
    for step in steps {
        let (done, what) = match step {
            Step::InstallRegistered => (
                install_registered(cli, ctx, ctx.github_limit),
                "installed from GitHub",
            ),
            Step::InstallGithub => (install_github(cli, ctx, held), "installed from GitHub"),
            Step::InstallBundled => (
                install_bundled(cli, ctx),
                if github_up {
                    "installed from the bundled copy: GitHub could not be used"
                } else {
                    "installed from the bundled copy: GitHub could not be reached"
                },
            ),
            Step::UpdateFromGithub | Step::SwitchToGithub | Step::Keep => continue,
        };
        match done {
            Ok(()) => return Ok(what.to_string()),
            Err(failure) => failures.push(failure),
        }
    }
    if failures.is_empty() {
        return Err(
            "GitHub could not be reached and this build carries no copy of the Inbrowse plugin"
                .to_string(),
        );
    }
    Err(failures.join("; "))
}

/// Whether GitHub answers: a request to the repository's page, stopped after a few
/// seconds, so a machine that cannot reach it goes on at once with what it has.
/// Claude Code's own fetch (the clone) is what actually has to work; that is
/// decided by its result, and it has its own limit.
fn github_reachable() -> bool {
    let url = setting("reach_url").replace("{repo}", &github());
    if url.is_empty() {
        return false;
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(seconds("reach_secs", 6))
        .build();
    agent.head(&url).call().is_ok()
}

/// Set the plugin up as the settings say, and point its options at this Watchman's
/// engine and its Inbrowse; what was done, in words.
pub(crate) fn ensure(app: &AppHandle, list: &Value) -> Result<String, String> {
    let bundled_reader =
        crate::web_reader::reader_path(app).ok_or("this build carries no web reader")?;
    let used = in_use();
    let reader = choose_reader(used.as_ref(), &bundled_reader);
    let origin = crate::runtime::engine::default_origin();
    let key = crate::runtime::engine::engine_key();
    let state = installed(list);
    let marker = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(ENABLED_MARKER));
    let marked = marker.as_ref().is_some_and(|m| m.is_file());
    let ctx = Ctx {
        reader: reader.clone(),
        origin: origin.clone(),
        bundled: marketplace_dir(app),
        github_limit: seconds("github_secs", 90),
        program: program_version(used.as_ref()),
        carried: saved_options(),
    };
    let mut cli = Claude;
    let did = converge(&mut cli, &ctx, state, github_reachable())?;
    // Set every time: a moved install, the engine's key, or a newer program changes them. A
    // Claude Code with no `plugin configure` cannot take them, and the app says so plainly.
    let values =
        serde_json::to_vec(&option_values(&reader, &origin, key)).map_err(|e| e.to_string())?;
    cli.run(
        &[
            "plugin".into(),
            "configure".into(),
            id(),
            "--values-stdin".into(),
        ],
        Some(&values),
        TIMEOUT,
    )
    .map_err(|failure| {
        if too_old(&failure) {
            NEEDS_NEWER_CLAUDE.to_string()
        } else {
            failure
        }
    })?;
    // On by default (the owner, 2026-11-03). Switched on once per machine, for a fresh
    // install and for one that is off with no mark that Watchman ever switched it on (the
    // engine's lean start used to switch it off right after the install); after that the
    // owner's own switch is respected.
    if should_enable(state, marked) {
        let enabled = cli.run(&["plugin".into(), "enable".into(), id()], None, TIMEOUT);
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
            let _ = std::fs::write(
                marker,
                b"Watchman has set Inbrowse up and switched it on once\n",
            );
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
