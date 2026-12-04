// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::fs::{expand_home, git_checked, git_diff_files_for, path_to_js, resolve_repo_path};
use crate::session_store::SessionStore;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    pub head: String,
    pub is_main: bool,
    pub locked: bool,
    pub prunable: bool,
    pub missing: bool,
    pub dirty: Option<bool>,
    pub unpushed: Option<u64>,
    /// A linked worktree whose work is already in the main checkout's
    /// branch, merged or brought in by a squash, cherry-pick or rebase
    /// (`work_merged`): nothing on it would be lost by removing it. `None`
    /// for the main checkout, or when Git could not tell.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merged: Option<bool>,
    /// When Git last touched this linked worktree (ms): a checkout, commit or
    /// staged change. Lets the cleanup in App.tsx leave alone a worktree
    /// another tool's agent may still be using. `None` for the main checkout,
    /// or when it could not be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_active: Option<u64>,
    pub session_ids: Vec<String>,
    /// The saved conversations here that are not archived: someone may come
    /// back to them, open in a tab or not, so the worktree is still in use.
    pub unarchived_session_ids: Vec<String>,
    /// Git-ignored files copied in from `.worktreeinclude` when it was created.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub included: Vec<String>,
    /// Why `.worktreeinclude` files were not copied; the worktree itself was made.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Worktrees {
    pub worktrees: Vec<Worktree>,
    pub default_root: String,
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
    String::from_utf8(output.stdout).map_err(|_| "Git returned a non-UTF-8 path".into())
}

/// Whether `commit` is reachable from `target`: `None` when Git could not
/// answer (not a commit, no repository), never a guess.
fn is_ancestor(root: &Path, commit: &str, target: &str) -> Option<bool> {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    let status = command
        .arg("-C")
        .arg(root)
        .args(["merge-base", "--is-ancestor", commit, target])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .ok()?
        .status;
    match status.code() {
        Some(0) => Some(true),
        Some(1) => Some(false),
        _ => None,
    }
}

/// Whether a worktree's work is in `target`: its commit is, or every file its
/// branch changed since leaving `target` already has the branch's content
/// there — work brought in by a squash, cherry-pick or rebase, which
/// `is_ancestor` cannot see. `None` when Git could not answer. Read by
/// `git_worktrees` for the finished-worktree cleanup (worktrees.ts
/// `finishedAgentWorktrees`).
fn work_merged(root: &Path, commit: &str, target: &str) -> Option<bool> {
    if is_ancestor(root, commit, target)? {
        return Some(true);
    }
    let base = git(root, &["merge-base", target, commit]).ok()?;
    let files = |from: &str| {
        git(
            root,
            &["diff", "--name-only", "-z", "--no-renames", from, commit],
        )
        .ok()
        .map(|text| {
            text.split('\0')
                .filter(|file| !file.is_empty())
                .map(str::to_owned)
                .collect::<std::collections::HashSet<_>>()
        })
    };
    let changed = files(base.trim())?;
    let still_different = files(target)?;
    Some(changed.is_disjoint(&still_different))
}

/// When Git last wrote a linked worktree's own state (its index, HEAD or
/// HEAD log, under `<common dir>/worktrees/<name>`), in ms. The folder's
/// `.git` file names that place.
fn last_active(path: &Path) -> Option<u64> {
    let link = std::fs::read_to_string(path.join(".git")).ok()?;
    let admin = PathBuf::from(link.strip_prefix("gitdir:")?.trim());
    let admin = if admin.is_absolute() {
        admin
    } else {
        path.join(admin)
    };
    ["index", "HEAD", "logs/HEAD"]
        .iter()
        .filter_map(|name| {
            std::fs::metadata(admin.join(name))
                .and_then(|m| m.modified())
                .ok()
        })
        .max()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn parse_worktrees(text: &str) -> Vec<Worktree> {
    let mut result = Vec::new();
    let mut current = Worktree::default();
    for field in text.split('\0') {
        if field.is_empty() {
            if !current.path.is_empty() {
                current.is_main = result.is_empty();
                result.push(std::mem::take(&mut current));
            }
        } else if let Some(path) = field.strip_prefix("worktree ") {
            current.path = path_to_js(Path::new(path));
        } else if let Some(head) = field.strip_prefix("HEAD ") {
            current.head = head.into();
        } else if let Some(branch) = field.strip_prefix("branch refs/heads/") {
            current.branch = Some(branch.into());
        } else if field == "locked" || field.starts_with("locked ") {
            current.locked = true;
        } else if field == "prunable" || field.starts_with("prunable ") {
            current.prunable = true;
        }
    }
    result
}

fn list(root: &Path) -> Result<Vec<Worktree>, String> {
    Ok(parse_worktrees(&git(
        root,
        &["worktree", "list", "--porcelain", "-z"],
    )?))
}

fn same_path(a: &Path, b: &Path) -> bool {
    let a = a.canonicalize().unwrap_or_else(|_| a.to_path_buf());
    let b = b.canonicalize().unwrap_or_else(|_| b.to_path_buf());
    if cfg!(windows) {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

pub(crate) fn contains_working_dir(root: &Path, cwd: &Path) -> bool {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    if cfg!(windows) {
        let root = path_to_js(&root).to_lowercase();
        let cwd = path_to_js(&cwd).to_lowercase();
        cwd == root || cwd.starts_with(&format!("{}/", root.trim_end_matches('/')))
    } else {
        cwd.starts_with(root)
    }
}

fn session_ids(conn: &rusqlite::Connection, path: &Path) -> Result<Vec<String>, String> {
    Ok(sessions_in(conn, path)?
        .into_iter()
        .map(|(id, _)| id)
        .collect())
}

/// Every saved conversation working in `path`, with whether it is archived.
fn sessions_in(conn: &rusqlite::Connection, path: &Path) -> Result<Vec<(String, bool)>, String> {
    let mut query = conn
        .prepare("SELECT id, COALESCE(NULLIF(worktree_cwd, ''), cwd), archived FROM sessions WHERE worktree_removed = 0")
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    for row in rows {
        let (id, cwd, archived) = row.map_err(|e| e.to_string())?;
        let cwd = expand_home(&cwd);
        if contains_working_dir(path, &cwd) {
            found.push((id, archived));
        }
    }
    Ok(found)
}

/// WHERE A PROJECT'S WORKTREES GO: INSIDE THE PROJECT, IN ITS `.incord` (the owner, 2026-11-22: "everything is in ./incord,
/// nowhere else"). They were made beside the project as `<name>-worktrees`, outside every registered folder, so a worker's
/// writes there belonged to no project: Watchman gave that folder git and a first commit and it became a project of its own
/// (every Go in it was refused), and the engine registered the folder of projects above it. Inside the project, a worker's
/// writes land in the project. Kept out of the project's git by [`keep_worktrees_out_of_git`]. Called by `git_worktrees`
/// (the folder the screens name) and `create` (every worktree: the owner's and an orchestration's workers).
fn default_root(main: &Path) -> PathBuf {
    main.join(WORKTREES_DIR)
}

/// The worktrees folder inside a project, relative to it, with `/` (as git's exclude file takes it).
const WORKTREES_DIR: &str = ".incord/worktrees";

/// Adds `/.incord/worktrees/` to the repository's own exclude file (`.git/info/exclude`, never the project's `.gitignore`),
/// once, so the worktrees inside the project are never a change git shows, a commit takes, or the engine's code index reads
/// (it asks git what is ignored, `code_index/ignored.rs`). Called by `create` before the first worktree is added.
fn keep_worktrees_out_of_git(main: &Path) -> Result<(), String> {
    exclude_in_git(
        main,
        &format!("/{WORKTREES_DIR}/"),
        "Watchman's worktrees, inside the project (worktrees.rs)",
    )
}

/// Adds `line` (a pattern, with `why` as its comment) to the repository's OWN exclude file (`.git/info/exclude` of the
/// repository `dir` belongs to, shared by all its worktrees; never the project's `.gitignore`), once. Called by
/// [`keep_worktrees_out_of_git`] and by `worktree_setup.rs` for a worker's `node_modules` link.
pub(crate) fn exclude_in_git(dir: &Path, line: &str, why: &str) -> Result<(), String> {
    let common = git(dir, &["rev-parse", "--git-common-dir"])?;
    let common = PathBuf::from(common.trim());
    let common = if common.is_absolute() {
        common
    } else {
        dir.join(common)
    };
    let exclude = common.join("info").join("exclude");
    let text = std::fs::read_to_string(&exclude).unwrap_or_default();
    if text.lines().any(|existing| existing.trim() == line) {
        return Ok(());
    }
    if let Some(parent) = exclude.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let sep = if text.is_empty() || text.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    std::fs::write(&exclude, format!("{text}{sep}# {why}\n{line}\n")).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn git_worktrees(cwd: String, store: State<'_, SessionStore>) -> Result<Worktrees, String> {
    let mut worktrees = list(&expand_home(&cwd))?;
    let main = worktrees.first().ok_or("No working copies found")?;
    let default_root = path_to_js(&default_root(Path::new(&main.path)));
    let (main_path, main_head) = (PathBuf::from(&main.path), main.head.clone());
    {
        let conn = store.lock_conn()?;
        let found: Vec<Vec<(String, bool)>> = worktrees
            .iter()
            .map(|tree| sessions_in(&conn, Path::new(&tree.path)))
            .collect::<Result<_, _>>()?;
        let paths: Vec<PathBuf> = worktrees
            .iter()
            .map(|tree| PathBuf::from(&tree.path))
            .collect();
        for (i, tree) in worktrees.iter_mut().enumerate() {
            // A session belongs to the deepest working copy holding it: the worktrees live inside the project
            // (`default_root`), so the main copy holds a worker's folder too and must not count its sessions.
            let inner: std::collections::HashSet<&String> = paths
                .iter()
                .enumerate()
                .filter(|(j, other)| {
                    *j != i && *other != &paths[i] && contains_working_dir(&paths[i], other)
                })
                .flat_map(|(j, _)| found[j].iter().map(|(id, _)| id))
                .collect();
            let own: Vec<&(String, bool)> = found[i]
                .iter()
                .filter(|(id, _)| !inner.contains(id))
                .collect();
            tree.unarchived_session_ids = own
                .iter()
                .filter(|(_, archived)| !archived)
                .map(|(id, _)| id.clone())
                .collect();
            tree.session_ids = own.into_iter().map(|(id, _)| id.clone()).collect();
        }
    }
    for tree in &mut worktrees {
        let path = Path::new(&tree.path);
        tree.missing = !path.is_dir();
        if !tree.missing {
            tree.dirty = git(path, &["status", "--porcelain", "--untracked-files=normal"])
                .ok()
                .map(|status| !status.is_empty());
            tree.unpushed = git(path, &["rev-list", "--count", "HEAD", "--not", "--remotes"])
                .ok()
                .and_then(|count| count.trim().parse().ok());
        }
        if !tree.is_main && !tree.head.is_empty() && !main_head.is_empty() {
            tree.merged = work_merged(&main_path, &tree.head, &main_head);
        }
        if !tree.is_main && !tree.missing {
            tree.last_active = last_active(path);
        }
    }
    Ok(Worktrees {
        worktrees,
        default_root,
    })
}

/// Each repository's shared git folder, found once: the stamp below is polled.
static COMMON_DIRS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, PathBuf>>,
> = std::sync::LazyLock::new(Default::default);

/// When the repository's set of linked worktrees last changed, as the modified
/// time (ms) of `<common git dir>/worktrees`, where Git keeps one folder per
/// linked worktree; 0 when there is none. Adding or removing a worktree from
/// anywhere (a terminal, an agent) changes it, and reading it is one file
/// check, so the window can poll it and reload the list only on a change.
fn worktrees_stamp(root: &Path) -> Result<u64, String> {
    let common = {
        let cached = COMMON_DIRS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(root)
            .cloned();
        match cached {
            Some(dir) => dir,
            None => {
                let dir = PathBuf::from(
                    git(
                        root,
                        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                    )?
                    .trim(),
                );
                COMMON_DIRS
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .insert(root.to_path_buf(), dir.clone());
                dir
            }
        }
    };
    match std::fs::metadata(common.join("worktrees")).and_then(|meta| meta.modified()) {
        Ok(time) => Ok(time
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command(async)]
pub fn git_worktrees_stamp(cwd: String) -> Result<u64, String> {
    worktrees_stamp(&expand_home(&cwd))
}

/// Whether a session's worktree folder is still on disk, checked before each
/// turn. `git_worktrees` would answer too, but it also works out every
/// tree's status, which is far too much to pay per message.
#[tauri::command(async)]
pub fn worktree_present(path: String) -> bool {
    expand_home(&path).is_dir()
}

fn create(root: &Path, branch: &str, base: &str, existing: bool) -> Result<Worktree, String> {
    let branch = branch.trim();
    if branch.starts_with('-') || branch.starts_with('@') || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    let trees = list(root)?;
    if trees
        .iter()
        .any(|tree| tree.branch.as_deref() == Some(branch))
    {
        return Err("This branch already has a working copy. Select it from the picker.".into());
    }
    let main = trees.first().ok_or("No working copies found")?;
    let parent = default_root(Path::new(&main.path));
    let slug: String = branch
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let path = parent.join(slug);
    if path.exists() {
        return Err(format!(
            "{} already exists. Choose another branch name.",
            path.display()
        ));
    }
    // Resolve user-supplied refs before passing them to worktree add. Never
    // interpret a ref as an option, and only accept existing local branches.
    let source = if existing {
        format!("refs/heads/{branch}")
    } else {
        base.trim().to_owned()
    };
    let commit = git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{source}^{{commit}}"),
        ],
    )?;
    keep_worktrees_out_of_git(Path::new(&main.path))?;
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let path_str = path_to_js(&path);
    if existing {
        git_checked(root, &["worktree", "add", "--", &path_str, branch])?;
    } else {
        git_checked(
            root,
            &[
                "worktree",
                "add",
                "--no-track",
                "-b",
                branch,
                "--",
                &path_str,
                commit.trim(),
            ],
        )?;
    }
    list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), &path))
        .ok_or_else(|| {
            "Worktree created, but could not be found. Refresh the working copies.".into()
        })
}

#[tauri::command(async)]
pub async fn git_worktree_create(
    cwd: String,
    branch: String,
    base: String,
    existing: bool,
) -> Result<Worktree, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = expand_home(&cwd);
        let mut tree = create(&root, &branch, &base, existing)?;
        // The worktree stands either way; a copy that failed is reported.
        match crate::worktree_include::copy_included(&root, Path::new(&tree.path)) {
            Ok(files) => tree.included = files,
            Err(error) => tree.include_error = Some(error),
        }
        Ok(tree)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn copy_checkout_state(source: &Path, target: &Path) -> Result<(), String> {
    for file in git_diff_files_for(source).files {
        let relative = resolve_repo_path(source, &file.relative)?;
        let from = source.join(&relative);
        let to = target.join(&relative);
        if path_contains_symlink(source, &relative) || path_contains_symlink(target, &relative) {
            return Err(format!(
                "Cannot seed orchestration worktree: {relative} contains a symbolic link"
            ));
        }
        match std::fs::symlink_metadata(&from) {
            Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
                return Err(format!(
                    "Cannot seed orchestration worktree: {relative} is not a regular file"
                ));
            }
            Ok(meta) => {
                if let Some(parent) = to.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::copy(&from, &to).map_err(|e| e.to_string())?;
                std::fs::set_permissions(&to, meta.permissions()).map_err(|e| e.to_string())?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if to.is_file() || to.is_symlink() {
                    std::fs::remove_file(&to).map_err(|e| e.to_string())?;
                } else if to.exists() {
                    return Err(format!(
                        "Cannot seed orchestration worktree: {relative} is a directory"
                    ));
                }
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn path_contains_symlink(root: &Path, relative: &str) -> bool {
    let mut current = root.to_path_buf();
    for part in relative.split('/') {
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => return true,
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return false,
            Err(_) => return true,
        }
    }
    false
}

#[cfg(unix)]
fn file_mode(path: &Path) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::symlink_metadata(path)
        .ok()
        .map(|meta| meta.permissions().mode() & 0o777)
}

#[cfg(not(unix))]
fn file_mode(_path: &Path) -> Option<u32> {
    None
}

fn checkout_state_matches(source: &Path, target: &Path) -> bool {
    let source_files = git_diff_files_for(source).files;
    let target_files = git_diff_files_for(target).files;
    let source_paths: Vec<&str> = source_files
        .iter()
        .map(|file| file.relative.as_str())
        .collect();
    let target_paths: Vec<&str> = target_files
        .iter()
        .map(|file| file.relative.as_str())
        .collect();
    if source_paths != target_paths {
        return false;
    }
    source_paths.into_iter().all(|relative| {
        if path_contains_symlink(source, relative) || path_contains_symlink(target, relative) {
            return false;
        }
        let from = source.join(relative);
        let to = target.join(relative);
        match (
            std::fs::symlink_metadata(&from),
            std::fs::symlink_metadata(&to),
        ) {
            (Err(left), Err(right))
                if left.kind() == std::io::ErrorKind::NotFound
                    && right.kind() == std::io::ErrorKind::NotFound =>
            {
                true
            }
            (Ok(left), Ok(right)) if left.is_file() && right.is_file() => {
                file_mode(&from) == file_mode(&to)
                    && matches!(
                        (std::fs::read(from), std::fs::read(to)),
                        (Ok(left), Ok(right)) if left == right
                    )
            }
            _ => false,
        }
    })
}

/// Why no worker's worktree can be made in `root` yet: it is a repository with no commit, and every
/// worker's worktree is made from HEAD (orchestration-check.md 3.1; the engine tells the planner the same,
/// Inmem `orchestration/roadmap_seed.rs` `first_commit_section`). `None` once there is a commit, and for a
/// folder that is no repository (git's own error says that).
fn no_first_commit(root: &Path) -> Option<String> {
    let in_repo = git(root, &["rev-parse", "--git-dir"]).is_ok();
    let no_head = git(root, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).is_err();
    (in_repo && no_head).then(|| FIRST_COMMIT_FIRST.to_string())
}

/// What a worker's worktree asked for before the first commit is refused with ([`no_first_commit`]).
const FIRST_COMMIT_FIRST: &str =
    "This repository has no commit yet, and every worker's worktree is \
    made from its last commit: make the first commit first (the documents, .incord/layout.toml and \
    the layout's folders), then start the workers again.";

fn create_seeded(root: &Path, branch: &str) -> Result<Worktree, String> {
    if let Some(why) = no_first_commit(root) {
        return Err(why);
    }
    if let Some(tree) = list(root)?
        .into_iter()
        .find(|tree| tree.branch.as_deref() == Some(branch))
    {
        let source_head = git(root, &["rev-parse", "HEAD"])?;
        if tree.head != source_head.trim() || !checkout_state_matches(root, Path::new(&tree.path)) {
            return Err(format!(
                "The recovered orchestration worktree for {branch} is incomplete or has unexpected changes. It was kept for manual review."
            ));
        }
        // A crash may have come before the ignored files were copied; the
        // copy never overwrites, so finishing it here is safe.
        let mut tree = tree;
        tree.included = crate::worktree_include::copy_included(root, Path::new(&tree.path))
            .map_err(|error| {
                format!("The recovered orchestration worktree for {branch} was kept, but {error}")
            })?;
        return Ok(tree);
    }
    let branch_ref = format!("refs/heads/{branch}");
    let branch_exists = git(root, &["rev-parse", "--verify", &branch_ref]).is_ok();
    if branch_exists {
        let head = git(root, &["rev-parse", "HEAD"])?;
        let branch_head = git(root, &["rev-parse", &branch_ref])?;
        if head.trim() != branch_head.trim() {
            return Err(format!(
                "The recovery branch {branch} no longer starts at this checkout. Remove or rename it before retrying."
            ));
        }
    }
    let mut tree = create(root, branch, "HEAD", branch_exists)?;
    // A worker needs the lead's uncommitted changes and its ignored local
    // files (`.worktreeinclude`) to start from the same place.
    let seeded = copy_checkout_state(root, Path::new(&tree.path))
        .and_then(|()| crate::worktree_include::copy_included(root, Path::new(&tree.path)));
    match seeded {
        Ok(included) => tree.included = included,
        Err(error) => {
            let _ = remove(root, Path::new(&tree.path), true);
            if !branch_exists {
                let _ = git(root, &["branch", "-D", branch]);
            }
            return Err(error);
        }
    }
    Ok(tree)
}

/// Create an isolated worker checkout with the lead checkout's current file
/// contents as its baseline. Reusing the deterministic branch makes a crash
/// between Git creation and run-state persistence recoverable.
#[tauri::command(async)]
pub async fn git_orchestration_worktree_create(
    cwd: String,
    branch: String,
) -> Result<Worktree, String> {
    tauri::async_runtime::spawn_blocking(move || create_seeded(&expand_home(&cwd), branch.trim()))
        .await
        .map_err(|error| error.to_string())?
}

/// Give a session's new worktree the name drawn from its first message.
/// Called by `git_worktree_rename_branch` (from `renameWorktreeBranch` in
/// worktrees.ts, which `useSubmitSession` calls when the model's name comes
/// back); calls `list`, `same_path` and `git`. The name arrives late, so it
/// may replace only `expected`, the temporary branch the worktree was created
/// with: never a branch the owner renamed it to meanwhile, a worktree checked
/// out on another branch, or an existing branch (`git branch -m` with the
/// source named refuses to overwrite one).
fn rename_branch(
    root: &Path,
    path: &Path,
    expected: &str,
    branch: &str,
) -> Result<Worktree, String> {
    let branch = branch.trim();
    if branch.starts_with('-') || branch.starts_with('@') || branch.is_empty() {
        return Err("Enter a valid branch name".into());
    }
    git(root, &["check-ref-format", "--branch", branch])?;
    let tree = list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), path))
        .ok_or("This path is not a registered worktree of this repository")?;
    if tree.is_main {
        return Err("The main working copy cannot be renamed here".into());
    }
    let current = tree.branch.as_deref().ok_or("The worktree is detached")?;
    if !current.starts_with("mc/") && !current.starts_with("watchman/") {
        return Err("Only automatically created worktree branches can be renamed".into());
    }
    if current == branch {
        return Ok(tree);
    }
    if current != expected {
        return Err("The worktree no longer uses its temporary branch".into());
    }
    git(root, &["branch", "-m", expected, branch])?;
    list(root)?
        .into_iter()
        .find(|entry| same_path(Path::new(&entry.path), path))
        .ok_or_else(|| "Branch renamed, but its worktree could not be found".into())
}

/// The Tauri command behind `renameWorktreeBranch` (worktrees.ts); runs
/// `rename_branch` off the main thread.
#[tauri::command(async)]
pub async fn git_worktree_rename_branch(
    cwd: String,
    path: String,
    expected: String,
    branch: String,
) -> Result<Worktree, String> {
    tauri::async_runtime::spawn_blocking(move || {
        rename_branch(&expand_home(&cwd), &expand_home(&path), &expected, &branch)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn removal_target(root: &Path, path: &Path) -> Result<Worktree, String> {
    let tree = list(root)?
        .into_iter()
        .find(|tree| same_path(Path::new(&tree.path), path))
        .ok_or("This path is not a registered worktree of this repository")?;
    if tree.is_main {
        return Err("The main working copy cannot be deleted".into());
    }
    if tree.locked {
        return Err("This worktree is locked. Unlock it in Git before deleting it.".into());
    }
    if tree.branch.is_none() {
        // There is no branch retaining detached commits after removal.
        return Err("Create a branch for this detached worktree before deleting it.".into());
    }
    Ok(tree)
}

#[tauri::command(async)]
pub fn git_worktree_check_remove(
    cwd: String,
    path: String,
    force: bool,
    terminals: State<'_, crate::pty::PtyHost>,
) -> Result<(), String> {
    let path = expand_home(&path);
    check_removal(
        &expand_home(&cwd),
        &path,
        force,
        terminals.has_working_dir(&path),
    )
}

/// What a merge involves: every working copy, the main checkout, the linked
/// worktree, its branch and the branch the main checkout has out.
struct MergeParties {
    trees: Vec<Worktree>,
    main: usize,
    tree: usize,
    branch: String,
    target: String,
}

fn merge_parties(root: &Path, path: &Path) -> Result<MergeParties, String> {
    let trees = list(root)?;
    let main = trees
        .iter()
        .position(|tree| tree.is_main)
        .ok_or("No working copies found")?;
    let tree = trees
        .iter()
        .position(|tree| !tree.is_main && same_path(Path::new(&tree.path), path))
        .ok_or("This path is not a registered worktree of this repository")?;
    let branch = trees[tree]
        .branch
        .clone()
        .ok_or("This worktree has no branch to merge")?;
    let target = trees[main]
        .branch
        .clone()
        .ok_or("The project's main checkout has no branch checked out to merge into")?;
    if !git(
        Path::new(&trees[tree].path),
        &["status", "--porcelain", "--untracked-files=normal"],
    )?
    .is_empty()
    {
        return Err("Commit or discard this worktree's changes before merging it.".into());
    }
    Ok(MergeParties {
        trees,
        main,
        tree,
        branch,
        target,
    })
}

/// The longest diff a review carries; the reviewer gets the rest as a stat.
const REVIEW_DIFF_LIMIT: usize = 6_000;

/// Another worktree changing some of the same files right now.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeOverlap {
    pub path: String,
    pub branch: Option<String>,
    pub files: Vec<String>,
}

/// The evidence for deciding whether to merge a worktree, gathered without
/// changing anything: a dry-run merge, what the branch changes, where other
/// worktrees touch the same files, and the diff itself.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeReview {
    pub branch: String,
    pub target: String,
    /// The worktree's commit the review is about; the merge refuses any other.
    pub head: String,
    /// Files a merge would stop on; empty when it merges cleanly.
    pub conflicts: Vec<String>,
    pub changed: Vec<String>,
    pub overlaps: Vec<MergeOverlap>,
    pub stat: String,
    pub diff: String,
    pub diff_truncated: bool,
}

/// Git's dry-run merge (`merge-tree`, Git 2.38+): the files that would
/// conflict, touching no working copy or branch.
fn conflicting_files(root: &Path, target: &str, branch: &str) -> Result<Vec<String>, String> {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    let output = command
        .arg("-C")
        .arg(root)
        .args([
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            target,
            branch,
        ])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| e.to_string())?;
    match output.status.code() {
        Some(0) => Ok(Vec::new()),
        // Conflicts: the tree it wrote, then one conflicted file per line.
        Some(1) => Ok(String::from_utf8_lossy(&output.stdout)
            .lines()
            .skip(1)
            .take_while(|line| !line.is_empty())
            .map(str::to_string)
            .collect()),
        _ => Err(format!(
            "Git could not check the merge: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )),
    }
}

fn lines(text: &str) -> Vec<String> {
    text.lines()
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect()
}

fn merge_review(root: &Path, path: &Path) -> Result<MergeReview, String> {
    let parties = merge_parties(root, path)?;
    let (branch, target) = (parties.branch.as_str(), parties.target.as_str());
    let main_path = Path::new(&parties.trees[parties.main].path);
    let range = format!("{target}...{branch}");
    let changed = lines(&git(main_path, &["diff", "--name-only", &range])?);
    let conflicts = conflicting_files(main_path, target, branch)?;
    // What the other agents are changing now, committed or not, measured from
    // where each one left the main branch.
    let mut overlaps = Vec::new();
    for (index, other) in parties.trees.iter().enumerate() {
        if index == parties.main || index == parties.tree || other.missing || other.prunable {
            continue;
        }
        let other_path = Path::new(&other.path);
        let Ok(base) = git(other_path, &["merge-base", target, "HEAD"]) else {
            continue;
        };
        let Ok(theirs) = git(other_path, &["diff", "--name-only", base.trim()]) else {
            continue;
        };
        let files: Vec<String> = lines(&theirs)
            .into_iter()
            .filter(|file| changed.contains(file))
            .collect();
        if !files.is_empty() {
            overlaps.push(MergeOverlap {
                path: other.path.clone(),
                branch: other.branch.clone(),
                files,
            });
        }
    }
    let stat = git(main_path, &["diff", "--stat", &range])?;
    let full = git(main_path, &["diff", &range])?;
    let diff_truncated = full.len() > REVIEW_DIFF_LIMIT;
    let diff = if diff_truncated {
        let mut end = REVIEW_DIFF_LIMIT;
        while !full.is_char_boundary(end) {
            end -= 1;
        }
        full[..end].to_string()
    } else {
        full
    };
    Ok(MergeReview {
        head: parties.trees[parties.tree].head.clone(),
        branch: parties.branch.clone(),
        target: parties.target.clone(),
        conflicts,
        changed,
        overlaps,
        stat: stat.trim_end().to_string(),
        diff,
        diff_truncated,
    })
}

#[tauri::command(async)]
pub fn git_worktree_merge_review(cwd: String, path: String) -> Result<MergeReview, String> {
    merge_review(&expand_home(&cwd), &expand_home(&path))
}

/// Merge a linked worktree's branch into the branch the project's main
/// checkout has out, in the main checkout. Its changes must be committed
/// first, and with `expected_head` it must still be at the commit that was
/// reviewed. A merge that stops on a conflict is aborted, leaving both as
/// they were. Returns the branch merged into.
fn merge(root: &Path, path: &Path, expected_head: Option<&str>) -> Result<String, String> {
    let parties = merge_parties(root, path)?;
    let (branch, target) = (parties.branch.as_str(), parties.target.clone());
    if let Some(expected) = expected_head {
        if parties.trees[parties.tree].head != expected {
            return Err(format!(
                "{branch} changed after it was reviewed. Nothing was merged; merge it again to review the new work."
            ));
        }
    }
    let main_path = Path::new(&parties.trees[parties.main].path);
    // The owner's own unfinished merge is theirs: refuse before starting, so the
    // `merge --abort` below can only ever undo a merge this call began.
    if git(main_path, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok() {
        return Err(format!(
            "The main checkout is in the middle of a merge. Finish or abort it first. Nothing was merged. ({branch} into {target})"
        ));
    }
    if let Err(error) = git(main_path, &["merge", "--no-edit", "--", branch]) {
        // A conflict leaves the merge half done in the main checkout; name
        // the files (Git reports them on stdout, which `error` lacks), then
        // undo it. When Git refused before starting there is nothing to undo.
        let mut reason = error;
        if git(main_path, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok() {
            let conflicts =
                git(main_path, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
            let files: Vec<&str> = conflicts.lines().filter(|line| !line.is_empty()).collect();
            if !files.is_empty() {
                reason = format!(
                    "both changed {}. Nothing was merged; bring {target} into the worktree and resolve it there first.",
                    files.join(", ")
                );
            }
            git(main_path, &["merge", "--abort"]).map_err(|abort| {
                format!("{reason}\nThe merge could not be undone either: {abort}")
            })?;
        }
        return Err(format!("Could not merge {branch} into {target}: {reason}"));
    }
    Ok(target)
}

#[tauri::command(async)]
pub fn git_worktree_merge(
    cwd: String,
    path: String,
    expected_head: Option<String>,
) -> Result<String, String> {
    merge(
        &expand_home(&cwd),
        &expand_home(&path),
        expected_head.as_deref(),
    )
}

fn check_removal(root: &Path, path: &Path, force: bool, has_terminals: bool) -> Result<(), String> {
    let tree = removal_target(root, path)?;
    if has_terminals {
        return Err("Close the terminals using this worktree first.".into());
    }
    // Sessions and their agents still exist during preflight. The actual
    // removal below checks them again after the session deletion lifecycle.
    if !force
        && !git(
            Path::new(&tree.path),
            &["status", "--porcelain", "--untracked-files=normal"],
        )?
        .is_empty()
    {
        return Err("This worktree has uncommitted or untracked changes.".into());
    }
    Ok(())
}

/// Unlinks every link in a worktree that Git does not track before the
/// worktree is removed: chiefly a Windows junction, such as a `node_modules`
/// pointed at the main checkout's. Git for Windows deletes through a junction
/// and empties the folder it points at, with or without `--force`. Tracked
/// symlinks are Git's own, and it removes them as links. Unlinking leaves the
/// target alone (`remove_dir` on a junction drops only the link).
fn unlink_untracked_links(path: &Path) -> Result<(), String> {
    let tracked: std::collections::HashSet<String> = git(path, &["ls-files", "-z"])?
        .split('\0')
        .filter(|file| !file.is_empty())
        .map(str::to_owned)
        .collect();
    let mut pending = vec![path.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.file_name() == ".git" {
                continue;
            }
            let entry_path = entry.path();
            let meta = std::fs::symlink_metadata(&entry_path).map_err(|e| e.to_string())?;
            // A junction is a symlink here too: both are name-surrogate reparse points.
            if meta.file_type().is_symlink() {
                let relative = path_to_js(entry_path.strip_prefix(path).unwrap_or(&entry_path));
                if !tracked.contains(&relative) {
                    std::fs::remove_file(&entry_path)
                        .or_else(|_| std::fs::remove_dir(&entry_path))
                        .map_err(|e| {
                            format!("Could not unlink {relative} before removing the worktree: {e}")
                        })?;
                }
            } else if meta.is_dir() {
                pending.push(entry_path);
            }
        }
    }
    Ok(())
}

/// Every worktree removal goes through here: the card's merge and discard,
/// Settings, the finished-worktree cleanup (App.tsx) and the Orchestrator
/// (`git_orchestration_worktree_remove`), all via `remove_with_sessions`.
fn remove(root: &Path, path: &Path, force: bool) -> Result<(), String> {
    let tree = removal_target(root, path)?;
    let tree_path = Path::new(&tree.path);
    if tree_path.is_dir() {
        // Refuse before unlinking anything, so a refused removal changes nothing.
        if !force
            && !git(
                tree_path,
                &["status", "--porcelain", "--untracked-files=normal"],
            )?
            .is_empty()
        {
            return Err("This worktree has uncommitted or untracked changes.".into());
        }
        unlink_untracked_links(tree_path)?;
    }
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.extend(["--", tree.path.as_str()]);
    git_checked(root, &args)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRemoval {
    session_ids: Vec<String>,
    project_cwd: String,
}

#[derive(Serialize, Deserialize)]
struct SessionBeforeRemoval {
    id: String,
    cwd: String,
    worktree_cwd: Option<String>,
    branch: Option<String>,
    provider_session_id: Option<String>,
    context_used: Option<i64>,
    context_window: Option<i64>,
    in_flight_cwd: Option<String>,
    in_flight_sort_index: Option<i64>,
    detached_cwd: String,
}

/// Make sessions safe to reopen *before* touching Git. A small metadata journal
/// lets a failed/interrupted deletion restore their original working context.
fn prepare_removal(
    conn: &rusqlite::Connection,
    path: &Path,
    project_cwd: &str,
    ids: &[String],
) -> Result<Vec<SessionBeforeRemoval>, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut saved = Vec::new();
    for id in ids {
        let mut session = tx
            .query_row(
                "SELECT s.cwd, s.worktree_cwd, s.branch, s.provider_session_id,
                    s.context_used, s.context_window, f.cwd, f.sort_index
             FROM sessions s LEFT JOIN in_flight_sessions f ON f.session_id = s.id
             WHERE s.id = ?1",
                [id],
                |row| {
                    Ok(SessionBeforeRemoval {
                        id: id.clone(),
                        cwd: row.get(0)?,
                        worktree_cwd: row.get(1)?,
                        branch: row.get(2)?,
                        provider_session_id: row.get(3)?,
                        context_used: row.get(4)?,
                        context_window: row.get(5)?,
                        in_flight_cwd: row.get(6)?,
                        in_flight_sort_index: row.get(7)?,
                        detached_cwd: String::new(),
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        session.detached_cwd = if contains_working_dir(path, &expand_home(&session.cwd)) {
            project_cwd.to_owned()
        } else {
            session.cwd.clone()
        };
        tx.execute(
            "UPDATE sessions SET worktree_removed = 1,
               worktree_cwd = COALESCE(NULLIF(worktree_cwd, ''), cwd),
               cwd = ?2, branch = NULL, provider_session_id = NULL,
               context_used = NULL, context_window = NULL WHERE id = ?1",
            rusqlite::params![id, session.detached_cwd],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM in_flight_sessions WHERE session_id = ?1", [id])
            .map_err(|e| e.to_string())?;
        saved.push(session);
    }
    tx.execute(
        "INSERT INTO worktree_removals (path, sessions_json) VALUES (?1, ?2)",
        rusqlite::params![
            path_to_js(path),
            serde_json::to_string(&saved).map_err(|e| e.to_string())?
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(saved)
}

fn finish_removal(
    conn: &rusqlite::Connection,
    path: &str,
    restore: &[SessionBeforeRemoval],
) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for session in restore {
        // A cleanup failure can leave a journal until the next launch. Do not
        // overwrite sessions which the user has since reattached or deleted.
        let changed = tx
            .execute(
                "UPDATE sessions SET cwd = ?2, worktree_cwd = ?3, branch = ?4,
               provider_session_id = ?5, context_used = ?6, context_window = ?7,
               worktree_removed = 0
             WHERE id = ?1 AND worktree_removed = 1 AND cwd = ?8 AND worktree_cwd = ?9",
                rusqlite::params![
                    session.id,
                    session.cwd,
                    session.worktree_cwd,
                    session.branch,
                    session.provider_session_id,
                    session.context_used,
                    session.context_window,
                    session.detached_cwd,
                    session
                        .worktree_cwd
                        .as_deref()
                        .filter(|cwd| !cwd.is_empty())
                        .unwrap_or(&session.cwd)
                ],
            )
            .map_err(|e| e.to_string())?;
        if changed > 0 {
            if let (Some(cwd), Some(index)) = (&session.in_flight_cwd, session.in_flight_sort_index)
            {
                tx.execute(
                    "INSERT OR REPLACE INTO in_flight_sessions (session_id, cwd, sort_index) VALUES (?1, ?2, ?3)",
                    rusqlite::params![session.id, cwd, index],
                ).map_err(|e| e.to_string())?;
            }
        }
    }
    tx.execute("DELETE FROM worktree_removals WHERE path = ?1", [path])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub(crate) fn reconcile_removals(conn: &rusqlite::Connection) -> Result<(), String> {
    let pending = conn
        .prepare("SELECT path, sessions_json FROM worktree_removals")
        .map_err(|e| e.to_string())?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    for (path, json) in pending {
        // A surviving Git link means removal did not finish. If the link/folder
        // is gone, the already-persisted detached sessions are the final state.
        let restore = if Path::new(&path)
            .join(".git")
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            serde_json::from_str::<Vec<SessionBeforeRemoval>>(&json).map_err(|e| e.to_string())?
        } else {
            Vec::new()
        };
        finish_removal(conn, &path, &restore)?;
    }
    Ok(())
}

fn remove_with_sessions(
    conn: &rusqlite::Connection,
    root: &Path,
    path: &Path,
    force: bool,
    keep_sessions: bool,
) -> Result<WorktreeRemoval, String> {
    let tree = removal_target(root, path)?;
    let worktrees = list(root)?;
    let main = worktrees
        .iter()
        .find(|tree| tree.is_main)
        .ok_or("No main working copy found")?;
    let ids = session_ids(conn, path)?;
    if !keep_sessions && !ids.is_empty() {
        return Err("Sessions still use this worktree. Move or delete those sessions first (including archived sessions).".into());
    }
    let saved = prepare_removal(conn, Path::new(&tree.path), &main.path, &ids)?;
    // Use the main copy even if Settings was opened directly on the target.
    if let Err(error) = remove(Path::new(&main.path), path, force) {
        finish_removal(conn, &tree.path, &saved).map_err(|restore| {
            format!("{error}. Sessions remain detached until recovery on restart: {restore}")
        })?;
        return Err(error);
    }
    // Git has succeeded and the sessions are already durably detached. A
    // cleanup failure must not tell the UI to resume them in the deleted path.
    if let Err(error) = finish_removal(conn, &tree.path, &[]) {
        eprintln!("Worktree removed; recovery journal cleanup will retry on restart: {error}");
    }
    Ok(WorktreeRemoval {
        session_ids: ids,
        project_cwd: main.path.clone(),
    })
}

#[tauri::command(async)]
pub fn git_worktree_remove(
    cwd: String,
    path: String,
    force: bool,
    keep_sessions: Option<bool>,
    store: State<'_, SessionStore>,
    terminals: State<'_, crate::pty::PtyHost>,
    agents: State<'_, crate::harness::HarnessHost>,
) -> Result<WorktreeRemoval, String> {
    let path = expand_home(&path);
    let _reservation = crate::worktree_lifecycle::reserve_removal(&path)?;
    if terminals.has_working_dir(&path) || agents.has_working_dir(&path) {
        return Err("Close the terminals and agent processes using this worktree first.".into());
    }
    let conn = store.lock_conn()?;
    remove_with_sessions(
        &conn,
        &expand_home(&cwd),
        &path,
        force,
        keep_sessions.unwrap_or(false),
    )
}

#[tauri::command(async)]
pub fn git_orchestration_worktree_remove(
    cwd: String,
    path: String,
    store: State<'_, SessionStore>,
    terminals: State<'_, crate::pty::PtyHost>,
    agents: State<'_, crate::harness::HarnessHost>,
) -> Result<WorktreeRemoval, String> {
    let root = expand_home(&cwd);
    let path = expand_home(&path);
    let _reservation = crate::worktree_lifecycle::reserve_removal(&path)?;
    if terminals.has_working_dir(&path) || agents.has_working_dir(&path) {
        return Err("Close the terminals and agent processes using this worktree first.".into());
    }
    let tree = removal_target(&root, &path)?;
    let branch = tree.branch.clone();
    let conn = store.lock_conn()?;
    let removed = remove_with_sessions(&conn, &root, &path, true, true)?;
    if let Some(branch) = branch {
        if branch.starts_with("mc/orch-") {
            if let Err(error) = git(Path::new(&removed.project_cwd), &["branch", "-D", &branch]) {
                eprintln!("Orchestration worktree removed; temporary branch cleanup will need a retry: {error}");
            }
        }
    }
    Ok(removed)
}

#[tauri::command(async)]
pub async fn git_orchestration_branch_remove(cwd: String, branch: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = expand_home(&cwd);
        let branch = branch.trim();
        if !branch.starts_with("mc/orch-") {
            return Err("Only orchestration temporary branches can be removed here".into());
        }
        git(&root, &["check-ref-format", "--branch", branch])?;
        let branch_ref = format!("refs/heads/{branch}");
        if git(&root, &["rev-parse", "--verify", &branch_ref]).is_err() {
            return Ok(());
        }
        if list(&root)?
            .iter()
            .any(|tree| tree.branch.as_deref() == Some(branch))
        {
            return Err("The orchestration branch still has a worktree".into());
        }
        git(&root, &["branch", "-D", branch]).map(|_| ())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo(PathBuf);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn repo() -> Repo {
        let dir =
            std::env::temp_dir().join(format!("watchman-worktree-test-{}", uuid::Uuid::new_v4()));
        let root = dir.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_checked(&root, &["init", "-b", "main"]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "--allow-empty",
                "-m",
                "initial",
            ],
        )
        .unwrap();
        Repo(dir)
    }

    /// THE OWNER, 2026-11-22: "every worktree is in the project's ./incord, nowhere else". Fails if a worktree is made outside
    /// the project, shows as a change in the project's own git, or its exclude line is written twice.
    #[test]
    fn a_worktree_is_made_inside_the_projects_incord_and_kept_out_of_its_git() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "mc/test", "main", false).unwrap();
        let inside = root.join(".incord").join("worktrees");
        assert!(
            contains_working_dir(&inside, Path::new(&tree.path)),
            "{} is not in {}",
            tree.path,
            inside.display()
        );
        assert!(
            !repo.0.join("repo-worktrees").exists(),
            "nothing beside the project"
        );
        assert_eq!(
            git(&root, &["status", "--porcelain", "--untracked-files=all"])
                .unwrap()
                .trim(),
            "",
            "the project's git shows no change"
        );
        create(&root, "mc/second", "main", false).unwrap();
        let exclude =
            std::fs::read_to_string(root.join(".git").join("info").join("exclude")).unwrap();
        assert_eq!(
            exclude
                .lines()
                .filter(|line| line.trim() == "/.incord/worktrees/")
                .count(),
            1,
            "{exclude}"
        );
    }

    #[test]
    fn a_merge_never_touches_an_unfinished_merge_of_the_main_checkout() {
        let repo = repo();
        let root = repo.0.join("repo");
        let commit = |dir: &Path, name: &str| {
            std::fs::write(dir.join(name), name).unwrap();
            git_checked(dir, &["add", name]).unwrap();
            git_checked(
                dir,
                &[
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.com",
                    "commit",
                    "-m",
                    name,
                ],
            )
            .unwrap();
        };
        let tree = create(&root, "mc/test", "main", false).unwrap();
        commit(Path::new(&tree.path), "work");
        // The owner is mid-merge in the main checkout.
        git_checked(&root, &["checkout", "-b", "side"]).unwrap();
        commit(&root, "side");
        git_checked(&root, &["checkout", "main"]).unwrap();
        commit(&root, "main-work");
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "merge",
                "--no-commit",
                "--no-ff",
                "side",
            ],
        )
        .unwrap();
        assert!(git(&root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok());

        let refused = merge(&root, Path::new(&tree.path), None).unwrap_err();
        assert!(refused.contains("in the middle of a merge"), "{refused}");
        // Their merge is still there, not aborted.
        assert!(git(&root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok());
    }

    #[test]
    fn a_worktree_is_merged_once_its_commit_is_in_the_main_branch() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "mc/test", "main", false).unwrap();
        let path = Path::new(&tree.path);
        let head = |dir: &Path| git(dir, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        // Nothing new on the branch yet: removing it loses nothing.
        assert_eq!(is_ancestor(&root, &head(path), &head(&root)), Some(true));

        std::fs::write(path.join("work"), "agent change").unwrap();
        git_checked(path, &["add", "work"]).unwrap();
        git_checked(
            path,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "work",
            ],
        )
        .unwrap();
        assert_eq!(is_ancestor(&root, &head(path), &head(&root)), Some(false));

        git_checked(&root, &["merge", "--ff-only", "mc/test"]).unwrap();
        assert_eq!(is_ancestor(&root, &head(path), &head(&root)), Some(true));
        // Git cannot vouch for a commit it does not have.
        assert_eq!(
            is_ancestor(
                &root,
                "0123456789012345678901234567890123456789",
                &head(&root)
            ),
            None
        );
    }

    #[test]
    fn work_squashed_or_cherry_picked_into_the_main_branch_counts_as_merged() {
        let repo = repo();
        let root = repo.0.join("repo");
        git_checked(&root, &["config", "user.name", "Test"]).unwrap();
        git_checked(&root, &["config", "user.email", "test@example.com"]).unwrap();
        let commit = |dir: &Path, file: &str, text: &str| {
            std::fs::write(dir.join(file), text).unwrap();
            git_checked(dir, &["add", file]).unwrap();
            git_checked(dir, &["commit", "-m", file]).unwrap();
        };
        let head = |dir: &Path| git(dir, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        let tree = create(&root, "worktree-agent-1", "main", false).unwrap();
        let path = Path::new(&tree.path);
        commit(path, "a", "agent one");
        commit(path, "b", "agent two");
        commit(&root, "c", "main moved on");
        assert_eq!(work_merged(&root, &head(path), &head(&root)), Some(false));

        // The owner brings both commits in as one squashed commit.
        git_checked(&root, &["merge", "--squash", "worktree-agent-1"]).unwrap();
        git_checked(&root, &["commit", "-m", "squashed"]).unwrap();
        assert_eq!(is_ancestor(&root, &head(path), &head(&root)), Some(false));
        assert_eq!(work_merged(&root, &head(path), &head(&root)), Some(true));
        assert!(last_active(path).is_some());
        assert_eq!(
            last_active(&root),
            None,
            "the main checkout has no linked state"
        );

        // More work on the branch that is not in the main branch: not finished.
        commit(path, "a", "agent three");
        assert_eq!(work_merged(&root, &head(path), &head(&root)), Some(false));
    }

    /// A link to `target` at `link`: a junction on Windows (what an agent makes
    /// for `node_modules`), a symlink elsewhere.
    fn link_dir(target: &Path, link: &Path) {
        #[cfg(windows)]
        {
            // mklink reads a forward slash as a switch.
            let native = |path: &Path| path.to_string_lossy().replace('/', "\\");
            let mut command = Command::new("cmd");
            let status = command
                .arg("/C")
                .arg("mklink")
                .arg("/J")
                .arg(native(link))
                .arg(native(target))
                .output()
                .unwrap()
                .status;
            assert!(status.success(), "mklink /J failed");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[test]
    fn removing_a_worktree_leaves_the_folder_a_junction_in_it_points_at() {
        let repo = repo();
        let root = repo.0.join("repo");
        std::fs::write(root.join(".gitignore"), "node_modules\n").unwrap();
        git_checked(&root, &["add", ".gitignore"]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "ignore",
            ],
        )
        .unwrap();
        let shared = repo.0.join("shared-node-modules");
        std::fs::create_dir_all(shared.join("pkg")).unwrap();
        std::fs::write(shared.join("pkg").join("index.js"), "keep me").unwrap();
        let tree = create(&root, "worktree-agent-2", "main", false).unwrap();
        let path = Path::new(&tree.path);
        link_dir(&shared, &path.join("node_modules"));
        assert!(path
            .join("node_modules")
            .join("pkg")
            .join("index.js")
            .exists());

        remove(&root, path, false).unwrap();

        assert!(!path.exists(), "the worktree is gone");
        assert_eq!(
            std::fs::read_to_string(shared.join("pkg").join("index.js")).unwrap(),
            "keep me",
            "the folder the junction pointed at is untouched"
        );
    }

    #[test]
    fn a_refused_removal_unlinks_nothing() {
        let repo = repo();
        let root = repo.0.join("repo");
        let shared = repo.0.join("shared");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("notes.txt"), "shared").unwrap();
        let tree = create(&root, "worktree-agent-3", "main", false).unwrap();
        let path = Path::new(&tree.path);
        // Not ignored: what it links to shows as untracked files.
        link_dir(&shared, &path.join("linked"));
        assert!(remove(&root, path, false).is_err());
        assert!(std::fs::symlink_metadata(path.join("linked")).is_ok());
    }

    #[test]
    fn merges_a_worktree_branch_into_the_main_checkout_or_leaves_both_alone() {
        let repo = repo();
        let root = repo.0.join("repo");
        git_checked(&root, &["config", "user.name", "Test"]).unwrap();
        git_checked(&root, &["config", "user.email", "test@example.com"]).unwrap();
        let commit = |dir: &Path, file: &str, text: &str| {
            std::fs::write(dir.join(file), text).unwrap();
            git_checked(dir, &["add", file]).unwrap();
            git_checked(dir, &["commit", "-m", file]).unwrap();
        };
        let tree = create(&root, "mc/merge", "main", false).unwrap();
        let path = Path::new(&tree.path);

        // Uncommitted work is refused; nothing in the main checkout moves.
        std::fs::write(path.join("work"), "agent change").unwrap();
        let before = git(&root, &["rev-parse", "HEAD"]).unwrap();
        assert!(merge(&root, path, None)
            .unwrap_err()
            .contains("Commit or discard"));
        assert_eq!(git(&root, &["rev-parse", "HEAD"]).unwrap(), before);

        git_checked(path, &["add", "work"]).unwrap();
        git_checked(path, &["commit", "-m", "work"]).unwrap();
        assert_eq!(merge(&root, path, None).unwrap(), "main");
        assert_eq!(
            std::fs::read_to_string(root.join("work")).unwrap(),
            "agent change"
        );

        // Both sides change one file: the merge is undone, not left half done.
        let other = create(&root, "mc/conflict", "main", false).unwrap();
        let other_path = Path::new(&other.path);
        commit(other_path, "shared", "from the agent");
        commit(&root, "shared", "from main");
        let before = git(&root, &["rev-parse", "HEAD"]).unwrap();
        let error = merge(&root, other_path, None).unwrap_err();
        assert!(
            error.contains("Could not merge mc/conflict into main: both changed shared."),
            "{error}"
        );
        assert_eq!(git(&root, &["rev-parse", "HEAD"]).unwrap(), before);
        assert!(git(&root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_err());
        assert!(git(&root, &["status", "--porcelain"]).unwrap().is_empty());
        assert_eq!(
            std::fs::read_to_string(root.join("shared")).unwrap(),
            "from main"
        );

        // The main checkout is not a worktree to merge.
        assert!(merge(&root, &root, None).is_err());
    }

    #[test]
    fn reviews_a_merge_without_changing_anything_and_merges_only_what_was_reviewed() {
        let repo = repo();
        let root = repo.0.join("repo");
        git_checked(&root, &["config", "user.name", "Test"]).unwrap();
        git_checked(&root, &["config", "user.email", "test@example.com"]).unwrap();
        let commit = |dir: &Path, file: &str, text: &str| {
            std::fs::write(dir.join(file), text).unwrap();
            git_checked(dir, &["add", file]).unwrap();
            git_checked(dir, &["commit", "-m", file]).unwrap();
        };
        commit(&root, "shared", "base");
        let a = create(&root, "mc/a", "main", false).unwrap();
        let b = create(&root, "mc/b", "main", false).unwrap();
        let (a_path, b_path) = (Path::new(&a.path), Path::new(&b.path));
        commit(a_path, "shared", "from a");
        commit(a_path, "only-a", "a");
        // The other agent is still at work on the same file, uncommitted.
        std::fs::write(b_path.join("shared"), "from b").unwrap();

        let main_head = git(&root, &["rev-parse", "HEAD"]).unwrap();
        let review = merge_review(&root, a_path).unwrap();
        assert_eq!(
            (review.branch.as_str(), review.target.as_str()),
            ("mc/a", "main")
        );
        assert!(review.conflicts.is_empty());
        assert_eq!(review.changed, vec!["only-a", "shared"]);
        assert_eq!(review.overlaps.len(), 1);
        assert_eq!(review.overlaps[0].branch.as_deref(), Some("mc/b"));
        assert_eq!(review.overlaps[0].files, vec!["shared"]);
        assert!(review.diff.contains("+from a") && !review.diff_truncated);
        // A review changes nothing.
        assert_eq!(git(&root, &["rev-parse", "HEAD"]).unwrap(), main_head);
        assert!(git(&root, &["status", "--porcelain"]).unwrap().is_empty());

        // Main moves on the same file: the dry run names it, still touching nothing.
        commit(&root, "shared", "from main");
        let review = merge_review(&root, a_path).unwrap();
        assert_eq!(review.conflicts, vec!["shared"]);
        assert!(git(&root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_err());

        // Work added after the review is not merged on that review.
        git_checked(&root, &["reset", "--hard", "HEAD~1"]).unwrap();
        let reviewed = merge_review(&root, a_path).unwrap().head;
        commit(a_path, "later", "unreviewed");
        let error = merge(&root, a_path, Some(&reviewed)).unwrap_err();
        assert!(error.contains("changed after it was reviewed"), "{error}");
        assert!(!root.join("only-a").exists());
        let current = merge_review(&root, a_path).unwrap().head;
        assert_eq!(merge(&root, a_path, Some(&current)).unwrap(), "main");
        assert!(root.join("later").exists());
    }

    #[test]
    fn the_stamp_moves_when_a_worktree_is_added_or_removed_from_outside() {
        let repo = repo();
        let root = repo.0.join("repo");
        assert_eq!(worktrees_stamp(&root).unwrap(), 0, "no linked worktree yet");
        // Made with plain git, as a terminal or an agent would.
        let path = repo.0.join("outside");
        git_checked(
            &root,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "mc/outside",
                &path.to_string_lossy(),
            ],
        )
        .unwrap();
        let added = worktrees_stamp(&root).unwrap();
        assert!(added > 0);
        // Asked from inside the worktree, the stamp is the same repository's.
        assert_eq!(worktrees_stamp(&path).unwrap(), added);
        std::thread::sleep(std::time::Duration::from_millis(50));
        git_checked(
            &root,
            &["worktree", "remove", "--force", &path.to_string_lossy()],
        )
        .unwrap();
        assert_ne!(worktrees_stamp(&root).unwrap(), added);
    }

    #[test]
    fn a_worktree_removed_with_plain_git_is_no_longer_present() {
        let repo = repo();
        let root = repo.0.join("repo");
        let path = repo.0.join("gone");
        let path_str = path.to_string_lossy().into_owned();
        git_checked(
            &root,
            &["worktree", "add", "-q", "-b", "mc/gone", &path_str],
        )
        .unwrap();
        assert!(worktree_present(path_str.clone()));
        git_checked(&root, &["worktree", "remove", "--force", &path_str]).unwrap();
        assert!(!worktree_present(path_str));
    }

    #[test]
    fn parses_literal_paths_and_worktree_flags() {
        let trees = parse_worktrees("worktree /repo\0HEAD abc\0branch refs/heads/main\0\0worktree /a\nquoted\"path\0HEAD def\0detached\0locked reason\0prunable missing\0\0");
        assert!(trees[0].is_main);
        assert_eq!(trees[1].path, "/a\nquoted\"path");
        assert!(trees[1].locked && trees[1].prunable);
        assert!(!trees[1].is_main);
    }

    #[test]
    fn isolates_changes_and_preserves_branch_on_removal() {
        let repo = repo();
        let root = repo.0.join("repo");
        std::fs::write(root.join("main-only"), "main change").unwrap();
        git_checked(&root, &["add", "main-only"]).unwrap();
        let tree = create(&root, "feature/test", "main", false).unwrap();
        let path = Path::new(&tree.path);
        assert!(!path.join("main-only").exists());
        assert!(git(path, &["diff", "--cached", "--name-only"])
            .unwrap()
            .is_empty());
        std::fs::write(path.join("feature-only"), "feature change").unwrap();
        git_checked(path, &["add", "feature-only"]).unwrap();
        git_checked(
            path,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "feature commit",
            ],
        )
        .unwrap();
        let commit = git(path, &["rev-parse", "HEAD"]).unwrap();
        assert_ne!(commit, git(&root, &["rev-parse", "HEAD"]).unwrap());
        assert_eq!(
            git(&root, &["diff", "--cached", "--name-only"])
                .unwrap()
                .trim(),
            "main-only"
        );
        assert!(!root.join("feature-only").exists());
        std::fs::write(path.join("uncommitted"), "keep unless forced").unwrap();
        assert!(remove(&root, path, false).is_err());
        assert!(path.join("uncommitted").exists());
        assert!(remove(&root, &root, true).is_err());
        remove(&root, path, true).unwrap();
        assert!(root.join("main-only").exists());
        assert_eq!(
            git(&root, &["rev-parse", "--verify", "refs/heads/feature/test"]).unwrap(),
            commit
        );
    }

    /// A WORKER'S WORKTREE IS MADE FROM HEAD (orchestration-check.md 3.1): a new project's repository has
    /// no commit until the setup is committed, and the first worker then failed with git's own words.
    /// Fails if a worker's worktree is attempted before the first commit, the refusal does not say to make
    /// it, or anything (a branch, a folder) is left behind.
    #[test]
    fn a_worker_worktree_waits_for_the_first_commit_and_says_so() {
        let dir =
            std::env::temp_dir().join(format!("watchman-worktree-test-{}", uuid::Uuid::new_v4()));
        let _cleanup = Repo(dir.clone());
        let root = dir.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_checked(&root, &["init", "-b", "main"]).unwrap();
        std::fs::write(root.join("README.md"), "docs\n").unwrap();

        let error = create_seeded(&root, "mc/orch-firstworker").unwrap_err();
        assert!(error.contains("make the first commit first"), "{error}");
        assert!(error.contains("no commit yet"), "{error}");
        let branches = git(&root, &["branch", "--list", "mc/orch-firstworker"]).unwrap_or_default();
        assert!(branches.trim().is_empty(), "no branch was made: {branches}");
        let siblings: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name())
            .collect();
        assert_eq!(
            siblings,
            vec![std::ffi::OsString::from("repo")],
            "no worktree folder was made"
        );
        assert_eq!(
            no_first_commit(&dir),
            None,
            "a folder that is no repository"
        );

        // Once committed, the same worker starts.
        git_checked(&root, &["add", "."]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "setup",
            ],
        )
        .unwrap();
        let tree = create_seeded(&root, "mc/orch-firstworker").unwrap();
        remove(&root, Path::new(&tree.path), true).unwrap();
    }

    #[test]
    fn orchestration_worktree_starts_from_the_lead_checkout_contents() {
        let repo = repo();
        let root = repo.0.join("repo");
        std::fs::write(root.join("tracked.txt"), "head\n").unwrap();
        std::fs::write(root.join("deleted.txt"), "delete me\n").unwrap();
        git_checked(&root, &["add", "."]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "files",
            ],
        )
        .unwrap();
        std::fs::write(root.join("tracked.txt"), "lead dirty\n").unwrap();
        std::fs::write(root.join("untracked.txt"), "lead new\n").unwrap();
        std::fs::remove_file(root.join("deleted.txt")).unwrap();

        let tree = create_seeded(&root, "mc/orch-testworker").unwrap();
        let worker = Path::new(&tree.path);
        assert_eq!(
            std::fs::read_to_string(worker.join("tracked.txt")).unwrap(),
            "lead dirty\n"
        );
        assert_eq!(
            std::fs::read_to_string(worker.join("untracked.txt")).unwrap(),
            "lead new\n"
        );
        assert!(!worker.join("deleted.txt").exists());
        assert_eq!(
            create_seeded(&root, "mc/orch-testworker").unwrap().path,
            tree.path
        );

        std::fs::write(root.join("tracked.txt"), "later lead edit\n").unwrap();
        assert!(create_seeded(&root, "mc/orch-testworker").is_err());
        assert_eq!(
            std::fs::read_to_string(worker.join("tracked.txt")).unwrap(),
            "lead dirty\n"
        );
        remove(&root, worker, true).unwrap();
    }

    #[test]
    fn new_worktrees_get_the_ignored_files_worktreeinclude_lists() {
        let repo = repo();
        let root = repo.0.join("repo");
        std::fs::write(root.join(".gitignore"), ".env\n").unwrap();
        std::fs::write(root.join(".worktreeinclude"), ".env\n").unwrap();
        git_checked(&root, &["add", "."]).unwrap();
        git_checked(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "include",
            ],
        )
        .unwrap();
        std::fs::write(root.join(".env"), "SECRET=local\n").unwrap();

        // An orchestration worker starts with the lead's local .env.
        let worker = create_seeded(&root, "mc/orch-includeworker").unwrap();
        assert_eq!(worker.included, [".env"]);
        assert_eq!(
            std::fs::read_to_string(Path::new(&worker.path).join(".env")).unwrap(),
            "SECRET=local\n"
        );
        // Recovering the same worker copies nothing twice and changes nothing.
        let again = create_seeded(&root, "mc/orch-includeworker").unwrap();
        assert!(again.included.is_empty());
        remove(&root, Path::new(&worker.path), true).unwrap();
    }

    #[test]
    fn reuses_branches_and_rejects_locked_or_unregistered_paths() {
        let repo = repo();
        let root = repo.0.join("repo");
        git_checked(&root, &["branch", "existing"]).unwrap();
        let tree = create(&root, "existing", "HEAD", true).unwrap();
        assert!(create(&root, "existing", "HEAD", true).is_err());
        assert!(create(&root, "main", "HEAD", true).is_err());
        assert!(create(&root, "bad name", "HEAD", false).is_err());
        assert!(create(&root, "valid", "--help", false).is_err());
        git_checked(&root, &["worktree", "lock", &tree.path]).unwrap();
        assert!(remove(&root, Path::new(&tree.path), true).is_err());
        assert!(remove(&root, &repo.0, true).is_err());
    }

    #[test]
    fn renames_only_temporary_worktree_branches() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "mc/12345678", "main", false).unwrap();
        let path = Path::new(&tree.path);
        std::fs::write(path.join("keep.txt"), "unsaved work").unwrap();
        // A name that is already a branch is refused; the worktree keeps its own.
        git_checked(&root, &["branch", "mc/existing"]).unwrap();
        assert!(rename_branch(&root, path, "mc/12345678", "mc/existing").is_err());
        let branch_of = |dir: &Path| {
            git(dir, &["rev-parse", "--abbrev-ref", "HEAD"])
                .unwrap()
                .trim()
                .to_string()
        };
        assert_eq!(branch_of(path), "mc/12345678");

        let renamed = rename_branch(&root, path, "mc/12345678", "mc/faster-worktrees").unwrap();
        assert_eq!(renamed.branch.as_deref(), Some("mc/faster-worktrees"));
        assert!(git(
            &root,
            &["rev-parse", "--verify", "refs/heads/mc/faster-worktrees"]
        )
        .is_ok());
        assert_eq!(
            std::fs::read_to_string(path.join("keep.txt")).unwrap(),
            "unsaved work"
        );
        assert_eq!(branch_of(&root), "main");
        // A second, late name finds the temporary branch gone and changes nothing.
        assert!(rename_branch(&root, path, "mc/12345678", "mc/late-result").is_err());
        assert_eq!(branch_of(path), "mc/faster-worktrees");
        assert!(rename_branch(&root, &root, "main", "mc/nope").is_err());

        // The owner renamed it before the name came back: theirs is kept.
        let manual = create(&root, "mc/abcdef12", "main", false).unwrap();
        let manual_path = Path::new(&manual.path);
        git_checked(manual_path, &["branch", "-m", "mc/my-own-name"]).unwrap();
        assert!(
            rename_branch(&root, manual_path, "mc/abcdef12", "mc/late-result")
                .unwrap_err()
                .contains("no longer uses its temporary branch")
        );
        assert_eq!(branch_of(manual_path), "mc/my-own-name");

        let regular = create(&root, "feature/manual", "main", false).unwrap();
        assert!(rename_branch(
            &root,
            Path::new(&regular.path),
            "feature/manual",
            "mc/should-not-change"
        )
        .is_err());
    }

    #[test]
    fn removal_preflight_is_read_only_and_rejects_blockers() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let path = Path::new(&tree.path);
        std::fs::write(path.join("keep-me"), "local changes").unwrap();
        assert!(check_removal(&root, path, true, true)
            .unwrap_err()
            .contains("terminals"));
        assert!(check_removal(&root, path, false, false).is_err());
        check_removal(&root, path, true, false).unwrap();
        assert!(path.join("keep-me").exists());
        assert_eq!(list(&root).unwrap().len(), 2);
        assert!(check_removal(&root, &root, true, false).is_err());
        assert!(check_removal(&root, &repo.0, true, false).is_err());
        git_checked(&root, &["worktree", "lock", &tree.path]).unwrap();
        assert!(check_removal(&root, path, true, false)
            .unwrap_err()
            .contains("locked"));
        assert!(path.join("keep-me").exists());
    }

    #[test]
    fn references_include_archived_sessions_and_directly_opened_worktrees() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        for (id, cwd, worktree, archived) in [
            ("shared", path_to_js(&root), Some(tree.path.clone()), 0),
            ("archived", path_to_js(&root), Some(tree.path.clone()), 1),
            ("direct", tree.path.clone(), None, 0),
            ("main", path_to_js(&root), None, 0),
        ] {
            conn.execute(
                "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, blocks_json, created_at, updated_at, worktree_cwd, archived) VALUES (?1, ?2, 'codex', 'test', 'supervised', 'Test', '[]', 0, 0, ?3, ?4)",
                rusqlite::params![id, cwd, worktree, archived],
            ).unwrap();
        }
        let mut ids = session_ids(&conn, Path::new(&tree.path)).unwrap();
        ids.sort();
        assert_eq!(ids, vec!["archived", "direct", "shared"]);
        assert!(!contains_working_dir(
            &root,
            &PathBuf::from(format!("{}-other", root.display()))
        ));
    }

    #[test]
    fn removal_preserves_shared_archived_and_direct_sessions() {
        let repo = repo();
        let root = repo.0.join("repo").canonicalize().unwrap();
        let tree = create(&root, "feature", "main", false).unwrap();
        let path = Path::new(&tree.path);
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        let blocks = r#"[{"id":"u","role":"user","text":"Keep my conversation"}]"#;
        for (id, cwd, worktree, archived) in [
            ("shared", path_to_js(&root), Some(tree.path.clone()), 0),
            ("archived", path_to_js(&root), Some(tree.path.clone()), 1),
            ("direct", tree.path.clone(), None, 0),
            ("main", path_to_js(&root), None, 0),
        ] {
            conn.execute(
                "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, blocks_json, created_at, updated_at, worktree_cwd, archived, branch, provider_session_id) VALUES (?1, ?2, 'codex', 'test', 'supervised', 'Keep title', ?3, 10, 20, ?4, ?5, 'feature', 'provider')",
                rusqlite::params![id, cwd, blocks, worktree, archived],
            ).unwrap();
        }
        // Archived conversations still reference the worktree, but only the
        // others keep it in use.
        let mut found = sessions_in(&conn, path).unwrap();
        found.sort();
        assert_eq!(
            found,
            [
                ("archived".into(), true),
                ("direct".into(), false),
                ("shared".into(), false)
            ]
        );
        assert!(remove_with_sessions(&conn, &root, path, true, false).is_err());
        // An actual Git removal failure must roll back the database changes.
        std::fs::write(path.join("dirty"), "uncommitted").unwrap();
        assert!(remove_with_sessions(&conn, &root, path, false, true).is_err());
        assert_eq!(session_ids(&conn, path).unwrap().len(), 3);
        let mut removed = remove_with_sessions(&conn, path, path, true, true).unwrap();
        removed.session_ids.sort();
        assert_eq!(removed.session_ids, vec!["archived", "direct", "shared"]);
        // Git omits the verbatim prefix added by canonicalize() on Windows.
        assert!(same_path(Path::new(&removed.project_cwd), &root));
        assert!(!path.exists());
        assert!(session_ids(&conn, path).unwrap().is_empty());
        for id in &removed.session_ids {
            let row: (String, String, String, i64, i64, i64, Option<String>, Option<String>, String) = conn.query_row(
                "SELECT cwd, title, blocks_json, created_at, updated_at, worktree_removed, branch, provider_session_id, worktree_cwd FROM sessions WHERE id = ?1", [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?)),
            ).unwrap();
            let expected_cwd = if id == "direct" {
                removed.project_cwd.clone()
            } else {
                path_to_js(&root)
            };
            assert_eq!(
                row,
                (
                    expected_cwd,
                    "Keep title".into(),
                    blocks.into(),
                    10,
                    20,
                    1,
                    None,
                    None,
                    tree.path.clone()
                )
            );
        }
        let archived: bool = conn
            .query_row(
                "SELECT archived FROM sessions WHERE id = 'archived'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(archived);
        let main_removed: bool = conn
            .query_row(
                "SELECT worktree_removed FROM sessions WHERE id = 'main'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!main_removed);
        assert!(git(&root, &["rev-parse", "--verify", "refs/heads/feature"]).is_ok());
    }

    #[test]
    fn startup_recovers_interruptions_before_and_after_git_removal() {
        type StoredContext = (
            String,
            Option<String>,
            bool,
            Option<String>,
            Option<String>,
            Option<i64>,
            Option<i64>,
        );
        for git_removed in [false, true] {
            let repo = repo();
            let root = repo.0.join("repo");
            let tree = create(&root, "feature", "main", false).unwrap();
            let main = list(&root).unwrap().remove(0).path;
            let db = repo.0.join("sessions.db");
            {
                let store = SessionStore::open(db.clone()).unwrap();
                let conn = store.lock_conn().unwrap();
                conn.execute(
                    "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, created_at, updated_at, branch, provider_session_id, context_used, context_window)
                     VALUES ('s1', ?1, 'codex', 'test', 'supervised', 'Keep title', 10, 20, 'feature', 'provider', 12, 100)",
                    [&tree.path],
                ).unwrap();
                conn.execute(
                    "INSERT INTO in_flight_sessions VALUES ('s1', ?1, 3)",
                    [&tree.path],
                )
                .unwrap();
                prepare_removal(&conn, Path::new(&tree.path), &main, &["s1".into()]).unwrap();
                if git_removed {
                    remove(&root, Path::new(&tree.path), true).unwrap();
                }
                // Drop the connection without finalizing, as on process exit.
            }
            let store = SessionStore::open(db).unwrap();
            let conn = store.lock_conn().unwrap();
            let state: StoredContext = conn.query_row(
                "SELECT cwd, worktree_cwd, worktree_removed, branch, provider_session_id, context_used, context_window FROM sessions WHERE id = 's1'", [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?)),
            ).unwrap();
            if git_removed {
                assert_eq!(state, (main, Some(tree.path), true, None, None, None, None));
            } else {
                assert_eq!(
                    state,
                    (
                        tree.path.clone(),
                        None,
                        false,
                        Some("feature".into()),
                        Some("provider".into()),
                        Some(12),
                        Some(100)
                    )
                );
                let in_flight: (String, i64) = conn
                    .query_row(
                        "SELECT cwd, sort_index FROM in_flight_sessions WHERE session_id = 's1'",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .unwrap();
                assert_eq!(in_flight, (tree.path, 3));
            }
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM worktree_removals", [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0);
        }
    }

    #[test]
    fn database_failures_keep_worktree_and_session_state_consistent() {
        let repo = repo();
        let root = repo.0.join("repo");
        let tree = create(&root, "feature", "main", false).unwrap();
        let store = SessionStore::open_in_memory().unwrap();
        let conn = store.lock_conn().unwrap();
        conn.execute(
            "INSERT INTO sessions (id, cwd, harness, model, runtime_mode, title, created_at, updated_at)
             VALUES ('s1', ?1, 'codex', 'test', 'supervised', 'Keep title', 10, 20)",
            [&tree.path],
        ).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_prepare BEFORE INSERT ON worktree_removals
             BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END;",
        )
        .unwrap();
        assert!(remove_with_sessions(&conn, &root, Path::new(&tree.path), true, true).is_err());
        assert!(Path::new(&tree.path).exists());
        assert_eq!(session_ids(&conn, Path::new(&tree.path)).unwrap(), ["s1"]);
        conn.execute_batch("DROP TRIGGER fail_prepare").unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_cleanup BEFORE DELETE ON worktree_removals
             BEGIN SELECT RAISE(ABORT, 'cleanup unavailable'); END;",
        )
        .unwrap();
        let removed =
            remove_with_sessions(&conn, &root, Path::new(&tree.path), true, true).unwrap();
        assert_eq!(removed.session_ids, ["s1"]);
        assert!(!Path::new(&tree.path).exists());
        let detached: bool = conn
            .query_row(
                "SELECT worktree_removed FROM sessions WHERE id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(detached);
        let pending: i64 = conn
            .query_row("SELECT COUNT(*) FROM worktree_removals", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(pending, 1);
        conn.execute_batch("DROP TRIGGER fail_cleanup").unwrap();
        reconcile_removals(&conn).unwrap();
        let detached: bool = conn
            .query_row(
                "SELECT worktree_removed FROM sessions WHERE id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(detached);
    }
}
