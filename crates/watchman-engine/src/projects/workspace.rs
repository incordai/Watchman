//! Real Git Worktree, Explorer File Tree, and Source Control (Changes) operations.
//! 100% live local Git & filesystem commands — zero mocks, zero fabricated data.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    pub head_sha: String,
    pub is_main: bool,
    pub is_detached: bool,
    pub is_missing: bool,
    pub dirty: bool,
    pub additions: u32,
    pub deletions: u32,
    pub changed_files: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GitBranchInfo {
    pub name: String,
    pub remote: Option<String>,
    pub is_current: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct DirEntryInfo {
    pub rel_path: String,
    pub full_path: String,
    pub name: String,
    pub is_dir: bool,
    pub ext: String,
    pub excluded: bool,
    pub size_bytes: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct FilePreview {
    pub rel_path: String,
    pub full_path: String,
    pub content: String,
    pub line_count: usize,
    pub is_binary: bool,
    pub truncated: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GitDetailedFile {
    pub path: String,
    pub status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GitRefInfo {
    pub name: String,
    /// `"local"`, `"remote"`, or `"tag"`.
    pub kind: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GitCommitEntry {
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub is_head: bool,
    pub refs: Vec<GitRefInfo>,
    pub subject: String,
    pub author: String,
    pub relative_time: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GitChangesSnapshot {
    pub is_repo: bool,
    pub branch: String,
    pub head: String,
    pub upstream: Option<String>,
    pub remote: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub staged: Vec<GitDetailedFile>,
    pub unstaged: Vec<GitDetailedFile>,
    pub total_additions: u32,
    pub total_deletions: u32,
    pub recent_commits: Vec<GitCommitEntry>,
}

fn git_cmd(cwd: &str) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

fn run_git(cwd: &str, args: &[&str]) -> Result<String, String> {
    if cwd.trim().is_empty() || !Path::new(cwd).is_dir() {
        return Err("Invalid repository directory".into());
    }
    let out = git_cmd(cwd)
        .args(args)
        .output()
        .map_err(|e| format!("Failed to invoke git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Err(if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("git {} failed with exit code {:?}", args.join(" "), out.status.code())
        })
    }
}

fn normalize_path_str(p: &str) -> String {
    #[cfg(windows)]
    {
        p.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        p.to_string()
    }
}

fn parse_numstat(raw: &str) -> BTreeMap<String, (u32, u32)> {
    let mut map = BTreeMap::new();
    for line in raw.lines() {
        let mut parts = line.split('\t');
        let add_s = parts.next().unwrap_or("0");
        let del_s = parts.next().unwrap_or("0");
        let path = parts.next().unwrap_or("").trim();
        if path.is_empty() {
            continue;
        }
        let add = add_s.parse::<u32>().unwrap_or(0);
        let del = del_s.parse::<u32>().unwrap_or(0);
        // Handle rename format `old => new` or `{old => new}` by storing both raw & clean path
        let entry = map.entry(path.to_string()).or_insert((0, 0));
        entry.0 += add;
        entry.1 += del;
    }
    map
}

fn count_worktree_stats(wt_path: &str) -> (bool, usize, u32, u32) {
    let status = run_git(wt_path, &["status", "--porcelain=v1"]).unwrap_or_default();
    let changed = status.lines().filter(|l| !l.trim().is_empty()).count();
    let mut add = 0u32;
    let mut del = 0u32;
    for args in [&["diff", "--numstat"][..], &["diff", "--cached", "--numstat"][..]] {
        if let Ok(raw) = run_git(wt_path, args) {
            for (_, (a, d)) in parse_numstat(&raw) {
                add += a;
                del += d;
            }
        }
    }
    (changed > 0, changed, add, del)
}

/// Lists all Git worktrees for the repository containing `cwd`, with main checkout first.
pub fn list_git_worktrees(cwd: &str) -> Vec<WorktreeInfo> {
    let Ok(raw) = run_git(cwd, &["worktree", "list", "--porcelain"]) else {
        return Vec::new();
    };
    let mut trees = Vec::new();
    let mut cur: Option<WorktreeInfo> = None;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if let Some(t) = cur.take() {
                trees.push(t);
            }
            continue;
        }
        if let Some(p) = trimmed.strip_prefix("worktree ") {
            if let Some(t) = cur.take() {
                trees.push(t);
            }
            let norm = normalize_path_str(p.trim());
            let is_missing = !Path::new(&norm).is_dir();
            cur = Some(WorktreeInfo {
                path: norm,
                is_main: trees.is_empty(),
                is_missing,
                ..WorktreeInfo::default()
            });
        } else if let Some(t) = cur.as_mut() {
            if let Some(sha) = trimmed.strip_prefix("HEAD ") {
                t.head_sha = sha.trim().chars().take(8).collect();
            } else if let Some(br) = trimmed.strip_prefix("branch ") {
                let clean = br.trim().strip_prefix("refs/heads/").unwrap_or(br.trim());
                t.branch = clean.to_string();
            } else if trimmed == "detached" {
                t.is_detached = true;
                if t.branch.is_empty() {
                    t.branch = format!("detached@{}", t.head_sha);
                }
            } else if trimmed.starts_with("prunable") {
                t.is_missing = true;
            }
        }
    }
    if let Some(t) = cur.take() {
        trees.push(t);
    }

    for wt in &mut trees {
        if wt.branch.is_empty() && !wt.head_sha.is_empty() {
            wt.branch = wt.head_sha.clone();
        }
        if !wt.is_missing {
            let (dirty, changed, add, del) = count_worktree_stats(&wt.path);
            wt.dirty = dirty;
            wt.changed_files = changed;
            wt.additions = add;
            wt.deletions = del;
        }
    }
    trees
}

/// Lists all local and remote Git branches for `cwd`.
pub fn list_git_branches(cwd: &str) -> Vec<GitBranchInfo> {
    let Ok(raw) = run_git(
        cwd,
        &[
            "for-each-ref",
            "--format=%(HEAD)\t%(refname)\t%(refname:short)",
            "refs/heads",
            "refs/remotes",
        ],
    ) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for line in raw.lines() {
        let mut parts = line.split('\t');
        let head = parts.next().unwrap_or("").trim();
        let full = parts.next().unwrap_or("").trim();
        let short = parts.next().unwrap_or("").trim();
        if short.is_empty() || short.ends_with("/HEAD") {
            continue;
        }
        let is_current = head == "*";
        if let Some(rest) = full.strip_prefix("refs/remotes/") {
            if let Some((remote, name)) = rest.split_once('/') {
                out.push(GitBranchInfo {
                    name: name.to_string(),
                    remote: Some(remote.to_string()),
                    is_current,
                });
            }
        } else {
            out.push(GitBranchInfo {
                name: short.to_string(),
                remote: None,
                is_current,
            });
        }
    }
    out
}

fn ensure_worktree_git_exclude(base_cwd: &str) {
    if let Ok(common_dir) = run_git(base_cwd, &["rev-parse", "--git-common-dir"]) {
        let common = common_dir.trim();
        let git_dir = if Path::new(common).is_absolute() {
            PathBuf::from(common)
        } else {
            Path::new(base_cwd).join(common)
        };
        let exclude = git_dir.join("info").join("exclude");
        let existing = fs::read_to_string(&exclude).unwrap_or_default();
        if !existing.lines().any(|l| l.trim() == "/.incord/worktrees/") {
            if let Some(parent) = exclude.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let mut next = existing;
            if !next.is_empty() && !next.ends_with('\n') {
                next.push('\n');
            }
            next.push_str("/.incord/worktrees/\n");
            let _ = fs::write(&exclude, next);
        }
    }
}

fn slugify_branch(branch: &str) -> String {
    let mut out = String::new();
    for ch in branch.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if ch == '/' || ch == ' ' || ch == '.' {
            out.push('-');
        }
    }
    let clean = out.trim_matches('-').to_string();
    if clean.is_empty() {
        "worktree".into()
    } else {
        clean
    }
}

/// Creates a real Git worktree inside `<base_cwd>/.incord/worktrees/<slug>`.
pub fn create_git_worktree(
    base_cwd: &str,
    branch: &str,
    start_point: &str,
    use_existing: bool,
) -> Result<WorktreeInfo, String> {
    let branch_clean = branch.trim();
    if branch_clean.is_empty() {
        return Err("Enter a branch name for the new worktree.".into());
    }
    ensure_worktree_git_exclude(base_cwd);

    let wt_root = Path::new(base_cwd).join(".incord").join("worktrees");
    fs::create_dir_all(&wt_root).map_err(|e| format!("Could not create .incord/worktrees: {e}"))?;

    let base_slug = slugify_branch(branch_clean);
    let mut target = wt_root.join(&base_slug);
    let mut suffix = 2u32;
    while target.exists() {
        target = wt_root.join(format!("{base_slug}-{suffix}"));
        suffix += 1;
    }
    let target_str = target.to_string_lossy().to_string();

    if use_existing {
        run_git(base_cwd, &["worktree", "add", &target_str, branch_clean])?;
    } else {
        let base_ref = if start_point.trim().is_empty() {
            "HEAD"
        } else {
            start_point.trim()
        };
        run_git(
            base_cwd,
            &["worktree", "add", "-b", branch_clean, &target_str, base_ref],
        )?;
    }

    let copied = crate::projects::copy_worktree_includes(Path::new(base_cwd), &target);
    if copied > 0 {
        crate::app_log_line(
            "git.worktree.includes",
            &format!("copied {copied} file(s) from {base_cwd} to {target_str}"),
        );
    }

    let trees = list_git_worktrees(base_cwd);
    if let Some(found) = trees
        .into_iter()
        .find(|w| w.path.eq_ignore_ascii_case(&target_str) || w.branch == branch_clean)
    {
        Ok(found)
    } else {
        Ok(WorktreeInfo {
            path: target_str,
            branch: branch_clean.to_string(),
            is_main: false,
            ..WorktreeInfo::default()
        })
    }
}

/// Removes a linked Git worktree (never removes the main checkout).
pub fn remove_git_worktree(base_cwd: &str, wt_path: &str, force: bool) -> Result<(), String> {
    if wt_path.trim().is_empty() || wt_path.eq_ignore_ascii_case(base_cwd) {
        return Err("Cannot remove the main project checkout.".into());
    }
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(wt_path);
    run_git(base_cwd, &args)?;
    let _ = run_git(base_cwd, &["worktree", "prune"]);
    Ok(())
}

/// Merges a linked worktree branch into the main checkout and removes the worktree on success.
pub fn merge_git_worktree(base_cwd: &str, wt_path: &str, branch: &str) -> Result<String, String> {
    let branch_clean = branch.trim();
    if branch_clean.is_empty() || branch_clean.starts_with("detached@") {
        return Err("Cannot merge a detached worktree without a branch.".into());
    }
    let (dirty, changed, _, _) = count_worktree_stats(wt_path);
    if dirty {
        return Err(format!(
            "Worktree has {changed} uncommitted change(s). Commit or discard them before merging."
        ));
    }
    // Acquire the per-repository merge lock before running `git merge` on the main checkout.
    let out = crate::projects::with_repo_merge_lock(Path::new(base_cwd), || {
        run_git(base_cwd, &["merge", "--no-edit", branch_clean])
    })?;
    if let Err(err) = remove_git_worktree(base_cwd, wt_path, false) {
        crate::app_log_line(
            "git.worktree.merge_cleanup_err",
            &format!("path={wt_path} branch={branch_clean} err={err}"),
        );
    }
    Ok(if out.trim().is_empty() {
        format!("Merged {branch_clean}")
    } else {
        out.lines().next().unwrap_or("Merged").trim().to_string()
    })
}

/// Returns true if a directory/file is typically excluded by default (matching `FileTree.tsx`),
/// while ALWAYS allowing `.incord/worktrees` to stay visible.
fn is_excluded_name(rel_path: &str, name: &str) -> bool {
    let norm = rel_path.replace('\\', "/");
    if norm == ".incord"
        || norm == ".incord/worktrees"
        || norm.starts_with(".incord/worktrees/")
    {
        return false;
    }
    matches!(
        name,
        ".git"
            | "node_modules"
            | "target"
            | ".next"
            | "dist"
            | "build"
            | ".turbo"
            | ".cache"
            | "__pycache__"
            | ".venv"
            | "venv"
    )
}

fn validate_rel_subpath(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let clean = rel.trim().replace('\\', "/");
    let mut joined = root.to_path_buf();
    for comp in Path::new(&clean).components() {
        match comp {
            Component::Normal(part) => joined.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("Invalid path outside workspace root".into());
            }
        }
    }
    Ok(joined)
}

/// Lists direct children of `rel_dir` inside `root` (empty `rel_dir` = root folder).
pub fn list_dir_entries(
    root: &str,
    rel_dir: &str,
    show_excluded: bool,
) -> Result<Vec<DirEntryInfo>, String> {
    let root_path = Path::new(root);
    if root.trim().is_empty() || !root_path.is_dir() {
        return Err("Workspace folder not found".into());
    }
    let target = if rel_dir.trim().is_empty() {
        root_path.to_path_buf()
    } else {
        validate_rel_subpath(root_path, rel_dir)?
    };
    let rd = fs::read_dir(&target).map_err(|e| format!("Could not read directory: {e}"))?;
    let prefix = rel_dir.trim().replace('\\', "/");
    let mut entries = Vec::new();
    for item in rd.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if name == ".git" {
            continue;
        }
        let rel_path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let excluded = is_excluded_name(&rel_path, &name)
            || (name.starts_with('.') && name != ".incord" && name != ".env.example");
        if excluded && !show_excluded {
            continue;
        }
        let meta = item.metadata().ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let ext = if is_dir {
            String::new()
        } else {
            item.path()
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default()
        };
        entries.push(DirEntryInfo {
            rel_path,
            full_path: item.path().to_string_lossy().to_string(),
            name,
            is_dir,
            ext,
            excluded,
            size_bytes,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
    Ok(entries)
}

/// Real recursive file search by filename/relative path inside `root`.
pub fn search_project_files(
    root: &str,
    query: &str,
    show_excluded: bool,
    limit: usize,
) -> Vec<DirEntryInfo> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() || root.trim().is_empty() || !Path::new(root).is_dir() {
        return Vec::new();
    }
    let mut results = Vec::new();
    let mut stack: Vec<(PathBuf, String, usize)> = vec![(PathBuf::from(root), String::new(), 0)];
    while let Some((dir, prefix, depth)) = stack.pop() {
        if depth > 8 || results.len() >= limit {
            continue;
        }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for item in rd.flatten() {
            if results.len() >= limit {
                break;
            }
            let name = item.file_name().to_string_lossy().to_string();
            if name == ".git" {
                continue;
            }
            let rel_path = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            let excluded = is_excluded_name(&rel_path, &name);
            if excluded && !show_excluded {
                continue;
            }
            let path = item.path();
            let meta = item.metadata().ok();
            let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
            if rel_path.to_ascii_lowercase().contains(&q) {
                let ext = if is_dir {
                    String::new()
                } else {
                    path.extension()
                        .map(|e| e.to_string_lossy().to_ascii_lowercase())
                        .unwrap_or_default()
                };
                results.push(DirEntryInfo {
                    rel_path: rel_path.clone(),
                    full_path: path.to_string_lossy().to_string(),
                    name,
                    is_dir,
                    ext,
                    excluded,
                    size_bytes: meta.as_ref().map(|m| m.len()).unwrap_or(0),
                });
            }
            if is_dir && depth < 8 {
                stack.push((path, rel_path, depth + 1));
            }
        }
    }
    results.sort_by(|a, b| a.rel_path.len().cmp(&b.rel_path.len()).then(a.rel_path.cmp(&b.rel_path)));
    results
}

/// Reads a local workspace file safely for in-app preview (max `max_bytes`, binary detection).
pub fn read_file_text(root: &str, rel_path: &str, max_bytes: usize) -> Result<FilePreview, String> {
    let root_path = Path::new(root);
    let full = validate_rel_subpath(root_path, rel_path)?;
    let bytes = fs::read(&full).map_err(|e| format!("Could not read file: {e}"))?;
    let truncated = bytes.len() > max_bytes;
    let slice = if truncated { &bytes[..max_bytes] } else { &bytes[..] };
    let is_binary = slice.iter().take(4096).any(|&b| b == 0);
    if is_binary {
        return Ok(FilePreview {
            rel_path: rel_path.replace('\\', "/"),
            full_path: full.to_string_lossy().to_string(),
            content: String::new(),
            line_count: 0,
            is_binary: true,
            truncated: false,
        });
    }
    let content = String::from_utf8_lossy(slice).to_string();
    let line_count = content.lines().count();
    Ok(FilePreview {
        rel_path: rel_path.replace('\\', "/"),
        full_path: full.to_string_lossy().to_string(),
        content,
        line_count,
        is_binary: false,
        truncated,
    })
}

/// Creates a new file or folder inside `root/parent_rel`.
pub fn create_fs_entry(
    root: &str,
    parent_rel: &str,
    name: &str,
    is_dir: bool,
) -> Result<String, String> {
    let clean_name = name.trim().trim_matches('/').trim_matches('\\');
    if clean_name.is_empty() || clean_name == "." || clean_name == ".." {
        return Err("Enter a valid file or folder name.".into());
    }
    let rel = if parent_rel.trim().is_empty() {
        clean_name.replace('\\', "/")
    } else {
        format!(
            "{}/{}",
            parent_rel.trim().replace('\\', "/").trim_end_matches('/'),
            clean_name.replace('\\', "/")
        )
    };
    let full = validate_rel_subpath(Path::new(root), &rel)?;
    if full.exists() {
        return Err(format!("'{rel}' already exists."));
    }
    if is_dir {
        fs::create_dir_all(&full).map_err(|e| format!("Could not create folder: {e}"))?;
    } else {
        if let Some(p) = full.parent() {
            fs::create_dir_all(p).map_err(|e| format!("Could not create parent folder: {e}"))?;
        }
        fs::write(&full, "").map_err(|e| format!("Could not create file: {e}"))?;
    }
    Ok(rel)
}

/// Renames an entry inside `root` to `new_name` in the same parent folder.
pub fn rename_fs_entry(root: &str, rel_path: &str, new_name: &str) -> Result<String, String> {
    let clean = new_name.trim().trim_matches('/').trim_matches('\\');
    if clean.is_empty() || clean.contains('/') || clean.contains('\\') || clean == "." || clean == ".." {
        return Err("Enter a valid name without path separators.".into());
    }
    let src_rel = rel_path.replace('\\', "/");
    let dst_rel = match src_rel.rsplit_once('/') {
        Some((parent, _)) => format!("{parent}/{clean}"),
        None => clean.to_string(),
    };
    let root_p = Path::new(root);
    let src = validate_rel_subpath(root_p, &src_rel)?;
    let dst = validate_rel_subpath(root_p, &dst_rel)?;
    if dst.exists() {
        return Err(format!("'{dst_rel}' already exists."));
    }
    fs::rename(&src, &dst).map_err(|e| format!("Could not rename: {e}"))?;
    Ok(dst_rel)
}

/// Deletes a file or directory inside `root`.
pub fn delete_fs_entry(root: &str, rel_path: &str) -> Result<(), String> {
    if rel_path.trim().is_empty() {
        return Err("Cannot delete the workspace root.".into());
    }
    let full = validate_rel_subpath(Path::new(root), rel_path)?;
    if full.is_dir() {
        fs::remove_dir_all(&full).map_err(|e| format!("Could not delete folder: {e}"))
    } else {
        fs::remove_file(&full).map_err(|e| format!("Could not delete file: {e}"))
    }
}

/// Returns a map of relative path (and ancestor dirs) -> short Git status (`M`, `A`, `D`, `R`, `?`).
pub fn git_file_status_map(cwd: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Ok(raw) = run_git(cwd, &["status", "--porcelain=v1", "-uall"]) else {
        return map;
    };
    for line in raw.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = &line[..2];
        let mut path = line[3..].trim().trim_matches('"').replace('\\', "/");
        if let Some((_, dest)) = path.split_once(" -> ") {
            path = dest.trim_matches('"').to_string();
        }
        let status = if code == "??" {
            "?"
        } else if code.contains('D') {
            "D"
        } else if code.contains('A') {
            "A"
        } else if code.contains('R') {
            "R"
        } else {
            "M"
        };
        map.insert(path.clone(), status.to_string());
        // Bubble modified indicator up to ancestor directories so collapsed folders show status
        let mut cur = path.as_str();
        while let Some((parent, _)) = cur.rsplit_once('/') {
            map.entry(parent.to_string()).or_insert_with(|| status.to_string());
            cur = parent;
        }
    }
    map
}

/// Full Source Control snapshot: branch, ahead/behind, staged vs unstaged files, and recent commits.
pub fn inspect_git_changes_detailed(cwd: &str) -> GitChangesSnapshot {
    let Ok(status_raw) = run_git(cwd, &["status", "--porcelain=v1", "-b", "-uall"]) else {
        return GitChangesSnapshot::default();
    };

    let mut snap = GitChangesSnapshot {
        is_repo: true,
        ..GitChangesSnapshot::default()
    };

    if let Ok(head) = run_git(cwd, &["rev-parse", "--short", "HEAD"]) {
        snap.head = head.trim().to_string();
    }
    if let Ok(remotes) = run_git(cwd, &["remote"]) {
        snap.remote = remotes
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .map(String::from);
    }

    let staged_stats = run_git(cwd, &["diff", "--cached", "--numstat"])
        .map(|s| parse_numstat(&s))
        .unwrap_or_default();
    let unstaged_stats = run_git(cwd, &["diff", "--numstat"])
        .map(|s| parse_numstat(&s))
        .unwrap_or_default();

    let mut seen_staged = BTreeSet::new();
    let mut seen_unstaged = BTreeSet::new();

    for line in status_raw.lines() {
        if let Some(hdr) = line.strip_prefix("## ") {
            // Examples:
            //   main...origin/main [ahead 2, behind 1]
            //   feature/foo
            //   HEAD (no branch)
            let (branch_part, bracket_part) = match hdr.split_once(" [") {
                Some((left, right)) => (left.trim(), Some(right.trim_end_matches(']'))),
                None => (hdr.trim(), None),
            };
            if let Some((local, up)) = branch_part.split_once("...") {
                snap.branch = local.trim().to_string();
                snap.upstream = Some(up.trim().to_string());
            } else {
                snap.branch = branch_part
                    .strip_prefix("No commits yet on ")
                    .unwrap_or(branch_part)
                    .trim()
                    .to_string();
            }
            if let Some(br) = bracket_part {
                for tok in br.split(',') {
                    let t = tok.trim();
                    if let Some(n) = t.strip_prefix("ahead ") {
                        snap.ahead = n.trim().parse().unwrap_or(0);
                    } else if let Some(n) = t.strip_prefix("behind ") {
                        snap.behind = n.trim().parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        if line.len() < 4 {
            continue;
        }
        let bytes = line.as_bytes();
        let x = bytes[0] as char;
        let y = bytes[1] as char;
        let mut path = line[3..].trim().trim_matches('"').replace('\\', "/");
        if let Some((_, dest)) = path.split_once(" -> ") {
            path = dest.trim_matches('"').to_string();
        }
        if path.is_empty() {
            continue;
        }

        if x == '?' && y == '?' {
            if seen_unstaged.insert(path.clone()) {
                snap.unstaged.push(GitDetailedFile {
                    path,
                    status: "?".into(),
                    staged: false,
                    unstaged: true,
                    untracked: true,
                    additions: 0,
                    deletions: 0,
                });
            }
            continue;
        }

        if x != ' ' && x != '?' && seen_staged.insert(path.clone()) {
            let (add, del) = staged_stats.get(&path).copied().unwrap_or((0, 0));
            snap.total_additions += add;
            snap.total_deletions += del;
            snap.staged.push(GitDetailedFile {
                path: path.clone(),
                status: x.to_string(),
                staged: true,
                unstaged: false,
                untracked: false,
                additions: add,
                deletions: del,
            });
        }
        if y != ' ' && y != '?' && seen_unstaged.insert(path.clone()) {
            let (add, del) = unstaged_stats.get(&path).copied().unwrap_or((0, 0));
            snap.total_additions += add;
            snap.total_deletions += del;
            snap.unstaged.push(GitDetailedFile {
                path,
                status: y.to_string(),
                staged: false,
                unstaged: true,
                untracked: false,
                additions: add,
                deletions: del,
            });
        }
    }

    if let Ok(log_raw) = run_git(
        cwd,
        &[
            "log",
            "--topo-order",
            "--decorate=full",
            "--branches",
            "HEAD",
            "-n",
            "35",
            "--pretty=format:%H\x1f%h\x1f%P\x1f%D\x1f%s\x1f%an\x1f%cr",
        ],
    ) {
        for line in log_raw.lines() {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() >= 7 {
                let parents: Vec<String> = parts[2]
                    .split_whitespace()
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect();
                let (is_head, refs) = parse_git_decorations(parts[3]);
                snap.recent_commits.push(GitCommitEntry {
                    sha: parts[0].to_string(),
                    short_sha: parts[1].to_string(),
                    parents,
                    is_head,
                    refs,
                    subject: parts[4].to_string(),
                    author: parts[5].to_string(),
                    relative_time: parts[6].to_string(),
                });
            }
        }
    }

    snap
}

fn parse_git_decorations(raw: &str) -> (bool, Vec<GitRefInfo>) {
    let mut is_head = false;
    let mut refs = Vec::new();
    for token in raw.split(',') {
        let mut t = token.trim();
        if t.is_empty() {
            continue;
        }
        if t == "HEAD" {
            is_head = true;
            continue;
        }
        if let Some(rest) = t.strip_prefix("HEAD -> ") {
            is_head = true;
            t = rest.trim();
        }
        if let Some(rest) = t.strip_prefix("tag: ") {
            let clean = rest
                .trim()
                .strip_prefix("refs/tags/")
                .unwrap_or(rest.trim());
            if !clean.is_empty() {
                refs.push(GitRefInfo {
                    name: clean.to_string(),
                    kind: "tag".into(),
                });
            }
        } else if let Some(rest) = t.strip_prefix("refs/heads/") {
            refs.push(GitRefInfo {
                name: rest.to_string(),
                kind: "local".into(),
            });
        } else if let Some(rest) = t.strip_prefix("refs/remotes/") {
            if !rest.ends_with("/HEAD") {
                refs.push(GitRefInfo {
                    name: rest.to_string(),
                    kind: "remote".into(),
                });
            }
        } else if !t.ends_with("/HEAD") {
            refs.push(GitRefInfo {
                name: t.to_string(),
                kind: "local".into(),
            });
        }
    }
    (is_head, refs)
}

pub fn git_stage_file(cwd: &str, rel_path: &str) -> Result<(), String> {
    run_git(cwd, &["add", "--", rel_path]).map(|_| ())
}

pub fn git_unstage_file(cwd: &str, rel_path: &str) -> Result<(), String> {
    if run_git(cwd, &["restore", "--staged", "--", rel_path]).is_ok() {
        return Ok(());
    }
    run_git(cwd, &["reset", "HEAD", "--", rel_path]).map(|_| ())
}

pub fn git_stage_all(cwd: &str) -> Result<(), String> {
    run_git(cwd, &["add", "-A"]).map(|_| ())
}

pub fn git_unstage_all(cwd: &str) -> Result<(), String> {
    if run_git(cwd, &["restore", "--staged", "."]).is_ok() {
        return Ok(());
    }
    run_git(cwd, &["reset", "HEAD"]).map(|_| ())
}

pub fn git_discard_file(cwd: &str, rel_path: &str, untracked: bool) -> Result<(), String> {
    if untracked {
        delete_fs_entry(cwd, rel_path)
    } else {
        run_git(cwd, &["checkout", "--", rel_path]).map(|_| ())
    }
}

pub fn git_discard_all(cwd: &str) -> Result<(), String> {
    run_git(cwd, &["checkout", "--", "."])?;
    if let Err(err) = run_git(cwd, &["clean", "-fd"]) {
        crate::app_log_line(
            "git.discard_all.clean_err",
            &format!("cwd={cwd} err={err}"),
        );
    }
    Ok(())
}

pub fn git_head_message(cwd: &str) -> Result<String, String> {
    run_git(cwd, &["log", "-1", "--pretty=%B"]).map(|s| s.trim().to_string())
}

pub fn git_commit(cwd: &str, message: &str, amend: bool) -> Result<String, String> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err("Enter a commit message.".into());
    }
    let mut args = vec!["commit"];
    if amend {
        args.push("--amend");
    }
    args.push("-m");
    args.push(msg);
    run_git(cwd, &args)
}

pub fn git_pull(cwd: &str) -> Result<String, String> {
    run_git(cwd, &["pull", "--rebase=false"])
}

pub fn git_push(cwd: &str) -> Result<String, String> {
    if let Ok(out) = run_git(cwd, &["push"]) {
        return Ok(out);
    }
    let branch = run_git(cwd, &["rev-parse", "--abbrev-ref", "HEAD"])
        .unwrap_or_default()
        .trim()
        .to_string();
    if !branch.is_empty() && branch != "HEAD" {
        return run_git(cwd, &["push", "-u", "origin", &branch]);
    }
    Err("Could not push current branch.".into())
}

pub fn git_sync(cwd: &str) -> Result<String, String> {
    git_pull(cwd)?;
    git_push(cwd)
}

/// Reads real unified diff for a staged, unstaged, or untracked file.
pub fn git_file_diff(
    cwd: &str,
    rel_path: &str,
    staged: bool,
    untracked: bool,
) -> Result<String, String> {
    if untracked {
        let preview = read_file_text(cwd, rel_path, 128 * 1024)?;
        if preview.is_binary {
            return Ok(format!("Binary untracked file: {rel_path}"));
        }
        let mut diff = format!("--- /dev/null\n+++ b/{rel_path}\n@@ -0,0 +1,{} @@\n", preview.line_count);
        for line in preview.content.lines() {
            diff.push('+');
            diff.push_str(line);
            diff.push('\n');
        }
        return Ok(diff);
    }
    let args = if staged {
        vec!["diff", "--cached", "--", rel_path]
    } else {
        vec!["diff", "--", rel_path]
    };
    let out = run_git(cwd, &args)?;
    if out.trim().is_empty() {
        Ok(format!("No textual diff for {rel_path}"))
    } else {
        Ok(out)
    }
}

/// Reads real `git show` patch for a commit SHA.
pub fn git_commit_diff(cwd: &str, sha: &str) -> Result<String, String> {
    run_git(cwd, &["show", "--stat", "--patch", "--max-count=1", sha])
}

/// Stashes tracked & untracked working tree changes (`git stash push -u`).
pub fn git_stash_push(cwd: &str) -> Result<String, String> {
    run_git(cwd, &["stash", "push", "-u", "-m", "Watchman stash"])
}

/// Applies and drops the newest stash entry (`git stash pop`).
pub fn git_stash_pop(cwd: &str) -> Result<String, String> {
    run_git(cwd, &["stash", "pop"])
}

/// Reads real `git blame` annotations for a file path.
pub fn git_blame_file(cwd: &str, rel_path: &str) -> Result<String, String> {
    let out = run_git(cwd, &["blame", "--date=short", "--", rel_path])?;
    if out.trim().is_empty() {
        Ok(format!("No blame lines available for {rel_path}"))
    } else {
        Ok(out)
    }
}

/// Cherry-picks a commit SHA onto the current branch (`git cherry-pick <sha>`).
pub fn git_cherry_pick(cwd: &str, sha: &str) -> Result<String, String> {
    run_git(cwd, &["cherry-pick", sha])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_branch_produces_safe_folder_name() {
        assert_eq!(slugify_branch("fix/agy-rewriter"), "fix-agy-rewriter");
        assert_eq!(slugify_branch("feature/v2.0 alpha"), "feature-v2-0-alpha");
        assert_eq!(slugify_branch("///"), "worktree");
    }

    #[test]
    fn validate_rel_subpath_blocks_traversal() {
        let root = Path::new("D:/tmp/proj");
        assert!(validate_rel_subpath(root, "../secret").is_err());
        assert!(validate_rel_subpath(root, "src/main.rs").is_ok());
    }

    #[test]
    fn excluded_rules_keep_incord_worktrees_visible() {
        assert!(!is_excluded_name(".incord", ".incord"));
        assert!(!is_excluded_name(".incord/worktrees", "worktrees"));
        assert!(!is_excluded_name(".incord/worktrees/feat-a", "feat-a"));
        assert!(is_excluded_name("node_modules", "node_modules"));
        assert!(is_excluded_name("target", "target"));
    }
}
