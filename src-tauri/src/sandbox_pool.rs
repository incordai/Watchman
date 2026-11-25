// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Our own sandbox's run pool (`insbx`, incord-code `crates/sandbox`), for an orchestration worker whose agent cannot
//! ask before an edit (the owner, 2026-11-25: agy workers edit inside insbx). Windows only: `insbx setup-windows
//! --pool` makes local run accounts, and a run with its writes confined and the network allowed runs as one of them
//! with its own token, written only where the run grants it (its worktree, the main repository's `.git`, the agent's
//! own folders), with the user's sign-in copied in for the run (`--pass-credential`). Elsewhere these answer "no
//! sandbox": on macOS and Linux agy runs through its ACP server, which asks before every edit.
//!
//! Called by `harness.rs` `harness_spawn` (a spawn asked `sandboxed`: the already verified agy command is wrapped here,
//! so the window never names the program, the writable folders or the credentials) and, through
//! [`sandbox_pool_available`], by `src/integrations/harness/core/sandboxPool.ts` (`antigravityCli.ts` before a
//! worker's turn, `antigravityAdapter.ts` `workRefusal` for whether agy may take editing tasks). Siblings: `harness.rs`
//! finds the agent CLIs the same way ([`crate::harness::which_via_login_shell`]); `worktrees.rs` makes the worktrees
//! this confines.

use std::path::PathBuf;

/// How to start a command inside the run pool: `program` (insbx) and the `args` that come before the command itself
/// (`run`, the writable roots, the credentials to copy, `--`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxLaunch {
    pub program: String,
    pub args: Vec<String>,
}

/// The insbx binary: the one Watchman ships beside itself first (every user has it: scripts/stage-built-tool.mjs insbx,
/// the owner, 2026-11-26), then on the PATH as the user's shell finds it, or where incode's installer puts it.
fn resolve_insbx() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let exe = format!("insbx{}", std::env::consts::EXE_SUFFIX);
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)) {
        candidates.push(dir.join(&exe));
    }
    if let Some(found) = crate::harness::which_via_login_shell("insbx") {
        candidates.push(found);
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("incode")
                .join("bin")
                .join("insbx.exe"),
        );
    }
    if let Some(home) = crate::dirs_home() {
        candidates.push(
            PathBuf::from(&home)
                .join(".incode")
                .join("bin")
                .join("insbx.exe"),
        );
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Whether this machine has insbx with its run pool set up AND that pool confines writes: `insbx check` says a confined
/// run with the network allowed is a run-pool account's, and does not say it may also write where Users or Everyone
/// may. False off Windows, without insbx, before `insbx setup-windows --pool`, or while the pool leaves that opening.
#[tauri::command]
pub fn sandbox_pool_available() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let Some(insbx) = resolve_insbx() else {
        return false;
    };
    let dir = std::env::temp_dir();
    std::process::Command::new(insbx)
        .args(["check", "-w"])
        .arg(&dir)
        .current_dir(&dir)
        .output()
        .map(|o| pool_line(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or(false)
}

/// Whether `insbx check`'s report names the run pool for the filesystem with nothing writable beyond the run's roots.
/// MEASURED 2026-11-25: a pool run confined to one folder wrote into another project under `D:\Projects`, which grants
/// Authenticated Users Modify (the usual ACL of a folder made at a drive root), exactly as insbx's report warns ("may
/// write where Users or Everyone may"). A worker there is not confined to its worktree, so the pool is not used until
/// insbx's report no longer says so.
fn pool_line(report: &str) -> bool {
    report.lines().any(|l| {
        l.starts_with("filesystem:")
            && l.contains("run-pool account")
            && !l.contains("Users or Everyone may")
    })
}

/// The folders agy writes besides the worker's own (its conversations and settings), and the Credential Manager entry it
/// signs in with (checked on Windows 2026-11-25: `cmdkey /list` names `gemini:antigravity`). agy's own folders are
/// KEPT writable roots (`insbx --keep-w`): granted and labelled once, not per run, since `antigravity-cli` holds agy's
/// whole history (30,000 files: walking it cost 40 s at every worker start, measured 2026-11-25). Any sandboxed agy may
/// write them, as every agy shares them anyway; the worker's own folders stay this run's alone.
const AGY_KEEP_WRITE: &[&str] = &["~/.gemini/antigravity-cli", "~/.gemini/config"];
const AGY_CREDENTIALS: &[&str] = &["gemini:antigravity"];

/// How to start agy inside the run pool for the worker folder `cwd` (`harness_spawn`, a `sandboxed` spawn). An error,
/// never an unconfined start, when the pool is not set up here.
pub(crate) fn agy_launch(cwd: &str) -> Result<SandboxLaunch, String> {
    let kept: Vec<String> = AGY_KEEP_WRITE.iter().map(|s| s.to_string()).collect();
    let credentials: Vec<String> = AGY_CREDENTIALS.iter().map(|s| s.to_string()).collect();
    launch(cwd, &kept, &credentials)?.ok_or_else(|| {
        "The sandbox run pool is not set up on this machine, or does not yet keep writes inside the worker's folders, \
         so this worker's edits were not started."
            .to_string()
    })
}

/// The launch of a worker's command inside the run pool, for the worker folder `cwd`: this run's writable roots `cwd`
/// and the main repository's `.git` (a worktree's commits are written there), the agent's own `kept` folders (`~/`
/// expanded) as kept roots; `credentials` are the user's Credential Manager entries the agent signs in with. `None`
/// when the pool is not available here ([`sandbox_pool_available`]).
fn launch(cwd: &str, kept: &[String], credentials: &[String]) -> Result<Option<SandboxLaunch>, String> {
    if !sandbox_pool_available() {
        return Ok(None);
    }
    let insbx = resolve_insbx().ok_or("insbx was found a moment ago and is gone")?;
    let home = crate::dirs_home();
    let mut roots = vec![cwd.to_string()];
    if let Some(common) = git_common_dir(cwd) {
        roots.push(common);
    }
    let kept: Vec<String> = kept.iter().map(|folder| expand_home(folder, home.as_deref())).collect();
    Ok(Some(SandboxLaunch {
        program: insbx.to_string_lossy().into_owned(),
        args: launch_args(&roots, &kept, credentials),
    }))
}

/// `run -w <root>… --keep-w <kept>… --pass-credential <target>… --`, the arguments before the command.
fn launch_args(roots: &[String], kept: &[String], credentials: &[String]) -> Vec<String> {
    let mut args = vec!["run".to_string()];
    for root in roots {
        args.push("-w".into());
        args.push(root.clone());
    }
    for folder in kept {
        args.push("--keep-w".into());
        args.push(folder.clone());
    }
    for target in credentials {
        args.push("--pass-credential".into());
        args.push(target.clone());
    }
    args.push("--".into());
    args
}

/// `~/…` made absolute under `home`; anything else as it is.
fn expand_home(path: &str, home: Option<&str>) -> String {
    match (
        path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")),
        home,
    ) {
        (Some(rest), Some(home)) => PathBuf::from(home)
            .join(rest)
            .to_string_lossy()
            .into_owned(),
        _ => path.to_string(),
    }
}

/// The repository's shared `.git` for a checkout (a worktree's main `.git`), absolute; `None` outside a repository.
fn git_common_dir(cwd: &str) -> Option<String> {
    let out = std::process::Command::new("git")
        .args([
            "-C",
            cwd,
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!dir.is_empty()).then_some(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The pool is told by insbx's own filesystem line, never by another line naming it.
    #[test]
    fn the_pool_is_read_from_the_filesystem_line() {
        assert!(pool_line("filesystem: enforced - a run-pool account of its own (4 accounts)\nnetwork: not restricted"));
        assert!(!pool_line("filesystem: enforced - write-restricted token: reads anywhere\nnetwork: not restricted"));
        assert!(!pool_line("network: a run-pool account"));
    }

    /// A pool that may still write where Users or Everyone may is not used: a worker would reach other projects.
    #[test]
    fn a_pool_that_writes_where_users_may_is_not_used() {
        assert!(!pool_line(
            "filesystem: enforced - a run-pool account of its own (4 accounts, insbx-run-N), with its normal token so \
             Windows TLS works: writes only beneath the writable roots and the run's private temp directory, each \
             granted to that account for this run alone and taken back after it; it also may write where Users or \
             Everyone may (as any standard account), and reads what Users may"
        ));
    }

    /// The arguments put every root and credential before `--`, in order.
    #[test]
    fn the_launch_arguments_name_the_roots_then_the_kept_folders_then_the_credentials() {
        let args = launch_args(
            &["C:/wt".into(), "C:/main/.git".into()],
            &["C:/u/.gemini/antigravity-cli".into()],
            &["gemini:antigravity".into()],
        );
        assert_eq!(
            args,
            [
                "run",
                "-w",
                "C:/wt",
                "-w",
                "C:/main/.git",
                "--keep-w",
                "C:/u/.gemini/antigravity-cli",
                "--pass-credential",
                "gemini:antigravity",
                "--"
            ]
        );
    }

    /// `~/` is the home folder; an absolute path is left alone.
    #[test]
    fn home_is_expanded() {
        let home = if cfg!(windows) {
            r"C:\Users\me"
        } else {
            "/home/me"
        };
        let expanded = expand_home("~/.gemini/config", Some(home));
        assert!(
            expanded.starts_with(home) && expanded.ends_with("config"),
            "{expanded}"
        );
        assert_eq!(expand_home("D:/x", Some(home)), "D:/x");
        assert_eq!(expand_home("~/.gemini", None), "~/.gemini");
    }
}
