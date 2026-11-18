// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A repo's worktree setup: `.watchman/worktree.json`.
//!
//! ```json
//! { "setup": "pnpm install", "sharedDirectories": ["node_modules"] }
//! ```
//!
//! `setup` is a shell command run in each new worktree; `sharedDirectories`
//! are folders of the main checkout linked into it instead of rebuilt. Both
//! come from the repository, so neither runs until the user approves this
//! exact file: approval is stored per repository as a SHA-256 of its bytes,
//! and any edit needs approving again. The file is read from the worktree
//! being set up — what runs is what that branch says, never a stale copy.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::fs::{expand_home, resolve_repo_path};

pub(crate) const CONFIG_FILE: &str = ".watchman/worktree.json";
const APPROVALS_FILE: &str = "worktree-setup-approvals.json";
const MAX_CONFIG_BYTES: u64 = 64 * 1024;
const SETUP_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const OUTPUT_TAIL: usize = 4_000;

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    #[serde(default)]
    setup: Option<String>,
    #[serde(default)]
    shared_directories: Vec<String>,
}

/// What a repo's setup would do, for the user to read before approving.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupConfig {
    pub setup: Option<String>,
    pub shared_directories: Vec<String>,
    /// SHA-256 of the file's bytes: what an approval is tied to.
    pub hash: String,
    pub approved: bool,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SetupRun {
    /// Shared directories linked in.
    pub linked: Vec<String>,
    /// The setup command's exit code; `None` when there is no command.
    pub exit_code: Option<i32>,
    /// The end of its output, for a failure.
    pub output_tail: String,
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    let output = command
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// One key per repository, the same from every worktree of it.
fn repo_key(checkout: &Path) -> Result<String, String> {
    let common = git(
        checkout,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    let path = std::fs::canonicalize(&common).map_err(|e| format!("{common}: {e}"))?;
    let key = path.to_string_lossy().replace('\\', "/");
    Ok(if cfg!(windows) {
        key.to_lowercase()
    } else {
        key
    })
}

fn read_config(checkout: &Path) -> Result<Option<(Config, String)>, String> {
    let path = checkout.join(CONFIG_FILE);
    let meta = match std::fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    if !meta.is_file() {
        return Err(format!("{CONFIG_FILE} must be a regular file"));
    }
    if meta.len() > MAX_CONFIG_BYTES {
        return Err(format!(
            "{CONFIG_FILE} is larger than {} KB",
            MAX_CONFIG_BYTES / 1024
        ));
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let config: Config =
        serde_json::from_slice(&bytes).map_err(|e| format!("{CONFIG_FILE} is not valid: {e}"))?;
    if let Some(setup) = &config.setup {
        if setup.trim().is_empty() {
            return Err(format!("{CONFIG_FILE}: \"setup\" is empty"));
        }
    }
    for dir in &config.shared_directories {
        resolve_repo_path(checkout, dir).map_err(|_| {
            format!("{CONFIG_FILE}: \"{dir}\" is not a folder inside the repository")
        })?;
    }
    let hash = format!("{:x}", Sha256::digest(&bytes));
    Ok(Some((config, hash)))
}

fn approvals_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(APPROVALS_FILE))
}

fn load_approvals(path: &Path) -> Result<BTreeMap<String, String>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(error.to_string()),
    }
}

fn save_approvals(path: &Path, approvals: &BTreeMap<String, String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(approvals).map_err(|e| e.to_string())?;
    std::fs::write(&temp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&temp, path).map_err(|e| e.to_string())
}

fn config_for(checkout: &Path, approvals: &Path) -> Result<Option<SetupConfig>, String> {
    let Some((config, hash)) = read_config(checkout)? else {
        return Ok(None);
    };
    let approved = load_approvals(approvals)?.get(&repo_key(checkout)?) == Some(&hash);
    Ok(Some(SetupConfig {
        setup: config.setup,
        shared_directories: config.shared_directories,
        hash,
        approved,
    }))
}

/// Approve the file as it is now; a hash the file no longer has is refused.
fn approve(checkout: &Path, approvals: &Path, hash: &str) -> Result<(), String> {
    let Some((_, current)) = read_config(checkout)? else {
        return Err(format!("{CONFIG_FILE} no longer exists"));
    };
    if current != hash {
        return Err(format!(
            "{CONFIG_FILE} changed since it was shown; review it again"
        ));
    }
    let mut all = load_approvals(approvals)?;
    all.insert(repo_key(checkout)?, current);
    save_approvals(approvals, &all)
}

/// `worktree` must be a worktree of the same repository as `root`.
fn check_worktree(root: &Path, worktree: &Path) -> Result<(), String> {
    if repo_key(root)? != repo_key(worktree)? {
        return Err("That folder is not a worktree of this repository".into());
    }
    let top = git(worktree, &["rev-parse", "--show-toplevel"])?;
    let same = std::fs::canonicalize(&top).ok() == std::fs::canonicalize(worktree).ok();
    if !same {
        return Err("Setup runs only at the top of a worktree".into());
    }
    Ok(())
}

fn link_dir(source: &Path, target: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source, target).map_err(|e| e.to_string())
    }
    #[cfg(windows)]
    {
        // A junction needs no administrator rights, unlike a directory symlink.
        let mut command = Command::new("cmd");
        crate::hide_window_console(&mut command);
        let output = command
            .args(["/C", "mklink", "/J"])
            .arg(target)
            .arg(source)
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
        }
    }
}

/// Link each shared directory of `root` into `worktree`. A folder already
/// in the worktree is left as it is.
fn link_shared(root: &Path, worktree: &Path, dirs: &[String]) -> Result<Vec<String>, String> {
    let mut linked = Vec::new();
    for dir in dirs {
        let relative = resolve_repo_path(root, dir)?;
        let source = root.join(&relative);
        let target = worktree.join(&relative);
        match std::fs::symlink_metadata(&source) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
            Ok(_) => return Err(format!("{relative} in the main checkout is not a folder")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.to_string()),
        }
        if std::fs::symlink_metadata(&target).is_ok() {
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        link_dir(&source, &target).map_err(|e| format!("Couldn't link {relative}: {e}"))?;
        linked.push(relative);
    }
    Ok(linked)
}

fn tail(text: &str) -> String {
    let start = text.len().saturating_sub(OUTPUT_TAIL);
    let start = (start..text.len())
        .find(|i| text.is_char_boundary(*i))
        .unwrap_or(text.len());
    text[start..].to_string()
}

fn run_command(
    setup: &str,
    root: &Path,
    worktree: &Path,
    timeout: Duration,
) -> Result<(i32, String), String> {
    #[cfg(windows)]
    let mut command = {
        let mut c = Command::new("cmd");
        crate::hide_window_console(&mut c);
        c.args(["/D", "/S", "/C", setup]);
        c
    };
    #[cfg(not(windows))]
    let mut command = {
        use std::os::unix::process::CommandExt;
        let mut c = Command::new("sh");
        c.args(["-c", setup]);
        // Its own group, so a timeout stops everything it started.
        c.process_group(0);
        c
    };
    command
        .current_dir(worktree)
        .env("WATCHMAN_ROOT_PATH", root)
        .env("WATCHMAN_WORKTREE_PATH", worktree)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Managed like an agent: if Watchman dies mid-install, so does the install.
    let mut child = crate::harness::spawn_managed(&mut command)
        .map_err(|e| format!("Couldn't start the setup command: {e}"))?;
    let _watched = crate::reaper::watch(child.id());
    // Drain both pipes on their own threads so a chatty command can't block.
    let mut stdout = child.stdout.take().ok_or("setup has no stdout")?;
    let mut stderr = child.stderr.take().ok_or("setup has no stderr")?;
    let out = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stdout.read_to_string(&mut s);
        s
    });
    let err = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        s
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break Some(status),
            None if Instant::now() >= deadline => {
                // The whole tree: stopping only the shell would leave what it
                // started (an installer, a server) running and holding the
                // output pipes open.
                crate::harness::terminate_all(&[child.id()]);
                let _ = child.wait();
                break None;
            }
            None => std::thread::sleep(Duration::from_millis(100)),
        }
    };
    let output = format!(
        "{}{}",
        out.join().unwrap_or_default(),
        err.join().unwrap_or_default()
    );
    match status {
        Some(status) => Ok((status.code().unwrap_or(-1), tail(&output))),
        None => Err(format!(
            "The setup command did not finish within {} minutes and was stopped.\n{}",
            timeout.as_secs() / 60,
            tail(&output)
        )),
    }
}

fn run(
    root: &Path,
    worktree: &Path,
    approvals: &Path,
    timeout: Duration,
) -> Result<SetupRun, String> {
    check_worktree(root, worktree)?;
    let Some(config) = config_for(worktree, approvals)? else {
        return Ok(SetupRun::default());
    };
    if !config.approved {
        return Err(format!(
            "{CONFIG_FILE} in this worktree is not approved; review and approve it first"
        ));
    }
    let linked = link_shared(root, worktree, &config.shared_directories)?;
    let Some(setup) = config.setup else {
        return Ok(SetupRun {
            linked,
            ..Default::default()
        });
    };
    let (exit_code, output_tail) = run_command(&setup, root, worktree, timeout)?;
    Ok(SetupRun {
        linked,
        exit_code: Some(exit_code),
        output_tail,
    })
}

#[tauri::command(async)]
pub fn worktree_setup_config(app: AppHandle, cwd: String) -> Result<Option<SetupConfig>, String> {
    config_for(&expand_home(&cwd), &approvals_path(&app)?)
}

#[tauri::command(async)]
pub fn worktree_setup_approve(app: AppHandle, cwd: String, hash: String) -> Result<(), String> {
    approve(&expand_home(&cwd), &approvals_path(&app)?, hash.trim())
}

#[tauri::command(async)]
pub fn worktree_setup_run(
    app: AppHandle,
    cwd: String,
    worktree: String,
) -> Result<SetupRun, String> {
    run(
        &expand_home(&cwd),
        &expand_home(&worktree),
        &approvals_path(&app)?,
        SETUP_TIMEOUT,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo {
        base: PathBuf,
        root: PathBuf,
    }
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    fn repo(name: &str, config: &str) -> Repo {
        let base =
            std::env::temp_dir().join(format!("watchman-wtsetup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let root = base.join("main");
        std::fs::create_dir_all(root.join(".watchman")).unwrap();
        git(&root, &["init", "-q"]).unwrap();
        std::fs::write(root.join(CONFIG_FILE), config).unwrap();
        std::fs::write(root.join(".gitignore"), "deps/\n").unwrap();
        git(&root, &["add", "."]).unwrap();
        git(
            &root,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qm",
                "init",
            ],
        )
        .unwrap();
        Repo { base, root }
    }

    fn worktree(repo: &Repo, name: &str) -> PathBuf {
        let path = repo.base.join(name);
        git(
            &repo.root,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                name,
                "--",
                &path.to_string_lossy(),
                "HEAD",
            ],
        )
        .unwrap();
        path
    }

    #[test]
    fn nothing_to_do_without_a_config() {
        let repo = repo("none", "{}");
        std::fs::remove_file(repo.root.join(CONFIG_FILE)).unwrap();
        assert_eq!(
            config_for(&repo.root, &repo.base.join("a.json")).unwrap(),
            None
        );
    }

    #[test]
    fn rejects_unknown_fields_and_paths_outside_the_repo() {
        let repo = repo("bad", r#"{"setupp": "x"}"#);
        assert!(read_config(&repo.root).is_err());
        std::fs::write(
            repo.root.join(CONFIG_FILE),
            r#"{"sharedDirectories": ["../outside"]}"#,
        )
        .unwrap();
        assert!(read_config(&repo.root)
            .unwrap_err()
            .contains("not a folder inside"));
    }

    #[test]
    fn runs_only_what_was_approved_and_any_edit_needs_approving_again() {
        let repo = repo("approve", r#"{"setup": "echo ready> setup-ran.txt"}"#);
        let approvals = repo.base.join("approvals.json");
        let tree = worktree(&repo, "one");

        assert!(run(&repo.root, &tree, &approvals, SETUP_TIMEOUT)
            .unwrap_err()
            .contains("not approved"));
        assert!(!tree.join("setup-ran.txt").exists());

        let shown = config_for(&tree, &approvals).unwrap().unwrap();
        assert!(!shown.approved);
        approve(&tree, &approvals, &shown.hash).unwrap();
        let done = run(&repo.root, &tree, &approvals, SETUP_TIMEOUT).unwrap();
        assert_eq!(done.exit_code, Some(0));
        assert!(tree.join("setup-ran.txt").exists());

        // The same file in another worktree of the repo is already approved.
        assert!(
            config_for(&worktree(&repo, "two"), &approvals)
                .unwrap()
                .unwrap()
                .approved
        );

        // An edit is a new file to approve; a stale hash can't approve it.
        std::fs::write(tree.join(CONFIG_FILE), r#"{"setup": "echo changed"}"#).unwrap();
        assert!(!config_for(&tree, &approvals).unwrap().unwrap().approved);
        assert!(approve(&tree, &approvals, &shown.hash)
            .unwrap_err()
            .contains("changed"));
    }

    #[test]
    fn reports_a_failing_command_with_its_output() {
        let repo = repo("fail", r#"{"setup": "echo broke-here && exit 3"}"#);
        let approvals = repo.base.join("approvals.json");
        let tree = worktree(&repo, "fails");
        let shown = config_for(&tree, &approvals).unwrap().unwrap();
        approve(&tree, &approvals, &shown.hash).unwrap();
        let done = run(&repo.root, &tree, &approvals, SETUP_TIMEOUT).unwrap();
        assert_eq!(done.exit_code, Some(3));
        assert!(
            done.output_tail.contains("broke-here"),
            "{}",
            done.output_tail
        );
    }

    #[test]
    fn stops_a_command_that_runs_too_long() {
        let slow = if cfg!(windows) {
            "ping -n 30 127.0.0.1 > nul"
        } else {
            "sleep 30"
        };
        let repo = repo("slow", &format!(r#"{{"setup": "{slow}"}}"#));
        let approvals = repo.base.join("approvals.json");
        let tree = worktree(&repo, "slow");
        let shown = config_for(&tree, &approvals).unwrap().unwrap();
        approve(&tree, &approvals, &shown.hash).unwrap();
        let started = Instant::now();
        let error = run(&repo.root, &tree, &approvals, Duration::from_secs(1)).unwrap_err();
        assert!(error.contains("did not finish"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    fn links_shared_directories_from_the_main_checkout() {
        let repo = repo("shared", r#"{"sharedDirectories": ["deps"]}"#);
        std::fs::create_dir_all(repo.root.join("deps/pkg")).unwrap();
        std::fs::write(repo.root.join("deps/pkg/index.js"), "x").unwrap();
        let approvals = repo.base.join("approvals.json");
        let tree = worktree(&repo, "linked");
        let shown = config_for(&tree, &approvals).unwrap().unwrap();
        approve(&tree, &approvals, &shown.hash).unwrap();
        let done = run(&repo.root, &tree, &approvals, SETUP_TIMEOUT).unwrap();
        assert_eq!(done.linked, ["deps"]);
        assert_eq!(
            std::fs::read_to_string(tree.join("deps/pkg/index.js")).unwrap(),
            "x"
        );
        assert_eq!(done.exit_code, None);
    }

    #[test]
    fn will_not_run_in_a_folder_that_is_not_a_worktree_of_the_repo() {
        let a = repo("repo-a", r#"{"setup": "echo a"}"#);
        let b = repo("repo-b", r#"{"setup": "echo b"}"#);
        let error = run(
            &a.root,
            &b.root,
            &a.base.join("approvals.json"),
            SETUP_TIMEOUT,
        )
        .unwrap_err();
        assert!(
            error.contains("not a worktree of this repository"),
            "{error}"
        );
    }
}
