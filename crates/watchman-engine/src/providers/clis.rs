//! Local CLI binary resolution, `--version` inspection, and per-scope provider preferences.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::registry::{HARNESS_DEFS, user_home};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectProviderOverride {
    #[serde(default)]
    pub default_harness: Option<String>,
    #[serde(default)]
    pub default_models: BTreeMap<String, String>,
    #[serde(default)]
    pub hidden_in_picker: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProvidersPrefs {
    #[serde(default = "default_harness_value")]
    pub default_harness: String,
    #[serde(default)]
    pub default_models: BTreeMap<String, String>,
    #[serde(default)]
    pub default_efforts: BTreeMap<String, String>,
    #[serde(default)]
    pub hidden_in_picker: Vec<String>,
    #[serde(default)]
    pub binary_paths: BTreeMap<String, String>,
    #[serde(default)]
    pub project_overrides: BTreeMap<String, ProjectProviderOverride>,
    #[serde(default)]
    pub show_remaining_usage: bool,
    #[serde(default = "default_true")]
    pub claude_hooks: bool,
}

fn default_harness_value() -> String {
    String::new()
}

pub(crate) fn default_true() -> bool {
    true
}

impl Default for ProvidersPrefs {
    fn default() -> Self {
        Self {
            default_harness: default_harness_value(),
            default_models: BTreeMap::new(),
            default_efforts: BTreeMap::new(),
            hidden_in_picker: Vec::new(),
            binary_paths: BTreeMap::new(),
            project_overrides: BTreeMap::new(),
            show_remaining_usage: false,
            claude_hooks: true,
        }
    }
}

fn prefs_path() -> Option<PathBuf> {
    user_home().map(|h| h.join(".incord").join("watchman").join("providers-prefs.json"))
}

pub fn load_providers_prefs() -> ProvidersPrefs {
    let Some(path) = prefs_path() else {
        return ProvidersPrefs::default();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_providers_prefs(prefs: &ProvidersPrefs) -> Result<(), String> {
    let path = prefs_path().ok_or("No home directory for provider preferences")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{json}\n")).map_err(|e| e.to_string())
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CliBinaryStatus {
    pub harness: String,
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub overridden: bool,
    pub error: Option<String>,
}

pub(crate) fn resolve_all_on_path(bin: &str) -> Vec<PathBuf> {
    #[cfg(windows)]
    let exts = [".exe", ".cmd", ".bat", ".com"];
    #[cfg(not(windows))]
    let exts = [""];

    let mut out = Vec::new();
    let mut push_unique = |candidate: PathBuf| {
        if candidate.is_file() && !out.contains(&candidate) {
            out.push(candidate);
        }
    };

    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        for base in [dir.to_path_buf(), dir.join("binaries")] {
            for ext in exts {
                push_unique(base.join(format!("{bin}{ext}")));
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for ext in exts {
                push_unique(dir.join(format!("{bin}{ext}")));
            }
        }
    }

    if let Some(home) = user_home() {
        let extra_dirs = [
            home.join(".grok").join("bin"),
            home.join("AppData").join("Local").join("agy").join("bin"),
            home.join(".local").join("bin"),
            home.join(".claude").join("bin"),
            home.join(".cargo").join("bin"),
            home.join(".npm-global").join("bin"),
            home.join("AppData").join("Roaming").join("npm"),
            home.join(".opencode").join("bin"),
            home.join(".bun").join("bin"),
            home.join("scoop").join("shims"),
        ];
        for dir in extra_dirs {
            for ext in exts {
                push_unique(dir.join(format!("{bin}{ext}")));
            }
        }
    }
    out
}

pub(crate) fn resolve_on_path(bin: &str) -> Option<PathBuf> {
    resolve_all_on_path(bin).into_iter().next()
}

fn terminate_probe_process(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(not(windows))]
    let _ = pid;
}

fn probe_full_output(path: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = if cfg!(windows)
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
    {
        let mut c = Command::new("cmd.exe");
        c.arg("/C").arg(path).args(args);
        c
    } else if cfg!(windows)
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("ps1"))
    {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(path)
            .args(args);
        c
    } else {
        let mut c = Command::new(path);
        c.args(args);
        c
    };

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = cmd.spawn().ok()?;
    let pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let out_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stdout_pipe {
            let _ = r.take(65_536).read_to_end(&mut buf);
        }
        buf
    });
    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = stderr_pipe {
            let _ = r.take(65_536).read_to_end(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + Duration::from_secs(3);
    let exited = loop {
        match child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) => {
                if Instant::now() >= deadline {
                    terminate_probe_process(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    break false;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                terminate_probe_process(pid);
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    if !exited {
        return None;
    }

    let out_bytes = out_handle.join().unwrap_or_default();
    let err_bytes = err_handle.join().unwrap_or_default();
    Some(format!(
        "{}\n{}",
        String::from_utf8_lossy(&out_bytes),
        String::from_utf8_lossy(&err_bytes)
    ))
}

fn probe_version(path: &Path, args: &[&str]) -> Option<String> {
    let combined = probe_full_output(path, args)?;
    let first = combined.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(first.chars().take(80).collect())
}

fn probe_help_output(path: &Path) -> Option<String> {
    probe_full_output(path, &["--help"]).map(|s| s.to_ascii_lowercase())
}

/// Resolves the first validated executable for `harness` across `PATH`, user install dirs,
/// Antigravity sibling CLI beside ACP server, and Windows npm platform packages.
pub fn resolve_validated_harness_binary(harness: &str) -> Option<PathBuf> {
    let def = HARNESS_DEFS.iter().find(|d| d.id == harness)?;
    for bin in def.bins {
        for candidate in resolve_all_on_path(bin) {
            if binary_matches_harness(harness, &candidate) {
                return Some(candidate);
            }
        }
    }
    if harness == "antigravity"
        && let Some(found) = resolve_antigravity_acp_and_cli()
    {
        return Some(found);
    }
    resolve_npm_package_binary(harness)
}

pub fn inspect_cli_binary(harness: &str, override_path: Option<&str>) -> CliBinaryStatus {
    let Some(def) = HARNESS_DEFS.iter().find(|d| d.id == harness) else {
        return CliBinaryStatus {
            harness: harness.to_string(),
            error: Some(format!("Unknown CLI harness: {harness}")),
            ..CliBinaryStatus::default()
        };
    };

    if let Some(custom) = override_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        if !p.is_file() {
            return CliBinaryStatus {
                harness: harness.to_string(),
                available: false,
                path: Some(custom.to_string()),
                version: None,
                overridden: true,
                error: Some("Configured binary path was not found on disk.".into()),
            };
        }
        let version = probe_version(&p, def.version_args);
        return CliBinaryStatus {
            harness: harness.to_string(),
            available: true,
            path: Some(p.display().to_string()),
            version,
            overridden: true,
            error: None,
        };
    }

    if let Some(found) = resolve_validated_harness_binary(harness) {
        let version = probe_version(&found, def.version_args);
        return CliBinaryStatus {
            harness: harness.to_string(),
            available: true,
            path: Some(found.display().to_string()),
            version,
            overridden: false,
            error: None,
        };
    }

    CliBinaryStatus {
        harness: harness.to_string(),
        available: false,
        path: None,
        version: None,
        overridden: false,
        error: None,
    }
}

fn binary_stem_eq(path: &Path, expected: &str) -> bool {
    path.file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case(expected))
}

fn path_has_component(path: &Path, needle: &str) -> bool {
    path.components().any(|c| {
        c.as_os_str()
            .to_str()
            .is_some_and(|s| s.eq_ignore_ascii_case(needle))
    })
}

fn file_contains_markers(path: &Path, markers: &[&str]) -> bool {
    const CHUNK: usize = 1024 * 1024;
    const OVERLAP: usize = 64;
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut buf = vec![0u8; CHUNK + OVERLAP];
    let mut carry = 0usize;
    loop {
        let Ok(n) = file.read(&mut buf[carry..]) else {
            return false;
        };
        if n == 0 {
            return false;
        }
        let filled = carry + n;
        let text = String::from_utf8_lossy(&buf[..filled]);
        if markers.iter().any(|m| text.contains(m)) {
            return true;
        }
        carry = filled.min(OVERLAP);
        buf.copy_within(filled - carry..filled, 0);
    }
}

/// Validates ambiguous binary names (`pi`, `omp`, `fx`, `grok`, `agent`) 1:1 with `resolve_probes.rs`.
pub fn binary_matches_harness(harness: &str, path: &Path) -> bool {
    match harness {
        "pi" => {
            if binary_stem_eq(path, "pi-coding-agent") {
                return true;
            }
            if !binary_stem_eq(path, "pi") {
                return false;
            }
            file_contains_markers(
                path,
                &[
                    "pi-coding-agent",
                    "@earendil-works/pi",
                    "@mariozechner/pi-coding-agent",
                    "PI_CODING_AGENT",
                ],
            ) || probe_help_output(path).is_some_and(|h| h.contains("--mode") && h.contains("rpc"))
        }
        "omp" => {
            binary_stem_eq(path, "omp")
                && probe_help_output(path)
                    .is_some_and(|h| h.contains("--mode") && h.contains("rpc"))
        }
        "fx" => {
            binary_stem_eq(path, "fx")
                && (file_contains_markers(
                    path,
                    &["vercel-labs/fx", "FX_MODEL", "createFxAgent", "fx acp"],
                ) || probe_help_output(path).is_some_and(|h| {
                    h.contains("acp") && (h.contains("ask") || h.contains("gateway"))
                }))
        }
        "grok" => {
            binary_stem_eq(path, "grok")
                && (path_has_component(path, ".grok")
                    || file_contains_markers(
                        path,
                        &["xai-grok", "Grok Build", "docs.x.ai/build", "grok agent"],
                    )
                    || probe_help_output(path).is_some_and(|h| {
                        h.contains("grok build") || (h.contains("agent") && h.contains("stdio"))
                    }))
        }
        "cursor" => {
            if path_has_component(path, ".grok") {
                return false;
            }
            if binary_stem_eq(path, "cursor-agent") {
                return true;
            }
            if binary_stem_eq(path, "agent") {
                if let Ok(target) = fs::read_link(path) {
                    let resolved = if target.is_absolute() {
                        target
                    } else {
                        path.parent().unwrap_or(path).join(target)
                    };
                    return path_has_component(&resolved, "cursor-agent")
                        || resolved
                            .to_string_lossy()
                            .to_ascii_lowercase()
                            .contains("cursor-agent");
                }
                return path
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .contains("cursor");
            }
            false
        }
        _ => true,
    }
}

/// Separate Antigravity sibling `agy` CLI probe beside ACP server (`resolve_probes.rs::agy_beside` 1:1).
/// Never returns `agy_acp_server.par` itself as the CLI executable.
pub fn resolve_antigravity_acp_and_cli() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(env_acp) = std::env::var("WATCHMAN_AGY_ACP_SERVER")
        && !env_acp.trim().is_empty()
    {
        candidates.push(PathBuf::from(env_acp.trim()));
    }
    if let Some(home) = user_home() {
        for rel in [
            ".local/share/agy-acp/agy_acp_server.par",
            ".local/share/agy-acp/bin/agy_acp_server.par",
            "AppData/Local/agy-acp/agy_acp_server.par",
        ] {
            candidates.push(home.join(rel));
        }
    }
    for acp in candidates {
        if acp.is_file()
            && let Some(dir) = acp.parent()
        {
            for name in ["agy.exe", "agy.cmd", "agy"] {
                let sibling = dir.join(name);
                if sibling.is_file() {
                    return Some(sibling);
                }
            }
        }
    }
    None
}

/// Walks an npm package tree looking for `bin/codex.exe` or `copilot.exe` (`resolve_probes.rs` 1:1).
pub fn find_binary_in_npm_package(root: &Path, filename: &str, max_depth: usize) -> Option<PathBuf> {
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let direct = dir.join(filename);
        if direct.is_file() {
            return Some(direct);
        }
        let in_bin = dir.join("bin").join(filename);
        if in_bin.is_file() {
            return Some(in_bin);
        }
        if depth < max_depth {
            for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
                if entry.file_type().is_ok_and(|k| k.is_dir()) {
                    stack.push((entry.path(), depth + 1));
                }
            }
        }
    }
    None
}

fn resolve_npm_package_binary(harness: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let home = user_home()?;
        let npm_root = home
            .join("AppData")
            .join("Roaming")
            .join("npm")
            .join("node_modules");
        match harness {
            "codex" => find_binary_in_npm_package(&npm_root.join("@openai"), "codex.exe", 7),
            "copilot" => find_binary_in_npm_package(&npm_root.join("@github"), "copilot.exe", 4),
            _ => None,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = harness;
        None
    }
}

pub fn inspect_all_clis(prefs: &ProvidersPrefs) -> Vec<CliBinaryStatus> {
    let mut results = Vec::with_capacity(HARNESS_DEFS.len());
    std::thread::scope(|s| {
        let handles: Vec<_> = HARNESS_DEFS
            .iter()
            .map(|def| {
                let ov = prefs.binary_paths.get(def.id).cloned();
                s.spawn(move || inspect_cli_binary(def.id, ov.as_deref()))
            })
            .collect();
        for h in handles {
            if let Ok(status) = h.join() {
                results.push(status);
            }
        }
    });
    results
}

