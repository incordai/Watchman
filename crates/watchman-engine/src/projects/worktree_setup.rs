//! Safe `.worktreeinclude` copy helper (`projects/worktree_include.rs` & `worktree_setup.rs` port).
//! Copies listed relative files from main checkout to new worktree; refuses path traversal.

#![deny(unsafe_code)]

// Standard library imports for worktree file copying, merge locks, and Cargo coordination.
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

fn is_safe_rel(rel: &str) -> bool {
    let p = Path::new(rel);
    !rel.is_empty()
        && !p.is_absolute()
        && p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

/// Reads `.worktreeinclude` (or `.incord/worktreeinclude`) patterns from `main_root`.
pub fn read_worktree_include_list(main_root: &Path) -> Vec<String> {
    for rel in [".incord/worktreeinclude", ".worktreeinclude"] {
        let p = main_root.join(rel);
        if let Ok(raw) = fs::read_to_string(p) {
            return raw
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#') && is_safe_rel(l))
                .map(String::from)
                .collect();
        }
    }
    Vec::new()
}

/// Copies listed files from `main_root` into `worktree_root`, returning copied file count.
pub fn copy_worktree_includes(main_root: &Path, worktree_root: &Path) -> usize {
    let mut copied = 0usize;
    for rel in read_worktree_include_list(main_root) {
        let src = main_root.join(&rel);
        let dst = worktree_root.join(&rel);
        if !src.is_file() || dst.exists() {
            continue;
        }
        if let Some(parent) = dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::copy(&src, &dst).is_ok() {
            copied += 1;
        }
    }
    copied
}

/// Links heavy dependency caches (`node_modules`, `.venv`, `venv`) from `main_root` into
/// `worktree_root` without copying gigabytes (Windows NTFS junction / Unix symlink, `GAP-P1-11`).
pub fn link_worktree_dependencies(main_root: &Path, worktree_root: &Path) -> usize {
    let mut linked = 0usize;
    for dir_name in ["node_modules", ".venv", "venv"] {
        let src = main_root.join(dir_name);
        let dst = worktree_root.join(dir_name);
        if !src.is_dir() || dst.exists() {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // Pass paths exclusively via env vars so `&`, `%VAR%`, and quotes cannot inject shell commands.
            let status = std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "New-Item -ItemType Junction -Path $env:WM_JUNC_DST -Target $env:WM_JUNC_SRC | Out-Null",
                ])
                .env("WM_JUNC_DST", &dst)
                .env("WM_JUNC_SRC", &src)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(0x0800_0000)
                .status();
            if status.is_ok_and(|s| s.success()) {
                linked += 1;
            }
        }
        #[cfg(unix)]
        {
            if std::os::unix::fs::symlink(&src, &dst).is_ok() {
                linked += 1;
            }
        }
    }
    linked
}

/// Global registry of per-repository in-process merge mutexes so concurrent workers never race
/// `git merge` inside the same main checkout.
/// Topic: orchestration worktree
fn repo_merge_mutexes() -> &'static Mutex<HashMap<String, Arc<Mutex<()>>>> {
    static MAP: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Serializes git worktree merges/rebases per repository using both an in-process mutex and an
/// atomic `<repo>/.git/watchman-merge.lock` file (with stale-lock recovery after 10 minutes).
/// Topic: orchestration worktree
pub fn with_repo_merge_lock<T>(
    repo_root: &Path,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let key = fs::canonicalize(repo_root)
        .unwrap_or_else(|_| repo_root.to_path_buf())
        .to_string_lossy()
        .to_ascii_lowercase();
    let mu = {
        let mut map = repo_merge_mutexes()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _inproc = mu.lock().unwrap_or_else(|e| e.into_inner());

    // Acquire a cross-process atomic lockfile inside `.git/` when `repo_root/.git` is a directory.
    let git_dir = repo_root.join(".git");
    let lock_path = git_dir.is_dir().then(|| git_dir.join("watchman-merge.lock"));
    let mut created_lock: Option<PathBuf> = None;
    if let Some(ref lp) = lock_path {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            match OpenOptions::new().write(true).create_new(true).open(lp) {
                Ok(mut file) => {
                    let _ = writeln!(file, "pid={}", std::process::id());
                    created_lock = Some(lp.clone());
                    break;
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    // Recover stale lockfiles left by crashed processes older than 10 minutes.
                    let stale = fs::metadata(lp)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|mt| SystemTime::now().duration_since(mt).ok())
                        .is_some_and(|age| age > Duration::from_secs(600));
                    if stale {
                        let _ = fs::remove_file(lp);
                        continue;
                    }
                    if Instant::now() >= deadline {
                        return Err(format!(
                            "Timed out waiting for another git merge on `{}` (lock: {}).",
                            repo_root.display(),
                            lp.display()
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(80));
                }
                Err(_) => break,
            }
        }
    }

    let res = f();
    if let Some(lp) = created_lock {
        let _ = fs::remove_file(lp);
    }
    res
}

/// Computes a safe per-worker `CARGO_BUILD_JOBS` budget so parallel Rust workers and background
/// Insi checks share host CPU/RAM without thrashing.
/// Topic: build coordination
pub fn coordinated_cargo_jobs(active_workers: usize) -> usize {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let divisor = active_workers.max(2);
    (cores / divisor).clamp(1, 4)
}

/// Returns a shared worktree Cargo target directory (`<main_root>/.incord/temp/shared-cargo-target`)
/// when `main_root` is a Rust workspace, ensuring `.incord/temp/.gitignore` keeps it untracked.
/// Topic: build coordination
pub fn shared_worktree_cargo_target_dir(main_root: &Path) -> Option<PathBuf> {
    if !main_root.join("Cargo.toml").is_file() {
        return None;
    }
    let temp_root = main_root.join(".incord").join("temp");
    let target_dir = temp_root.join("shared-cargo-target");
    fs::create_dir_all(&target_dir).ok()?;
    let gi = temp_root.join(".gitignore");
    if !gi.exists() {
        let _ = fs::write(&gi, "*\n!.gitignore\n");
    }
    Some(target_dir)
}

/// Detects `sccache` on `PATH` without spawning a subprocess.
/// Topic: build coordination
pub fn detect_sccache_on_path() -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in if cfg!(windows) {
            &["sccache.exe", "sccache"][..]
        } else {
            &["sccache"][..]
        } {
            let cand = dir.join(name);
            if cand.is_file() {
                return Some(cand.to_string_lossy().into_owned());
            }
        }
    }
    None
}

/// Copies uncommitted modified and untracked project files from `main_root` into a newly created
/// `worktree_root` (excluding `.incord/`, `target/`, `node_modules/`, `.venv/`, symlinks, and files
/// over 8 MiB) so downstream orchestrator workers inherit accepted uncommitted edits from prior tasks.
/// Topic: orchestration worktree
pub fn sync_dirty_main_files_to_worktree(
    main_root: &Path,
    worktree_root: &Path,
) -> Result<usize, String> {
    const MAX_SYNC_BYTES: u64 = 8 * 1024 * 1024;
    let mut cmd = std::process::Command::new("git");
    cmd.args(["status", "--porcelain", "-z", "-uall"])
        .current_dir(main_root);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("git status failed in {}: {e}", main_root.display()))?;
    if !out.status.success() {
        return Ok(0);
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let mut parts = raw.split('\0').peekable();
    let mut copied = 0usize;
    while let Some(entry) = parts.next() {
        if entry.len() < 4 {
            continue;
        }
        let xy = &entry[..2];
        let rel = &entry[3..];
        if xy.contains('R') || xy.contains('C') {
            let _ = parts.next();
        }
        if !is_safe_rel(rel) {
            continue;
        }
        let norm_rel = rel.replace('\\', "/");
        if norm_rel.starts_with(".incord/")
            || norm_rel.starts_with(".git/")
            || norm_rel.starts_with("target/")
            || norm_rel.starts_with("node_modules/")
            || norm_rel.starts_with(".venv/")
            || norm_rel.starts_with("venv/")
        {
            continue;
        }
        let src = main_root.join(rel);
        let dst = worktree_root.join(rel);
        let Ok(meta) = fs::symlink_metadata(&src) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_SYNC_BYTES {
            continue;
        }
        if let Some(parent) = dst.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::copy(&src, &dst).is_ok() {
            copied += 1;
        }
    }
    Ok(copied)
}

/// Builds coordinated Cargo build environment overrides (`CARGO_TARGET_DIR`, `CARGO_BUILD_JOBS`,
/// and optional `RUSTC_WRAPPER=sccache`) for worktree workers in Rust repositories.
/// Topic: build coordination
pub fn coordinated_cargo_env(main_root: &Path, active_workers: usize) -> Vec<(String, String)> {
    let Some(target_dir) = shared_worktree_cargo_target_dir(main_root) else {
        return Vec::new();
    };
    let mut env = vec![
        (
            "CARGO_TARGET_DIR".to_string(),
            target_dir.to_string_lossy().into_owned(),
        ),
        (
            "CARGO_BUILD_JOBS".to_string(),
            coordinated_cargo_jobs(active_workers).to_string(),
        ),
    ];
    if std::env::var_os("RUSTC_WRAPPER").is_none()
        && let Some(sccache) = detect_sccache_on_path()
    {
        env.push(("RUSTC_WRAPPER".to_string(), sccache));
    }
    env
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_safe_worktree_includes_and_ignores_traversal() {
        let base = std::env::temp_dir().join(format!("watchman-wtinc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let main = base.join("main");
        let wt = base.join("wt");
        fs::create_dir_all(&main).unwrap();
        fs::create_dir_all(&wt).unwrap();
        fs::write(main.join(".env.local"), "A=1").unwrap();
        fs::write(main.join(".worktreeinclude"), "# comment\n.env.local\n../escape\n").unwrap();
        let n = copy_worktree_includes(&main, &wt);
        assert_eq!(n, 1);
        assert_eq!(fs::read_to_string(wt.join(".env.local")).unwrap(), "A=1");

        fs::create_dir_all(main.join("node_modules/pkg")).unwrap();
        fs::write(main.join("node_modules/pkg/index.js"), "module.exports = 1;").unwrap();
        let linked = link_worktree_dependencies(&main, &wt);
        assert_eq!(linked, 1);
        assert!(wt.join("node_modules/pkg/index.js").is_file());
        let _ = fs::remove_dir_all(&base);
    }

    /// Verifies the atomic merge lock cleans up and Rust worktrees receive shared target + jobs env.
    /// Topic: tests
    #[test]
    fn repo_merge_lock_cleans_up_and_cargo_env_coordinates_rust_workspaces() {
        let base = std::env::temp_dir().join(format!("watchman-coord-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join(".git")).unwrap();
        fs::write(base.join("Cargo.toml"), "[workspace]\nmembers = []\n").unwrap();

        let ran = with_repo_merge_lock(&base, || {
            assert!(base.join(".git").join("watchman-merge.lock").is_file());
            Ok(42usize)
        })
        .unwrap();
        assert_eq!(ran, 42);
        assert!(!base.join(".git").join("watchman-merge.lock").exists());

        let env = coordinated_cargo_env(&base, 3);
        assert!(env.iter().any(|(k, v)| k == "CARGO_TARGET_DIR" && v.contains("shared-cargo-target")));
        assert!(env.iter().any(|(k, v)| k == "CARGO_BUILD_JOBS" && !v.is_empty()));
        assert!(base.join(".incord/temp/.gitignore").is_file());
        let _ = fs::remove_dir_all(&base);
    }

    /// Verifies uncommitted accepted files in main propagate into newly spawned downstream worktrees
    /// while `.incord/` scratch files remain excluded.
    /// Topic: tests
    #[test]
    fn syncs_dirty_main_files_into_downstream_worktree_skipping_incord() {
        let base = std::env::temp_dir().join(format!("watchman-wtsync-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let main = base.join("main");
        let wt = base.join("wt");
        fs::create_dir_all(main.join("docs")).unwrap();
        fs::create_dir_all(main.join(".incord/tasks")).unwrap();
        fs::create_dir_all(&wt).unwrap();

        let git = |args: &[&str]| {
            let st = std::process::Command::new("git")
                .args(args)
                .current_dir(&main)
                .status()
                .unwrap();
            assert!(st.success(), "git {args:?} failed");
        };
        git(&["init", "-q"]);
        git(&["config", "user.name", "test"]);
        git(&["config", "user.email", "test@local"]);
        fs::write(main.join("README.md"), "# initial\n").unwrap();
        git(&["add", "README.md"]);
        git(&["commit", "-q", "-m", "init"]);

        // Simulate Task 0 integrated uncommitted files on main + internal .incord state.
        fs::write(main.join("README.md"), "# updated by task 0\n").unwrap();
        fs::write(main.join("docs/CONVENTIONS.md"), "## Index\n").unwrap();
        fs::write(main.join(".incord/tasks/internal.json"), "{}").unwrap();

        let copied = sync_dirty_main_files_to_worktree(&main, &wt).unwrap();
        assert_eq!(copied, 2);
        assert_eq!(
            fs::read_to_string(wt.join("README.md")).unwrap(),
            "# updated by task 0\n"
        );
        assert_eq!(
            fs::read_to_string(wt.join("docs/CONVENTIONS.md")).unwrap(),
            "## Index\n"
        );
        assert!(!wt.join(".incord/tasks/internal.json").exists());
        let _ = fs::remove_dir_all(&base);
    }
}
