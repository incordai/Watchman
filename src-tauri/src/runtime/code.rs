// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Looking at a project's code from a device: its folders and files, and its
//! git state (changes, diffs, history, branches). Each method calls the code
//! the window's own command calls (`fs.rs`: `list_dir`, `list_project_files`,
//! `read_text_file`, `git_diff_index`, `git_history`, ...), so the web client
//! (`src/platform/web/bridge.ts` ROUTES) sees what the window sees.
//!
//! All of them only read, so a device with read access may call them: viewing
//! a file or a diff is looking, as reading a session is. Changing anything
//! (staging, committing, writing a file) is not here. None lists or reads a
//! file in the runtime's own folder (`outside_data_dir`).
//!
//! Registered with the others in `runtime/mod.rs` `launch`.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::{Deserialize, Serialize};

use super::rpc::{method, ErrorCode, Host, Method, RpcError};
use crate::fs::{
    self as files, DirEntry, FileMtime, GitBranches, GitChangedFile, GitDiffIndex, GitDiffStats,
    GitFileDiff, GitHistory, GitPr, ProjectFile, ProjectLocation,
};

pub fn all() -> Vec<Method> {
    vec![
        method(
            "files.list",
            "The folders and files directly in {path}, folders first.",
            files_list,
        ),
        method(
            "files.projectFiles",
            "Every file of the project at {cwd}, as the file finder lists them.",
            files_project_files,
        ),
        method(
            "files.locateProject",
            "Where the project once at {path} is now ({identity?} matches a moved checkout); null when gone.",
            files_locate_project,
        ),
        method("files.read", "The text of the file at {path}.", files_read),
        method(
            "files.preview",
            "Up to {maxLines} lines of the file at {path}, from {startLine?}.",
            files_preview,
        ),
        method(
            "files.readBinary",
            "The bytes of the file at {path}, base64 encoded: {base64}.",
            files_read_binary,
        ),
        method(
            "files.stat",
            "When each of {paths} last changed (ms); missing files say so.",
            files_stat,
        ),
        method(
            "git.diffStats",
            "Lines added and removed in the working tree at {cwd}.",
            git_diff_stats,
        ),
        method(
            "git.diffIndex",
            "The changed files at {cwd} with their counts, branch and upstream.",
            git_diff_index,
        ),
        method(
            "git.diffFiles",
            "The changed files at {cwd} with their counts, without branch details.",
            git_diff_files,
        ),
        method(
            "git.fileDiff",
            "Before and after of {relative} at {cwd}; {staged} compares the index to HEAD.",
            git_file_diff,
        ),
        method(
            "git.history",
            "Commits of the branch at {cwd}, newest first, at most {limit?}.",
            git_history,
        ),
        method(
            "git.commitFiles",
            "Files changed by commit {sha} at {cwd}.",
            git_commit_files,
        ),
        method(
            "git.commitFileDiff",
            "Before and after of {relative} in commit {sha} at {cwd}.",
            git_commit_file_diff,
        ),
        method(
            "git.branches",
            "Local branches at {cwd}, and remote ones that can be checked out.",
            git_branches,
        ),
        method(
            "git.headMessage",
            "The message of the last commit at {cwd}.",
            git_head_message,
        ),
        method(
            "git.prStatus",
            "The latest pull request of the branch at {cwd}, as `gh` sees it; null for none.",
            git_pr_status,
        ),
        method(
            "git.githubRepositories",
            "The GitHub repository of the checkout at {cwd} and, for a fork, its parent.",
            git_github_repositories,
        ),
    ]
}

fn failed(error: String) -> RpcError {
    RpcError::new(ErrorCode::Internal, error)
}

/// Refuses `path` when it is in the runtime's own folder (`Host::data_dir`):
/// `runtime.json` there holds the owner token, so a device that read it would
/// be the owner. Both are resolved first, so neither `..` nor a link gets
/// round it. A path that doesn't resolve has nothing to read, and the read
/// itself says so.
pub(super) fn outside_data_dir(host: &dyn Host, path: &Path) -> Result<(), RpcError> {
    let (Ok(wanted), Ok(private)) = (
        std::fs::canonicalize(path),
        std::fs::canonicalize(host.data_dir()),
    ) else {
        return Ok(());
    };
    if comparable(wanted).starts_with(comparable(private)) {
        return Err(RpcError::new(
            ErrorCode::Forbidden,
            "Watchman's own files can't be read from a device",
        ));
    }
    Ok(())
}

/// Windows and macOS find a file whatever the case of its name, so the
/// comparison above ignores case there.
fn comparable(path: PathBuf) -> PathBuf {
    if cfg!(any(windows, target_os = "macos")) {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    } else {
        path
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathParam {
    path: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cwd {
    cwd: String,
}

fn files_list(host: &dyn Host, params: PathParam) -> Result<Vec<DirEntry>, RpcError> {
    let path = files::expand_home(&params.path);
    outside_data_dir(host, &path)?;
    files::list_dir_sync(&path).map_err(failed)
}

fn files_project_files(host: &dyn Host, params: Cwd) -> Result<Vec<ProjectFile>, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    files::list_project_files_sync(&params.cwd).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Locate {
    path: String,
    identity: Option<String>,
}

fn files_locate_project(
    _: &dyn super::rpc::Host,
    params: Locate,
) -> Result<Option<ProjectLocation>, RpcError> {
    files::resolve_project_location_sync(&params.path, params.identity.as_deref()).map_err(failed)
}

fn files_read(host: &dyn Host, params: PathParam) -> Result<String, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.path))?;
    files::read_text_file_sync(&params.path).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Preview {
    path: String,
    max_lines: usize,
    start_line: Option<usize>,
}

fn files_preview(host: &dyn Host, params: Preview) -> Result<Vec<String>, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.path))?;
    files::read_file_preview(params.path, params.max_lines, params.start_line).map_err(failed)
}

#[derive(Serialize)]
struct Binary {
    base64: String,
}

fn files_read_binary(host: &dyn Host, params: PathParam) -> Result<Binary, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.path))?;
    let bytes = files::read_binary_file_sync(&params.path).map_err(failed)?;
    Ok(Binary {
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Paths {
    paths: Vec<String>,
}

fn files_stat(_: &dyn super::rpc::Host, params: Paths) -> Result<Vec<FileMtime>, RpcError> {
    files::stat_files(params.paths).map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))
}

fn git_diff_stats(_: &dyn super::rpc::Host, params: Cwd) -> Result<GitDiffStats, RpcError> {
    Ok(files::git_diff_stats_for(&files::expand_home(&params.cwd)))
}

fn git_diff_index(_: &dyn super::rpc::Host, params: Cwd) -> Result<GitDiffIndex, RpcError> {
    Ok(files::git_diff_index_for(&files::expand_home(&params.cwd)))
}

fn git_diff_files(_: &dyn super::rpc::Host, params: Cwd) -> Result<GitDiffIndex, RpcError> {
    Ok(files::git_diff_files_for(&files::expand_home(&params.cwd)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileDiff {
    cwd: String,
    relative: String,
    staged: bool,
}

// The diffs carry file text, so the file they are of is checked, not only the
// repository: a repository holding the home folder holds the data folder too.
fn git_file_diff(host: &dyn Host, params: FileDiff) -> Result<GitFileDiff, RpcError> {
    let root = files::expand_home(&params.cwd);
    outside_data_dir(host, &root.join(&params.relative))?;
    files::git_file_diff_for(&root, &params.relative, params.staged).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    cwd: String,
    limit: Option<u32>,
}

fn git_history(_: &dyn super::rpc::Host, params: History) -> Result<GitHistory, RpcError> {
    files::git_history_for(&files::expand_home(&params.cwd), params.limit).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Commit {
    cwd: String,
    sha: String,
}

fn git_commit_files(
    _: &dyn super::rpc::Host,
    params: Commit,
) -> Result<Vec<GitChangedFile>, RpcError> {
    files::git_commit_files_for(&files::expand_home(&params.cwd), &params.sha).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CommitFile {
    cwd: String,
    sha: String,
    relative: String,
}

fn git_commit_file_diff(host: &dyn Host, params: CommitFile) -> Result<GitFileDiff, RpcError> {
    let root = files::expand_home(&params.cwd);
    outside_data_dir(host, &root.join(&params.relative))?;
    files::git_commit_file_diff_for(&root, &params.sha, &params.relative).map_err(failed)
}

fn git_branches(_: &dyn super::rpc::Host, params: Cwd) -> Result<GitBranches, RpcError> {
    Ok(files::git_branches_for(&files::expand_home(&params.cwd)))
}

fn git_head_message(_: &dyn super::rpc::Host, params: Cwd) -> Result<String, RpcError> {
    files::git_head_message_for(&files::expand_home(&params.cwd)).map_err(failed)
}

fn git_pr_status(_: &dyn Host, params: Cwd) -> Result<Option<GitPr>, RpcError> {
    Ok(files::git_pr_status_for(&files::expand_home(&params.cwd)))
}

fn git_github_repositories(_: &dyn Host, params: Cwd) -> Result<Vec<String>, RpcError> {
    files::git_github_repositories_for(&files::expand_home(&params.cwd)).map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::rpc::tests::TestHost;
    use crate::runtime::rpc::Registry;
    use serde_json::{json, Value};
    use std::process::Command;

    fn call(name: &str, params: Value) -> Result<Value, RpcError> {
        Registry::new(all())
            .unwrap()
            .call(&TestHost::new(), name, params)
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "watchman-code-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn git(dir: &std::path::Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    #[test]
    fn lists_reads_and_previews_files_as_the_window_does() {
        let dir = temp_dir("files");
        std::fs::create_dir(dir.join("src")).unwrap();
        std::fs::write(dir.join("readme.md"), "one\ntwo\nthree\n").unwrap();
        std::fs::write(dir.join("logo.bin"), [0u8, 159, 146, 150]).unwrap();
        let path = dir.to_string_lossy().to_string();

        let listed = call("files.list", json!({ "path": path })).unwrap();
        let names: Vec<&str> = listed
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["name"].as_str().unwrap())
            .collect();
        assert_eq!(names[0], "src", "folders first: {names:?}");
        assert!(names.contains(&"readme.md"));

        let readme = dir.join("readme.md").to_string_lossy().to_string();
        let text = call("files.read", json!({ "path": readme })).unwrap();
        assert_eq!(text, json!("one\ntwo\nthree\n"));
        let preview = call(
            "files.preview",
            json!({ "path": readme, "maxLines": 2, "startLine": 1 }),
        )
        .unwrap();
        assert_eq!(preview.as_array().unwrap().len(), 2);

        let bytes = call(
            "files.readBinary",
            json!({ "path": dir.join("logo.bin").to_string_lossy() }),
        )
        .unwrap();
        assert_eq!(bytes["base64"], json!("AJ+Slg=="));

        let missing = call(
            "files.read",
            json!({ "path": dir.join("gone.txt").to_string_lossy() }),
        );
        assert_eq!(missing.unwrap_err().code, ErrorCode::Internal);
        let extra = call("files.list", json!({ "path": path, "all": true }));
        assert_eq!(extra.unwrap_err().code, ErrorCode::InvalidParams);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn never_reads_the_runtimes_own_folder_where_the_owner_token_is() {
        // A home folder that is a repository, with the data folder inside it,
        // as a dotfiles checkout of the home folder would be.
        let home = temp_dir("home");
        git(&home, &["init", "-q", "-b", "main"]);
        let data = home.join("app-data");
        std::fs::create_dir(&data).unwrap();
        std::fs::write(data.join("runtime.json"), r#"{"token":"owner"}"#).unwrap();
        std::fs::write(home.join("notes.txt"), "mine\n").unwrap();
        let mut host = TestHost::new();
        host.data_dir = data.clone();
        let registry = Registry::new(all()).unwrap();
        let call = |name: &str, params: Value| registry.call(&host, name, params);
        let refused = |result: Result<Value, RpcError>| {
            let error = result.expect_err("read inside the data folder");
            assert_eq!(error.code, ErrorCode::Forbidden, "{}", error.message);
        };

        let token = data.join("runtime.json").to_string_lossy().to_string();
        refused(call("files.read", json!({ "path": token })));
        refused(call(
            "files.preview",
            json!({ "path": token, "maxLines": 5 }),
        ));
        refused(call("files.readBinary", json!({ "path": token })));
        refused(call(
            "files.list",
            json!({ "path": data.to_string_lossy() }),
        ));
        refused(call(
            "files.projectFiles",
            json!({ "cwd": data.to_string_lossy() }),
        ));
        // Round about, and in another case, it is the same file.
        if cfg!(any(windows, target_os = "macos")) {
            let upper = data.join("RUNTIME.JSON").to_string_lossy().to_string();
            refused(call("files.read", json!({ "path": upper })));
        }
        let around = home
            .join("app-data")
            .join("..")
            .join("app-data")
            .join("runtime.json");
        refused(call(
            "files.read",
            json!({ "path": around.to_string_lossy() }),
        ));
        let cwd = home.to_string_lossy().to_string();
        refused(call(
            "git.fileDiff",
            json!({ "cwd": cwd, "relative": "app-data/runtime.json", "staged": false }),
        ));
        refused(call(
            "git.commitFileDiff",
            json!({ "cwd": cwd, "sha": "HEAD", "relative": "app-data/runtime.json" }),
        ));

        // The rest of the home folder reads as before.
        let notes = home.join("notes.txt").to_string_lossy().to_string();
        assert_eq!(
            call("files.read", json!({ "path": notes })).unwrap(),
            json!("mine\n")
        );
        let listed = call("files.list", json!({ "path": cwd }))
            .unwrap()
            .to_string();
        assert!(listed.contains("notes.txt"), "{listed}");
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn shows_a_repositorys_changes_history_and_branches() {
        let dir = temp_dir("git");
        git(&dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("a.txt"), "first\n").unwrap();
        git(&dir, &["add", "a.txt"]);
        git(&dir, &["commit", "-q", "-m", "Add a"]);
        std::fs::write(dir.join("a.txt"), "first\nsecond\n").unwrap();
        let cwd = dir.to_string_lossy().to_string();

        let index = call("git.diffIndex", json!({ "cwd": cwd })).unwrap();
        let changed: Vec<&str> = index["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|file| file["relative"].as_str().unwrap())
            .collect();
        assert_eq!(changed, ["a.txt"]);

        let diff = call(
            "git.fileDiff",
            json!({ "cwd": cwd, "relative": "a.txt", "staged": false }),
        )
        .unwrap();
        assert_eq!(diff["current"], json!("first\nsecond\n"), "{diff}");
        assert_eq!(diff["original"], json!("first\n"), "{diff}");

        let history = call("git.history", json!({ "cwd": cwd, "limit": 5 })).unwrap();
        let commits = history["commits"].as_array().unwrap();
        assert_eq!(commits.len(), 1);
        assert_eq!(
            call("git.headMessage", json!({ "cwd": cwd })).unwrap(),
            json!("Add a")
        );

        let sha = commits[0]["sha"].as_str().unwrap().to_string();
        let files = call("git.commitFiles", json!({ "cwd": cwd, "sha": sha })).unwrap();
        assert_eq!(files[0]["relative"], json!("a.txt"));

        let branches = call("git.branches", json!({ "cwd": cwd })).unwrap();
        assert!(branches.to_string().contains("main"), "{branches}");
        let _ = std::fs::remove_dir_all(dir);
    }
}
