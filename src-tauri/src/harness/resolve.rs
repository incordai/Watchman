// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::collections::HashMap;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::State;

use crate::dirs_home;
use crate::fs::expand_home;

use super::env::{configured_binary_name_eq, existing_binary, which_via_login_shell};
use super::exec::{exec_capture, exec_output};
#[cfg(windows)]
use super::resolve_probes::copilot_exe_in_package;
use super::resolve_probes::{
    agy_beside, codex_exe_in_package, first_binary, first_binary_matching, is_cursor_agent,
    is_fx_agent, is_grok_agent, is_omp_agent, is_pi_coding_agent,
};
use super::HarnessHost;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorBinary {
    pub path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfiguredBinary {
    pub path: String,
    pub args: Option<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityBinary {
    pub path: String,
    pub args: Vec<String>,
}

fn antigravity_args() -> Vec<String> {
    if cfg!(target_os = "linux") {
        vec!["--uid=".into()]
    } else {
        Vec::new()
    }
}

/// Resolve the Cursor CLI (`cursor-agent`), never Grok's `agent` shim.
#[tauri::command(async)]
pub fn harness_resolve_cursor() -> Result<CursorBinary, String> {
    resolve_cursor_agent()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| "Cursor CLI not found. Install it and run `agent login`, then retry.".into())
}

/// Resolve the Codex CLI (`codex`).
#[tauri::command(async)]
pub fn harness_resolve_codex() -> Result<CursorBinary, String> {
    resolve_codex()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("codex"))
}

/// "<name> not found. Install it …, then retry." for an agent CLI, from the
/// settings file's `watchman.agent_cli`: the name, where to get it (its address,
/// else its install command) and how to sign in.
pub(crate) fn cli_not_found(id: &str) -> String {
    let entry = &crate::memory_engine::settings().watchman["agent_cli"][id];
    let name = entry["name"].as_str().unwrap_or(id);
    let how = match (
        entry["install_url"].as_str(),
        entry["install_command"].as_str(),
    ) {
        (Some(url), _) => format!(" from {url}"),
        (None, Some(command)) => format!(" with `{command}`"),
        _ => String::new(),
    };
    let then = match entry["login"].as_str() {
        Some(login) => format!(" and run `{login}`"),
        None => " and authenticate".to_string(),
    };
    format!("{name} not found. Install it{how}{then}, then retry.")
}

/// Resolve the OpenCode CLI (`opencode`).
#[tauri::command(async)]
pub fn harness_resolve_opencode() -> Result<CursorBinary, String> {
    resolve_opencode()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("opencode"))
}

#[tauri::command(async)]
pub fn harness_resolve_configured(
    provider: String,
    binary_path: String,
) -> Result<ConfiguredBinary, String> {
    resolve_harness_binary_override(&provider, &binary_path).map(|path| ConfiguredBinary {
        path: path.to_string_lossy().into_owned(),
        args: (provider == "antigravity").then(antigravity_args),
    })
}

fn initialize_runtime_binary_paths(
    runtime: &Mutex<Option<HashMap<String, String>>>,
    paths: HashMap<String, String>,
) -> HashMap<String, String> {
    let mut runtime = runtime
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if runtime.is_none() {
        *runtime = Some(paths);
    }
    runtime.clone().unwrap_or_default()
}

#[tauri::command]
pub fn harness_runtime_binary_paths(
    host: State<'_, HarnessHost>,
    paths: HashMap<String, String>,
) -> HashMap<String, String> {
    initialize_runtime_binary_paths(&host.runtime_binary_paths, paths)
}

/// Resolve the Claude Code CLI (`claude`).
#[tauri::command(async)]
pub fn harness_resolve_claude() -> Result<CursorBinary, String> {
    resolve_claude()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("claude"))
}

/// Resolve the Pi coding agent CLI (`pi`).
#[tauri::command(async)]
pub fn harness_resolve_pi() -> Result<CursorBinary, String> {
    resolve_pi()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("pi"))
}

/// Resolve the omp (oh-my-pi) coding agent CLI.
#[tauri::command(async)]
pub fn harness_resolve_omp() -> Result<CursorBinary, String> {
    resolve_omp()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("omp"))
}

/// Resolve the Vercel fx coding agent CLI (`fx`), never the JSON viewer of the same name.
#[tauri::command(async)]
pub fn harness_resolve_fx() -> Result<CursorBinary, String> {
    resolve_fx()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("fx"))
}

/// Resolve xAI Grok Build (`grok`).
#[tauri::command(async)]
pub fn harness_resolve_grok() -> Result<CursorBinary, String> {
    resolve_grok()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("grok"))
}

/// Resolve GitHub Copilot CLI (`copilot`), which speaks ACP under `--acp`.
#[tauri::command(async)]
pub fn harness_resolve_copilot() -> Result<CursorBinary, String> {
    resolve_copilot()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("copilot"))
}

/// Resolve Nous Research Hermes Agent (`hermes`).
#[tauri::command(async)]
pub fn harness_resolve_hermes() -> Result<CursorBinary, String> {
    resolve_hermes()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("hermes"))
}

/// Resolve Incord Code (`incode`), which speaks ACP under `--acp`.
#[tauri::command(async)]
pub fn harness_resolve_incode() -> Result<CursorBinary, String> {
    resolve_incode()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| {
            "Incord Code CLI (`incode`) not found. Install it so `incode --version` runs, then retry."
                .into()
        })
}

/// Antigravity's ACP server is separate from the interactive agy CLI.
#[tauri::command(async)]
pub fn harness_resolve_antigravity() -> Result<AntigravityBinary, String> {
    resolve_antigravity()
        .map(|path| AntigravityBinary {
            path: path.to_string_lossy().into_owned(),
            args: antigravity_args(),
        })
        .ok_or_else(|| {
            "Antigravity ACP server (agy_acp_server.par) not found. Install Antigravity and run `agy` once in Terminal.".into()
        })
}

/// The interactive `agy` CLI, used for one-shot chat replies (its stream-json
/// print mode). Separate from the ACP server above, which Antigravity does not
/// ship for Windows; the CLI it does.
#[tauri::command(async)]
pub fn harness_resolve_agy() -> Result<CursorBinary, String> {
    resolve_agy_cli()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| {
            "Antigravity CLI (agy) not found. Install Antigravity, run `agy` once to sign in, then retry.".into()
        })
}

/// Bind an ephemeral loopback port for `opencode serve`.
#[tauri::command]
pub fn harness_free_port() -> Result<u16, String> {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map(|addr| addr.port())
        .map_err(|e| format!("Failed to reserve a local port: {e}"))
}

/// Must be a path a resolver would hand back, not an arbitrary binary
/// that merely shares a file name.
pub(crate) fn is_resolved_harness_binary(
    command: &str,
    binary_provider: Option<&str>,
    binary_path: Option<&str>,
) -> bool {
    let Some(provider) = binary_provider else {
        return false;
    };
    let resolved = match binary_path {
        Some(binary_path) => resolve_harness_binary_override(provider, binary_path),
        None => resolve_harness_binary_default(provider)
            .ok_or_else(|| format!("Unsupported configured harness provider: {provider}")),
    };
    resolved.is_ok_and(|path| path == Path::new(command))
}

/// The program the desktop runs for `provider`, and the configured path it
/// came from: the path the window chose at start (`active_binary_paths`),
/// else where the agent is installed. For a device (`runtime/agents.rs`),
/// which names the agent and never the program; `harness_spawn` and
/// `harness_exec` check the answer again with `is_resolved_harness_binary`.
pub(crate) fn desktop_harness_binary(
    host: &HarnessHost,
    provider: &str,
) -> Result<(String, Option<String>), String> {
    let configured = host
        .active_binary_paths()
        .get(provider)
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty());
    let path = match configured.as_deref() {
        Some(binary_path) => resolve_harness_binary_override(provider, binary_path)?,
        None => resolve_harness_binary_default(provider)
            .ok_or_else(|| format!("{provider} isn't installed on this computer"))?,
    };
    Ok((path.to_string_lossy().into_owned(), configured))
}

fn resolve_cursor_agent() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Stable shims first. `command -v` often returns a versioned path
    // (`…/versions/<build>/cursor-agent`); macOS TCC then treats each
    // upgrade as a new binary.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/cursor-agent"));
        candidates.push(home.join(".local/bin/agent"));
        candidates.push(home.join(".cargo/bin/cursor-agent"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/cursor-agent"));
    candidates.push(PathBuf::from("/usr/local/bin/cursor-agent"));
    candidates.push(PathBuf::from("/usr/bin/cursor-agent"));
    candidates.push(PathBuf::from("/snap/bin/cursor-agent"));
    if let Some(from_shell) = which_via_login_shell("cursor-agent") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_cursor_agent)
}

fn resolve_harness_binary_default(provider: &str) -> Option<PathBuf> {
    match provider {
        "claude" => resolve_claude(),
        "codex" => resolve_codex(),
        "cursor" => resolve_cursor_agent(),
        "grok" => resolve_grok(),
        "opencode" => resolve_opencode(),
        "pi" => resolve_pi(),
        "omp" => resolve_omp(),
        "fx" => resolve_fx(),
        "hermes" => resolve_hermes(),
        "copilot" => resolve_copilot(),
        "incode" => resolve_incode(),
        "antigravity" => resolve_antigravity(),
        "agy" => resolve_agy_cli(),
        _ => None,
    }
}

const MAX_CONFIGURED_BINARY_VALIDATIONS: usize = 32;
type ConfiguredBinaryValidation = (String, PathBuf);
type ConfiguredBinaryValidationCache = HashMap<(String, String), ConfiguredBinaryValidation>;

static CONFIGURED_BINARY_VALIDATIONS: OnceLock<Mutex<ConfiguredBinaryValidationCache>> =
    OnceLock::new();

/// A modification time is only as fine as the filesystem's clock (a few
/// milliseconds on Linux, two seconds on FAT), so a binary rewritten within
/// that tick of its check keeps its fingerprint. As git does for its index, a
/// check is cached only once the binary is this much older than the check.
const CONFIGURED_BINARY_SETTLED: Duration = Duration::from_secs(2);

/// Whether `path` last changed at least `CONFIGURED_BINARY_SETTLED` before
/// `checked_at`, so any later change moves its modification time.
fn configured_binary_settled(path: &Path, checked_at: SystemTime) -> bool {
    std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|modified| {
            modified
                .checked_add(CONFIGURED_BINARY_SETTLED)
                .is_some_and(|settled| settled <= checked_at)
        })
}

fn configured_binary_fingerprint(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!(
            "{}:{}:{}:{:?}",
            metadata.len(),
            metadata.dev(),
            metadata.ino(),
            metadata.modified().ok()
        ))
    }
    #[cfg(not(unix))]
    {
        Some(format!("{}:{:?}", metadata.len(), metadata.modified().ok()))
    }
}

fn provider_binary_names(provider: &str) -> Result<&'static [&'static str], String> {
    match provider {
        "claude" => Ok(&["claude"]),
        "codex" => Ok(&["codex"]),
        "cursor" => Ok(&["cursor-agent", "agent"]),
        "grok" => Ok(&["grok"]),
        "opencode" => Ok(&["opencode"]),
        "pi" => Ok(&["pi", "pi-coding-agent"]),
        "omp" => Ok(&["omp"]),
        "fx" => Ok(&["fx"]),
        "hermes" => Ok(&["hermes"]),
        "copilot" => Ok(&["copilot"]),
        "incode" => Ok(&["incode"]),
        "antigravity" => Ok(&["agy_acp_server.par"]),
        _ => Err(format!(
            "Unsupported configured harness provider: {provider}"
        )),
    }
}

fn is_configured_binary_cached(key: &(String, String), fingerprint: Option<&str>) -> bool {
    let Some(fingerprint) = fingerprint else {
        return false;
    };
    let cache = CONFIGURED_BINARY_VALIDATIONS.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(cache) = cache.lock() else {
        return false;
    };
    cache
        .get(key)
        .is_some_and(|(cached, _)| cached == fingerprint)
}

fn store_configured_binary(
    key: (String, String),
    path: &Path,
    checked_at: SystemTime,
    fingerprint: Option<String>,
) {
    let Some(fingerprint) = fingerprint.filter(|_| configured_binary_settled(path, checked_at))
    else {
        return;
    };
    let cache = CONFIGURED_BINARY_VALIDATIONS.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut cache) = cache.lock() else {
        return;
    };
    if cache.len() >= MAX_CONFIGURED_BINARY_VALIDATIONS {
        if let Some(oldest) = cache.keys().next().cloned() {
            cache.remove(&oldest);
        }
    }
    cache.insert(key, (fingerprint, path.to_path_buf()));
}

fn resolve_harness_binary_override(provider: &str, binary_path: &str) -> Result<PathBuf, String> {
    if provider == "antigravity" && cfg!(windows) {
        return Err("Antigravity ACP server overrides are not supported on Windows.".into());
    }
    let names = provider_binary_names(provider)?;
    let path = resolve_configured_harness_binary(binary_path, provider, names)?;
    let checked_at = SystemTime::now();
    let fingerprint = configured_binary_fingerprint(&path);
    let key = (provider.to_string(), binary_path.to_string());
    if is_configured_binary_cached(&key, fingerprint.as_deref()) {
        return Ok(path);
    }
    validate_configured_harness_binary_identity(provider, &path, binary_path)?;
    validate_harness_binary_version(provider, &path)?;
    store_configured_binary(key, &path, checked_at, fingerprint);
    Ok(path)
}

fn is_supported_harness_version(version: &str) -> bool {
    version.split_whitespace().any(|token| {
        let token = token
            .strip_prefix('v')
            .or_else(|| token.strip_prefix('V'))
            .unwrap_or(token);
        let (version, build) = match token.split_once('-') {
            Some((version, build)) => (version, Some(build)),
            None => (token, None),
        };
        let mut parts = version.split('.');
        let digits = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit());
        let valid = parts.next().is_some_and(digits)
            && parts.next().is_some_and(digits)
            && parts.next().is_some_and(digits)
            && parts.next().is_none();
        let valid_build = build.is_none_or(|build| {
            !build.is_empty()
                && build
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
        });
        valid && valid_build
    })
}

fn validate_harness_binary_version(provider: &str, path: &Path) -> Result<(), String> {
    if provider == "antigravity" {
        return Ok(());
    }
    let version = exec_capture(&path.to_string_lossy(), &["--version".to_string()], None)?;
    let lower = version.to_ascii_lowercase();
    let has_version = is_supported_harness_version(&version);
    let provider_marker = match provider {
        "claude" => lower.contains("claude"),
        "codex" => lower.contains("codex"),
        "hermes" => lower.contains("hermes"),
        // `GitHub Copilot CLI 1.0.114.`
        "copilot" => lower.contains("copilot"),
        "incode" => lower.contains("incode"),
        _ => true,
    };
    if has_version && provider_marker {
        Ok(())
    } else {
        Err(format!(
            "Configured {provider} binary returned an invalid version."
        ))
    }
}

fn resolve_configured_harness_binary(
    binary_path: &str,
    provider: &str,
    names: &[&str],
) -> Result<PathBuf, String> {
    let binary_path = binary_path.trim();
    if binary_path.is_empty() {
        return Err(format!("Configured {provider} binary path is empty."));
    }
    if binary_path.contains('\0') {
        return Err(format!("Invalid configured {provider} binary path."));
    }
    if !Path::new(binary_path).is_absolute() {
        return Err(format!(
            "Configured {provider} binary path must be absolute."
        ));
    }
    let path = existing_binary(expand_home(binary_path))
        .ok_or_else(|| format!("Configured {provider} binary is not executable: {binary_path}"))?;
    if !names
        .iter()
        .any(|name| configured_binary_name_eq(&path, name))
    {
        return Err(format!(
            "Configured path is not a {provider} binary: {binary_path}"
        ));
    }
    Ok(path)
}

fn validate_configured_harness_binary_identity(
    provider: &str,
    path: &Path,
    binary_path: &str,
) -> Result<(), String> {
    let identity_valid = match provider {
        "cursor" => is_cursor_agent(path),
        "pi" => is_pi_coding_agent(path),
        "omp" => is_omp_agent(path),
        "fx" => is_fx_agent(path),
        "grok" => is_grok_agent(path),
        _ => true,
    };
    if identity_valid {
        Ok(())
    } else {
        Err(format!(
            "Configured path is not a valid {provider} binary: {binary_path}"
        ))
    }
}

/// Prefers whatever `codex` the user's own shell resolves, like
/// `resolve_claude`. Trying `~/.local/bin/codex` first picks a desktop app's
/// wrapper, pinned to an older bundled CLI, over a newer Homebrew or npm install.
///
/// Callers: `harness_resolve_codex` (UI probe, `runtime/desk.rs`),
/// `resolve_harness_binary_default`, `codex_api_login.rs`.
pub(crate) fn resolve_codex() -> Option<PathBuf> {
    // Windows: the native codex.exe from OpenAI's installer, ahead of PATH.
    // PATH usually finds npm's `codex.cmd` first, a wrapper that needs `node`
    // on the child's PATH and exits at once without it ("'node' is not
    // recognized"), so the model list and every turn fail.
    #[cfg(windows)]
    let native = std::env::var_os("LOCALAPPDATA")
        .map(|local| PathBuf::from(local).join(r"Programs\OpenAI\Codex\bin\codex.exe"));
    #[cfg(not(windows))]
    let native = None;
    let from_shell = which_via_login_shell("codex");
    // The real program inside an npm install, in place of its wrapper, for the reason above.
    let packaged = from_shell
        .as_deref()
        .filter(|_| cfg!(windows))
        .and_then(Path::parent)
        .and_then(|bin| {
            codex_exe_in_package(&bin.join("node_modules").join("@openai").join("codex"))
        });
    let mut candidates = codex_candidates(dirs_home().map(PathBuf::from), native, from_shell);
    if let Some(exe) = packaged {
        candidates.insert(0, exe);
    }
    // THE OLD INSTALL MUST NOT SHADOW THE NEW ONE, as for Claude: the native 0.145 from July
    // won over the 0.167 the terminal runs, so Watchman offered 3 models where the CLI offers
    // 8 (the owner, 2026-11-06). The newest wins, wherever it is listed.
    static CACHE: NewestCache = Mutex::new(None);
    newest_install(&CACHE, candidates)
}

/// `resolve_codex`'s search order, apart from the environment it reads.
fn codex_candidates(
    home: Option<PathBuf>,
    native: Option<PathBuf>,
    from_shell: Option<PathBuf>,
) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    candidates.extend(native);
    // The shell's answer before the fixed paths, which remain for a GUI launch
    // that never sees a shell.
    candidates.extend(from_shell);
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/codex"));
        candidates.push(home.join(".bun/bin/codex"));
        candidates.push(home.join(".npm-global/bin/codex"));
        candidates.push(home.join(".cargo/bin/codex"));
        candidates.push(home.join("n/bin/codex"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/codex"));
    candidates.push(PathBuf::from("/usr/local/bin/codex"));
    candidates.push(PathBuf::from("/usr/bin/codex"));
    candidates.push(PathBuf::from("/snap/bin/codex"));

    // Last resort: the Codex app bundles its own CLI, but never puts it on
    // PATH. It is pinned to the app release (often a prerelease), so a real
    // CLI install always wins.
    if let Some(home) = &home {
        candidates.push(home.join("Applications/Codex.app/Contents/Resources/codex"));
    }
    candidates.push(PathBuf::from(
        "/Applications/Codex.app/Contents/Resources/codex",
    ));

    candidates
}

fn resolve_opencode() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        candidates.push(home.join(".opencode/bin/opencode"));
        candidates.push(home.join(".local/bin/opencode"));
        candidates.push(home.join(".npm-global/bin/opencode"));
        candidates.push(home.join(".cargo/bin/opencode"));
        candidates.push(home.join("n/bin/opencode"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/opencode"));
    candidates.push(PathBuf::from("/usr/local/bin/opencode"));
    candidates.push(PathBuf::from("/usr/bin/opencode"));
    candidates.push(PathBuf::from("/snap/bin/opencode"));
    if let Some(from_shell) = which_via_login_shell("opencode") {
        candidates.push(from_shell);
    }

    first_binary(candidates)
}

/// Prefers whatever `claude` the user's own shell resolves.
///
/// The fixed paths below are a fallback for a GUI launch that never sees the
/// shell. Trying them first picks an install the user may have long since
/// replaced: an abandoned `~/.local/bin/claude` silently wins over the one on
/// their PATH, and the app then runs a different, older CLI than the terminal
/// does — with features the newer one has simply absent.
/// Also how `claude_plugins.rs` finds the CLI it drives for the plugin library.
pub(crate) fn resolve_claude() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(from_shell) = which_via_login_shell("claude") {
        candidates.push(from_shell);
    }
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/claude"));
        candidates.push(home.join(".claude/local/claude"));
        candidates.push(home.join(".local/share/claude/claude"));
        candidates.push(home.join(".npm-global/bin/claude"));
        candidates.push(home.join(".cargo/bin/claude"));
        candidates.push(home.join("n/bin/claude"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/claude"));
    candidates.push(PathBuf::from("/usr/local/bin/claude"));
    candidates.push(PathBuf::from("/usr/bin/claude"));
    candidates.push(PathBuf::from("/snap/bin/claude"));

    newest_claude(candidates)
}

/// A `claude` version as numbers: `2.1.318 (Claude Code)` is `[2, 1, 318]`.
fn parse_claude_version(said: &str) -> Option<[u64; 3]> {
    let word = said
        .split_whitespace()
        .find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()) && w.contains('.'))?;
    let mut parts = word.split('.').map(|p| {
        p.chars()
            .take_while(char::is_ascii_digit)
            .collect::<String>()
            .parse::<u64>()
            .ok()
    });
    Some([
        parts.next()??,
        parts.next()??,
        parts.next().flatten().unwrap_or(0),
    ])
}

/// The install to use among several: the one with the highest version, and the
/// earliest listed of equals. One whose version could not be read only wins when none
/// could. THE OLD INSTALL MUST NOT SHADOW THE NEW ONE: an npm `claude` 2.1.88 in
/// `/usr/local/bin` kept winning over a native 2.1.318 in `~/.local/bin`, and it has no
/// `plugin configure`, so Inbrowse could not be set up (macOS, 2026-11-05).
fn pick_newest_claude(found: &[(PathBuf, Option<[u64; 3]>)]) -> Option<PathBuf> {
    let mut best: Option<&(PathBuf, Option<[u64; 3]>)> = None;
    for entry in found {
        if best.is_none_or(|b| entry.1 > b.1) {
            best = Some(entry);
        }
    }
    best.map(|(path, _)| path.clone())
}

/// One agent's last answer from [`newest_install`] and when it was found.
type NewestCache = Mutex<Option<(std::time::Instant, Option<PathBuf>)>>;

/// The newest `claude` of those listed. Called by `resolve_claude`.
fn newest_claude(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    static CACHE: NewestCache = Mutex::new(None);
    newest_install(&CACHE, candidates)
}

/// [`pick_newest_claude`] over the installs that exist, each asked its version (a few
/// seconds at most each), the answer kept for ten minutes so the many callers of a
/// resolver ask once. `claude --version` and `codex --version` both read through
/// [`parse_claude_version`]. Called by `newest_claude` and `resolve_codex`.
fn newest_install(cache: &NewestCache, candidates: Vec<PathBuf>) -> Option<PathBuf> {
    if let Ok(cache) = cache.lock() {
        if let Some((at, found)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(600) && found.as_ref().is_none_or(|p| p.is_file())
            {
                return found.clone();
            }
        }
    }
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut found: Vec<(PathBuf, Option<[u64; 3]>)> = Vec::new();
    // Through `existing_binary`: on Windows a listed `codex` is really `codex.exe` or `codex.cmd`.
    for path in candidates.into_iter().filter_map(existing_binary) {
        let real = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if seen.contains(&real) {
            continue;
        }
        seen.push(real);
        let version = exec_output(
            &path.to_string_lossy(),
            &["--version".to_string()],
            None,
            Duration::from_secs(8),
        )
        .ok()
        .and_then(|out| parse_claude_version(&String::from_utf8_lossy(&out.stdout)));
        found.push((path, version));
    }
    let picked = pick_newest_claude(&found);
    // Only an install that was found is kept: one installed a minute later is found next time.
    if picked.is_some() {
        if let Ok(mut cache) = cache.lock() {
            *cache = Some((std::time::Instant::now(), picked.clone()));
        }
    }
    picked
}

fn resolve_pi() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        for name in ["pi-coding-agent", "pi"] {
            candidates.push(home.join(".local/bin").join(name));
            candidates.push(home.join(".npm-global/bin").join(name));
            candidates.push(home.join(".cargo/bin").join(name));
            candidates.push(home.join("n/bin").join(name));
        }
    }
    for name in ["pi-coding-agent", "pi"] {
        #[cfg(target_os = "macos")]
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(name));
        candidates.push(PathBuf::from("/usr/local/bin").join(name));
        candidates.push(PathBuf::from("/usr/bin").join(name));
        candidates.push(PathBuf::from("/snap/bin").join(name));
    }
    if let Some(from_shell) = which_via_login_shell("pi-coding-agent") {
        candidates.push(from_shell);
    }
    if let Some(from_shell) = which_via_login_shell("pi") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_pi_coding_agent)
}

fn resolve_omp() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Installer default first, then bun/brew, then anything on the login PATH.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/omp"));
        candidates.push(home.join(".bun/bin/omp"));
        candidates.push(home.join(".npm-global/bin/omp"));
        candidates.push(home.join(".cargo/bin/omp"));
        candidates.push(home.join("n/bin/omp"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/omp"));
    candidates.push(PathBuf::from("/usr/local/bin/omp"));
    candidates.push(PathBuf::from("/usr/bin/omp"));
    candidates.push(PathBuf::from("/snap/bin/omp"));
    if let Some(from_shell) = which_via_login_shell("omp") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_omp_agent)
}

fn resolve_fx() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Installer default first so a Homebrew JSON-viewer `fx` does not win.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/fx"));
        candidates.push(home.join(".fx/bin/fx"));
        candidates.push(home.join(".npm-global/bin/fx"));
        candidates.push(home.join(".cargo/bin/fx"));
        candidates.push(home.join("n/bin/fx"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/fx"));
    candidates.push(PathBuf::from("/usr/local/bin/fx"));
    candidates.push(PathBuf::from("/usr/bin/fx"));
    candidates.push(PathBuf::from("/snap/bin/fx"));
    if let Some(from_shell) = which_via_login_shell("fx") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_fx_agent)
}

fn resolve_grok() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        candidates.push(home.join(".grok/bin/grok"));
        candidates.push(home.join(".local/bin/grok"));
        candidates.push(home.join(".npm-global/bin/grok"));
        candidates.push(home.join(".cargo/bin/grok"));
        candidates.push(home.join("n/bin/grok"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/grok"));
    candidates.push(PathBuf::from("/usr/local/bin/grok"));
    candidates.push(PathBuf::from("/usr/bin/grok"));
    candidates.push(PathBuf::from("/snap/bin/grok"));
    if let Some(from_shell) = which_via_login_shell("grok") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_grok_agent)
}

/// GitHub Copilot CLI. On Windows npm installs it as `copilot.cmd`, a wrapper that needs `node` on the child's PATH;
/// the real program is the `copilot.exe` npm keeps inside the package (its ACP `initialize` names it as the login
/// command, Copilot CLI 1.0.114), so that is taken first, as for Codex (`resolve_codex`).
pub(crate) fn resolve_copilot() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let from_shell = which_via_login_shell("copilot");
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        let npm_bins = [
            from_shell
                .as_deref()
                .and_then(Path::parent)
                .map(Path::to_path_buf),
            std::env::var_os("APPDATA").map(|appdata| PathBuf::from(appdata).join("npm")),
        ];
        for bin in npm_bins.into_iter().flatten() {
            if let Some(exe) =
                copilot_exe_in_package(&bin.join("node_modules").join("@github").join("copilot"))
            {
                candidates.push(exe);
            }
        }
    }
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/copilot"));
        candidates.push(home.join(".npm-global/bin/copilot"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/copilot"));
    candidates.push(PathBuf::from("/usr/local/bin/copilot"));
    candidates.push(PathBuf::from("/usr/bin/copilot"));
    if let Some(found) = from_shell {
        candidates.push(found);
    }
    first_binary(candidates)
}

fn resolve_hermes() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        // Official per-user installer, then its underlying virtualenv in case
        // the launcher symlink has not been added to PATH yet.
        candidates.push(home.join(".local/bin/hermes"));
        candidates.push(home.join(".hermes/hermes-agent/venv/bin/hermes"));
        candidates.push(home.join(".hermes/hermes-agent/.venv/bin/hermes"));
        candidates.push(home.join(".npm-global/bin/hermes"));
        candidates.push(home.join(".cargo/bin/hermes"));
        candidates.push(home.join("n/bin/hermes"));
    }
    #[cfg(windows)]
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        // Native Windows installer launchers, then the underlying virtualenv.
        candidates.push(local_app_data.join("hermes/bin/hermes"));
        candidates.push(local_app_data.join("hermes/hermes-agent/venv/Scripts/hermes"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/hermes"));
    candidates.push(PathBuf::from("/usr/local/bin/hermes"));
    candidates.push(PathBuf::from("/usr/bin/hermes"));
    candidates.push(PathBuf::from("/snap/bin/hermes"));
    if let Some(from_shell) = which_via_login_shell("hermes") {
        candidates.push(from_shell);
    }

    first_binary(candidates)
}

/// Incode, Watchman's own coder: the copy Watchman ships beside itself first (installed with it:
/// scripts/stage-built-tool.mjs incode, the owner, 2026-11-26), then one the user installed (the shell's PATH, cargo,
/// incode's own installer folders). Sibling: `sandbox_pool.rs` `resolve_insbx`, the same order for the sandbox.
fn resolve_incode() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        candidates.push(dir.join(format!("incode{}", std::env::consts::EXE_SUFFIX)));
    }
    if let Some(from_shell) = which_via_login_shell("incode") {
        candidates.push(from_shell);
    }
    if let Some(home) = &home {
        // `cargo install` first: that is how incode is built and installed.
        candidates.push(home.join(".cargo/bin/incode"));
        candidates.push(home.join(".local/bin/incode"));
        candidates.push(home.join(".incode/bin/incode"));
        candidates.push(home.join(".incord-code/bin/incode"));
    }
    // Where incode's own Windows installer puts it (incord-code scripts/install.ps1).
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("incode")
                .join("bin")
                .join("incode.exe"),
        );
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/incode"));
    candidates.push(PathBuf::from("/usr/local/bin/incode"));

    first_binary(candidates)
}

pub(crate) fn resolve_antigravity() -> Option<PathBuf> {
    // The .par wrapper is a POSIX self-extracting archive — Antigravity ships
    // no Windows ACP binary, so report the provider unavailable there instead
    // of probing paths that can never be executable.
    if cfg!(windows) {
        return None;
    }
    let mut candidates = Vec::new();
    if let Some(home) = dirs_home().map(PathBuf::from) {
        // Prefer the wrapper: it sets the server's required resource directory.
        candidates.push(home.join(".local/bin/agy_acp_server.par"));
        candidates.push(home.join(".local/share/agy-acp/agy_acp_server.par"));
    }
    if let Some(from_shell) = which_via_login_shell("agy_acp_server.par") {
        candidates.push(from_shell);
    }
    first_binary(candidates)
}

/// The `agy` CLI: on PATH, or where its installer puts it
/// (`%LOCALAPPDATA%\agy\bin` on Windows, `~/.local/bin` elsewhere).
pub(crate) fn resolve_agy_cli() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(from_shell) = which_via_login_shell("agy") {
        candidates.push(from_shell);
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("agy").join("bin").join("agy"));
    }
    if let Some(home) = dirs_home().map(PathBuf::from) {
        candidates.push(home.join("AppData/Local/agy/bin/agy"));
        candidates.push(home.join(".local/bin/agy"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/agy"));
    candidates.push(PathBuf::from("/usr/local/bin/agy"));
    // Where the session's own Antigravity (the ACP server) is found, its CLI is found too: one install puts both in
    // one folder. A chat finds agy wherever a session finds Antigravity (the owner, 2026-11-20: Codex and agy did not
    // work on the Chat page, sessions did).
    candidates.extend(agy_beside(resolve_antigravity()));
    first_binary(candidates)
}

#[cfg(test)]
#[path = "harness_claude_tests.rs"]
mod claude_pick_tests;

#[cfg(test)]
mod codex_resolution_tests {
    use super::*;

    /// A `codex` that `existing_binary` accepts on this platform.
    fn fake_codex(dir: &Path) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let path = dir.join(if cfg!(windows) { "codex.exe" } else { "codex" });
        std::fs::write(&path, b"#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    #[test]
    fn the_shell_codex_wins_over_an_older_one_in_local_bin() {
        let dir = std::env::temp_dir().join(format!("watchman-codex-order-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let home = dir.join("home");
        let local_bin = fake_codex(&home.join(".local/bin"));
        let from_shell = fake_codex(&dir.join("brew/bin"));

        let resolved = first_binary(codex_candidates(
            Some(home.clone()),
            None,
            Some(from_shell.clone()),
        ));
        assert_eq!(
            resolved,
            Some(from_shell),
            "the codex the shell resolves must win"
        );

        // A GUI launch that never sees a shell still finds the fixed install.
        let resolved = first_binary(codex_candidates(Some(home), None, None));
        assert_eq!(resolved, Some(local_bin));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A runnable stand-in that answers `--version` as the real one does.
    fn fake_codex_version(dir: &Path, version: &str) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        #[cfg(windows)]
        let path = {
            let path = dir.join("codex.cmd");
            std::fs::write(&path, format!("@echo codex-cli {version}\r\n")).unwrap();
            path
        };
        #[cfg(not(windows))]
        let path = {
            use std::os::unix::fs::PermissionsExt;
            let path = dir.join("codex");
            std::fs::write(&path, format!("#!/bin/sh\necho codex-cli {version}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        path
    }

    /// The owner, 2026-11-06: Watchman ran the 0.145 listed first and offered 3 models, while
    /// the terminal ran 0.167 and offered 8.
    #[test]
    fn the_newest_codex_wins_wherever_it_is_listed() {
        let dir =
            std::env::temp_dir().join(format!("watchman-codex-newest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let old = fake_codex_version(&dir.join("native"), "0.145.0");
        let new = fake_codex_version(&dir.join("npm"), "0.167.0");
        let cache: NewestCache = Mutex::new(None);
        assert_eq!(
            newest_install(&cache, vec![old.clone(), new.clone()]),
            Some(new.clone())
        );
        let cache: NewestCache = Mutex::new(None);
        assert_eq!(
            newest_install(&cache, vec![new.clone(), old]),
            Some(new.clone())
        );
        // Nothing listed exists: found next time, not remembered as missing.
        let cache: NewestCache = Mutex::new(None);
        assert_eq!(
            newest_install(&cache, vec![dir.join("gone").join("codex")]),
            None
        );
        assert_eq!(newest_install(&cache, vec![new.clone()]), Some(new));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_native_windows_codex_still_wins_over_path() {
        let dir =
            std::env::temp_dir().join(format!("watchman-codex-native-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let native = fake_codex(&dir.join("native"));
        let from_shell = fake_codex(&dir.join("npm"));

        let resolved = first_binary(codex_candidates(
            None,
            Some(native.clone()),
            Some(from_shell),
        ));
        assert_eq!(resolved, Some(native));

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(all(windows, test))]
mod windows_binary_tests {
    use super::*;

    #[test]
    fn configured_binary_path_accepts_windows_shim_extension() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-configured-windows-binary-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let shim = dir.join("codex.cmd");
        std::fs::write(&shim, b"@echo off\r\necho codex-cli 0.156.1\r\n").unwrap();
        let shim_path = shim.to_string_lossy().into_owned();

        assert_eq!(
            resolve_harness_binary_override("codex", &shim_path),
            Ok(shim.clone())
        );
        assert!(is_resolved_harness_binary(
            &shim_path,
            Some("codex"),
            Some(&shim_path)
        ));

        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod resolve_unit_tests {
    use super::*;

    #[test]
    fn runtime_binary_paths_stay_fixed_for_the_process() {
        let runtime = Mutex::new(None);
        let old = HashMap::from([("cursor".to_string(), "/old".to_string())]);
        let new = HashMap::from([("cursor".to_string(), "/new".to_string())]);

        assert_eq!(initialize_runtime_binary_paths(&runtime, old.clone()), old);
        assert_eq!(initialize_runtime_binary_paths(&runtime, new), old);
    }

    #[test]
    fn antigravity_launch_args_match_the_platform_registry() {
        if cfg!(target_os = "linux") {
            assert_eq!(antigravity_args(), vec!["--uid="]);
        } else {
            assert!(antigravity_args().is_empty());
        }
    }

    #[cfg(unix)]
    fn write_executable(path: &Path, content: &[u8]) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, content).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn configured_binary_paths_cache_settled_and_recheck_fresh_writes() {
        let dir =
            std::env::temp_dir().join(format!("watchman-configured-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let codex = dir.join("codex");
        let codex_path = codex.to_string_lossy().into_owned();
        let version_log = dir.join("version.log");
        write_executable(
            &codex,
            format!(
                "#!/bin/sh\necho check >> '{}'\necho 'codex-cli 0.156.1'\n",
                version_log.display()
            )
            .as_bytes(),
        );
        // Installed a while ago, as a real binary is: its check is kept.
        std::fs::File::options()
            .write(true)
            .open(&codex)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(3600))
            .unwrap();

        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        let _ = std::fs::remove_file(&version_log);
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(!version_log.exists());

        write_executable(
            &codex,
            format!(
                "#!/bin/sh\necho check >> '{}'\necho 'codex-cli 0.157.0'\n",
                version_log.display()
            )
            .as_bytes(),
        );
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(version_log.exists());
        // Just written, it could change again within the same clock tick and
        // keep its fingerprint, so it is checked again each time until then.
        std::fs::remove_file(&version_log).unwrap();
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(version_log.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn configured_binary_paths_fail_closed_and_stay_exact() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-configured-binaries-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let codex = dir.join("codex");
        let opencode = dir.join("opencode");
        let cursor_agent = dir.join("cursor-agent");
        let decoy = dir.join("codex.sh");
        let antigravity = dir.join("agy_acp_server");
        let antigravity_wrapper = dir.join("agy_acp_server.par");
        write_executable(&codex, b"#!/bin/sh\necho 'codex-cli 0.156.1'\n");
        write_executable(&opencode, b"#!/bin/sh\necho '1.18.32-beta'\n");
        write_executable(&cursor_agent, b"#!/bin/sh\necho '2026.09.23-86fc751'\n");
        write_executable(&decoy, b"#!/bin/sh\n");
        write_executable(&antigravity, b"#!/bin/sh\n");
        write_executable(&antigravity_wrapper, b"#!/bin/sh\n");
        let codex_path = codex.to_string_lossy().into_owned();

        assert_eq!(
            resolve_harness_binary_override("opencode", &opencode.to_string_lossy()),
            Ok(opencode.clone())
        );
        assert_eq!(
            resolve_harness_binary_override("cursor", &cursor_agent.to_string_lossy()),
            Ok(cursor_agent.clone())
        );
        assert!(is_resolved_harness_binary(
            &codex_path,
            Some("codex"),
            Some(&codex_path)
        ));
        assert!(!is_resolved_harness_binary(
            &codex_path,
            Some("opencode"),
            Some(&codex_path)
        ));
        assert!(resolve_harness_binary_override("codex", &opencode.to_string_lossy()).is_err());
        assert!(resolve_harness_binary_override(
            "opencode",
            &dir.join("missing").to_string_lossy()
        )
        .is_err());
        assert!(resolve_harness_binary_override("codex", "codex").is_err());
        assert!(resolve_harness_binary_override("codex", &decoy.to_string_lossy()).is_err());
        assert!(
            resolve_harness_binary_override("antigravity", &antigravity.to_string_lossy()).is_err()
        );
        assert_eq!(
            resolve_harness_binary_override("antigravity", &antigravity_wrapper.to_string_lossy()),
            Ok(antigravity_wrapper)
        );

        std::fs::remove_dir_all(dir).unwrap();
    }
}
