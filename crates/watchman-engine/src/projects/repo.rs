//! Git remote repository metadata parser (`projects/project_repo.rs`) & recent project folder
//! discovery (`projects/project_places.rs`).

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoRemoteInfo {
    pub host: String,
    pub owner: String,
    pub repo: String,
    pub web_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectPlace {
    pub name: String,
    pub path: String,
    pub has_git: bool,
}

/// Parses HTTPS (`https://github.com/org/repo.git`) or SSH (`git@github.com:org/repo.git`) remotes.
pub fn parse_git_remote_url(raw: &str) -> Option<RepoRemoteInfo> {
    let trimmed = raw.trim().trim_end_matches(".git");
    let (host, rest) = if let Some(after) = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
    {
        let (h, r) = after.split_once('/')?;
        let clean_host = h.rsplit('@').next().unwrap_or(h);
        (clean_host, r)
    } else {
        let after = trimmed.strip_prefix("git@")?;
        after.split_once(':')?
    };
    let mut segs = rest.split('/').filter(|s| !s.is_empty());
    let owner = segs.next()?;
    let repo = segs.next()?;
    Some(RepoRemoteInfo {
        host: host.to_ascii_lowercase(),
        owner: owner.to_string(),
        repo: repo.to_string(),
        web_url: format!("https://{}/{owner}/{repo}", host.to_ascii_lowercase()),
    })
}

/// Reads `git remote get-url origin` for `cwd` and returns parsed remote metadata.
pub fn inspect_project_remote(cwd: &str) -> Option<RepoRemoteInfo> {
    if cwd.trim().is_empty() || !Path::new(cwd).is_dir() {
        return None;
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args(["remote", "get-url", "origin"])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    parse_git_remote_url(&String::from_utf8_lossy(&out.stdout))
}

/// Scans standard developer roots (`~/Projects`, `~/Code`, `~/dev`, `~/Documents/GitHub`) for git repos.
pub fn discover_recent_project_places(limit: usize) -> Vec<ProjectPlace> {
    let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    else {
        return Vec::new();
    };
    let roots = [
        home.join("Projects"),
        home.join("Code"),
        home.join("dev"),
        home.join("Documents").join("GitHub"),
    ];
    let mut out = Vec::new();
    for root in roots {
        let Ok(rd) = fs::read_dir(&root) else { continue };
        for entry in rd.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let has_git = p.join(".git").exists();
            if has_git {
                out.push(ProjectPlace {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: p.to_string_lossy().into_owned(),
                    has_git,
                });
            }
            if out.len() >= limit.clamp(1, 100) {
                return out;
            }
        }
    }
    out
}

/// Result of ensuring a project folder is a git repository with a first/baseline commit
/// (`projectRepository.ts` + `project_repo.rs` 1:1).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RepoEnsureOutcome {
    Ready,
    LeftAlone(&'static str),
    Committed {
        initialised: bool,
        gitignore_added: bool,
        kept_out: Vec<String>,
        secrets_left_out: Vec<String>,
    },
    Refused {
        files: Vec<String>,
        message: String,
    },
    Failed(String),
}

const DEFAULT_GITIGNORE: &str = "\
# Dependencies & build artifacts
node_modules/
target/
dist/
build/
.next/
.nuxt/
__pycache__/
*.pyc
.venv/
venv/

# Secrets & local env
.env
.env.*
!.env.example

# OS & editor files
.DS_Store
Thumbs.db
*.log
";

fn run_git_quiet(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("git {}: {e}", args.first().copied().unwrap_or("")))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Err(if !err.is_empty() { err } else { stdout })
    }
}

fn has_git_commit(cwd: &Path) -> bool {
    run_git_quiet(cwd, &["rev-parse", "--verify", "HEAD"]).is_ok()
}

fn is_inside_parent_repo(cwd: &Path) -> bool {
    if cwd.join(".git").exists() {
        return false;
    }
    run_git_quiet(cwd, &["rev-parse", "--is-inside-work-tree"])
        .map(|s| s == "true")
        .unwrap_or(false)
}

fn holds_child_repositories(cwd: &Path) -> bool {
    let Ok(rd) = fs::read_dir(cwd) else {
        return false;
    };
    let mut child_repos = 0usize;
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() && p.join(".git").exists() {
            child_repos += 1;
            if child_repos >= 2 {
                return true;
            }
        }
    }
    false
}

/// Ensures `cwd` is a git repository with a commit (`projectRepository.ts::ensureProjectRepository`).
/// - No `.git`: runs `git init -b main`, writes default `.gitignore` if missing, stages (< 10 MB),
///   scans staged files via `POST /v1/memory/guard/commit-scan`, adopts staged baseline via
///   `POST /v1/memory/guard/baseline/adopt` (`staged: true`), and commits.
/// - With `baseline = true` (before Orchestration Go): commits uncommitted/untracked files as a
///   safe run baseline, leaving out any files holding unmovable secrets rather than blocking Go.
pub fn ensure_project_repository(cwd: &str, baseline: bool) -> RepoEnsureOutcome {
    use serde_json::{Value, json};
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};

    static IN_FLIGHT: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return RepoEnsureOutcome::LeftAlone("not-a-folder");
    }
    let path = Path::new(trimmed);
    if !path.is_dir() {
        return RepoEnsureOutcome::LeftAlone("not-a-folder");
    }
    if crate::memory_engine::is_refused_project_folder(trimmed).is_some() {
        return RepoEnsureOutcome::LeftAlone("not-a-folder");
    }
    if is_inside_parent_repo(path) {
        return RepoEnsureOutcome::LeftAlone("inside-repo");
    }
    if !path.join(".git").exists() && holds_child_repositories(path) {
        return RepoEnsureOutcome::LeftAlone("holds-repositories");
    }

    let lock_key = format!("{}:{trimmed}", if baseline { "baseline" } else { "first" });
    let set = IN_FLIGHT.get_or_init(|| Mutex::new(HashSet::new()));
    {
        let mut g = set.lock().unwrap_or_else(|e| e.into_inner());
        if !g.insert(lock_key.clone()) {
            return RepoEnsureOutcome::Ready;
        }
    }
    struct Guard<'a>(&'a Mutex<HashSet<String>>, String);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.1);
        }
    }
    let _guard = Guard(set, lock_key);

    let mut initialised = false;
    let mut gitignore_added = false;
    if !path.join(".git").exists() {
        if let Err(e) = run_git_quiet(path, &["init", "-b", "main"])
            .or_else(|_| run_git_quiet(path, &["init"]))
        {
            return RepoEnsureOutcome::Failed(format!("Could not initialise git repository: {e}"));
        }
        initialised = true;
    }
    let already_has_commit = has_git_commit(path);
    if already_has_commit && !baseline {
        return RepoEnsureOutcome::Ready;
    }
    let gi = path.join(".gitignore");
    if !gi.exists() && initialised && fs::write(&gi, DEFAULT_GITIGNORE).is_ok() {
        gitignore_added = true;
    }

    // Check if there is anything to stage/commit
    if let Ok(status) = run_git_quiet(path, &["status", "--porcelain"])
        && status.trim().is_empty()
        && already_has_commit
    {
        return RepoEnsureOutcome::Ready;
    }

    if let Err(e) = run_git_quiet(path, &["add", "-A"]) {
        return RepoEnsureOutcome::Failed(format!("Could not stage project files: {e}"));
    }

    // Leave out files >= 10 MB from the first/baseline commit
    const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
    let mut kept_out = Vec::new();
    if let Ok(staged_list) = run_git_quiet(path, &["diff", "--cached", "--name-only"]) {
        for rel in staged_list.lines().map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(meta) = fs::metadata(path.join(rel))
                && meta.len() >= MAX_FILE_BYTES
            {
                let _ = run_git_quiet(path, &["reset", "--", rel]);
                kept_out.push(rel.to_string());
            }
        }
    }

    // If nothing remains staged after exclusions, return Ready
    if let Ok(remaining) = run_git_quiet(path, &["diff", "--cached", "--name-only"])
        && remaining.trim().is_empty()
    {
        if already_has_commit {
            return RepoEnsureOutcome::Ready;
        }
        // Empty new project: create initial empty commit so worktrees work
        let _ = run_git_quiet(
            path,
            &[
                "-c",
                "user.name=Watchman",
                "-c",
                "user.email=watchman@local",
                "commit",
                "--allow-empty",
                "-m",
                "Initial commit",
            ],
        );
        return RepoEnsureOutcome::Committed {
            initialised,
            gitignore_added,
            kept_out,
            secrets_left_out: Vec::new(),
        };
    }

    // Engine secret scan (`POST /v1/memory/guard/commit-scan`)
    let client = crate::client_with_timeout(120_000);
    let tok = crate::read_owner_token();
    let scan_res = crate::post_json(
        &client,
        &crate::engine_api::guard::commit_scan(),
        json!({ "cwd": trimmed }),
        tok.as_deref(),
    );
    let (secrets, mut scanned) = match scan_res {
        Ok(body) => {
            let files: Vec<String> = body
                .get("files")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default();
            let staged: Vec<Value> = body
                .get("staged")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            (files, staged)
        }
        Err(err) => {
            // B9 (`projectRepository.ts:214-240`): NEVER commit unscanned files when commit-scan fails!
            let _ = run_git_quiet(path, &["reset"]);
            return RepoEnsureOutcome::Failed(format!(
                "Could not run commit secret scan before creating the baseline commit: {err}"
            ));
        }
    };

    let mut secrets_left_out = Vec::new();
    if !secrets.is_empty() {
        if !baseline {
            let _ = run_git_quiet(path, &["reset"]);
            let shown = secrets.iter().take(5).cloned().collect::<Vec<_>>().join(", ");
            return RepoEnsureOutcome::Refused {
                files: secrets,
                message: format!(
                    "The first commit was not made: {shown} looks like it holds a secret. Move it to Settings › Secrets or add it to .gitignore."
                ),
            };
        }
        for sec in &secrets {
            let _ = run_git_quiet(path, &["reset", "--", sec]);
        }
        secrets_left_out = secrets;
        scanned.retain(|item| {
            item.get("path")
                .and_then(Value::as_str)
                .map(|p| !secrets_left_out.iter().any(|s| s == p))
                .unwrap_or(true)
        });
        if scanned.is_empty() {
            let _ = run_git_quiet(path, &["reset"]);
            let shown = secrets_left_out
                .iter()
                .take(5)
                .cloned()
                .collect::<Vec<_>>()
                .join(", ");
            return RepoEnsureOutcome::Refused {
                files: secrets_left_out,
                message: format!(
                    "The baseline commit was not made: {shown} looks like it holds a secret and nothing else remained to commit. Move it to Settings › Secrets or add it to .gitignore."
                ),
            };
        }
    }

    // Adopt staged starting point (`POST /v1/memory/guard/baseline/adopt` with `staged: true`)
    // B9 (`projectRepository.ts:260-305`): honor adoption errors & owner-card `asked` wait!
    match crate::post_json(
        &client,
        &crate::engine_api::guard::baseline_adopt(),
        json!({
            "items": [{
                "path": trimmed,
                "staged": true,
                "expect": scanned,
            }],
            "allow_secrets": [],
        }),
        tok.as_deref(),
    ) {
        Ok(adopted) => {
            if adopted.get("asked").and_then(Value::as_bool) == Some(true)
                && let Some(card_tok) = adopted
                    .get("card")
                    .or_else(|| adopted.get("token"))
                    .or_else(|| adopted.get("card_token"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
            {
                let verdict = crate::agents::await_proxy_verdict(card_tok, 180);
                if verdict
                    .ok()
                    .flatten()
                    .and_then(|v| crate::agents::proxy_verdict_decision(&v.verb))
                    != Some("allow")
                {
                    let _ = run_git_quiet(path, &["reset"]);
                    return RepoEnsureOutcome::Refused {
                        files: secrets_left_out,
                        message: "Baseline adoption was declined or timed out on the Owner Console."
                            .into(),
                    };
                }
            }
        }
        Err(err) => {
            let _ = run_git_quiet(path, &["reset"]);
            return RepoEnsureOutcome::Failed(format!(
                "Guard baseline adoption failed before commit: {err}"
            ));
        }
    }

    let msg = if baseline && already_has_commit {
        "Orchestration baseline"
    } else {
        "Initial commit"
    };
    let commit_res = run_git_quiet(path, &["commit", "-m", msg]).or_else(|_| {
        run_git_quiet(
            path,
            &[
                "-c",
                "user.name=Watchman",
                "-c",
                "user.email=watchman@local",
                "commit",
                "-m",
                msg,
            ],
        )
    });
    match commit_res {
        Ok(_) => RepoEnsureOutcome::Committed {
            initialised,
            gitignore_added,
            kept_out,
            secrets_left_out,
        },
        Err(e) => {
            let _ = run_git_quiet(path, &["reset"]);
            RepoEnsureOutcome::Failed(format!("Commit failed: {e}"))
        }
    }
}

/// Automatically imports `.env*` secrets into Vault once per project folder per session
/// (`projectRepository.ts::syncProjectEnvSecretsOnce`, non-destructive).
pub fn sync_project_env_secrets_once(cwd: &str) -> usize {
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};

    static SYNCED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let trimmed = cwd.trim();
    if trimmed.is_empty() || crate::memory_engine::is_refused_project_folder(trimmed).is_some() {
        return 0;
    }
    let key = trimmed.replace('\\', "/").trim_end_matches('/').to_ascii_lowercase();
    let set = SYNCED.get_or_init(|| Mutex::new(HashSet::new()));
    if !set.lock().unwrap_or_else(|e| e.into_inner()).insert(key) {
        return 0;
    }
    crate::projects::import_project_env_files(trimmed, false, true)
        .map(|r| r.imported)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_and_ssh_git_remotes() {
        let a = parse_git_remote_url("https://github.com/incord/watchman.git").unwrap();
        assert_eq!(a.host, "github.com");
        assert_eq!(a.owner, "incord");
        assert_eq!(a.repo, "watchman");
        assert_eq!(a.web_url, "https://github.com/incord/watchman");

        let b = parse_git_remote_url("git@gitlab.com:team/app.git").unwrap();
        assert_eq!(b.host, "gitlab.com");
        assert_eq!(b.owner, "team");
        assert_eq!(b.repo, "app");
    }
}
