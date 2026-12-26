//! Claude Code plugin manager & integrity verifier (`claude_plugins.rs` & `integrity.rs` port).
//! Reads installed plugins from `~/.claude/plugins/installed_plugins.json` (or isolated profile)
//! and verifies plugin file integrity via pure-Rust SHA-256 (zero `unsafe`).

#![deny(unsafe_code)]

use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const OFFICIAL_CLAUDE_MARKETPLACE: &str = "claude-plugins-official";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstalledClaudePlugin {
    pub id: String,
    pub version: String,
    pub install_path: String,
    #[serde(default = "default_scope")]
    pub scope: String,
    #[serde(default)]
    pub project_path: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub sha256_manifest: Option<String>,
    #[serde(default)]
    pub missing_files: Vec<String>,
}

fn default_scope() -> String {
    "user".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OfficialClaudePlugin {
    pub name: String,
    pub description: String,
    pub version: Option<String>,
    pub author: Option<String>,
    pub category: Option<String>,
    pub homepage: Option<String>,
    pub partner_repo: Option<String>,
    pub installed: bool,
}

fn read_enabled_plugins_map(settings_path: &Path) -> std::collections::BTreeMap<String, bool> {
    let mut map = std::collections::BTreeMap::new();
    let Ok(raw) = fs::read_to_string(settings_path) else {
        return map;
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return map;
    };
    if let Some(obj) = v.get("enabledPlugins").and_then(Value::as_object) {
        for (k, val) in obj {
            if let Some(b) = val.as_bool() {
                map.insert(k.clone(), b);
            }
        }
    }
    map
}

fn plugin_is_enabled(
    claude_dir: &Path,
    id: &str,
    scope: &str,
    project_path: Option<&str>,
    user_map: &std::collections::BTreeMap<String, bool>,
) -> bool {
    if let Some(proj) = project_path.filter(|p| !p.trim().is_empty()) {
        let proj_claude = Path::new(proj).join(".claude");
        let file_name = if scope == "local" {
            "settings.local.json"
        } else {
            "settings.json"
        };
        let pmap = read_enabled_plugins_map(&proj_claude.join(file_name));
        if let Some(&b) = pmap.get(id) {
            return b;
        }
    }
    if let Some(&b) = user_map.get(id) {
        return b;
    }
    let _ = claude_dir;
    true
}
fn default_claude_dir() -> Option<PathBuf> {
    if let Ok(d) = std::env::var("CLAUDE_CONFIG_DIR")
        && !d.trim().is_empty()
    {
        return Some(PathBuf::from(d.trim()));
    }
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    Some(home.join(".claude"))
}

/// Pure-Rust SHA-256 hex digest for plugin integrity verification.
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (dst, add) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *dst = dst.wrapping_add(add);
        }
    }
    h.iter().map(|w| format!("{w:08x}")).collect()
}

pub fn verify_file_sha256(path: &Path, expected_hex: &str) -> Result<bool, String> {
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    Ok(sha256_hex(&bytes).eq_ignore_ascii_case(expected_hex.trim()))
}

pub fn list_installed_claude_plugins() -> Vec<InstalledClaudePlugin> {
    let Some(dir) = default_claude_dir() else {
        return Vec::new();
    };
    list_installed_claude_plugins_in(&dir)
}

pub(crate) fn list_installed_claude_plugins_in(claude_dir: &Path) -> Vec<InstalledClaudePlugin> {
    let p = claude_dir.join("plugins").join("installed_plugins.json");
    let Ok(raw) = fs::read_to_string(p) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let user_enabled = read_enabled_plugins_map(&claude_dir.join("settings.json"));
    let mut out = Vec::new();
    if let Some(obj) = v.get("plugins").and_then(Value::as_object) {
        for (id, entry) in obj {
            let items: Vec<&Value> = match entry.as_array() {
                Some(arr) => arr.iter().collect(),
                None => vec![entry],
            };
            for item in items {
                let install_path = item
                    .get("installPath")
                    .or_else(|| item.get("install_path"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let scope = item
                    .get("scope")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("user")
                    .to_string();
                let project_path = item
                    .get("projectPath")
                    .or_else(|| item.get("project_path"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let sha = if install_path.is_empty() {
                    None
                } else {
                    let manifest = Path::new(&install_path)
                        .join(".claude-plugin")
                        .join("plugin.json");
                    manifest
                        .is_file()
                        .then(|| fs::read(&manifest).ok().map(|b| sha256_hex(&b)))
                        .flatten()
                };
                let missing_files = if install_path.is_empty() {
                    vec!["the plugin's folder".to_string()]
                } else {
                    check_claude_plugin_integrity(Path::new(&install_path))
                };
                let enabled =
                    plugin_is_enabled(claude_dir, id, &scope, project_path.as_deref(), &user_enabled);
                out.push(InstalledClaudePlugin {
                    id: id.clone(),
                    version: item
                        .get("version")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    install_path,
                    scope,
                    project_path,
                    enabled,
                    sha256_manifest: sha,
                    missing_files,
                });
            }
        }
    }
    out
}

/// Starts browser OAuth sign-in for a plugin server (`POST /v1/memory/plugins/auth/oauth`,
/// `pluginSignIn.ts::startPluginSignIn` 1:1).
pub fn start_plugin_oauth(server: &str) -> Result<String, String> {
    let client = crate::client_with_timeout(8_000);
    let tok = crate::read_owner_token();
    let v = crate::post_json(
        &client,
        &crate::engine_api::plugin_auth::oauth(),
        serde_json::json!({ "server": server.trim() }),
        tok.as_deref(),
    )?;
    let url = v
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if !url.starts_with("https://") && !url.starts_with("http://127.0.0.1") {
        return Err("The engine did not return a valid plugin sign-in address.".into());
    }
    Ok(url.to_string())
}

/// Computes the real SHA-256 hex digest of a plugin's `.claude-plugin/plugin.json` manifest
/// (or the file itself when `path` is already a file).
pub fn verify_plugin_manifest_sha256(install_path: &str) -> Result<String, String> {
    let trimmed = install_path.trim();
    if trimmed.is_empty() {
        return Err("Plugin install path is empty.".into());
    }
    let p = Path::new(trimmed);
    let target = if p.is_file() {
        p.to_path_buf()
    } else {
        p.join(".claude-plugin").join("plugin.json")
    };
    if !target.is_file() {
        return Err(format!("Manifest not found at {}", target.display()));
    }
    let bytes = fs::read(&target).map_err(|e| e.to_string())?;
    Ok(sha256_hex(&bytes))
}

fn validate_plugin_spec(spec: &str) -> Result<&str, String> {
    let clean = spec.trim();
    if clean.is_empty()
        || clean.len() > 160
        || clean.starts_with('-')
        || clean.starts_with('/')
        || clean.contains("..")
    {
        return Err("Invalid Claude plugin identifier.".into());
    }
    if !clean
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'@' | b'/'))
    {
        return Err("Claude plugin identifier contains unsupported characters.".into());
    }
    Ok(clean)
}

fn run_claude_plugin_cli_scoped(
    subcmd: &str,
    plugin_spec: &str,
    scope: Option<&str>,
    project_path: Option<&str>,
) -> Result<String, String> {
    let clean = validate_plugin_spec(plugin_spec)?;
    let bin = super::resolve_harness_executable("claude")
        .ok_or_else(|| "Claude CLI not found on PATH.".to_string())?;
    let mut args: Vec<&str> = vec!["plugin", subcmd, clean];
    if let Some(sc) = scope.map(str::trim).filter(|s| matches!(*s, "user" | "project" | "local")) {
        args.push("--scope");
        args.push(sc);
    }
    let mut cmd = super::build_cli_command(&bin, &args);
    if let Some(proj) = project_path.map(str::trim).filter(|p| !p.is_empty()) {
        let p = Path::new(proj);
        if p.is_dir() {
            cmd.current_dir(p);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("Failed running `claude plugin {subcmd}`: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() {
        Ok(if stdout.is_empty() {
            format!("Plugin `{clean}` {subcmd} succeeded.")
        } else {
            stdout
        })
    } else {
        Err(if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("`claude plugin {subcmd}` failed with {}", out.status)
        })
    }
}

/// Installs a Claude Code plugin from Anthropic's marketplace (`claude plugin install <spec>`).
pub fn install_claude_plugin(plugin_spec: &str) -> Result<String, String> {
    run_claude_plugin_cli_scoped("install", plugin_spec, None, None)
}

/// Uninstalls an installed Claude Code plugin (`claude plugin uninstall <id>`).
pub fn uninstall_claude_plugin(plugin_id: &str) -> Result<String, String> {
    run_claude_plugin_cli_scoped("uninstall", plugin_id, None, None)
}

/// Uninstalls a scoped Claude Code plugin in its owning project directory when applicable.
pub fn uninstall_claude_plugin_scoped(
    plugin_id: &str,
    scope: &str,
    project_path: Option<&str>,
) -> Result<String, String> {
    run_claude_plugin_cli_scoped("uninstall", plugin_id, Some(scope), project_path)
}

/// Updates an installed Claude Code plugin (`claude plugin update <id>`).
pub fn update_claude_plugin(plugin_id: &str) -> Result<String, String> {
    run_claude_plugin_cli_scoped("update", plugin_id, None, None)
}

/// Updates a scoped Claude Code plugin in its owning project directory when applicable.
pub fn update_claude_plugin_scoped(
    plugin_id: &str,
    scope: &str,
    project_path: Option<&str>,
) -> Result<String, String> {
    run_claude_plugin_cli_scoped("update", plugin_id, Some(scope), project_path)
}

/// Enables an installed Claude Code plugin (`claude plugin enable <id>`).
pub fn enable_claude_plugin(plugin_id: &str) -> Result<String, String> {
    run_claude_plugin_cli_scoped("enable", plugin_id, None, None)
}

/// Enables a scoped Claude Code plugin.
pub fn enable_claude_plugin_scoped(
    plugin_id: &str,
    scope: &str,
    project_path: Option<&str>,
) -> Result<String, String> {
    run_claude_plugin_cli_scoped("enable", plugin_id, Some(scope), project_path)
}

/// Disables an installed Claude Code plugin (`claude plugin disable <id>`).
pub fn disable_claude_plugin(plugin_id: &str) -> Result<String, String> {
    run_claude_plugin_cli_scoped("disable", plugin_id, None, None)
}

/// Disables a scoped Claude Code plugin.
pub fn disable_claude_plugin_scoped(
    plugin_id: &str,
    scope: &str,
    project_path: Option<&str>,
) -> Result<String, String> {
    run_claude_plugin_cli_scoped("disable", plugin_id, Some(scope), project_path)
}

/// Repairs a damaged Claude Code plugin by backing up `installed_plugins.json` and running a
/// scoped reinstall (`integrity.rs::check_and_repair` 1:1).
pub fn repair_claude_plugin_scoped(
    plugin_id: &str,
    scope: &str,
    project_path: Option<&str>,
) -> Result<String, String> {
    if let Some(dir) = default_claude_dir() {
        let reg = dir.join("plugins").join("installed_plugins.json");
        if reg.is_file() {
            let bak = dir.join("plugins").join("installed_plugins.json.bak");
            let _ = fs::copy(&reg, &bak);
        }
    }
    run_claude_plugin_cli_scoped("install", plugin_id, Some(scope), project_path)
}

const PLUGIN_ROOT_VARS: [&str; 2] = ["${CLAUDE_PLUGIN_ROOT}", "$CLAUDE_PLUGIN_ROOT"];
const PLUGIN_PATH_FIELDS: [&str; 7] = [
    "hooks",
    "mcpServers",
    "commands",
    "agents",
    "skills",
    "outputStyles",
    "lspServers",
];

fn extract_plugin_root_refs(text: &str, out: &mut BTreeSet<String>) {
    for var in PLUGIN_ROOT_VARS {
        let mut rest = text;
        while let Some(at) = rest.find(var) {
            let quote = rest[..at]
                .chars()
                .last()
                .filter(|c| *c == '"' || *c == '\'');
            let after = &rest[at + var.len()..];
            rest = after;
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

fn collect_manifest_refs(manifest: &Value, out: &mut BTreeSet<String>) {
    match manifest {
        Value::String(text) => extract_plugin_root_refs(text, out),
        Value::Array(items) => items.iter().for_each(|i| collect_manifest_refs(i, out)),
        Value::Object(fields) => fields.values().for_each(|v| collect_manifest_refs(v, out)),
        _ => {}
    }
}

fn collect_plugin_json_paths(plugin: &Value) -> Vec<(String, String)> {
    PLUGIN_PATH_FIELDS
        .iter()
        .flat_map(|field| {
            let strings: Vec<&str> = match plugin.get(*field) {
                Some(Value::String(p)) => vec![p.as_str()],
                Some(Value::Array(arr)) => arr.iter().filter_map(Value::as_str).collect(),
                _ => Vec::new(),
            };
            strings
                .into_iter()
                .filter(|p| p.starts_with("./"))
                .map(|p| (field.to_string(), p.to_string()))
                .collect::<Vec<_>>()
        })
        .collect()
}

fn resolve_inside_plugin_root(root: &Path, rel: &str) -> Option<PathBuf> {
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
    if let (Ok(real_root), Ok(real)) = (root.canonicalize(), path.canonicalize())
        && !real.starts_with(&real_root)
    {
        return None;
    }
    Some(path)
}

fn format_plugin_rel(rel: &str) -> String {
    rel.trim_start_matches("./")
        .trim_start_matches(['/', '\\'])
        .replace('\\', "/")
}

/// Exact 1:1 port of `src-tauri/src/claude_plugins/integrity.rs::check_plugin`:
/// verifies that the plugin folder exists, manifests parse cleanly, and every file named via
/// `${CLAUDE_PLUGIN_ROOT}` or `./` exists inside the plugin root and is non-empty.
pub fn check_claude_plugin_integrity(root: &Path) -> Vec<String> {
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

    let read_json = |p: &Path| -> Option<Result<Value, ()>> {
        let bytes = fs::read(p).ok()?;
        Some(serde_json::from_slice(&bytes).map_err(|_| ()))
    };

    let plugin_json = ".claude-plugin/plugin.json";
    match read_json(&root.join(plugin_json)) {
        None => {}
        Some(Err(())) => {
            missing.insert(format!("{plugin_json} (unreadable)"));
        }
        Some(Ok(plugin)) => {
            collect_manifest_refs(&plugin, &mut refs);
            for (field, path) in collect_plugin_json_paths(&plugin) {
                if (field == "hooks" || field == "mcpServers") && path.ends_with(".json") {
                    manifests.insert(format_plugin_rel(&path));
                }
                refs.insert(path);
            }
        }
    }

    for manifest in &manifests {
        let Some(path) = resolve_inside_plugin_root(root, manifest) else {
            continue;
        };
        match read_json(&path) {
            None => {}
            Some(Err(())) => {
                missing.insert(format!("{manifest} (unreadable)"));
                unreadable.insert(manifest.clone());
            }
            Some(Ok(val)) => collect_manifest_refs(&val, &mut refs),
        }
    }

    for rel in &refs {
        let shown = format_plugin_rel(rel);
        if unreadable.contains(&shown) {
            continue;
        }
        let Some(path) = resolve_inside_plugin_root(root, rel) else {
            continue;
        };
        match fs::metadata(&path) {
            Err(_) => {
                missing.insert(shown);
            }
            Ok(meta) if meta.is_file() && meta.len() == 0 => {
                missing.insert(format!("{shown} (empty)"));
            }
            Ok(_) => {}
        }
    }
    missing.into_iter().collect()
}

/// Reads the official Anthropic Claude Code plugin marketplace catalog (`claude-plugins-official`)
/// from `<claude_dir>/plugins/marketplaces/claude-plugins-official/.claude-plugin/marketplace.json`,
/// falling back to `claude plugin list --json --available` when the local cache is absent (`GAP-P1-10`).
pub fn list_official_claude_marketplace_plugins() -> Vec<OfficialClaudePlugin> {
    let Some(dir) = default_claude_dir() else {
        return Vec::new();
    };
    let cached = list_official_claude_marketplace_plugins_in(&dir);
    if !cached.is_empty() {
        return cached;
    }
    let installed_ids: BTreeSet<String> = list_installed_claude_plugins_in(&dir)
        .into_iter()
        .map(|p| p.id)
        .collect();
    fetch_official_marketplace_via_cli(&installed_ids)
}

fn fetch_official_marketplace_via_cli(installed_ids: &BTreeSet<String>) -> Vec<OfficialClaudePlugin> {
    let Some(bin) = super::resolve_harness_executable("claude") else {
        return Vec::new();
    };
    let mut cmd = super::build_cli_command(&bin, &["plugin", "list", "--json", "--available"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(out) = cmd.stdin(std::process::Stdio::null()).output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    parse_claude_available_cli_json(&String::from_utf8_lossy(&out.stdout), installed_ids)
}

pub(crate) fn parse_claude_available_cli_json(
    raw: &str,
    installed_ids: &BTreeSet<String>,
) -> Vec<OfficialClaudePlugin> {
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let arr = v
        .get("available")
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let Some(arr) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let mp = item
            .get("marketplaceName")
            .or_else(|| item.get("marketplace"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let plugin_id = item
            .get("pluginId")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let is_official = mp == OFFICIAL_CLAUDE_MARKETPLACE
            || plugin_id.ends_with(&format!("@{OFFICIAL_CLAUDE_MARKETPLACE}"));
        if !is_official {
            continue;
        }
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| plugin_id.split('@').next().filter(|s| !s.is_empty()));
        let Some(name) = name else {
            continue;
        };
        let full_id = format!("{name}@{OFFICIAL_CLAUDE_MARKETPLACE}");
        out.push(OfficialClaudePlugin {
            name: name.to_string(),
            description: item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            version: item.get("version").and_then(Value::as_str).map(str::to_string),
            author: item
                .pointer("/author/name")
                .or_else(|| item.get("author"))
                .and_then(Value::as_str)
                .map(str::to_string),
            category: item.get("category").and_then(Value::as_str).map(str::to_string),
            homepage: item.get("homepage").and_then(Value::as_str).map(str::to_string),
            partner_repo: None,
            installed: installed_ids.contains(&full_id) || installed_ids.contains(name),
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub(crate) fn list_official_claude_marketplace_plugins_in(
    claude_dir: &Path,
) -> Vec<OfficialClaudePlugin> {
    let installed_ids: BTreeSet<String> = list_installed_claude_plugins_in(claude_dir)
        .into_iter()
        .map(|p| p.id)
        .collect();
    let catalog_path = claude_dir
        .join("plugins")
        .join("marketplaces")
        .join(OFFICIAL_CLAUDE_MARKETPLACE)
        .join(".claude-plugin")
        .join("marketplace.json");
    let Ok(raw) = fs::read_to_string(catalog_path) else {
        return Vec::new();
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(arr) = v.get("plugins").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(name) = item.get("name").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        let full_id = format!("{name}@{OFFICIAL_CLAUDE_MARKETPLACE}");
        let partner_repo = item
            .get("source")
            .and_then(Value::as_object)
            .and_then(|o| o.get("url").or_else(|| o.get("repo")).and_then(Value::as_str))
            .map(str::to_string);
        let author = item
            .pointer("/author/name")
            .or_else(|| item.get("author"))
            .and_then(Value::as_str)
            .map(str::to_string);
        out.push(OfficialClaudePlugin {
            name: name.to_string(),
            description: item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            version: item.get("version").and_then(Value::as_str).map(str::to_string),
            author,
            category: item.get("category").and_then(Value::as_str).map(str::to_string),
            homepage: item.get("homepage").and_then(Value::as_str).map(str::to_string),
            partner_repo,
            installed: installed_ids.contains(&full_id) || installed_ids.contains(name),
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_standard_sha256_digest() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn checks_plugin_directory_integrity_and_reads_official_marketplace() {
        let base = std::env::temp_dir().join(format!("wm-cplug-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let plug = base.join("plug-a");
        fs::create_dir_all(plug.join(".claude-plugin")).unwrap();
        fs::create_dir_all(plug.join("hooks")).unwrap();
        fs::write(
            plug.join(".claude-plugin/plugin.json"),
            r#"{"name":"plug-a","hooks":"./hooks/hooks.json"}"#,
        )
        .unwrap();
        fs::write(
            plug.join("hooks/hooks.json"),
            r#"{"cmd":"bash \"${CLAUDE_PLUGIN_ROOT}/hooks/run.sh\" && cat \"${CLAUDE_PLUGIN_ROOT}/../escape\""}"#,
        )
        .unwrap();

        // Missing hooks/run.sh reported; traversal `../escape` ignored cleanly
        let issues = check_claude_plugin_integrity(&plug);
        assert_eq!(issues, vec!["hooks/run.sh".to_string()]);

        // Empty file reported as `(empty)`
        fs::write(plug.join("hooks/run.sh"), "").unwrap();
        assert_eq!(
            check_claude_plugin_integrity(&plug),
            vec!["hooks/run.sh (empty)".to_string()]
        );

        // Non-empty file makes plugin whole
        fs::write(plug.join("hooks/run.sh"), "#!/bin/sh\necho ok\n").unwrap();
        assert!(check_claude_plugin_integrity(&plug).is_empty());

        // Official marketplace catalog parsing
        let mp_dir = base
            .join("plugins/marketplaces")
            .join(OFFICIAL_CLAUDE_MARKETPLACE)
            .join(".claude-plugin");
        fs::create_dir_all(&mp_dir).unwrap();
        fs::write(
            mp_dir.join("marketplace.json"),
            r#"{"plugins":[{"name":"security-guidance","description":"Guards","category":"security","author":{"name":"Anthropic"}}]}"#,
        )
        .unwrap();
        let catalog = list_official_claude_marketplace_plugins_in(&base);
        assert_eq!(catalog.len(), 1);
        assert_eq!(catalog[0].name, "security-guidance");
        assert_eq!(catalog[0].author.as_deref(), Some("Anthropic"));

        // Empty install_path must be rejected instead of probing CWD
        assert!(verify_plugin_manifest_sha256("").is_err());
        assert!(verify_plugin_manifest_sha256("   ").is_err());

        // Scoped installed_plugins.json + enabledPlugins parsing
        fs::write(
            base.join("settings.json"),
            r#"{"enabledPlugins":{"plug-a@claude-plugins-official":false}}"#,
        )
        .unwrap();
        fs::write(
            base.join("plugins/installed_plugins.json"),
            serde_json::json!({
                "plugins": {
                    "plug-a@claude-plugins-official": [{
                        "version": "1.0.0",
                        "installPath": plug.to_string_lossy(),
                        "scope": "user"
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();
        let installed = list_installed_claude_plugins_in(&base);
        assert_eq!(installed.len(), 1);
        assert_eq!(installed[0].scope, "user");
        assert!(!installed[0].enabled);

        // CLI `--available` JSON fallback parser filters strictly to official marketplace
        let cli_json = r#"{"available":[{"pluginId":"sec@claude-plugins-official","name":"sec","description":"Official"},{"pluginId":"third@other","name":"third","description":"Ignored"}]}"#;
        let parsed = parse_claude_available_cli_json(cli_json, &BTreeSet::new());
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "sec");

        let _ = fs::remove_dir_all(&base);
    }
}
