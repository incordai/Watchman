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
//! left exactly as it is.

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
}

impl Prepared {
    fn of(state: &str) -> Self {
        Self { state: state.to_string(), initialised: false, gitignore_added: false, kept_out: Vec::new() }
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
    Err(if stderr.is_empty() { String::from_utf8_lossy(&output.stdout).trim().to_string() } else { stderr })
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

/// The untracked, not ignored files of `root` of [`MAX_FIRST_COMMIT_FILE_BYTES`] or more.
fn very_large_files(root: &Path) -> Vec<String> {
    let listed = git(root, &["ls-files", "--others", "--exclude-standard", "-z"]).unwrap_or_default();
    listed
        .split('\0')
        .filter(|path| !path.is_empty())
        .filter(|path| std::fs::metadata(root.join(path)).is_ok_and(|meta| meta.is_file() && meta.len() >= MAX_FIRST_COMMIT_FILE_BYTES))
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
        .map(|entries| entries.flatten().any(|entry| entry.path().is_dir() && entry.path().join(".git").exists()))
        .unwrap_or(false)
}

/// Makes `root` ready for its first commit and stages it, or says why it is left alone ([`Prepared`]).
fn prepare_in(root: &Path) -> Result<Prepared, String> {
    if !root.is_dir() {
        return Ok(Prepared::of("notAFolder"));
    }
    let mut out = Prepared::of("staged");
    match toplevel(root) {
        Some(top) if !same_folder(&top, root) => return Ok(Prepared::of("insideRepo")),
        Some(_) if has_commit(root) => return Ok(Prepared::of("ready")),
        Some(_) => {}
        None if holds_checkouts(root) => return Ok(Prepared::of("holdsRepositories")),
        None => {
            // `-b` needs git 2.28; an older git starts on its own default and is pointed at main.
            if git(root, &["init", "-q", "-b", "main"]).is_err() {
                git(root, &["init", "-q"])?;
                let _ = git(root, &["symbolic-ref", "HEAD", "refs/heads/main"]);
            }
            out.initialised = true;
        }
    }
    let ignore = root.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(&ignore, DEFAULT_GITIGNORE).map_err(|error| format!("The default .gitignore could not be written: {error}"))?;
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
        std::fs::write(&exclude, text).map_err(|error| format!("Large files could not be left out: {error}"))?;
        out.kept_out = large;
    }
    git(root, &["add", "-A"])?;
    Ok(out)
}

/// What a person is told when git has no name and email to commit as.
const NO_IDENTITY: &str = "Git does not know who you are on this computer yet, so it cannot make the first commit. Set your name and \
    email once (git config --global user.name \"Your Name\" and git config --global user.email \"you@example.com\"), then open the project again.";

/// The first commit of `root` (what [`prepare_in`] staged): its short id, or what went wrong in words.
fn commit_in(root: &Path) -> Result<String, String> {
    // `--allow-empty`: a folder with nothing in it still gets its commit, so a worker's worktree has something to start from.
    match git(root, &["commit", "-q", "--allow-empty", "-m", "First commit"]) {
        Ok(_) => Ok(git(root, &["rev-parse", "--short", "HEAD"])?.trim().to_string()),
        Err(why) => {
            let lower = why.to_lowercase();
            if lower.contains("identity unknown") || lower.contains("unable to auto-detect email") || lower.contains("empty ident") {
                Err(NO_IDENTITY.to_string())
            } else {
                Err(format!("The first commit could not be made: {why}"))
            }
        }
    }
}

/// Takes the staging of [`prepare_in`] back, so a refused first commit leaves the project as it was (its repository and
/// `.gitignore` stay).
fn unstage_in(root: &Path) -> Result<(), String> {
    if git(root, &["reset", "-q"]).is_ok() {
        return Ok(());
    }
    git(root, &["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", "."]).map(|_| ())
}

/// `project_repo_prepare`: see [`prepare_in`].
#[tauri::command(async)]
pub async fn project_repo_prepare(cwd: String) -> Result<Prepared, String> {
    tauri::async_runtime::spawn_blocking(move || prepare_in(&expand_home(&cwd)))
        .await
        .map_err(|error| error.to_string())?
}

/// `project_repo_commit`: see [`commit_in`].
#[tauri::command(async)]
pub async fn project_repo_commit(cwd: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || commit_in(&expand_home(&cwd)))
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
            let dir = std::env::temp_dir().join(format!("watchman-project-repo-{}", uuid::Uuid::new_v4()));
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
        git(root, &["ls-files", "--cached"]).unwrap().lines().map(str::to_string).collect()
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

        let prepared = prepare_in(dir.path()).unwrap();
        assert_eq!((prepared.state.as_str(), prepared.initialised, prepared.gitignore_added), ("staged", true, true));
        let branch = git(dir.path(), &["symbolic-ref", "--short", "HEAD"]).unwrap();
        assert_eq!(branch.trim(), "main");
        identify(dir.path());
        let id = commit_in(dir.path()).unwrap();
        assert!(!id.is_empty());
        assert!(has_commit(dir.path()));
        let files = staged(dir.path());
        assert!(files.contains(&"README.md".to_string()) && files.contains(&".gitignore".to_string()), "{files:?}");
        for left_out in ["node_modules/x.js", ".DS_Store", ".env"] {
            assert!(!files.iter().any(|f| f == left_out), "{left_out} is not committed: {files:?}");
        }
        // Once it has a commit, it is left exactly as it is.
        assert_eq!(prepare_in(dir.path()).unwrap().state, "ready");
    }

    /// Fails if a `.git` with no commit (the Mac's watchman folder) is not given its first commit, or is initialised again.
    #[test]
    fn a_git_folder_with_no_commit_gets_its_first_commit_without_a_second_init() {
        let dir = Scratch::new();
        git(dir.path(), &["init", "-q", "-b", "main"]).unwrap();
        identify(dir.path());
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        let prepared = prepare_in(dir.path()).unwrap();
        assert_eq!((prepared.state.as_str(), prepared.initialised), ("staged", false));
        commit_in(dir.path()).unwrap();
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
        git(main.path(), &["worktree", "add", "-q", "-b", "mc/orch-01", &worker.to_string_lossy()]).unwrap();
        assert!(worker.join(".git").is_file(), "a linked worktree's .git is a file");
        assert_eq!(prepare_in(worktrees.path()).unwrap().state, "holdsRepositories");
        assert!(!worktrees.path().join(".git").exists() && !worktrees.path().join(".gitignore").exists(), "nothing made in it");
        // A folder of projects is the same: it holds repositories, it is none.
        let projects = Scratch::new();
        let one = projects.path().join("one");
        std::fs::create_dir_all(&one).unwrap();
        git(&one, &["init", "-q", "-b", "main"]).unwrap();
        assert_eq!(prepare_in(projects.path()).unwrap().state, "holdsRepositories");
        assert!(!projects.path().join(".git").exists());
        git(main.path(), &["worktree", "remove", "--force", &worker.to_string_lossy()]).unwrap();
    }

    /// Fails if a folder inside another repository gets a `.git` of its own, or any staging: it is left to that repository.
    #[test]
    fn a_folder_inside_another_repository_is_left_to_it() {
        let outer = Scratch::new();
        git(outer.path(), &["init", "-q", "-b", "main"]).unwrap();
        let inner = outer.path().join("packages").join("app");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::write(inner.join("main.rs"), "fn main() {}\n").unwrap();
        let prepared = prepare_in(&inner).unwrap();
        assert_eq!(prepared.state, "insideRepo");
        assert!(!inner.join(".git").exists(), "no repository was made inside the other");
        assert!(!inner.join(".gitignore").exists(), "nothing was written in it");
        assert!(staged(outer.path()).is_empty(), "nothing was staged in the outer one");
    }

    /// Fails if an existing `.gitignore` is changed or replaced.
    #[test]
    fn an_existing_gitignore_is_kept_as_it_is() {
        let dir = Scratch::new();
        let mine = "secrets.txt\nmy-own-rule/\n";
        std::fs::write(dir.path().join(".gitignore"), mine).unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        let prepared = prepare_in(dir.path()).unwrap();
        assert_eq!((prepared.state.as_str(), prepared.gitignore_added), ("staged", false));
        assert_eq!(std::fs::read_to_string(dir.path().join(".gitignore")).unwrap(), mine);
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
        let prepared = prepare_in(dir.path()).unwrap();
        assert_eq!(prepared.kept_out, vec!["dataset.bin".to_string()]);
        let listed = staged(dir.path());
        assert!(listed.contains(&"a.txt".to_string()) && !listed.contains(&"dataset.bin".to_string()), "{listed:?}");
        let gitignore = std::fs::read_to_string(dir.path().join(".gitignore")).unwrap();
        assert!(!gitignore.contains("dataset.bin"), "the project's .gitignore is not where it is left out");
        let exclude = std::fs::read_to_string(dir.path().join(".git").join("info").join("exclude")).unwrap();
        assert!(exclude.lines().any(|l| l == "/dataset.bin"), "{exclude}");
    }

    /// Fails if a refused first commit (a secret found by the engine's scan) leaves the project staged.
    #[test]
    fn unstaging_takes_a_refused_first_commit_back_and_leaves_the_repository() {
        let dir = Scratch::new();
        std::fs::write(dir.path().join("a.txt"), "one\n").unwrap();
        prepare_in(dir.path()).unwrap();
        assert!(!staged(dir.path()).is_empty());
        unstage_in(dir.path()).unwrap();
        assert!(staged(dir.path()).is_empty(), "nothing is staged");
        assert!(dir.path().join(".git").is_dir() && !has_commit(dir.path()), "the repository stays, with no commit");
        // And a later try stages it again, the same way.
        assert_eq!(prepare_in(dir.path()).unwrap().state, "staged");
    }

    /// Fails if a path that is not a folder is treated as a project, or a name with git's pattern characters excludes more.
    #[test]
    fn a_missing_path_is_not_a_folder_and_an_exclude_line_names_exactly_one_file() {
        assert_eq!(prepare_in(Path::new("/no/such/folder/for/watchman")).unwrap().state, "notAFolder");
        assert_eq!(exclude_line("a*b?.bin"), "/a\\*b\\?.bin");
        assert_eq!(exclude_line("#hash"), "/\\#hash");
        assert_eq!(exclude_line("dir/file.bin"), "/dir/file.bin");
    }

    /// Fails if the missing-identity answer is not the plain words that say how to set it.
    #[test]
    fn a_commit_with_no_git_identity_says_how_to_set_one() {
        assert!(NO_IDENTITY.contains("git config --global user.name") && NO_IDENTITY.contains("user.email"));
    }
}
