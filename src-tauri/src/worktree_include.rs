// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `.worktreeinclude`: git-ignored files a new worktree needs.
//!
//! A fresh worktree has every tracked file but none of the ignored ones, so a
//! checkout made for a session or an orchestration worker starts without its
//! `.env` or local config. `.worktreeinclude` (the file Claude Code and Orca
//! read too) lists gitignore-style patterns; a file is copied from the source
//! checkout when it matches a pattern AND git ignores it. Git does the
//! matching (`ls-files --exclude-from`, then `check-ignore`), so the rules
//! are exactly gitignore's.
//!
//! Only regular files are copied, never through a symbolic link, never over a
//! file already in the new worktree, and within a size budget: a pattern that
//! reaches `node_modules` is refused whole rather than half-copied.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::fs::resolve_repo_path;

pub(crate) const INCLUDE_FILE: &str = ".worktreeinclude";
/// More than this is a dependency folder, not local config.
const MAX_FILES: usize = 500;
const MAX_BYTES: u64 = 50 * 1024 * 1024;

fn git_command(root: &Path) -> Command {
    let mut command = Command::new("git");
    crate::hide_window_console(&mut command);
    command
        .arg("-C")
        .arg(root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0");
    command
}

fn split_z(bytes: &[u8]) -> Result<Vec<String>, String> {
    bytes
        .split(|b| *b == 0)
        .filter(|part| !part.is_empty())
        .map(|part| {
            String::from_utf8(part.to_vec())
                .map_err(|_| "Git returned a non-UTF-8 path".to_string())
        })
        .collect()
}

/// Untracked files in `root` that match a `.worktreeinclude` pattern.
fn matching(root: &Path, include: &Path) -> Result<Vec<String>, String> {
    let output = git_command(root)
        .args(["ls-files", "-z", "--others", "--ignored"])
        .arg(format!("--exclude-from={}", include.display()))
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    split_z(&output.stdout)
}

/// The subset of `paths` that git ignores. `check-ignore` exits 1 when none are.
fn ignored(root: &Path, paths: &[String]) -> Result<Vec<String>, String> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let mut child = git_command(root)
        .args(["check-ignore", "--stdin", "-z"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    {
        let mut stdin = child.stdin.take().ok_or("git check-ignore has no stdin")?;
        for path in paths {
            stdin
                .write_all(path.as_bytes())
                .map_err(|e| e.to_string())?;
            stdin.write_all(&[0]).map_err(|e| e.to_string())?;
        }
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    match output.status.code() {
        Some(0) => split_z(&output.stdout),
        Some(1) => Ok(Vec::new()),
        _ => Err(String::from_utf8_lossy(&output.stderr).trim().to_string()),
    }
}

fn has_symlink(root: &Path, relative: &str) -> bool {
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

/// Copy `source`'s `.worktreeinclude` files into `target`. Returns the
/// relative paths copied; none when there is no `.worktreeinclude`.
pub(crate) fn copy_included(source: &Path, target: &Path) -> Result<Vec<String>, String> {
    let include = source.join(INCLUDE_FILE);
    match std::fs::symlink_metadata(&include) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err(format!("{INCLUDE_FILE} must be a regular file")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    }
    let files = ignored(source, &matching(source, &include)?)?;

    // Check everything before copying anything: all or nothing.
    let mut plan = Vec::with_capacity(files.len());
    let mut bytes = 0u64;
    for file in files {
        let relative = resolve_repo_path(source, &file)?;
        if has_symlink(source, &relative) || has_symlink(target, &relative) {
            return Err(format!(
                "{relative} is reached through a symbolic link, so it was not copied"
            ));
        }
        let meta = std::fs::symlink_metadata(source.join(&relative)).map_err(|e| e.to_string())?;
        if !meta.is_file() {
            continue;
        }
        if target.join(&relative).exists() {
            continue;
        }
        bytes += meta.len();
        plan.push((relative, meta));
    }
    if plan.len() > MAX_FILES || bytes > MAX_BYTES {
        return Err(format!(
            "{INCLUDE_FILE} matches {} files ({} MB); the limit is {MAX_FILES} files and {} MB. List config files, not dependency folders.",
            plan.len(),
            bytes / (1024 * 1024),
            MAX_BYTES / (1024 * 1024),
        ));
    }

    let mut copied = Vec::with_capacity(plan.len());
    for (relative, meta) in plan {
        let to = target.join(&relative);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::copy(source.join(&relative), &to).map_err(|e| format!("{relative}: {e}"))?;
        std::fs::set_permissions(&to, meta.permissions())
            .map_err(|e| format!("{relative}: {e}"))?;
        copied.push(relative);
    }
    Ok(copied)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(root: &Path, args: &[&str]) {
        let status = git_command(root).args(args).status().unwrap();
        assert!(status.success(), "git {args:?}");
    }

    /// A repo with an ignored `.env` and local config, an untracked but not
    /// ignored file, and an ignored dependency folder.
    fn repo(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let base =
            std::env::temp_dir().join(format!("watchman-wtinc-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let source = base.join("main");
        let target = base.join("tree");
        std::fs::create_dir_all(source.join("config")).unwrap();
        std::fs::create_dir_all(source.join("node_modules/x")).unwrap();
        std::fs::create_dir_all(&target).unwrap();
        run(&source, &["init", "-q"]);
        std::fs::write(
            source.join(".gitignore"),
            ".env\nnode_modules/\nconfig/*.local.json\n",
        )
        .unwrap();
        std::fs::write(source.join(".env"), "A=1\n").unwrap();
        std::fs::write(source.join("config/dev.local.json"), "{}").unwrap();
        std::fs::write(source.join("node_modules/x/a.js"), "js").unwrap();
        std::fs::write(source.join("secret.txt"), "not ignored").unwrap();
        (base, source)
    }

    #[test]
    fn nothing_without_an_include_file() {
        let (base, source) = repo("none");
        assert!(copy_included(&source, &base.join("tree"))
            .unwrap()
            .is_empty());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn copies_only_ignored_files_that_match() {
        let (base, source) = repo("match");
        std::fs::write(
            source.join(INCLUDE_FILE),
            ".env\nsecret.txt\nconfig/\n# comment\n",
        )
        .unwrap();
        let target = base.join("tree");
        let mut copied = copy_included(&source, &target).unwrap();
        copied.sort();
        assert_eq!(copied, [".env", "config/dev.local.json"]);
        assert_eq!(
            std::fs::read_to_string(target.join(".env")).unwrap(),
            "A=1\n"
        );
        // Untracked but not ignored, and ignored but not listed: both left alone.
        assert!(!target.join("secret.txt").exists());
        assert!(!target.join("node_modules").exists());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn never_overwrites_a_file_already_there() {
        let (base, source) = repo("keep");
        std::fs::write(source.join(INCLUDE_FILE), ".env\n").unwrap();
        let target = base.join("tree");
        std::fs::write(target.join(".env"), "MINE=1\n").unwrap();
        assert!(copy_included(&source, &target).unwrap().is_empty());
        assert_eq!(
            std::fs::read_to_string(target.join(".env")).unwrap(),
            "MINE=1\n"
        );
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn refuses_a_pattern_that_reaches_a_dependency_folder() {
        let (base, source) = repo("big");
        for i in 0..=MAX_FILES {
            std::fs::write(source.join(format!("node_modules/x/{i}.js")), "js").unwrap();
        }
        std::fs::write(source.join(INCLUDE_FILE), "node_modules/\n").unwrap();
        let target = base.join("tree");
        let error = copy_included(&source, &target).unwrap_err();
        assert!(error.contains("dependency folders"), "{error}");
        // All or nothing: not one file was copied.
        assert!(!target.join("node_modules").exists());
        std::fs::remove_dir_all(&base).unwrap();
    }
}
