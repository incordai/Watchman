// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
#[cfg(not(windows))]
use std::process::Stdio;
use std::sync::Mutex;
#[cfg(not(windows))]
use std::{sync::mpsc, thread, time::Duration};

use crate::{dirs_home, passwd_identity};

use super::process_tree::isolate_child;
#[cfg(not(windows))]
use super::process_tree::terminate;

/// An interactive shell has to source the user's whole rc file; nvm alone can
/// take a second.
#[cfg(not(windows))]
const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_secs(5);

/// Look `name` up in the interactive login shell's PATH.
///
/// Reads the cached PATH rather than spawning a shell per lookup: six
/// resolvers each asking `command -v` meant six shell startups per probe.
pub(crate) fn which_via_login_shell(name: &str) -> Option<PathBuf> {
    which_in_path(&gui_search_path(), name)
}

pub(super) fn which_in_path(path: &str, name: &str) -> Option<PathBuf> {
    std::env::split_paths(std::ffi::OsStr::new(path)).find_map(|dir| {
        if dir.as_os_str().is_empty() {
            return None;
        }
        existing_binary(dir.join(name))
    })
}

pub(super) fn existing_binary(path: PathBuf) -> Option<PathBuf> {
    #[cfg(windows)]
    if path.extension().is_none() {
        for ext in ["exe", "cmd", "bat", "com"] {
            let candidate = path.with_extension(ext);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    is_executable_file(&path).then_some(path)
}

pub(super) fn configured_binary_name_eq(path: &Path, expected: &str) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    if cfg!(windows) {
        return binary_name_eq(path, expected);
    }
    name == expected
}

pub(super) fn binary_name_eq(path: &Path, expected: &str) -> bool {
    path.file_stem()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            if cfg!(windows) {
                name.eq_ignore_ascii_case(expected)
            } else {
                name == expected
            }
        })
}

pub(super) fn path_has_component(path: &Path, needle: &str) -> bool {
    path.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| name == needle)
    })
}

fn is_executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    ["exe", "cmd", "bat", "com"]
                        .iter()
                        .any(|allowed| ext.eq_ignore_ascii_case(allowed))
                })
    }
}

/// Resolve `name` the way a terminal would, then fall back to common install
/// dirs. Finder-launched apps inherit launchd's PATH (`/usr/bin:/bin/…`), so
/// Homebrew / mise / `~/.local/bin` tools look missing unless we search here.
pub(crate) fn resolve_gui_binary(name: &str) -> Option<PathBuf> {
    which_in_path(&gui_search_path(), name)
}

pub(crate) fn gui_search_path() -> String {
    gui_search_path_from(login_shell_path(), dirs_home(), std::env::var("PATH").ok())
}

fn gui_search_path_from(
    login_path: Option<String>,
    home: Option<String>,
    existing: Option<String>,
) -> String {
    let mut parts: Vec<PathBuf> = Vec::new();
    // Login-shell PATH first so Homebrew, mise, nvm, and custom dirs match
    // the user's terminal. Our own PATH next: that read can fail or time out,
    // and an app started from a terminal still inherits the real thing, which
    // beats guessing. The fixed dirs come last — they are all a Finder launch
    // has, since launchd hands it a bare PATH, and preferring them over an
    // inherited PATH is how an abandoned `~/.local/bin` install wins.
    if let Some(path) = login_path {
        parts.extend(std::env::split_paths(&path));
    }
    if let Some(existing) = existing {
        parts.extend(std::env::split_paths(&existing));
    }
    if let Some(home) = home {
        parts.push(format!("{home}/.incord/bin").into());
        parts.push(format!("{home}/.local/bin").into());
        parts.push(format!("{home}/.cargo/bin").into());
        parts.push(format!("{home}/.claude/local").into());
        parts.push(format!("{home}/.local/share/claude").into());
        parts.push(format!("{home}/.opencode/bin").into());
        parts.push(format!("{home}/.grok/bin").into());
        parts.push(format!("{home}/.npm-global/bin").into());
        parts.push(format!("{home}/.bun/bin").into());
        parts.push(format!("{home}/AppData/Roaming/npm").into());
        parts.push(format!("{home}/AppData/Local/Yarn/bin").into());
        parts.push(format!("{home}/scoop/shims").into());
    }
    // Unix folders only where they mean something: on Windows `/usr/bin` is a folder of whatever drive is current.
    #[cfg(not(windows))]
    {
        parts.push("/opt/homebrew/bin".into());
        parts.push("/usr/local/bin".into());
        parts.push("/usr/bin".into());
        parts.push("/bin".into());
        parts.push("/snap/bin".into());
    }
    #[cfg(windows)]
    {
        parts.push(r"C:\Program Files\Git\cmd".into());
        parts.push(r"C:\Program Files\GitHub CLI".into());
        parts.push(r"C:\Program Files\Docker\Docker\resources\bin".into());
        parts.push(r"C:\Program Files\nodejs".into());
    }
    // EACH FOLDER ONCE, in its first place: the login PATH and the inherited one are usually the same list, so the
    // joined PATH was twice the user's. On Windows cmd.exe ignores a PATH longer than 8,191 characters outright
    // (measured 2026-11-25: a 10,499-character PATH reads as empty in cmd), and every `.cmd` shim an agent runs (npm,
    // yarn, pnpm) starts through cmd.exe, so it then failed to start at all.
    let mut seen = std::collections::HashSet::new();
    parts.retain(|part| seen.insert(path_identity(part)));
    std::env::join_paths(parts)
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// What makes two PATH entries the same folder: on Windows case and either slash do not matter; a trailing separator
/// never does.
fn path_identity(part: &Path) -> String {
    let text = part.to_string_lossy();
    let text = text.trim_end_matches(['/', '\\']);
    if cfg!(windows) {
        text.replace('/', "\\").to_lowercase()
    } else {
        text.to_string()
    }
}

fn apply_gui_path(cmd: &mut Command) {
    cmd.env("PATH", gui_search_path());
}

pub(crate) fn apply_gui_env(cmd: &mut Command) {
    // First: it loads the login-shell snapshot the forwarded keys come from.
    apply_gui_path(cmd);
    apply_forwarded_shell_env(cmd);
    // Watchman itself may be started from inside a Claude Code session, and the
    // inherited marker makes a spawned Claude Code refuse to run at all
    // ("cannot be launched inside another Claude Code session"). The child dies
    // before it reads a byte of stdin, leaving only a generic write failure.
    for key in [
        "CLAUDECODE",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CODE_SSE_PORT",
    ] {
        cmd.env_remove(key);
    }
    crate::hide_window_console(cmd);
    apply_identity_fallback(cmd);
    if std::env::var_os("LANG").is_none() && std::env::var_os("LC_ALL").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
}

fn apply_identity_fallback(cmd: &mut Command) {
    if let Some(id) = passwd_identity() {
        if std::env::var_os("HOME").is_none() {
            cmd.env("HOME", &id.home);
        }
        if std::env::var_os("USER").is_none() {
            cmd.env("USER", &id.user);
            cmd.env("LOGNAME", &id.user);
        }
        if std::env::var_os("SHELL").is_none() && !id.shell.is_empty() {
            cmd.env("SHELL", &id.shell);
        }
    } else if let Some(home) = dirs_home() {
        cmd.env("HOME", &home);
        if std::env::var_os("USERPROFILE").is_none() {
            cmd.env("USERPROFILE", &home);
        }
        if std::env::var_os("USER").is_none() {
            if let Ok(username) = std::env::var("USERNAME") {
                cmd.env("USER", username);
            }
        }
    }
}

/// Cap parallel build/test concurrency inside spawned agent CLIs to at most 60% of CPU cores
/// (minimum 1) so even the single build granted by `inmem`'s run queue never spawns 100%-core
/// `rustc`/`make` bursts that starve Watchman, `inmem`, or Voice.
fn apply_resource_cap_env(cmd: &mut Command) {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let cap = ((cores * 60) / 100).max(1).to_string();
    for key in [
        "CARGO_BUILD_JOBS",
        "RAYON_NUM_THREADS",
        "OMP_NUM_THREADS",
        "CMAKE_BUILD_PARALLEL_LEVEL",
    ] {
        if std::env::var_os(key).is_none() {
            cmd.env(key, &cap);
        }
    }
    if std::env::var_os("MAKEFLAGS").is_none() {
        cmd.env("MAKEFLAGS", format!("-j{cap}"));
    }
}

pub(crate) fn prepare_child(cmd: &mut Command, command: &str) {
    apply_gui_env(cmd);
    apply_resource_cap_env(cmd);
    if command_basename(command) == "fx" {
        apply_fx_env(cmd);
    }
    if command_basename(command) == "grok" {
        apply_grok_env(cmd);
    }
    // Keys saved in Settings › Providers, after the shell's so a saved one wins.
    // Only these CLIs: Claude/Codex must never get an API key (billing).
    if let name @ ("incode" | "fx" | "grok") = command_basename(command) {
        crate::provider_keys::apply(cmd, name);
    }
    // NO PROJECT SECRET IN AN AGENT CLI'S ENVIRONMENT (the owner, 2026-11-23: an agent uses a secret, never sees it): its
    // own shell inherits this environment and prints straight to the model, past Watchman's redaction. Secrets reach only
    // the Watchman terminal (`pty.rs`), whose output an agent reads redacted (`project_secrets.rs`).
    isolate_child(cmd);
}

/// fx keeps its Gateway credential in the macOS Keychain and reads it by
/// shelling out to `osascript`. From a bundled app that read can block on a
/// SecurityAgent prompt nobody ever sees, and fx then rejects `initialize`
/// outright. Forwarding an API key from the login shell skips the Keychain
/// entirely for users who have one set.
fn apply_fx_env(cmd: &mut Command) {
    for key in [
        "AI_GATEWAY_API_KEY",
        "FX_AI_GATEWAY_API_KEY",
        "VERCEL_OIDC_TOKEN",
    ] {
        if std::env::var_os(key).is_some() {
            continue;
        }
        if let Some(value) = login_shell_env(key) {
            cmd.env(key, value);
        }
    }
}

fn apply_grok_env(cmd: &mut Command) {
    for key in ["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"] {
        if std::env::var_os(key).is_some() {
            continue;
        }
        if let Some(value) = login_shell_env(key) {
            cmd.env(key, value);
        }
    }
}

static LOGIN_SHELL_ENV: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// Keys worth keeping out of `printenv`. PATH is the important one: a
/// Finder-launched app inherits only launchd's bare PATH.
const LOGIN_SHELL_KEYS: [&str; 6] = [
    "PATH",
    "AI_GATEWAY_API_KEY",
    "FX_AI_GATEWAY_API_KEY",
    "VERCEL_OIDC_TOKEN",
    "XAI_API_KEY",
    "GROK_CODE_XAI_API_KEY",
];

/// Cloud-routing, proxy and certificate settings a terminal-launched app
/// inherits but a desktop launch never sees: Codex on Bedrock fails with
/// "AWS SDK config did not resolve a region" without them (upstream #468).
/// An allow-list, not the whole shell: a stray `ANTHROPIC_API_KEY` from a
/// shell profile would switch Claude from the subscription to API billing.
const FORWARDED_SHELL_KEYS: [&str; 17] = [
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "ANTHROPIC_VERTEX_PROJECT_ID",
    "CLOUD_ML_REGION",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
];
const FORWARDED_SHELL_PREFIXES: [&str; 1] = ["AWS_"];

fn forwarded_shell_key(key: &str) -> bool {
    FORWARDED_SHELL_KEYS.contains(&key)
        || FORWARDED_SHELL_PREFIXES
            .iter()
            .any(|prefix| key.starts_with(prefix))
}

#[cfg(not(windows))]
fn kept_shell_key(key: &str) -> bool {
    LOGIN_SHELL_KEYS.contains(&key) || forwarded_shell_key(key)
}

/// The forwarded keys the login shell has and this process lacks. A key the
/// process already has reaches the child by inheritance, and it wins.
fn forwarded_shell_env(
    shell: &HashMap<String, String>,
    inherited: impl Fn(&str) -> bool,
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = shell
        .iter()
        .filter(|(key, _)| forwarded_shell_key(key) && !inherited(key))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    out.sort();
    out
}

fn apply_forwarded_shell_env(cmd: &mut Command) {
    let Some(shell) = LOGIN_SHELL_ENV.lock().ok().and_then(|cache| cache.clone()) else {
        return;
    };
    for (key, value) in forwarded_shell_env(&shell, |key| std::env::var_os(key).is_some()) {
        cmd.env(key, value);
    }
}

fn login_shell_path() -> Option<String> {
    login_shell_env("PATH")
}

fn login_shell_env(name: &str) -> Option<String> {
    let mut cache = LOGIN_SHELL_ENV.lock().ok()?;
    if cache.is_none() {
        *cache = Some(load_login_shell_env());
    }
    cache
        .as_ref()
        .and_then(|map| map.get(name).cloned())
        .filter(|value| !value.is_empty())
}

fn load_login_shell_env() -> HashMap<String, String> {
    #[cfg(windows)]
    {
        LOGIN_SHELL_KEYS
            .into_iter()
            .filter_map(|key| {
                let value = std::env::var(key).ok()?;
                (!value.is_empty()).then(|| (key.to_string(), value))
            })
            .collect()
    }
    #[cfg(not(windows))]
    load_unix_login_shell_env()
}

/// Read the environment the user actually gets in a terminal.
///
/// `-lic`, not `-lc`: zsh reads `.zshrc` only for *interactive* shells, and
/// version managers (nvm, fnm, mise, volta) all initialize from there. A
/// login-but-not-interactive shell sees `.zshenv`/`.zprofile` only, so every
/// nvm-managed CLI looks uninstalled.
#[cfg(not(windows))]
fn load_unix_login_shell_env() -> HashMap<String, String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| {
        if cfg!(target_os = "macos") {
            "/bin/zsh".into()
        } else {
            "/bin/bash".into()
        }
    });
    let mut cmd = Command::new(&shell);
    cmd.args(["-lic", "printenv"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    isolate_child(&mut cmd);
    let Ok(child) = cmd.spawn() else {
        return HashMap::new();
    };
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    let output = match rx.recv_timeout(LOGIN_SHELL_TIMEOUT) {
        Ok(Ok(output)) => output,
        _ => {
            terminate(pid);
            return HashMap::new();
        }
    };
    let mut map = HashMap::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if kept_shell_key(key) && !value.is_empty() {
            map.insert(key.to_string(), value.to_string());
        }
    }
    map
}

pub(super) fn command_basename(command: &str) -> &str {
    Path::new(command)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or(command)
}

#[cfg(all(test, windows))]
mod windows_launcher_tests {
    use super::*;

    #[test]
    fn npm_shell_shim_does_not_hide_windows_launcher() {
        let dir = std::env::temp_dir().join(format!("watchman-launcher-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bare = dir.join("agent");
        let cmd = dir.join("agent.cmd");
        std::fs::write(&bare, b"#!/bin/sh\n").unwrap();
        std::fs::write(&cmd, b"@echo off\n").unwrap();
        assert_eq!(existing_binary(bare.clone()), Some(cmd.clone()));
        std::fs::remove_file(&cmd).unwrap();
        assert_eq!(existing_binary(bare.clone()), None);
        std::fs::remove_file(bare).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    // Fails if an agent's PATH repeats the user's PATH: on Windows a PATH past 8,191 characters is empty to cmd.exe, and
    // npm and the other `.cmd` shims stop starting (2026-11-25).
    #[test]
    fn the_agent_path_lists_each_folder_once() {
        let user = r"C:\Tools\bin;C:\Program Files\nodejs\;C:\Users\me\AppData\Roaming\npm";
        let path = gui_search_path_from(
            Some(user.into()),
            Some(r"C:\Users\me".into()),
            Some(format!(
                r"{user};c:\tools\BIN\;C:/Users/me/AppData/Roaming/npm"
            )),
        );
        let parts: Vec<String> = std::env::split_paths(&path)
            .map(|p| path_identity(&p))
            .collect();
        let mut unique = parts.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(parts.len(), unique.len(), "{path}");
        assert_eq!(parts[0], r"c:\tools\bin", "the first place is kept");
        assert!(
            !path.contains("/usr/bin") && !path.contains("homebrew"),
            "{path}"
        );
    }
}

#[cfg(all(unix, test))]
mod unix_env_tests {
    use super::*;

    #[test]
    fn which_in_path_takes_the_first_executable_hit() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("watchman-which-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (empty, unreadable, real) = (dir.join("a"), dir.join("b"), dir.join("c"));
        for sub in [&empty, &unreadable, &real] {
            std::fs::create_dir_all(sub).unwrap();
        }

        // A same-named file that is not executable must not win.
        let decoy = unreadable.join("claude");
        std::fs::write(&decoy, b"not a program\n").unwrap();
        std::fs::set_permissions(&decoy, std::fs::Permissions::from_mode(0o644)).unwrap();

        let target = real.join("claude");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();

        let path = format!(
            "{}::{}:{}",
            empty.display(),
            unreadable.display(),
            real.display()
        );
        assert_eq!(which_in_path(&path, "claude"), Some(target));
        assert_eq!(which_in_path(&path, "codex"), None);
        assert_eq!(which_in_path("", "claude"), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gui_search_path_puts_login_path_ahead_of_fallbacks() {
        let path = gui_search_path_from(
            Some("/custom/gh-dir:/usr/bin".into()),
            Some("/tmp/home".into()),
            Some("/inherited/bin".into()),
        );
        let parts: Vec<&str> = path.split(':').collect();
        let at = |dir: &str| parts.iter().position(|part| *part == dir).unwrap();
        assert_eq!(parts[0], "/custom/gh-dir");
        assert!(parts.contains(&"/tmp/home/.grok/bin"));
        assert!(parts.contains(&"/usr/local/bin"));
        assert!(at("/custom/gh-dir") < at("/inherited/bin"));
        assert!(at("/inherited/bin") < at("/tmp/home/.local/bin"));
        assert!(at("/tmp/home/.local/bin") < at("/opt/homebrew/bin"));
    }

    /// The login read can fail or time out, and the fixed dirs are guesses: a
    /// `claude` the user actually installed, on the PATH we were launched with,
    /// has to win over an abandoned `~/.local/bin` one.
    #[test]
    fn inherited_path_beats_fixed_dirs_when_the_login_read_fails() {
        let path = gui_search_path_from(
            None,
            Some("/tmp/home".into()),
            Some("/opt/mise/shims:/usr/bin".into()),
        );
        let parts: Vec<&str> = path.split(':').collect();
        let at = |dir: &str| parts.iter().position(|part| *part == dir).unwrap();
        assert_eq!(parts[0], "/opt/mise/shims");
        assert!(at("/opt/mise/shims") < at("/tmp/home/.local/bin"));
        assert!(at("/tmp/home/.local/bin") < at("/opt/homebrew/bin"));
    }

    #[test]
    fn resolve_gui_binary_finds_a_binary_on_the_gui_path() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("watchman-gui-bin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("gh");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();

        let path = gui_search_path_from(Some(dir.to_string_lossy().into_owned()), None, None);
        assert_eq!(which_in_path(&path, "gh"), Some(target));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn command_basename_strips_path() {
        assert_eq!(command_basename("/Users/me/.local/bin/fx"), "fx");
        assert_eq!(command_basename("fx"), "fx");
        assert_eq!(command_basename("/Users/me/.grok/bin/grok"), "grok");
        assert_eq!(command_basename("fx.exe"), "fx");
    }

    #[test]
    fn passwd_identity_resolves_the_current_user() {
        let id = passwd_identity().expect("passwd");
        assert!(!id.user.is_empty());
        assert!(PathBuf::from(&id.home).is_dir());
    }
}

#[cfg(test)]
mod forwarded_shell_env_tests {
    use super::*;

    fn shell(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn a_desktop_launch_gets_the_shells_aws_and_proxy_settings() {
        let env = shell(&[
            ("AWS_REGION", "eu-west-1"),
            ("AWS_PROFILE", "work"),
            ("HTTPS_PROXY", "http://proxy:3128"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
        ]);
        let names: Vec<String> = forwarded_shell_env(&env, |_| false)
            .into_iter()
            .map(|(k, _)| k)
            .collect();
        assert_eq!(
            names,
            [
                "AWS_PROFILE",
                "AWS_REGION",
                "CLAUDE_CODE_USE_BEDROCK",
                "HTTPS_PROXY"
            ]
        );
    }

    #[test]
    fn billing_credentials_and_unlisted_keys_stay_in_the_shell() {
        let env = shell(&[
            ("ANTHROPIC_API_KEY", "x"),
            ("ANTHROPIC_AUTH_TOKEN", "x"),
            ("OPENAI_API_KEY", "x"),
            ("CODEX_API_KEY", "x"),
            ("EDITOR", "vim"),
            ("PATH", "/usr/bin"),
        ]);
        assert!(forwarded_shell_env(&env, |_| false).is_empty());
    }

    #[test]
    fn a_key_the_app_already_has_is_left_to_inheritance() {
        let env = shell(&[("AWS_REGION", "from-shell"), ("AWS_PROFILE", "work")]);
        let out = forwarded_shell_env(&env, |key| key == "AWS_REGION");
        assert_eq!(out, [("AWS_PROFILE".to_string(), "work".to_string())]);
    }
}
