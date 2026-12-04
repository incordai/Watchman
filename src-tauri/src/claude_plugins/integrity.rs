// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Whether each installed Claude Code plugin is whole on disk, and putting it
//! back when it is not.
//!
//! Claude Code records what is installed in `<claude config>/plugins/installed_plugins.json`
//! and runs a plugin's hooks and MCP servers from that record's `installPath`.
//! An install or update that stops halfway leaves a record that points at an
//! incomplete folder, and every hook that names a missing file then fails on
//! every prompt (2026-10-27: security-guidance 2.0.17 without its
//! `hooks/sg-python.sh`) while the record still reads "installed".
//!
//! So a plugin counts as whole only when its folder exists and every file its
//! manifests name (`.claude-plugin/plugin.json`, `hooks/hooks.json`,
//! `.mcp.json`, through `${CLAUDE_PLUGIN_ROOT}` or a `./` path) exists inside
//! that folder and is not empty. A path that leaves the folder is not
//! followed. A broken plugin is reinstalled (`check_and_repair`, driven by
//! `super::maintain` through `super::CliFixer`) and checked again.

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

/// One record of `installed_plugins.json`.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct InstalledRecord {
    /// `name@marketplace`.
    pub id: String,
    /// `user`, `project`, `local` or `managed`.
    pub scope: String,
    /// The project a `project` or `local` install belongs to.
    pub project_path: Option<String>,
    pub install_path: PathBuf,
}

impl InstalledRecord {
    /// The same install: id, scope and project. The folder may differ, since
    /// a reinstall can land in a new one.
    pub(crate) fn same_install(&self, other: &InstalledRecord) -> bool {
        self.id == other.id && self.scope == other.scope && self.project_path == other.project_path
    }
}

/// Every record in `installed_plugins.json` (`{"plugins": {id: [record, …]}}`),
/// every scope. A record with no `installPath` names nothing to check.
pub(crate) fn installed_records(file: &Value) -> Vec<InstalledRecord> {
    let Some(plugins) = file.get("plugins").and_then(Value::as_object) else {
        return Vec::new();
    };
    plugins
        .iter()
        .flat_map(|(id, records)| {
            records
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(move |record| {
                    let install_path = record.get("installPath")?.as_str()?;
                    Some(InstalledRecord {
                        id: id.clone(),
                        scope: record
                            .get("scope")
                            .and_then(Value::as_str)
                            .unwrap_or("user")
                            .to_string(),
                        project_path: record
                            .get("projectPath")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        install_path: PathBuf::from(install_path),
                    })
                })
        })
        .collect()
}

const ROOT_VARS: [&str; 2] = ["${CLAUDE_PLUGIN_ROOT}", "$CLAUDE_PLUGIN_ROOT"];

/// The paths after `${CLAUDE_PLUGIN_ROOT}` in `text`, e.g. `/hooks/run.sh`
/// from `bash "${CLAUDE_PLUGIN_ROOT}/hooks/run.sh" arg`. A quoted path ends at
/// its closing quote, a bare one at whitespace or a shell operator. One that
/// still holds a variable or a glob cannot be resolved and is left out.
fn root_refs(text: &str, out: &mut BTreeSet<String>) {
    for var in ROOT_VARS {
        let mut rest = text;
        while let Some(at) = rest.find(var) {
            let quote = rest[..at]
                .chars()
                .last()
                .filter(|c| *c == '"' || *c == '\'');
            let after = &rest[at + var.len()..];
            rest = after;
            // `$CLAUDE_PLUGIN_ROOT_X` is another variable.
            if after.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_') {
                continue;
            }
            let end = after
                .find(|c: char| match quote {
                    Some(q) => c == q,
                    None => c.is_whitespace() || "\"'`;|&<>()".contains(c),
                })
                .unwrap_or(after.len());
            let path = &after[..end];
            rest = &after[end..];
            if path.starts_with(['/', '\\']) && !path.contains(['$', '*', '?']) {
                out.insert(path.to_string());
            }
        }
    }
}

/// Every `${CLAUDE_PLUGIN_ROOT}` path in any string of `manifest`.
fn manifest_refs(manifest: &Value, out: &mut BTreeSet<String>) {
    match manifest {
        Value::String(text) => root_refs(text, out),
        Value::Array(items) => items.iter().for_each(|item| manifest_refs(item, out)),
        Value::Object(fields) => fields.values().for_each(|value| manifest_refs(value, out)),
        _ => {}
    }
}

/// `plugin.json` fields whose `./` paths are files or folders of the plugin.
const PATH_FIELDS: [&str; 7] = [
    "hooks",
    "mcpServers",
    "commands",
    "agents",
    "skills",
    "outputStyles",
    "lspServers",
];

/// The `./` paths `plugin.json` names in its path fields, as a string or a list.
fn plugin_json_paths(plugin: &Value) -> Vec<(String, String)> {
    PATH_FIELDS
        .iter()
        .flat_map(|field| {
            let value = plugin.get(*field);
            let strings: Vec<&str> = match value {
                Some(Value::String(path)) => vec![path.as_str()],
                Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).collect(),
                _ => Vec::new(),
            };
            strings
                .into_iter()
                .filter(|path| path.starts_with("./"))
                .map(|path| (field.to_string(), path.to_string()))
                .collect::<Vec<_>>()
        })
        .collect()
}

/// `rel` under `root`, or `None` when it leaves `root`: `..` past the top, an
/// absolute path, or a link that resolves outside.
fn inside(root: &Path, rel: &str) -> Option<PathBuf> {
    let mut clean = PathBuf::new();
    for part in Path::new(rel.trim_start_matches(['/', '\\'])).components() {
        match part {
            Component::Normal(name) => clean.push(name),
            Component::CurDir => {}
            Component::ParentDir => {
                if !clean.pop() {
                    return None;
                }
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if clean.as_os_str().is_empty() {
        return None;
    }
    let path = root.join(&clean);
    if let (Ok(real_root), Ok(real)) = (root.canonicalize(), path.canonicalize()) {
        if !real.starts_with(&real_root) {
            return None;
        }
    }
    Some(path)
}

/// `rel` as the owner reads it: forward slashes, no leading `./` or `/`.
fn shown(rel: &str) -> String {
    rel.trim_start_matches("./")
        .trim_start_matches(['/', '\\'])
        .replace('\\', "/")
}

/// What is wrong with `path` (a file must have content), or `None`.
fn problem(path: &Path, rel: &str) -> Option<String> {
    match std::fs::metadata(path) {
        Err(_) => Some(shown(rel)),
        Ok(meta) if meta.is_file() && meta.len() == 0 => Some(format!("{} (empty)", shown(rel))),
        Ok(_) => None,
    }
}

/// Reads one manifest: `None` when it is not there, `Err` when it is there
/// but empty or not JSON.
fn read_manifest(path: &Path) -> Option<Result<Value, ()>> {
    let bytes = std::fs::read(path).ok()?;
    Some(serde_json::from_slice(&bytes).map_err(|_| ()))
}

/// What the plugin installed at `root` is missing: its folder, a manifest that
/// is empty or unreadable, or a file a manifest names that is absent or empty.
/// Empty when the plugin is whole.
pub(crate) fn check_plugin(root: &Path) -> Vec<String> {
    if !root.is_dir() {
        return vec!["the plugin's folder".to_string()];
    }
    let mut missing: BTreeSet<String> = BTreeSet::new();
    let mut refs: BTreeSet<String> = BTreeSet::new();
    let mut unreadable: BTreeSet<String> = BTreeSet::new();
    let mut manifests: BTreeSet<String> = ["hooks/hooks.json", ".mcp.json"]
        .into_iter()
        .map(str::to_string)
        .collect();

    let plugin_json = ".claude-plugin/plugin.json";
    match read_manifest(&root.join(plugin_json)) {
        None => {}
        Some(Err(())) => {
            missing.insert(format!("{plugin_json} (unreadable)"));
        }
        Some(Ok(plugin)) => {
            manifest_refs(&plugin, &mut refs);
            for (field, path) in plugin_json_paths(&plugin) {
                // A hooks or MCP file plugin.json names is read like the defaults.
                if (field == "hooks" || field == "mcpServers") && path.ends_with(".json") {
                    manifests.insert(shown(&path));
                }
                refs.insert(path);
            }
        }
    }

    for manifest in &manifests {
        let Some(path) = inside(root, manifest) else {
            continue;
        };
        match read_manifest(&path) {
            None => {}
            Some(Err(())) => {
                missing.insert(format!("{manifest} (unreadable)"));
                unreadable.insert(manifest.clone());
            }
            Some(Ok(value)) => manifest_refs(&value, &mut refs),
        }
    }

    for rel in &refs {
        let Some(path) = inside(root, rel) else {
            continue;
        };
        // A manifest already reported as unreadable is not listed twice.
        if unreadable.contains(&shown(rel)) {
            continue;
        }
        if let Some(problem) = problem(&path, rel) {
            missing.insert(problem);
        }
    }
    missing.into_iter().collect()
}

/// Where one install stands after a check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HealthStatus {
    Ok,
    /// Found broken; being reinstalled now.
    Repairing,
    /// Was broken; whole again after a reinstall.
    Repaired,
    /// Still broken after the attempt; `reason` says why.
    RepairFailed,
}

/// One install's integrity, as the Plugins page and the notices show it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHealth {
    pub id: String,
    pub scope: String,
    pub project_path: Option<String>,
    pub status: HealthStatus,
    /// What the check found missing or empty (still missing, after a failed repair).
    pub missing: Vec<String>,
    /// Why the repair failed.
    pub reason: Option<String>,
}

/// What `check_and_repair` acts through: the real one runs Claude Code's CLI
/// (`super::CliFixer`); tests count calls.
pub(crate) trait Fixer {
    /// What `record`'s install is missing now, read fresh from disk.
    fn check(&self, record: &InstalledRecord) -> Vec<String>;
    /// Keeps a copy of `installed_plugins.json`; called once, before the first reinstall.
    fn backup(&mut self) -> Result<(), String>;
    /// Uninstalls and installs `record`'s plugin again, same id and scope.
    fn reinstall(&mut self, record: &InstalledRecord) -> Result<(), String>;
    /// Every change of state, so the page can show "repairing" while it runs.
    fn report(&mut self, health: &[PluginHealth]);
}

/// Checks every install; reinstalls only the broken ones, after one backup,
/// and checks each again. One still broken afterwards is `RepairFailed` with
/// the CLI's reason, or what is still missing.
pub(crate) fn check_and_repair(
    records: &[InstalledRecord],
    fixer: &mut impl Fixer,
) -> Vec<PluginHealth> {
    let mut health: Vec<PluginHealth> = records
        .iter()
        .map(|record| {
            let missing = fixer.check(record);
            PluginHealth {
                id: record.id.clone(),
                scope: record.scope.clone(),
                project_path: record.project_path.clone(),
                status: if missing.is_empty() {
                    HealthStatus::Ok
                } else {
                    HealthStatus::Repairing
                },
                missing,
                reason: None,
            }
        })
        .collect();
    fixer.report(&health);
    if health.iter().all(|h| h.status == HealthStatus::Ok) {
        return health;
    }

    let backup = fixer.backup();
    for (index, record) in records.iter().enumerate() {
        if health[index].status != HealthStatus::Repairing {
            continue;
        }
        // Another install's reinstall may have mended this folder already.
        let attempt = if fixer.check(record).is_empty() {
            Ok(())
        } else {
            match &backup {
                Err(error) => Err(format!(
                    "Couldn't back up installed_plugins.json first, so nothing was changed: {error}"
                )),
                Ok(()) => fixer.reinstall(record),
            }
        };
        let after = fixer.check(record);
        let entry = &mut health[index];
        if after.is_empty() {
            entry.status = HealthStatus::Repaired;
            entry.reason = None;
        } else {
            entry.status = HealthStatus::RepairFailed;
            entry.reason = Some(attempt.err().unwrap_or_else(|| {
                format!("Still missing after reinstalling: {}", after.join(", "))
            }));
            entry.missing = after;
        }
        fixer.report(&health);
    }
    health
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;
    use serde_json::json;
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// The shape of security-guidance 2.0.17's hooks.json, which named
    /// `hooks/sg-python.sh` on every event.
    fn hooks_json() -> String {
        json!({"hooks": {"UserPromptSubmit": [{"hooks": [{
            "type": "command",
            "command": "bash \"${CLAUDE_PLUGIN_ROOT}/hooks/sg-python.sh\" \"${CLAUDE_PLUGIN_ROOT}/hooks/security_reminder_hook.py\""
        }]}]}})
        .to_string()
    }

    fn whole_plugin(root: &Path) {
        write(
            root,
            ".claude-plugin/plugin.json",
            r#"{"name":"security-guidance"}"#,
        );
        write(root, "hooks/hooks.json", &hooks_json());
        write(root, "hooks/sg-python.sh", "#!/bin/sh\n");
        write(root, "hooks/security_reminder_hook.py", "print()\n");
    }

    #[test]
    fn a_complete_plugin_is_whole() {
        let dir = TestDir::new("plugin-whole");
        whole_plugin(&dir);
        write(
            &dir,
            ".mcp.json",
            r#"{"mcpServers":{"x":{"command":"node","args":["${CLAUDE_PLUGIN_ROOT}/server.js"]}}}"#,
        );
        write(&dir, "server.js", "1");
        assert_eq!(check_plugin(&dir), Vec::<String>::new());
    }

    #[test]
    fn a_file_a_hook_names_that_is_gone_breaks_the_plugin() {
        let dir = TestDir::new("plugin-missing");
        whole_plugin(&dir);
        std::fs::remove_file(dir.join("hooks/sg-python.sh")).unwrap();
        assert_eq!(check_plugin(&dir), ["hooks/sg-python.sh"]);
    }

    #[test]
    fn an_empty_file_breaks_the_plugin() {
        let dir = TestDir::new("plugin-empty");
        whole_plugin(&dir);
        write(&dir, "hooks/security_reminder_hook.py", "");
        assert_eq!(
            check_plugin(&dir),
            ["hooks/security_reminder_hook.py (empty)"]
        );
    }

    #[test]
    fn a_missing_folder_or_unreadable_manifest_breaks_the_plugin() {
        let dir = TestDir::new("plugin-folder");
        assert_eq!(check_plugin(&dir.join("2.0.17")), ["the plugin's folder"]);
        write(&dir, "hooks/hooks.json", "");
        assert_eq!(check_plugin(&dir), ["hooks/hooks.json (unreadable)"]);
    }

    #[test]
    fn paths_that_leave_the_plugin_folder_are_not_followed() {
        let outer = TestDir::new("plugin-escape");
        let root = outer.join("plugin");
        whole_plugin(&root);
        // None of these exist, and none may be looked for.
        write(
            &root,
            ".mcp.json",
            &json!({"mcpServers": {"x": {"command": "${CLAUDE_PLUGIN_ROOT}/../outside.sh",
                "args": ["/usr/bin/env", "${CLAUDE_PLUGIN_ROOT}/a/../../../etc/passwd",
                         "${CLAUDE_PLUGIN_ROOT}/bin/${PLATFORM}/run", "$CLAUDE_PLUGIN_ROOT_OTHER/x"]}}})
            .to_string(),
        );
        write(
            &root,
            ".claude-plugin/plugin.json",
            r#"{"commands":"./../../commands"}"#,
        );
        assert_eq!(check_plugin(&root), Vec::<String>::new());
    }

    #[test]
    fn plugin_json_names_its_own_files() {
        let dir = TestDir::new("plugin-json");
        write(
            &dir,
            ".claude-plugin/plugin.json",
            r#"{"hooks":"./config/hooks.json","commands":["./commands/a.md"],"agents":"./agents/"}"#,
        );
        write(
            &dir,
            "config/hooks.json",
            r#"{"hooks":{"Stop":[{"hooks":[{"command":"$CLAUDE_PLUGIN_ROOT/stop.sh"}]}]}}"#,
        );
        write(&dir, "commands/a.md", "# a");
        std::fs::create_dir_all(dir.join("agents")).unwrap();
        assert_eq!(check_plugin(&dir), ["stop.sh"]);
        write(&dir, "stop.sh", "exit 0");
        assert_eq!(check_plugin(&dir), Vec::<String>::new());
    }

    #[test]
    fn records_come_from_every_scope() {
        let file = json!({"version": 2, "plugins": {
            "security-guidance@claude-plugins-official": [
                {"scope": "user", "installPath": "/c/sg/2.0.17", "version": "2.0.17"}
            ],
            "liquid-glass@liquid-glass-skills": [
                {"scope": "project", "projectPath": "/p/chat", "installPath": "/c/lg/1.0.0"},
                {"scope": "local", "projectPath": "/p/other"}
            ]
        }});
        let records = installed_records(&file);
        assert_eq!(
            records.len(),
            2,
            "a record with no installPath names nothing to check"
        );
        let glass = records.iter().find(|r| r.scope == "project").unwrap();
        assert_eq!(glass.id, "liquid-glass@liquid-glass-skills");
        assert_eq!(glass.project_path.as_deref(), Some("/p/chat"));
        assert_eq!(installed_records(&json!([])), Vec::new());
    }

    /// Plugins whose files are `missing` until reinstalled; `fixes` says
    /// whether a reinstall mends them.
    struct FakeFixer {
        missing: RefCell<BTreeMap<String, Vec<String>>>,
        fixes: bool,
        backup_ok: bool,
        reinstall_error: Option<String>,
        backups: usize,
        reinstalled: Vec<String>,
        reports: Vec<Vec<HealthStatus>>,
    }

    impl FakeFixer {
        fn new(broken: &[&str]) -> Self {
            FakeFixer {
                missing: RefCell::new(
                    broken
                        .iter()
                        .map(|id| (id.to_string(), vec!["hooks/sg-python.sh".to_string()]))
                        .collect(),
                ),
                fixes: true,
                backup_ok: true,
                reinstall_error: None,
                backups: 0,
                reinstalled: Vec::new(),
                reports: Vec::new(),
            }
        }
    }

    impl Fixer for FakeFixer {
        fn check(&self, record: &InstalledRecord) -> Vec<String> {
            self.missing
                .borrow()
                .get(&record.id)
                .cloned()
                .unwrap_or_default()
        }
        fn backup(&mut self) -> Result<(), String> {
            self.backups += 1;
            if self.backup_ok {
                Ok(())
            } else {
                Err("disk full".into())
            }
        }
        fn reinstall(&mut self, record: &InstalledRecord) -> Result<(), String> {
            self.reinstalled.push(record.id.clone());
            if self.fixes {
                self.missing.borrow_mut().remove(&record.id);
            }
            match &self.reinstall_error {
                Some(error) => Err(error.clone()),
                None => Ok(()),
            }
        }
        fn report(&mut self, health: &[PluginHealth]) {
            self.reports.push(health.iter().map(|h| h.status).collect());
        }
    }

    fn record(id: &str) -> InstalledRecord {
        InstalledRecord {
            id: id.to_string(),
            scope: "user".to_string(),
            project_path: None,
            install_path: PathBuf::from("/nowhere"),
        }
    }

    #[test]
    fn only_a_broken_plugin_is_reinstalled_then_checked_again() {
        let records = [record("ok@m"), record("broken@m")];
        let mut fixer = FakeFixer::new(&["broken@m"]);
        let health = check_and_repair(&records, &mut fixer);
        assert_eq!(fixer.reinstalled, ["broken@m"]);
        assert_eq!(fixer.backups, 1, "backed up once before changing anything");
        assert_eq!(
            health.iter().map(|h| h.status).collect::<Vec<_>>(),
            [HealthStatus::Ok, HealthStatus::Repaired]
        );
        assert_eq!(
            fixer.reports.first().unwrap(),
            &[HealthStatus::Ok, HealthStatus::Repairing],
            "the page hears 'repairing' before the reinstall runs"
        );
    }

    #[test]
    fn nothing_is_touched_when_every_plugin_is_whole() {
        let mut fixer = FakeFixer::new(&[]);
        let health = check_and_repair(&[record("a@m"), record("b@m")], &mut fixer);
        assert!(fixer.reinstalled.is_empty());
        assert_eq!(fixer.backups, 0);
        assert!(health.iter().all(|h| h.status == HealthStatus::Ok));
    }

    #[test]
    fn a_repair_that_leaves_it_broken_is_surfaced() {
        let mut fixer = FakeFixer::new(&["broken@m"]);
        fixer.fixes = false;
        let health = check_and_repair(&[record("broken@m")], &mut fixer);
        assert_eq!(health[0].status, HealthStatus::RepairFailed);
        assert_eq!(
            health[0].reason.as_deref(),
            Some("Still missing after reinstalling: hooks/sg-python.sh")
        );
        assert_eq!(health[0].missing, ["hooks/sg-python.sh"]);

        let mut fixer = FakeFixer::new(&["broken@m"]);
        fixer.fixes = false;
        fixer.reinstall_error = Some("Plugin not found in marketplace".into());
        let health = check_and_repair(&[record("broken@m")], &mut fixer);
        assert_eq!(
            (health[0].status, health[0].reason.as_deref()),
            (
                HealthStatus::RepairFailed,
                Some("Plugin not found in marketplace")
            )
        );
    }

    #[test]
    fn no_reinstall_without_a_backup() {
        let mut fixer = FakeFixer::new(&["broken@m"]);
        fixer.backup_ok = false;
        let health = check_and_repair(&[record("broken@m")], &mut fixer);
        assert!(fixer.reinstalled.is_empty());
        assert_eq!(health[0].status, HealthStatus::RepairFailed);
        assert!(health[0].reason.as_deref().unwrap().contains("disk full"));
    }
}
