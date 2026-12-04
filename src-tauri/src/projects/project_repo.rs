// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! EVERY PROJECT IS A GIT REPOSITORY WITH A FIRST COMMIT, MADE BY WATCHMAN (the owner, 2026-11-22). The Mac's watchman folder
//! had a `.git` and no commit, and an orchestration's only worker failed after Go with "This repository has no commit yet, and
//! every worker's worktree is made from its last commit". Now whenever a folder becomes a project (added, opened, a copy of a
//! folder from anywhere) Watchman makes it ready: no `.git` gets `git init -b main` and a first commit, a `.git` with no commit
//! gets the first commit, and the same runs before an orchestration's Go (`src/features/projects/model/projectRepository.ts`).
//!
//! THE FIRST COMMIT IS SAFE, in three steps so the engine's secret check sits between them:
//!  1. [`prepare`]: the repository (`init` when there is none), a default `.gitignore` for build output and machine files when
//!     the folder has none (an existing one is never touched), files of [`MAX_FIRST_COMMIT_FILE_BYTES`] or more left out through
//!     `.git/info/exclude` (never the project's own `.gitignore`) and named, then `git add -A`.
//!  2. The page asks the engine to scan what is staged for secrets (`guard/commit-scan`, the same scan every agent's commit
//!     meets); a secret refuses the commit and [`unstage`] takes the staging back.
//!  3. [`commit`]: the commit itself, as the owner's own git identity; when git has none the answer says how to set it.
//!
//! A FOLDER INSIDE ANOTHER REPOSITORY IS LEFT TO THAT REPOSITORY: nothing is made in it. A folder that already has a commit is
//! left exactly as it is when it is opened; before an orchestration's Go, the files no commit holds become the run's
//! BASELINE commit, made by Watchman with no one asked (the owner, 2026-11-23: an imported project left uncommitted stalled a
//! run). Every commit here is made as the project's own git user, else git's own on this computer, else Watchman
//! ([`pick_identity`]), so no commit ever asks the owner to type a command.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

use crate::fs::expand_home;

/// A file this large or larger is left out of the first commit: such a file is nearly always a build product, a database or
/// media nobody means to commit, and git keeps it in history for ever.
const MAX_FIRST_COMMIT_FILE_BYTES: u64 = 10 * 1024 * 1024;

/// What a project without a `.gitignore` gets: build output and machine files that no project means to commit.
const DEFAULT_GITIGNORE: &str = "\
# Made by Watchman with this project's first commit: build output and files of this computer.
node_modules/
target/
dist/
build/
out/
.next/
.cache/
__pycache__/
*.pyc
.venv/
venv/
.DS_Store
Thumbs.db
*.log
.env
.env.*
!.env.example
";

/// Where a folder stands after [`prepare`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prepared {
    /// `ready` (it already has a commit), `insideRepo` (another repository's folder: left to it), `holdsRepositories` (a folder
    /// of other checkouts, such as worker worktrees: no project, [`holds_checkouts`]), `staged` (a first commit is staged and
    /// waits for the secret check, then [`commit`]) or `notAFolder`.
    pub state: String,
    /// A repository was made here.
    pub initialised: bool,
    /// A default `.gitignore` was written (there was none).
    pub gitignore_added: bool,
    /// Files left out of the first commit for their size, relative to the folder.
    pub kept_out: Vec<String>,
    /// What is staged is a BASELINE: a repository that has a commit, with files no commit holds, staged before an
    /// orchestration's Go ([`prepare_in`]).
    pub baseline: bool,
}

impl Prepared {
    fn of(state: &str) -> Self {
        Self {
            state: state.to_string(),
            initialised: false,
            gitignore_added: false,
            kept_out: Vec::new(),
            baseline: false,
        }
    }
}

/// `git -C root args`, its output when it succeeds and git's own words when it does not.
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
        .map_err(|error| format!("Git could not be run: {error}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).to_string());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(if stderr.is_empty() {
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    } else {
        stderr
    })
}

/// The folder git says is the top of the repository `root` is in, or `None` when it is in none.
fn toplevel(root: &Path) -> Option<PathBuf> {
    let top = git(root, &["rev-parse", "--show-toplevel"]).ok()?;
    let top = top.trim();
    (!top.is_empty()).then(|| PathBuf::from(top))
}

/// Whether two paths are one folder, by what the file system says.
fn same_folder(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

fn has_commit(root: &Path) -> bool {
    git(root, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).is_ok()
}

/// A line of `.git/info/exclude` that names exactly `path`: anchored, with git's pattern characters escaped.
fn exclude_line(path: &str) -> String {
    let mut line = String::from("/");
    for c in path.chars() {
        if matches!(c, '*' | '?' | '[' | '\\') || (line.len() == 1 && matches!(c, '#' | '!')) {
            line.push('\\');
        }
        line.push(c);
    }
    line
}

/// WATCHMAN'S SCRATCH IN A PROJECT, kept out of its git (the owner, 2026-11-23: `.incord/temp` showed as changes in `git
/// status`): each pattern, with the comment it is written under, for the repository's OWN exclude file (`.git/info/exclude`,
/// never the project's `.gitignore`, so nothing of Watchman's is committed into the project). Only the scratch:
/// `.incord/plans`, `.incord/handoffs`, `watch.toml`, `PROJECT.md` and `generated/` are the project's to commit.
///  - `.incord/temp/`: Watchman's and its agents' scratch files and the engine's edit backups (engine `project_temp.rs`,
///    `pre_tool_decide.rs`), at the root or under a subfolder an agent ran in;
///  - `ALLOW_ONCE`: a one-time approval the engine arms in a project's `.incord` and spends (engine `skills_api.rs`);
///  - `.incord/worktrees/`: the worktrees inside the project (`worktrees.rs`, which writes the same line).
pub(crate) const SCRATCH_IN_GIT: &[(&str, &str)] = &[
    (
        "**/.incord/temp/",
        "Watchman's and its agents' scratch files (project_repo.rs)",
    ),
    (
        "**/.incord/ALLOW_ONCE",
        "a one-time approval the engine arms and spends (project_repo.rs)",
    ),
    (
        "/.incord/worktrees/",
        "Watchman's worktrees, inside the project (worktrees.rs)",
    ),
    ("**/.DS_Store", "macOS Finder metadata (project_repo.rs)"),
    (
        "**/._*",
        "macOS AppleDouble resource forks (project_repo.rs)",
    ),
    (
        "**/Thumbs.db",
        "Windows Explorer thumbnail cache (project_repo.rs)",
    ),
    (
        "**/desktop.ini",
        "Windows folder metadata (project_repo.rs)",
    ),
];

/// Writes every [`SCRATCH_IN_GIT`] pattern to `root`'s repository exclude file, each once, through the one writer of that
/// file (`worktrees.rs` `exclude_in_git`). Called by [`prepare_in`], each time a project is opened.
pub(crate) fn keep_scratch_out_of_git(root: &Path) -> Result<(), String> {
    for (line, why) in SCRATCH_IN_GIT {
        crate::worktrees::exclude_in_git(root, line, why)?;
    }
    Ok(())
}

/// The untracked, not ignored files of `root` of [`MAX_FIRST_COMMIT_FILE_BYTES`] or more.
fn very_large_files(root: &Path) -> Vec<String> {
    let listed =
        git(root, &["ls-files", "--others", "--exclude-standard", "-z"]).unwrap_or_default();
    listed
        .split('\0')
        .filter(|path| !path.is_empty())
        .filter(|path| {
            std::fs::metadata(root.join(path))
                .is_ok_and(|meta| meta.is_file() && meta.len() >= MAX_FIRST_COMMIT_FILE_BYTES)
        })
        .map(str::to_string)
        .collect()
}

/// A FOLDER THAT HOLDS OTHER CHECKOUTS IS NO PROJECT (the owner's Mac, 2026-11-22): `incord-website-worktrees`, the folder of an
/// orchestration's worker worktrees, was remembered as a project and given `git init` and a first commit holding the worker's
/// checkout as a nested repository; it became a project of its own, its card was judged an old project and every Go was refused.
/// Whether a folder with no repository of its own has a git checkout directly in it (a `.git` folder, or the `.git` file of a
/// worktree): a worktrees folder, or a folder of projects. Such a folder is left alone (`holdsRepositories`). Read by
/// [`prepare_in`].
fn holds_checkouts(root: &Path) -> bool {
    std::fs::read_dir(root)
        .map(|entries| {
            entries
                .flatten()
                .any(|entry| entry.path().is_dir() && entry.path().join(".git").exists())
        })
        .unwrap_or(false)
}

/// Whether `root` holds changes no commit holds: changed tracked files, or files git does not ignore that it does not track.
fn has_uncommitted(root: &Path) -> bool {
    git(root, &["status", "--porcelain"]).is_ok_and(|status| !status.trim().is_empty())
}

/// Makes `root` ready for its first commit and stages it, or says why it is left alone ([`Prepared`]). With `baseline`
/// (before an orchestration's Go, `projectRepository.ts`), a repository that already has a commit but holds files no commit
/// holds stages them too, as the run's BASELINE (the owner, 2026-11-23, binding: "the owner is NEVER asked for routine setup";
/// an imported project left uncommitted made every file in the workers' checkouts an unexpected change). `git add -A` obeys
/// the project's `.gitignore`, never forcing an ignored file such as `.env` in. Without `baseline` (a project being opened),
/// a repository with a commit is left exactly as it is, but for its own exclude file, which keeps Watchman's scratch out of
/// git ([`keep_scratch_out_of_git`]). Called by [`project_repo_prepare`]; siblings: [`commit_in`],
/// [`unstage_in`].
fn prepare_in(root: &Path, baseline: bool) -> Result<Prepared, String> {
    if !root.is_dir() {
        return Ok(Prepared::of("notAFolder"));
    }
    // Watchman's standalone Chat folder (`chat-workspace`) is NEVER a git repository or coding project.
    if root
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("chat-workspace"))
    {
        return Ok(Prepared::of("notAFolder"));
    }
    let mut out = Prepared::of("staged");
    let top = toplevel(root);
    // Watchman's scratch is never a change git shows, nor in a first or baseline commit (the owner, 2026-11-23): written to
    // the repository's own exclude file each time the project is opened, before anything is staged. Not in another
    // repository's folder, which is left to that repository.
    if top.as_deref().is_some_and(|top| same_folder(top, root)) {
        let _ = keep_scratch_out_of_git(root);
    }
    match top {
        Some(top) if !same_folder(&top, root) => return Ok(Prepared::of("insideRepo")),
        Some(_) if has_commit(root) => {
            if !baseline || !has_uncommitted(root) {
                return Ok(Prepared::of("ready"));
            }
            out.baseline = true;
        }
        Some(_) => {}
        None if holds_checkouts(root) => return Ok(Prepared::of("holdsRepositories")),
        None => {
            // `-b` needs git 2.28; an older git starts on its own default and is pointed at main.
            if git(root, &["init", "-q", "-b", "main"]).is_err() {
                git(root, &["init", "-q"])?;
                let _ = git(root, &["symbolic-ref", "HEAD", "refs/heads/main"]);
            }
            out.initialised = true;
            // The new repository keeps the scratch out before its first commit is staged.
            let _ = keep_scratch_out_of_git(root);
        }
    }
    let ignore = root.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(&ignore, DEFAULT_GITIGNORE)
            .map_err(|error| format!("The default .gitignore could not be written: {error}"))?;
        out.gitignore_added = true;
    }
    let large = very_large_files(root);
    if !large.is_empty() {
        let git_dir = git(root, &["rev-parse", "--git-dir"])?;
        let exclude = root.join(git_dir.trim()).join("info").join("exclude");
        if let Some(parent) = exclude.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let mut text = std::fs::read_to_string(&exclude).unwrap_or_default();
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        for path in &large {
            text.push_str(&exclude_line(path));
            text.push('\n');
        }
        std::fs::write(&exclude, text)
            .map_err(|error| format!("Large files could not be left out: {error}"))?;
        out.kept_out = large;
    }
    git(root, &["add", "-A"])?;
    Ok(out)
}

/// Who a commit is made as when git on this computer knows no name or email: Watchman, so no one is ever told to run
/// `git config` (the owner, 2026-11-23: the owner is never asked to type a command).
const FALLBACK_NAME: &str = "Watchman";
const FALLBACK_EMAIL: &str = "watchman@localhost";

/// The message of the run's baseline commit ([`prepare_in`] with `baseline`). Words for people only: the engine never
/// takes a start from a commit's message, which an agent could write too (engine `cli/commit_check.rs`
/// integration_refusal_at); Go's card to the owner names the start instead.
const BASELINE_MESSAGE: &str = "Baseline: the project's files before the orchestration run\n\nCommitted by Watchman before Go: \
    the files no commit held, as they were, so the workers' changes are the only changes.";

/// A git user: the name and email a commit is made as.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Identity {
    name: String,
    email: String,
}

/// The identity git holds at one `scope` (`--local`, `--global`, `--system`) of the repository at `root`; `None` unless it
/// names both a name and an email. Called by [`identity_args`].
fn identity_at(root: &Path, scope: &str) -> Option<Identity> {
    let read = |key: &str| {
        git(root, &["config", scope, key])
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    Some(Identity {
        name: read("user.name")?,
        email: read("user.email")?,
    })
}

/// WHO A COMMIT IS MADE AS, IN ORDER (the owner's standing rule: every commit is made as the project's own git user): the
/// project's setting (`project`, the repository's own `user.name` and `user.email`), then git's own identity on this computer
/// (`git_own`, global or system), and Watchman ([`FALLBACK_NAME`]) only when neither names both. An identity with an empty
/// name or email is none. Called by [`identity_args`].
fn pick_identity(project: Option<Identity>, git_own: Option<Identity>) -> Identity {
    let whole = |who: &Identity| !who.name.trim().is_empty() && !who.email.trim().is_empty();
    project
        .filter(whole)
        .or(git_own.filter(whole))
        .unwrap_or_else(|| Identity {
            name: FALLBACK_NAME.into(),
            email: FALLBACK_EMAIL.into(),
        })
}

/// Git's `-c` settings that make a commit in `root` as [`pick_identity`]'s choice: the repository's own git user, else git's
/// own on this computer, else Watchman. Called by [`commit_in`].
fn identity_args(root: &Path) -> Vec<String> {
    let git_own = identity_at(root, "--global").or_else(|| identity_at(root, "--system"));
    let who = pick_identity(identity_at(root, "--local"), git_own);
    vec![
        "-c".to_string(),
        format!("user.name={}", who.name),
        "-c".to_string(),
        format!("user.email={}", who.email),
    ]
}

/// The commit of what [`prepare_in`] staged in `root`: the first commit, or the run's baseline (`baseline`). Its short id,
/// or what went wrong in words. Made as the project's git user, else git's own, else Watchman ([`identity_args`]).
/// It runs the engine's pre-commit hook like every commit and passes it on its merits: the page made what is staged the
/// owner's starting point first, with the secret files the card approved (`projectRepository.ts`, engine
/// `cli/commit_baseline.rs` adopt_index). Called by [`project_repo_commit`]; siblings: [`prepare_in`], [`unstage_in`].
fn commit_in(root: &Path, baseline: bool) -> Result<String, String> {
    let mut args = identity_args(root);
    // `--allow-empty`: a folder with nothing in it still gets its commit, so a worker's worktree has something to start from.
    let message = if baseline {
        BASELINE_MESSAGE
    } else {
        "First commit"
    };
    args.extend(["commit", "-q", "--allow-empty", "-m", message].map(str::to_string));
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let what = if baseline {
        "The baseline commit"
    } else {
        "The first commit"
    };
    git(root, &args).map_err(|why| format!("{what} could not be made: {why}"))?;
    Ok(git(root, &["rev-parse", "--short", "HEAD"])?
        .trim()
        .to_string())
}

/// Takes the staging of [`prepare_in`] back, so a refused first commit leaves the project as it was (its repository and
/// `.gitignore` stay).
fn unstage_in(root: &Path) -> Result<(), String> {
    if git(root, &["reset", "-q"]).is_ok() {
        return Ok(());
    }
    git(
        root,
        &["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", "."],
    )
    .map(|_| ())
}

/// Takes just `files` (relative to `root`) out of what [`prepare_in`] staged, so a baseline is committed without the files
/// that hold a secret no one could move into the project's secret store (`projectRepository.ts`; the owner, 2026-11-23: a
/// secret is a fix, never a block). The files stay as they are on disk. A path outside `root` is refused.
fn unstage_files_in(root: &Path, files: &[String]) -> Result<(), String> {
    if files
        .iter()
        .any(|f| f.split(['/', '\\']).any(|p| p == "..") || Path::new(f).is_absolute())
    {
        return Err("Only the project's own files can be left out of its commit.".into());
    }
    if files.is_empty() {
        return Ok(());
    }
    let mut args = vec!["reset", "-q", "--"];
    args.extend(files.iter().map(String::as_str));
    if has_commit(root) && git(root, &args).is_ok() {
        return Ok(());
    }
    let mut args = vec!["rm", "-q", "--cached", "--ignore-unmatch", "--"];
    args.extend(files.iter().map(String::as_str));
    git(root, &args).map(|_| ())
}

/// `project_repo_unstage_files`: see [`unstage_files_in`].
#[tauri::command(async)]
pub async fn project_repo_unstage_files(cwd: String, files: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || unstage_files_in(&expand_home(&cwd), &files))
        .await
        .map_err(|error| error.to_string())?
}

/// `project_repo_prepare`: see [`prepare_in`]; `baseline` before an orchestration's Go.
#[tauri::command(async)]
pub async fn project_repo_prepare(cwd: String, baseline: Option<bool>) -> Result<Prepared, String> {
    tauri::async_runtime::spawn_blocking(move || {
        prepare_in(&expand_home(&cwd), baseline.unwrap_or(false))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `project_repo_commit`: see [`commit_in`]; `baseline` when [`prepare_in`] staged a baseline.
#[tauri::command(async)]
pub async fn project_repo_commit(cwd: String, baseline: Option<bool>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        commit_in(&expand_home(&cwd), baseline.unwrap_or(false))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `project_repo_unstage`: see [`unstage_in`].
#[tauri::command(async)]
pub async fn project_repo_unstage(cwd: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || unstage_in(&expand_home(&cwd)))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A scratch folder, removed with it.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir()
                .join(format!("watchman-project-repo-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Gives the repository at `root` an identity of its own, so a test's commit does not depend on the machine's git config.
    fn identify(root: &Path) {
        git(root, &["config", "user.name", "Test"]).unwrap();
        git(root, &["config", "user.email", "test@example.invalid"]).unwrap();
        git(root, &["config", "commit.gpgsign", "false"]).unwrap();
    }

    fn staged(root: &Path) -> Vec<String> {
        git(root, &["ls-files", "--cached"])
            .unwrap()
            .lines()
            .map(str::to_string)
            .collect()
    }

    /// A BASELINE LEAVES OUT ONLY THE FILES HOLDING A SECRET NO ONE COULD MOVE (the owner, 2026-11-23: a secret is a fix, never
    /// a block): with a commit and without, just those files are taken out of what is staged, the rest stays staged, the
    /// files stay on disk, and a path outside the project is refused. Fails if more or less than those files is left out.
    #[test]
    fn only_the_named_files_are_left_out_of_the_commit() {
        for committed_before in [false, true] {
            let dir = Scratch::new();
            if committed_before {
                // A repository with a commit, then the imported files: the baseline stages them.
                std::fs::write(dir.path().join("README.md"), "first\n").unwrap();
                prepare_in(dir.path(), false).unwrap();
                identify(dir.path());
                commit_in(dir.path(), false).unwrap();
            }
            std::fs::write(dir.path().join("app.js"), "x\n").unwrap();
            std::fs::write(dir.path().join("app.yaml"), "api_key: abc123def456\n").unwrap();
            assert_eq!(
                prepare_in(dir.path(), committed_before).unwrap().state,
                "staged"
            );
            unstage_files_in(dir.path(), &["app.yaml".to_string()]).unwrap();
            let staged_now = git(dir.path(), &["diff", "--cached", "--name-only"]).unwrap();
            assert!(
                staged_now.lines().any(|f| f == "app.js")
                    && !staged_now.lines().any(|f| f == "app.yaml"),
                "{committed_before}: {staged_now}"
            );
            assert!(
                dir.path().join("app.yaml").is_file(),
                "the file stays on disk"
            );
            assert!(unstage_files_in(dir.path(), &["../outside".to_string()]).is_err());
        }
    }

    /// Fails if a folder with no `.git` does not become a repository on `main` with its first commit, a default `.gitignore`
    /// that keeps build output out, and its files in.
    #[test]
    fn a_folder_with_no_git_gets_a_repository_a_gitignore_and_a_first_commit() {
        let dir = Scratch::new();
        std::fs::write(dir.path().join("README.md"), "docs\n").unwrap();
        std::fs::create_dir_all(dir.path().join("node_modules")).unwrap();
        std::fs::write(dir.path().join("node_modules").join("x.js"), "x\n").unwrap();
        std::fs::write(dir.path().join(".DS_Store"), "x").unwrap();
        std::fs::write(dir.path().join(".env"), "A=1\n").unwrap();

        let prepared = prepare_in(dir.path(), false).unwrap();
        assert_eq!(
            (
                prepared.state.as_str(),
                prepared.initialised,
                prepared.gitignore_added
            ),
            ("staged", true, true)
        );
        let branch = git(dir.path(), &["symbolic-ref", "--short", "HEAD"]).unwrap();
        assert_eq!(branch.trim(), "main");
        identify(dir.path());
        let id = commit_in(dir.path(), false).unwrap();
        assert!(!id.is_empty());
        assert!(has_commit(dir.path()));
        let files = staged(dir.path());
        assert!(
            files.contains(&"README.md".to_string()) && files.contains(&".gitignore".to_string()),
            "{files:?}"
        );
        for left_out in ["node_modules/x.js", ".DS_Store", ".env"] {
            assert!(
                !files.iter().any(|f| f == left_out),
                "{left_out} is not committed: {files:?}"
            );
        }
        // Once it has a commit, it is left exactly as it is.
        assert_eq!(prepare_in(dir.path(), false).unwrap().state, "ready");
    }

    /// SCRATCH STAYS OUT OF GIT, PLANS AND HANDOFFS DO NOT (the owner, 2026-11-23: in a project, `.incord/temp` showed as
    /// changes in `git status`). Fails if Watchman's scratch (`.incord/temp`, at the root or in a subfolder, the one-shot
    /// `ALLOW_ONCE`, the worktrees folder) shows as a change or is staged, if plans or handoffs are hidden, if the lines are
    /// written twice, or if the project's own `.gitignore` is touched.
    #[test]
    fn opening_a_project_keeps_watchmans_scratch_out_of_git_and_plans_and_handoffs_committable() {
        let dir = Scratch::new();
        git(dir.path(), &["init", "-q", "-b", "main"]).unwrap();
        identify(dir.path());
        std::fs::write(dir.path().join(".gitignore"), "target/\n").unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        git(dir.path(), &["add", "-A"]).unwrap();
        git(dir.path(), &["commit", "-q", "-m", "first"]).unwrap();
        let write = |rel: &str| {
            let path = dir.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "x\n").unwrap();
        };
        for rel in [
            ".incord/temp/probe.mjs",
            ".incord/temp/backups/src__a.txt.1.bak",
            "web/.incord/temp/run.log",
            ".incord/ALLOW_ONCE",
            "web/.incord/ALLOW_ONCE",
            ".incord/worktrees/mc-1/file.txt",
            ".incord/plans/dna-page.md",
            ".incord/handoffs/2026-11-23.md",
        ] {
            write(rel);
        }

        // Opened: the repository has a commit, so it is left as it is but for its own exclude file.
        assert_eq!(prepare_in(dir.path(), false).unwrap().state, "ready");
        let status = git(
            dir.path(),
            &["status", "--porcelain", "--untracked-files=all"],
        )
        .unwrap();
        let shown: Vec<&str> = status.lines().map(|line| line[3..].trim()).collect();
        assert_eq!(
            shown,
            vec![
                ".incord/handoffs/2026-11-23.md",
                ".incord/plans/dna-page.md"
            ],
            "{status}"
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join(".gitignore")).unwrap(),
            "target/\n",
            "the project's .gitignore is never touched"
        );

        // Opened again: nothing is written twice.
        prepare_in(dir.path(), false).unwrap();
        let exclude =
            std::fs::read_to_string(dir.path().join(".git").join("info").join("exclude")).unwrap();
        for (line, _) in SCRATCH_IN_GIT {
            assert_eq!(
                exclude.lines().filter(|l| l.trim() == *line).count(),
                1,
                "{line} once: {exclude}"
            );
        }

        // An orchestration's baseline stages the plans and handoffs, never the scratch.
        assert!(prepare_in(dir.path(), true).unwrap().baseline);
        let staged = git(dir.path(), &["diff", "--cached", "--name-only"]).unwrap();
        assert_eq!(
            staged.lines().collect::<Vec<_>>(),
            vec![
                ".incord/handoffs/2026-11-23.md",
                ".incord/plans/dna-page.md"
            ],
            "{staged}"
        );
    }

    /// Fails if a `.git` with no commit (the Mac's watchman folder) is not given its first commit, or is initialised again.
    #[test]
    fn a_git_folder_with_no_commit_gets_its_first_commit_without_a_second_init() {
        let dir = Scratch::new();
        git(dir.path(), &["init", "-q", "-b", "main"]).unwrap();
        identify(dir.path());
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        let prepared = prepare_in(dir.path(), false).unwrap();
        assert_eq!(
            (prepared.state.as_str(), prepared.initialised),
            ("staged", false)
        );
        commit_in(dir.path(), false).unwrap();
        assert!(staged(dir.path()).contains(&"a.txt".to_string()));
    }

    /// THE OWNER'S MAC, 2026-11-22: `incord-website-worktrees` (the folder of a project's worker worktrees) was given `git init`
    /// and a first commit holding the worker's checkout, became a project of its own, and every Go in it was refused. Fails if a
    /// folder holding a worktree or another repository gets a `.git`, a `.gitignore` or any staging.
    #[test]
    fn a_folder_of_worktrees_or_of_projects_is_never_made_a_project() {
        let main = Scratch::new();
        git(main.path(), &["init", "-q", "-b", "main"]).unwrap();
        identify(main.path());
        std::fs::write(main.path().join("a.txt"), "one\n").unwrap();
        git(main.path(), &["add", "-A"]).unwrap();
        git(main.path(), &["commit", "-q", "-m", "first"]).unwrap();
        let worktrees = Scratch::new();
        let worker = worktrees.path().join("mc-orch-01");
        git(
            main.path(),
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "mc/orch-01",
                &worker.to_string_lossy(),
            ],
        )
        .unwrap();
        assert!(
            worker.join(".git").is_file(),
            "a linked worktree's .git is a file"
        );
        assert_eq!(
            prepare_in(worktrees.path(), true).unwrap().state,
            "holdsRepositories"
        );
        assert!(
            !worktrees.path().join(".git").exists()
                && !worktrees.path().join(".gitignore").exists(),
            "nothing made in it"
        );
        // A folder of projects is the same: it holds repositories, it is none.
        let projects = Scratch::new();
        let one = projects.path().join("one");
        std::fs::create_dir_all(&one).unwrap();
        git(&one, &["init", "-q", "-b", "main"]).unwrap();
        assert_eq!(
            prepare_in(projects.path(), false).unwrap().state,
            "holdsRepositories"
        );
        assert!(!projects.path().join(".git").exists());
        git(
            main.path(),
            &["worktree", "remove", "--force", &worker.to_string_lossy()],
        )
        .unwrap();
    }

    /// Fails if a folder inside another repository gets a `.git` of its own, or any staging: it is left to that repository.
    #[test]
    fn a_folder_inside_another_repository_is_left_to_it() {
        let outer = Scratch::new();
        git(outer.path(), &["init", "-q", "-b", "main"]).unwrap();
        let inner = outer.path().join("packages").join("app");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::write(inner.join("main.rs"), "fn main() {}\n").unwrap();
        let prepared = prepare_in(&inner, true).unwrap();
        assert_eq!(prepared.state, "insideRepo");
        assert!(
            !inner.join(".git").exists(),
            "no repository was made inside the other"
        );
        assert!(
            !inner.join(".gitignore").exists(),
            "nothing was written in it"
        );
        assert!(
            staged(outer.path()).is_empty(),
            "nothing was staged in the outer one"
        );
    }

    /// Fails if an existing `.gitignore` is changed or replaced.
    #[test]
    fn an_existing_gitignore_is_kept_as_it_is() {
        let dir = Scratch::new();
        let mine = "secrets.txt\nmy-own-rule/\n";
        std::fs::write(dir.path().join(".gitignore"), mine).unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        let prepared = prepare_in(dir.path(), false).unwrap();
        assert_eq!(
            (prepared.state.as_str(), prepared.gitignore_added),
            ("staged", false)
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join(".gitignore")).unwrap(),
            mine
        );
    }

    /// Fails if a very large file is committed, or the project's own `.gitignore` is the place it is left out through, or the
    /// owner is not told which file.
    #[test]
    fn a_very_large_file_is_left_out_through_the_local_exclude_and_named() {
        let dir = Scratch::new();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        let big = std::fs::File::create(dir.path().join("dataset.bin")).unwrap();
        big.set_len(MAX_FIRST_COMMIT_FILE_BYTES + 1).unwrap();
        drop(big);
        let prepared = prepare_in(dir.path(), false).unwrap();
        assert_eq!(prepared.kept_out, vec!["dataset.bin".to_string()]);
        let listed = staged(dir.path());
        assert!(
            listed.contains(&"a.txt".to_string()) && !listed.contains(&"dataset.bin".to_string()),
            "{listed:?}"
        );
        let gitignore = std::fs::read_to_string(dir.path().join(".gitignore")).unwrap();
        assert!(
            !gitignore.contains("dataset.bin"),
            "the project's .gitignore is not where it is left out"
        );
        let exclude =
            std::fs::read_to_string(dir.path().join(".git").join("info").join("exclude")).unwrap();
        assert!(exclude.lines().any(|l| l == "/dataset.bin"), "{exclude}");
    }

    /// Fails if a refused first commit (a secret found by the engine's scan) leaves the project staged.
    #[test]
    fn unstaging_takes_a_refused_first_commit_back_and_leaves_the_repository() {
        let dir = Scratch::new();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        prepare_in(dir.path(), false).unwrap();
        assert!(!staged(dir.path()).is_empty());
        unstage_in(dir.path()).unwrap();
        assert!(staged(dir.path()).is_empty(), "nothing is staged");
        assert!(
            dir.path().join(".git").is_dir() && !has_commit(dir.path()),
            "the repository stays, with no commit"
        );
        // And a later try stages it again, the same way.
        assert_eq!(prepare_in(dir.path(), false).unwrap().state, "staged");
    }

    /// Fails if a path that is not a folder is treated as a project, or a name with git's pattern characters excludes more.
    #[test]
    fn a_missing_path_is_not_a_folder_and_an_exclude_line_names_exactly_one_file() {
        assert_eq!(
            prepare_in(Path::new("/no/such/folder/for/watchman"), false)
                .unwrap()
                .state,
            "notAFolder"
        );
        assert_eq!(exclude_line("a*b?.bin"), "/a\\*b\\?.bin");
        assert_eq!(exclude_line("#hash"), "/\\#hash");
        assert_eq!(exclude_line("dir/file.bin"), "/dir/file.bin");
    }

    /// THE RUN MAKES THE BASELINE ITSELF (the owner, 2026-11-23, binding: "the owner is NEVER asked for routine setup"; the Mac's
    /// incord-website was imported into a repository and never committed, so every file in the workers' checkouts counted as an
    /// unexpected change and no finished task could be accepted). Before Go, a repository with a commit and files no commit holds
    /// stages them as the baseline (the project's `.gitignore` obeyed: an ignored `.env` stays out) and commits them with a
    /// message that says so; the tree is clean after it, so the workers' changes are the only changes. A clean repository, and
    /// any repository outside a Go (a project being opened), is left as it is. Fails on any of those.
    #[test]
    fn before_go_an_imported_projects_files_become_the_baseline_commit_with_no_one_asked() {
        let dir = Scratch::new();
        git(dir.path(), &["init", "-q", "-b", "main"]).unwrap();
        identify(dir.path());
        std::fs::write(dir.path().join("README.md"), "site\n").unwrap();
        std::fs::write(dir.path().join(".gitignore"), ".env\n").unwrap();
        git(dir.path(), &["add", "-A"]).unwrap();
        git(dir.path(), &["commit", "-q", "-m", "start"]).unwrap();
        assert_eq!(
            prepare_in(dir.path(), true).unwrap().state,
            "ready",
            "a clean repository has nothing to commit"
        );
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(
            dir.path().join("src").join("site.ts"),
            "export function page() {}\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("README.md"), "site, imported\n").unwrap();
        std::fs::write(dir.path().join(".env"), "A=1\n").unwrap();
        std::fs::write(dir.path().join(".DS_Store"), "finder\n").unwrap();
        assert_eq!(
            prepare_in(dir.path(), false).unwrap().state,
            "ready",
            "opening a project leaves its files as they are"
        );
        assert!(
            staged(dir.path()).iter().all(|f| f != "src/site.ts"),
            "nothing staged by an open"
        );
        let prepared = prepare_in(dir.path(), true).unwrap();
        assert_eq!(
            (prepared.state.as_str(), prepared.baseline),
            ("staged", true)
        );
        let id = commit_in(dir.path(), true).unwrap();
        assert!(!id.is_empty());
        let message = git(dir.path(), &["log", "-1", "--format=%s"]).unwrap();
        assert!(message.starts_with("Baseline"), "{message}");
        let files = staged(dir.path());
        assert!(
            files.contains(&"src/site.ts".to_string())
                && !files.contains(&".env".to_string())
                && !files.contains(&".DS_Store".to_string()),
            "{files:?}"
        );
        let status = git(dir.path(), &["status", "--porcelain"]).unwrap();
        assert!(
            status.trim().is_empty(),
            "the tree is clean for the workers: {status}"
        );
    }

    /// WHO THE BASELINE IS COMMITTED AS, IN ORDER (the owner's standing rule: every commit is made as the project's own git
    /// user): the project's setting (the repository's own `user.name` and `user.email`), then git's own identity on this computer
    /// (global or system), and Watchman only when neither names both. Fails if a later one wins over an earlier one, or a half
    /// identity (a name with no email) is taken.
    #[test]
    fn a_commit_is_made_as_the_projects_git_user_then_gits_own_then_watchman() {
        let who = |name: &str, email: &str| {
            Some(Identity {
                name: name.into(),
                email: email.into(),
            })
        };
        let project = who("Project Owner", "owner@project.example");
        let machine = who("Machine User", "me@machine.example");
        assert_eq!(
            pick_identity(project.clone(), machine.clone()),
            project.clone().unwrap()
        );
        assert_eq!(
            pick_identity(None, machine.clone()),
            machine.clone().unwrap()
        );
        assert_eq!(
            pick_identity(who("Only A Name", ""), machine.clone()),
            machine.unwrap(),
            "half a project identity is none"
        );
        assert_eq!(
            pick_identity(None, None),
            Identity {
                name: FALLBACK_NAME.into(),
                email: FALLBACK_EMAIL.into()
            }
        );

        // And in a repository: the project's own git user is who the commit is made as.
        let dir = Scratch::new();
        git(dir.path(), &["init", "-q", "-b", "main"]).unwrap();
        git(dir.path(), &["config", "user.name", "Project Owner"]).unwrap();
        git(
            dir.path(),
            &["config", "user.email", "owner@project.example"],
        )
        .unwrap();
        git(dir.path(), &["config", "commit.gpgsign", "false"]).unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        prepare_in(dir.path(), false).unwrap();
        commit_in(dir.path(), false).unwrap();
        let author = git(dir.path(), &["log", "-1", "--format=%an <%ae>"]).unwrap();
        assert_eq!(author.trim(), "Project Owner <owner@project.example>");
    }

    /// NO ONE IS ASKED TO TYPE A COMMAND (the owner, 2026-11-23): a repository with no git user of its own (an empty one, and
    /// `user.useConfigOnly`, so git would refuse) still gets its commit, as git's own identity on this computer when it has one,
    /// else as Watchman, never with a message telling the owner to run `git config`. Fails if the commit needs the owner.
    #[test]
    fn a_commit_with_no_project_git_user_is_made_as_gits_own_or_watchman() {
        let dir = Scratch::new();
        git(dir.path(), &["init", "-q", "-b", "main"]).unwrap();
        git(dir.path(), &["config", "user.useConfigOnly", "true"]).unwrap();
        git(dir.path(), &["config", "user.name", ""]).unwrap();
        git(dir.path(), &["config", "user.email", ""]).unwrap();
        git(dir.path(), &["config", "commit.gpgsign", "false"]).unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        prepare_in(dir.path(), false).unwrap();
        commit_in(dir.path(), false).expect("committed with no git user of the project's");
        let author = git(dir.path(), &["log", "-1", "--format=%an <%ae>"]).unwrap();
        let machine =
            identity_at(dir.path(), "--global").or_else(|| identity_at(dir.path(), "--system"));
        let expected = pick_identity(None, machine);
        assert_eq!(
            author.trim(),
            format!("{} <{}>", expected.name, expected.email)
        );
    }
}
