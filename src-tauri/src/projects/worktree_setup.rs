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

/// The lockfiles of a Node project, in the order of its package managers, each with the command that installs from it.
const NODE_LOCKFILES: [(&str, &str); 5] = [
    ("package-lock.json", "npm ci"),
    ("npm-shrinkwrap.json", "npm ci"),
    ("pnpm-lock.yaml", "pnpm install --frozen-lockfile"),
    ("yarn.lock", "yarn install --frozen-lockfile"),
    ("bun.lockb", "bun install --frozen-lockfile"),
];

/// What [`link_installed_dependencies`] did.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DependencyLink {
    /// Folders of the main checkout linked into the worktree.
    pub linked: Vec<String>,
    /// Why a project that needs its packages did not get them, in words the lead and the worker can act on; `None` when
    /// they are there, or the project needs none.
    pub reason: Option<String>,
}

/// A WORKER'S CHECKOUT HAS THE PACKAGES THE PROJECT NEEDS (the owner's Mac, 2026-11-21, table-pool: a worker's worktree had no
/// `node_modules`, so its tests could not run and the lead sent it back). A new worktree is a clean checkout, so a Node
/// project's packages are not in it. With NO setup file to approve (`.watchman/worktree.json`, which runs only when the owner has
/// approved it) this is what every worker's worktree gets, and it runs no code: the main checkout's `node_modules` is LINKED in
/// (a junction on Windows) when, and only when
///   * the worktree is a Node project and has no `node_modules` yet,
///   * the main checkout has an installed `node_modules`,
///   * the lockfile is the same in both (byte for byte; the package.json when the project has no lockfile): the packages
///     installed from it are exactly the ones the worktree's code asks for, so nothing needs installing, and
///   * git ignores `node_modules` in the worktree, so the link is not a change the worker could commit.
///
/// Anything else is said in `reason`, with the install command the project's own lockfile names, for the lead to put at the
/// start of the worker's brief. Chosen over running an install here, which would run the repository's own install scripts
/// with no one to approve them, and over copying, which is slow and large; the cost is that the worker shares the folder with
/// the main checkout, which is why a changed lockfile is never linked.
fn link_installed_dependencies(root: &Path, worktree: &Path) -> Result<DependencyLink, String> {
    check_worktree(root, worktree)?;
    let mut out = DependencyLink::default();
    if !worktree.join("package.json").is_file() {
        return Ok(out);
    }
    let target = worktree.join("node_modules");
    if std::fs::symlink_metadata(&target).is_ok() {
        return Ok(out);
    }
    let lockfile = NODE_LOCKFILES
        .iter()
        .find(|(name, _)| worktree.join(name).is_file());
    let install = lockfile.map_or("npm install", |(_, command)| *command);
    let needs = |why: &str| {
        Some(format!("The worker's checkout has no packages ({why}): its first step is `{install}` in the checkout, before it builds or tests."))
    };
    let source = root.join("node_modules");
    match std::fs::symlink_metadata(&source) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
        _ => {
            out.reason = needs("the main checkout has no installed node_modules to link");
            return Ok(out);
        }
    }
    let compared = lockfile.map_or("package.json", |(name, _)| *name);
    // Line endings left out: git writes a file with the checkout's own (`core.autocrlf`), so the same lockfile reads CRLF in one
    // checkout and LF in another on Windows (found by this function's own test).
    let text = |dir: &Path| {
        std::fs::read(dir.join(compared)).ok().map(|bytes| {
            bytes
                .into_iter()
                .filter(|b| *b != b'\r')
                .collect::<Vec<u8>>()
        })
    };
    if text(root) != text(worktree) {
        out.reason = needs(&format!(
            "{compared} differs from the main checkout's, so its packages are not this checkout's"
        ));
        return Ok(out);
    }
    // `node_modules/` is asked about through a file in it: the folder is not there yet, and a pattern `node_modules/` matches
    // only a folder git can see.
    if git(
        worktree,
        &["check-ignore", "-q", "node_modules/.link-check"],
    )
    .is_err()
    {
        out.reason =
            needs("git does not ignore node_modules here, so a link to it would show as a change");
        return Ok(out);
    }
    match link_dir(&source, &target) {
        Ok(()) => out.linked.push("node_modules".to_string()),
        Err(error) => {
            out.reason = needs(&format!("it could not be linked: {error}"));
            return Ok(out);
        }
    }
    // A `node_modules/` pattern matches a folder, and a symlink to one is not a folder to git (macOS and Linux; a Windows junction
    // is one): the project already ignores the folder (checked above), so the link itself is added to the repository's own
    // exclude file as `/node_modules`, which matches a link too (the owner's Mac, 2026-11-23: every worker checkout lost its
    // packages on a project whose `.gitignore` says `node_modules/`). Only if it still shows as a change is it taken out again
    // rather than left for the worker to commit.
    let shown = |dir: &Path| {
        git(dir, &["status", "--porcelain", "--", "node_modules"])
            .is_ok_and(|text| text.trim().is_empty())
    };
    if !shown(worktree) {
        let _ = crate::worktrees::exclude_in_git(
            worktree,
            "/node_modules",
            "a worker's link to the main checkout's packages (worktree_setup.rs)",
        );
    }
    if !shown(worktree) {
        let _ = std::fs::remove_dir(&target).or_else(|_| std::fs::remove_file(&target));
        out.linked.clear();
        out.reason = needs("git shows the link to node_modules as a change here");
    }
    Ok(out)
}

#[tauri::command(async)]
pub fn worktree_link_dependencies(cwd: String, worktree: String) -> Result<DependencyLink, String> {
    link_installed_dependencies(&expand_home(&cwd), &expand_home(&worktree))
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

    /// A Node project committed with its lockfile, `node_modules` ignored, and installed in the main checkout.
    fn node_repo(name: &str, ignore: &str) -> Repo {
        let repo = repo(name, "{}");
        std::fs::remove_file(repo.root.join(CONFIG_FILE)).unwrap();
        std::fs::write(repo.root.join(".gitignore"), ignore).unwrap();
        std::fs::write(repo.root.join("package.json"), "{\"name\":\"pool\"}\n").unwrap();
        std::fs::write(
            repo.root.join("package-lock.json"),
            "{\"lockfileVersion\":3}\n",
        )
        .unwrap();
        git(&repo.root, &["add", "-A"]).unwrap();
        git(
            &repo.root,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qm",
                "node",
            ],
        )
        .unwrap();
        std::fs::create_dir_all(repo.root.join("node_modules/vite")).unwrap();
        std::fs::write(repo.root.join("node_modules/vite/index.js"), "v").unwrap();
        repo
    }

    /// THE WORKER'S CHECKOUT GETS THE PACKAGES (the owner's Mac, 2026-11-21: no node_modules in a worker's worktree, so its tests
    /// could not run): linked from the main checkout when the lockfile is the same and git ignores the folder. Fails if the
    /// folder is not there, is a copy of nothing, or shows as a change in the worktree.
    #[test]
    fn a_workers_checkout_gets_the_main_checkouts_packages_when_the_lockfile_is_the_same() {
        let repo = node_repo("deps-same", "node_modules/\n");
        let tree = worktree(&repo, "worker");
        let linked = link_installed_dependencies(&repo.root, &tree).unwrap();
        assert_eq!(
            linked,
            DependencyLink {
                linked: vec!["node_modules".into()],
                reason: None
            }
        );
        assert_eq!(
            std::fs::read_to_string(tree.join("node_modules/vite/index.js")).unwrap(),
            "v"
        );
        assert_eq!(
            git(&tree, &["status", "--porcelain"]).unwrap(),
            "",
            "the link is no change"
        );
        // Asked again, or with the folder there already: nothing more is done.
        assert_eq!(
            link_installed_dependencies(&repo.root, &tree).unwrap(),
            DependencyLink::default()
        );
    }

    /// WHAT IS NOT LINKED IS SAID, WITH THE INSTALL THE PROJECT'S OWN LOCKFILE NAMES: a changed lockfile (its packages are not
    /// this checkout's), no installed packages in the main checkout, and a folder git does not ignore. A project with no
    /// package.json needs nothing and says nothing. Fails if a link is made in any of those, or the reason is missing.
    #[test]
    fn what_is_not_linked_is_said_with_the_install_command_and_a_project_with_no_packages_needs_none(
    ) {
        let repo = node_repo("deps-differ", "node_modules/\n");
        let tree = worktree(&repo, "worker");
        std::fs::write(
            repo.root.join("package-lock.json"),
            "{\"lockfileVersion\":3,\"changed\":true}\n",
        )
        .unwrap();
        let said = link_installed_dependencies(&repo.root, &tree).unwrap();
        assert!(
            said.linked.is_empty() && !tree.join("node_modules").exists(),
            "{said:?}"
        );
        let why = said.reason.unwrap();
        assert!(
            why.contains("package-lock.json differs") && why.contains("`npm ci`"),
            "{why}"
        );

        let repo = node_repo("deps-missing", "node_modules/\n");
        let tree = worktree(&repo, "worker");
        std::fs::remove_dir_all(repo.root.join("node_modules")).unwrap();
        let why = link_installed_dependencies(&repo.root, &tree)
            .unwrap()
            .reason
            .unwrap();
        assert!(
            why.contains("main checkout has no installed node_modules") && why.contains("`npm ci`"),
            "{why}"
        );

        let repo = node_repo("deps-loud", "deps/\n");
        let tree = worktree(&repo, "worker");
        let said = link_installed_dependencies(&repo.root, &tree).unwrap();
        assert!(
            said.linked.is_empty()
                && said
                    .reason
                    .unwrap()
                    .contains("does not ignore node_modules"),
            "not linked"
        );

        // pnpm and yarn name their own install; no lockfile at all is `npm install`.
        let repo = node_repo("deps-pnpm", "node_modules/\n");
        std::fs::remove_file(repo.root.join("package-lock.json")).unwrap();
        std::fs::write(repo.root.join("pnpm-lock.yaml"), "lockfileVersion: 9\n").unwrap();
        git(&repo.root, &["add", "-A"]).unwrap();
        git(
            &repo.root,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qm",
                "pnpm",
            ],
        )
        .unwrap();
        let tree = worktree(&repo, "worker");
        std::fs::remove_dir_all(repo.root.join("node_modules")).unwrap();
        assert!(link_installed_dependencies(&repo.root, &tree)
            .unwrap()
            .reason
            .unwrap()
            .contains("`pnpm install --frozen-lockfile`"));

        let repo = repo_without_node("deps-none");
        let tree = worktree(&repo, "worker");
        assert_eq!(
            link_installed_dependencies(&repo.root, &tree).unwrap(),
            DependencyLink::default()
        );
    }

    fn repo_without_node(name: &str) -> Repo {
        let repo = repo(name, "{}");
        std::fs::remove_file(repo.root.join(CONFIG_FILE)).unwrap();
        git(&repo.root, &["add", "-A"]).unwrap();
        git(
            &repo.root,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-qm",
                "plain",
            ],
        )
        .unwrap();
        repo
    }
}
