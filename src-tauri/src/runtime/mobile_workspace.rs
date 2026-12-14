// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Mobile-to-desktop project management, file writes, project search, git
//! writes/worktrees, and GitHub PR action RPC methods.
//!
//! Every mutating method requires `full` device access (`write_method`). Every
//! filesystem or project path accepted from a remote device is verified to be
//! outside `Host::data_dir()` (including non-existent write targets and
//! ancestor checks on destructive/recursive operations) so a device can never
//! read, write, move, copy, or delete `runtime.json` or `devices.json`.

use std::path::{Component, Path, PathBuf};

use serde::Deserialize;
use tauri::Manager;

use super::actions::app;
use super::rpc::{method, write_method, ErrorCode, Host, Method, NoParams, RpcError};
use crate::fs as files;

pub fn all() -> Vec<Method> {
    vec![
        // Projects
        method(
            "projects.defaultPlace",
            "Default desktop folder where new projects are created.",
            projects_default_place,
        ),
        method(
            "projects.folderKind",
            "Classify {path} as refused, new, or existing project.",
            projects_folder_kind,
        ),
        method(
            "projects.refusedPlace",
            "Why {path} cannot be added as a project, or null when allowed.",
            projects_refused_place,
        ),
        method(
            "projects.resolveSubfolder",
            "Resolve {folder} inside session {start} folder as a valid project directory.",
            projects_resolve_subfolder,
        ),
        write_method(
            "projects.createFolder",
            "Create a new project folder {name} inside {place} and run git init.",
            projects_create_folder,
        ),
        write_method(
            "projects.cloneRepo",
            "Clone git repository {url} into {parent}.",
            projects_clone_repo,
        ),
        // Project profiles, servers & env secrets
        method(
            "projects.profileGet",
            "Read non-secret project profile (links, commands, servers with has_credential) at {cwd}.",
            projects_profile_get,
        ),
        write_method(
            "projects.profileSaveLinks",
            "Save non-secret project links and commands at {cwd}.",
            projects_profile_save_links,
        ),
        write_method(
            "projects.serverSave",
            "Save project server/SSH config and optional write-only credential at {cwd}.",
            projects_server_save,
        ),
        write_method(
            "projects.serverDelete",
            "Delete a project server/SSH config and its stored credential at {cwd}: {env?}.",
            projects_server_delete,
        ),
        method(
            "secrets.scanEnv",
            "Discover top-level .env* files and variable names (never values) at {cwd}.",
            secrets_scan_env,
        ),
        write_method(
            "secrets.importEnv",
            "Import .env* secrets into the desktop vault (never returning values) at {cwd}: {stripFiles?, includeProduction?}.",
            secrets_import_env,
        ),
        // File writes & project search
        write_method(
            "files.write",
            "Atomically write UTF-8 {content} to {path}.",
            files_write,
        ),
        write_method(
            "files.create",
            "Create a new file or folder {name} under {parent}: {isDir}.",
            files_create,
        ),
        write_method(
            "files.rename",
            "Rename {path} to {name} within its parent folder.",
            files_rename,
        ),
        write_method(
            "files.delete",
            "Delete the file or folder at {path}.",
            files_delete,
        ),
        write_method(
            "files.move",
            "Move {from} into {destParent}.",
            files_move,
        ),
        write_method(
            "files.copy",
            "Copy {from} into {destParent}.",
            files_copy,
        ),
        method(
            "files.search",
            "Search text across the project at {cwd}: {query, caseSensitive?, wholeWord?, regex?, include?, exclude?, searchId?}.",
            files_search,
        ),
        method(
            "files.cancelSearch",
            "Cancel an active project search at {cwd} for {searchId}.",
            files_cancel_search,
        ),
        // Git writes, branches, PRs & worktrees
        write_method(
            "git.stageFile",
            "Stage {relative} in the repository at {cwd}.",
            git_stage_file,
        ),
        write_method(
            "git.stageAll",
            "Stage every changed file in the repository at {cwd}.",
            git_stage_all,
        ),
        write_method(
            "git.stageContents",
            "Stage exact {contents} for {relative} in the index at {cwd}.",
            git_stage_contents,
        ),
        write_method(
            "git.unstageFile",
            "Unstage {relative} in the repository at {cwd}.",
            git_unstage_file,
        ),
        write_method(
            "git.unstageAll",
            "Unstage every staged file in the repository at {cwd}.",
            git_unstage_all,
        ),
        write_method(
            "git.commit",
            "Commit staged changes at {cwd} with {message} ({amend?}).",
            git_commit,
        ),
        write_method(
            "git.push",
            "Push the current branch at {cwd} to its upstream.",
            git_push,
        ),
        write_method(
            "git.pull",
            "Fast-forward pull the current branch at {cwd}.",
            git_pull,
        ),
        write_method(
            "git.sync",
            "Pull incoming commits and push local commits at {cwd}.",
            git_sync,
        ),
        write_method(
            "git.checkout",
            "Switch to branch {name} ({remote?}) at {cwd}.",
            git_checkout,
        ),
        write_method(
            "git.createBranch",
            "Create and switch to new branch {name} at {cwd}.",
            git_create_branch,
        ),
        write_method(
            "git.stash",
            "Stash tracked and untracked changes at {cwd} ({message?}).",
            git_stash,
        ),
        write_method(
            "git.discardFile",
            "Discard unstaged changes to {relative} at {cwd}.",
            git_discard_file,
        ),
        write_method(
            "git.discardAll",
            "Discard every unstaged change at {cwd}.",
            git_discard_all,
        ),
        write_method(
            "git.prCreate",
            "Create a GitHub pull request at {cwd}: {title, body, base, head}.",
            git_pr_create,
        ),
        write_method(
            "git.worktreeRenameBranch",
            "Rename a temporary worktree branch at {cwd}: {path, expected, branch}.",
            git_worktree_rename_branch,
        ),
        method(
            "git.worktreeCheckRemove",
            "Read-only preflight check before removing worktree {path} at {cwd}: {force?}.",
            git_worktree_check_remove,
        ),
        write_method(
            "git.orchestrationWorktreeCreate",
            "Create a seeded orchestration worker worktree at {cwd} on {branch}.",
            git_orchestration_worktree_create,
        ),
        write_method(
            "git.orchestrationBranchRemove",
            "Remove an orchestration temporary branch {branch} at {cwd}.",
            git_orchestration_branch_remove,
        ),
        // GitHub PR actions & comments
        method(
            "github.repo",
            "Resolve the GitHub owner/repo slug for the checkout at {cwd}.",
            github_repo,
        ),
        method(
            "github.workItem",
            "Fetch one GitHub issue or pull request ({kind}) {number} of {repo} from {cwd}.",
            github_work_item,
        ),
        write_method(
            "github.workItemComment",
            "Post a comment or review reply on GitHub {kind} {number} of {repo} from {cwd}: {body, inReplyTo?}.",
            github_work_item_comment,
        ),
        method(
            "github.prDiff",
            "Fetch unified diff and file stats for pull request {number} of {repo} from {cwd}: {fullContext?}.",
            github_pr_diff,
        ),
        write_method(
            "github.prAction",
            "Run a lifecycle action ({action}) on pull request {number} of {repo} from {cwd}.",
            github_pr_action,
        ),
        method(
            "github.checkDetails",
            "Fetch GitHub Actions steps and annotations for {jobId} of {repo} from {cwd}.",
            github_check_details,
        ),
    ]
}

fn failed(error: impl ToString) -> RpcError {
    RpcError::new(ErrorCode::Internal, error.to_string())
}

// ── Data-dir path guard ──────────────────────────────────────────────────────

fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

fn clean_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(
                    out.components().next_back(),
                    None | Some(Component::RootDir | Component::Prefix(_))
                ) {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolves symlinks for the deepest existing ancestor and re-appends the
/// non-existent tail, so write targets that do not yet exist inside
/// `host.data_dir()` are caught just like existing files.
fn resolve_for_guard(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else if let Ok(cwd) = std::env::current_dir() {
        cwd.join(path)
    } else {
        path.to_path_buf()
    };
    let cleaned = clean_path(&strip_verbatim(abs));
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut head = cleaned.as_path();
    loop {
        if let Ok(real) = std::fs::canonicalize(head) {
            let mut out = strip_verbatim(real);
            for part in tail.iter().rev() {
                out.push(part);
            }
            return out;
        }
        match (head.parent(), head.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_os_string());
                head = parent;
            }
            _ => return cleaned,
        }
    }
}

fn comparable(path: PathBuf) -> PathBuf {
    if cfg!(any(windows, target_os = "macos")) {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    } else {
        path
    }
}

/// Refuses any path inside (or equal to) `host.data_dir()`, whether it already
/// exists or would be created by a write.
fn outside_data_dir(host: &dyn Host, path: &Path) -> Result<(), RpcError> {
    super::code::outside_data_dir(host, path)?;
    let wanted = comparable(resolve_for_guard(path));
    let private = comparable(resolve_for_guard(host.data_dir()));
    if wanted.starts_with(&private) {
        return Err(RpcError::new(
            ErrorCode::Forbidden,
            "Watchman's own files can't be accessed from a device",
        ));
    }
    Ok(())
}

/// Stronger guard for destructive or recursive operations (`delete`, `rename`,
/// `move`, `copy`, `git.discard*`): also refuses ancestors of `host.data_dir()`
/// so a device cannot delete, relocate, or recursively copy Watchman's data
/// folder out to a readable location.
fn outside_or_containing_data_dir(host: &dyn Host, path: &Path) -> Result<(), RpcError> {
    outside_data_dir(host, path)?;
    let wanted = comparable(resolve_for_guard(path));
    let private = comparable(resolve_for_guard(host.data_dir()));
    if private.starts_with(&wanted) {
        return Err(RpcError::new(
            ErrorCode::Forbidden,
            "Watchman's own folder can't be modified from a device",
        ));
    }
    Ok(())
}

// ── Shared parameter structs ─────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathParams {
    path: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CwdParams {
    cwd: String,
}

// ── 1. Projects ──────────────────────────────────────────────────────────────

fn projects_default_place(_: &dyn Host, _: NoParams) -> Result<String, RpcError> {
    crate::project_places::default_projects_place().map_err(failed)
}

fn projects_folder_kind(
    host: &dyn Host,
    params: PathParams,
) -> Result<crate::project_places::FolderKind, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.path))?;
    Ok(crate::project_places::project_folder_kind(params.path))
}

fn projects_refused_place(
    host: &dyn Host,
    params: PathParams,
) -> Result<Option<String>, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.path))?;
    Ok(crate::project_places::refused_project_place(params.path))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResolveSubfolderParams {
    start: String,
    folder: String,
}

fn projects_resolve_subfolder(
    host: &dyn Host,
    params: ResolveSubfolderParams,
) -> Result<String, RpcError> {
    let start = files::expand_home(&params.start);
    outside_data_dir(host, &start)?;
    let folder = files::expand_home(&params.folder);
    let candidate = if folder.is_absolute() {
        folder
    } else {
        start.join(folder)
    };
    outside_data_dir(host, &candidate)?;
    let resolved =
        crate::project_places::resolve_project_subfolder(params.start, params.folder)
            .map_err(failed)?;
    outside_data_dir(host, &files::expand_home(&resolved))?;
    Ok(resolved)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateFolderParams {
    place: String,
    name: String,
}

fn projects_create_folder(
    host: &dyn Host,
    params: CreateFolderParams,
) -> Result<String, RpcError> {
    let place = files::expand_home(&params.place);
    outside_data_dir(host, &place)?;
    outside_data_dir(host, &place.join(&params.name))?;
    crate::project_places::create_project_folder(params.place, params.name).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CloneRepoParams {
    url: String,
    parent: String,
}

fn projects_clone_repo(host: &dyn Host, params: CloneRepoParams) -> Result<String, RpcError> {
    let parent = files::expand_home(&params.parent);
    outside_data_dir(host, &parent)?;
    if let Some(leaf) = params
        .url
        .trim()
        .trim_end_matches('/')
        .trim_end_matches(".git")
        .rsplit(['/', ':'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
    {
        outside_data_dir(host, &parent.join(leaf))?;
    }
    tauri::async_runtime::block_on(files::clone_repo(params.url, params.parent)).map_err(failed)
}

// ── 2. Project Profiles, Servers & Env Secrets ───────────────────────────────

fn projects_profile_get(
    host: &dyn Host,
    params: CwdParams,
) -> Result<crate::project_secrets::ProjectProfile, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::project_secrets::project_profile_get(params.cwd))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProfileSaveLinksParams {
    cwd: String,
    #[serde(default)]
    github_url: String,
    #[serde(default)]
    live_url: String,
    #[serde(default)]
    staging_url: String,
    #[serde(default)]
    dev_url: String,
    #[serde(default)]
    build_cmd: String,
    #[serde(default)]
    test_cmd: String,
    #[serde(default)]
    deploy_cmd: String,
}

fn projects_profile_save_links(
    host: &dyn Host,
    params: ProfileSaveLinksParams,
) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::project_secrets::project_profile_save_links(
        params.cwd,
        params.github_url,
        params.live_url,
        params.staging_url,
        params.dev_url,
        params.build_cmd,
        params.test_cmd,
        params.deploy_cmd,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ServerSaveParams {
    cwd: String,
    #[serde(default)]
    env: Option<String>,
    #[serde(default)]
    label: String,
    host: String,
    #[serde(default)]
    user: String,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    auth: String,
    #[serde(default)]
    remote_path: String,
    #[serde(default)]
    credential: Option<String>,
}

fn projects_server_save(host: &dyn Host, params: ServerSaveParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::project_secrets::project_server_save(
        params.cwd,
        params.env,
        params.label,
        params.host,
        params.user,
        params.port,
        params.auth,
        params.remote_path,
        params.credential,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ServerDeleteParams {
    cwd: String,
    #[serde(default)]
    env: Option<String>,
}

fn projects_server_delete(host: &dyn Host, params: ServerDeleteParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::project_secrets::project_server_delete(
        params.cwd,
        params.env,
    ))
    .map_err(failed)
}

fn secrets_scan_env(
    host: &dyn Host,
    params: CwdParams,
) -> Result<crate::project_secrets::EnvScanResult, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::project_secrets::project_secrets_scan_env(params.cwd))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SecretsImportEnvParams {
    cwd: String,
    #[serde(default)]
    strip_files: Option<bool>,
    #[serde(default)]
    include_production: Option<bool>,
}

fn secrets_import_env(
    host: &dyn Host,
    params: SecretsImportEnvParams,
) -> Result<crate::project_secrets::EnvImportResult, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::project_secrets::project_secrets_import_env(
        params.cwd,
        params.strip_files,
        params.include_production,
    ))
    .map_err(failed)
}

// ── 3. File Writes & Project Search ──────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteFileParams {
    path: String,
    content: String,
}

fn files_write(host: &dyn Host, params: WriteFileParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.path))?;
    tauri::async_runtime::block_on(files::write_text_file(params.path, params.content))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CreatePathParams {
    parent: String,
    name: String,
    is_dir: bool,
}

fn files_create(host: &dyn Host, params: CreatePathParams) -> Result<String, RpcError> {
    let parent = files::expand_home(&params.parent);
    outside_data_dir(host, &parent)?;
    outside_data_dir(host, &parent.join(&params.name))?;
    files::create_path(params.parent, params.name, params.is_dir).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenamePathParams {
    path: String,
    name: String,
}

fn files_rename(host: &dyn Host, params: RenamePathParams) -> Result<String, RpcError> {
    let from = files::expand_home(&params.path);
    outside_or_containing_data_dir(host, &from)?;
    if let Some(parent) = from.parent() {
        outside_data_dir(host, &parent.join(&params.name))?;
    }
    tauri::async_runtime::block_on(files::rename_path(params.path, params.name)).map_err(failed)
}

fn files_delete(host: &dyn Host, params: PathParams) -> Result<(), RpcError> {
    outside_or_containing_data_dir(host, &files::expand_home(&params.path))?;
    tauri::async_runtime::block_on(files::delete_path(params.path)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TransferPathParams {
    from: String,
    dest_parent: String,
}

fn files_move(host: &dyn Host, params: TransferPathParams) -> Result<String, RpcError> {
    let from = files::expand_home(&params.from);
    let dest_parent = files::expand_home(&params.dest_parent);
    outside_or_containing_data_dir(host, &from)?;
    outside_data_dir(host, &dest_parent)?;
    if let Some(name) = from.file_name() {
        outside_data_dir(host, &dest_parent.join(name))?;
    }
    tauri::async_runtime::block_on(files::move_path(params.from, params.dest_parent))
        .map_err(failed)
}

fn files_copy(host: &dyn Host, params: TransferPathParams) -> Result<String, RpcError> {
    let from = files::expand_home(&params.from);
    let dest_parent = files::expand_home(&params.dest_parent);
    outside_or_containing_data_dir(host, &from)?;
    outside_data_dir(host, &dest_parent)?;
    if let Some(name) = from.file_name() {
        outside_data_dir(host, &dest_parent.join(name))?;
    }
    tauri::async_runtime::block_on(files::copy_path(params.from, params.dest_parent))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SearchParams {
    cwd: String,
    query: String,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    whole_word: bool,
    #[serde(default)]
    regex: bool,
    #[serde(default)]
    include: Option<String>,
    #[serde(default)]
    exclude: Option<String>,
    #[serde(default)]
    search_id: String,
}

fn files_search(
    host: &dyn Host,
    params: SearchParams,
) -> Result<crate::search::SearchResult, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    let options = crate::search::SearchOptions {
        cwd: params.cwd,
        query: params.query,
        case_sensitive: params.case_sensitive,
        whole_word: params.whole_word,
        regex: params.regex,
        include: params.include,
        exclude: params.exclude,
        search_id: params.search_id,
    };
    let mut result =
        tauri::async_runtime::block_on(crate::search::search_project(options)).map_err(failed)?;
    result
        .matches
        .retain(|m| outside_data_dir(host, &files::expand_home(&m.path)).is_ok());
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CancelSearchParams {
    cwd: String,
    search_id: String,
}

fn files_cancel_search(host: &dyn Host, params: CancelSearchParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    crate::search::cancel_project_search(params.cwd, params.search_id);
    Ok(())
}

// ── 4. Git Writes, Branches, PRs & Worktrees ─────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitRelativeParams {
    cwd: String,
    relative: String,
}

fn git_stage_file(host: &dyn Host, params: GitRelativeParams) -> Result<(), RpcError> {
    let root = files::expand_home(&params.cwd);
    outside_data_dir(host, &root)?;
    outside_data_dir(host, &root.join(&params.relative))?;
    tauri::async_runtime::block_on(files::git_stage_file(params.cwd, params.relative))
        .map_err(failed)
}

fn git_stage_all(host: &dyn Host, params: CwdParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_stage_all(params.cwd)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitStageContentsParams {
    cwd: String,
    relative: String,
    contents: String,
}

fn git_stage_contents(host: &dyn Host, params: GitStageContentsParams) -> Result<(), RpcError> {
    let root = files::expand_home(&params.cwd);
    outside_data_dir(host, &root)?;
    outside_data_dir(host, &root.join(&params.relative))?;
    tauri::async_runtime::block_on(files::git_stage_contents(
        params.cwd,
        params.relative,
        params.contents,
    ))
    .map_err(failed)
}

fn git_unstage_file(host: &dyn Host, params: GitRelativeParams) -> Result<(), RpcError> {
    let root = files::expand_home(&params.cwd);
    outside_data_dir(host, &root)?;
    outside_data_dir(host, &root.join(&params.relative))?;
    tauri::async_runtime::block_on(files::git_unstage_file(params.cwd, params.relative))
        .map_err(failed)
}

fn git_unstage_all(host: &dyn Host, params: CwdParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_unstage_all(params.cwd)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitCommitParams {
    cwd: String,
    message: String,
    #[serde(default)]
    amend: bool,
}

fn git_commit(host: &dyn Host, params: GitCommitParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_commit(params.cwd, params.message, params.amend))
        .map_err(failed)
}

fn git_push(host: &dyn Host, params: CwdParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_push(params.cwd)).map_err(failed)
}

fn git_pull(host: &dyn Host, params: CwdParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_pull(params.cwd)).map_err(failed)
}

fn git_sync(host: &dyn Host, params: CwdParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_sync(params.cwd)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitCheckoutParams {
    cwd: String,
    name: String,
    #[serde(default)]
    remote: Option<String>,
}

fn git_checkout(host: &dyn Host, params: GitCheckoutParams) -> Result<String, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_checkout(params.cwd, params.name, params.remote))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitCreateBranchParams {
    cwd: String,
    name: String,
}

fn git_create_branch(host: &dyn Host, params: GitCreateBranchParams) -> Result<String, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_create_branch(params.cwd, params.name))
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitStashParams {
    cwd: String,
    #[serde(default)]
    message: Option<String>,
}

fn git_stash(host: &dyn Host, params: GitStashParams) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_stash(params.cwd, params.message)).map_err(failed)
}

fn git_discard_file(host: &dyn Host, params: GitRelativeParams) -> Result<(), RpcError> {
    let root = files::expand_home(&params.cwd);
    outside_data_dir(host, &root)?;
    outside_or_containing_data_dir(host, &root.join(&params.relative))?;
    tauri::async_runtime::block_on(files::git_discard_file(params.cwd, params.relative))
        .map_err(failed)
}

fn git_discard_all(host: &dyn Host, params: CwdParams) -> Result<(), RpcError> {
    outside_or_containing_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_discard_all(params.cwd)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitPrCreateParams {
    cwd: String,
    title: String,
    body: String,
    base: String,
    head: String,
}

fn git_pr_create(host: &dyn Host, params: GitPrCreateParams) -> Result<String, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_pr_create(
        params.cwd,
        params.title,
        params.body,
        params.base,
        params.head,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorktreeRenameBranchParams {
    cwd: String,
    path: String,
    expected: String,
    branch: String,
}

fn git_worktree_rename_branch(
    host: &dyn Host,
    params: WorktreeRenameBranchParams,
) -> Result<crate::worktrees::Worktree, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    outside_data_dir(host, &files::expand_home(&params.path))?;
    tauri::async_runtime::block_on(crate::worktrees::git_worktree_rename_branch(
        params.cwd,
        params.path,
        params.expected,
        params.branch,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorktreeCheckRemoveParams {
    cwd: String,
    path: String,
    #[serde(default)]
    force: bool,
}

fn git_worktree_check_remove(
    host: &dyn Host,
    params: WorktreeCheckRemoveParams,
) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    outside_data_dir(host, &files::expand_home(&params.path))?;
    let app = app(host)?;
    let terminals = app
        .try_state::<crate::pty::PtyHost>()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "terminal host is not ready"))?;
    crate::worktrees::git_worktree_check_remove(params.cwd, params.path, params.force, terminals)
        .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OrchestrationBranchParams {
    cwd: String,
    branch: String,
}

fn git_orchestration_worktree_create(
    host: &dyn Host,
    params: OrchestrationBranchParams,
) -> Result<crate::worktrees::Worktree, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::worktrees::git_orchestration_worktree_create(
        params.cwd,
        params.branch,
    ))
    .map_err(failed)
}

fn git_orchestration_branch_remove(
    host: &dyn Host,
    params: OrchestrationBranchParams,
) -> Result<(), RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(crate::worktrees::git_orchestration_branch_remove(
        params.cwd,
        params.branch,
    ))
    .map_err(failed)
}

// ── 5. GitHub PR Actions & Comments ──────────────────────────────────────────

fn github_repo(host: &dyn Host, params: CwdParams) -> Result<String, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_github_repo(params.cwd)).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitHubWorkItemParams {
    cwd: String,
    repo: String,
    kind: String,
    number: i64,
}

fn github_work_item(
    host: &dyn Host,
    params: GitHubWorkItemParams,
) -> Result<files::GitHubWorkItem, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_github_work_item(
        params.cwd,
        params.repo,
        params.kind,
        params.number,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GitHubWorkItemCommentParams {
    cwd: String,
    repo: String,
    kind: String,
    number: i64,
    body: String,
    #[serde(default)]
    in_reply_to: String,
}

fn github_work_item_comment(
    host: &dyn Host,
    params: GitHubWorkItemCommentParams,
) -> Result<String, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_github_work_item_comment(
        params.cwd,
        params.repo,
        params.kind,
        params.number,
        params.body,
        params.in_reply_to,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GitHubPrDiffParams {
    cwd: String,
    repo: String,
    number: i64,
    #[serde(default)]
    full_context: Option<bool>,
}

fn github_pr_diff(
    host: &dyn Host,
    params: GitHubPrDiffParams,
) -> Result<files::GitHubPrDiff, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_github_pr_diff(
        params.cwd,
        params.repo,
        params.number,
        params.full_context,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitHubPrActionParams {
    cwd: String,
    repo: String,
    number: i64,
    action: String,
}

fn github_pr_action(
    host: &dyn Host,
    params: GitHubPrActionParams,
) -> Result<files::GitHubWorkItem, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_github_pr_action(
        params.cwd,
        params.repo,
        params.number,
        params.action,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GitHubCheckDetailsParams {
    cwd: String,
    repo: String,
    job_id: String,
}

fn github_check_details(
    host: &dyn Host,
    params: GitHubCheckDetailsParams,
) -> Result<files::GitHubCheckDetails, RpcError> {
    outside_data_dir(host, &files::expand_home(&params.cwd))?;
    tauri::async_runtime::block_on(files::git_github_check_details(
        params.cwd,
        params.repo,
        params.job_id,
    ))
    .map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::rpc::tests::TestHost;
    use crate::runtime::rpc::Registry;
    use crate::test_dir::TestDir;
    use serde_json::{json, Value};

    #[test]
    fn enforces_read_and_write_access_on_mobile_workspace_methods() {
        let methods = all();
        assert_eq!(methods.len(), 45);
        let registry = Registry::new(methods).unwrap();

        for read_only in [
            "projects.defaultPlace",
            "projects.folderKind",
            "projects.refusedPlace",
            "projects.resolveSubfolder",
            "projects.profileGet",
            "secrets.scanEnv",
            "files.search",
            "files.cancelSearch",
            "git.worktreeCheckRemove",
            "github.repo",
            "github.workItem",
            "github.prDiff",
            "github.checkDetails",
        ] {
            assert!(!registry.writes(read_only, &json!({})), "{read_only}");
        }

        for mutating in [
            "projects.createFolder",
            "projects.cloneRepo",
            "projects.profileSaveLinks",
            "projects.serverSave",
            "projects.serverDelete",
            "secrets.importEnv",
            "files.write",
            "files.create",
            "files.rename",
            "files.delete",
            "files.move",
            "files.copy",
            "git.stageFile",
            "git.stageAll",
            "git.stageContents",
            "git.unstageFile",
            "git.unstageAll",
            "git.commit",
            "git.push",
            "git.pull",
            "git.sync",
            "git.checkout",
            "git.createBranch",
            "git.stash",
            "git.discardFile",
            "git.discardAll",
            "git.prCreate",
            "git.worktreeRenameBranch",
            "git.orchestrationWorktreeCreate",
            "git.orchestrationBranchRemove",
            "github.workItemComment",
            "github.prAction",
        ] {
            assert!(registry.writes(mutating, &json!({})), "{mutating}");
        }
    }

    #[test]
    fn refuses_all_access_and_writes_touching_data_dir() {
        let root = TestDir::new("mobile-workspace-guard");
        let data = root.path().join("app-data");
        std::fs::create_dir(&data).unwrap();
        let runtime_json = data.join("runtime.json");
        std::fs::write(&runtime_json, r#"{"token":"owner"}"#).unwrap();
        let outside = root.path().join("project");
        std::fs::create_dir(&outside).unwrap();

        let mut host = TestHost::new();
        host.data_dir = data.clone();
        let registry = Registry::new(all()).unwrap();
        let call = |name: &str, params: Value| registry.call(&host, name, params);
        let refused = |res: Result<Value, RpcError>| {
            let err = res.expect_err("expected Forbidden for data_dir path");
            assert_eq!(err.code, ErrorCode::Forbidden, "{}", err.message);
        };

        let data_s = data.to_string_lossy().to_string();
        let token_s = runtime_json.to_string_lossy().to_string();
        let new_inside = data.join("brand-new.txt").to_string_lossy().to_string();
        let root_s = root.path().to_string_lossy().to_string();
        let outside_s = outside.to_string_lossy().to_string();

        refused(call("files.write", json!({ "path": token_s, "content": "x" })));
        refused(call("files.write", json!({ "path": new_inside, "content": "x" })));
        refused(call(
            "files.create",
            json!({ "parent": data_s, "name": "evil.txt", "isDir": false }),
        ));
        refused(call("files.delete", json!({ "path": token_s })));
        refused(call("files.delete", json!({ "path": root_s })));
        refused(call("files.rename", json!({ "path": data_s, "name": "moved" })));
        refused(call("files.rename", json!({ "path": root_s, "name": "moved" })));
        refused(call(
            "files.move",
            json!({ "from": token_s, "destParent": outside_s }),
        ));
        refused(call(
            "files.copy",
            json!({ "from": root_s, "destParent": outside_s }),
        ));
        refused(call(
            "projects.createFolder",
            json!({ "place": data_s, "name": "proj" }),
        ));
        refused(call(
            "projects.folderKind",
            json!({ "path": data_s }),
        ));
        refused(call(
            "projects.refusedPlace",
            json!({ "path": data_s }),
        ));
        refused(call(
            "git.discardAll",
            json!({ "cwd": root_s }),
        ));
        refused(call(
            "git.discardFile",
            json!({ "cwd": root_s, "relative": "app-data/runtime.json" }),
        ));
    }
}
