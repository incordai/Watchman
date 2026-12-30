//! Real Windows `insbx` OS Sandbox Runtime & Worker Scratch Isolation.
//!
//! 1:1 pure-Rust (`#![forbid(unsafe_code)]`) port of:
//! - `D:\Projects\watchman\src-tauri\src\agents\sandbox_pool.rs`
//! - `D:\Projects\watchman\src-tauri\src\harness\launch_cmd.rs`
//!
//! Zero false positives: `sandbox_pool_available()` runs `insbx check -w <temp_dir>`
//! and verifies the `filesystem:` line reports a `run-pool account` WITHOUT
//! `"Users or Everyone may"`.

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use crate::providers::registry::user_home;

const POOL_SIZE: &str = "4";
const AGY_FILE_MODE_KEY: &str = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";
const AGY_FILE_MODE_VAL: &str = "1";
const INCODE_HOST_ENV: &str = "INCODE_HOST";
const INCODE_HOST_WATCHMAN: &str = "watchman";
const INCODE_SANDBOX_ENGINE_ENV: &str = "INCODE_SANDBOX_ENGINE";

static SETTING_UP: AtomicBool = AtomicBool::new(false);
static WORKER_SCRATCH_DIRS: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();

fn worker_scratch_dirs() -> &'static Mutex<HashMap<String, PathBuf>> {
    WORKER_SCRATCH_DIRS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Resolves the `insbx` binary in exact priority order:
/// 1. beside `std::env::current_exe()`
/// 2. `PATH`
/// 3. `%LOCALAPPDATA%\incode\bin\insbx.exe`
/// 4. `~/.incode/bin/insbx.exe`
/// 5. `~/.incord/bin/insbx.exe`
pub fn resolve_insbx() -> Option<PathBuf> {
    let exe = format!("insbx{}", std::env::consts::EXE_SUFFIX);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        candidates.push(dir.join(&exe));
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(&exe);
            if p.is_file() {
                candidates.push(p);
                break;
            }
        }
    }

    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("incode")
                .join("bin")
                .join("insbx.exe"),
        );
    }

    if let Some(home) = user_home() {
        candidates.push(home.join(".incode").join("bin").join("insbx.exe"));
        candidates.push(home.join(".incord").join("bin").join("insbx.exe"));
    }

    candidates.into_iter().find(|p| p.is_file())
}

/// Parses `insbx check` stdout: returns `true` ONLY when a line starting with `"filesystem:"`
/// reports `"run-pool account"` AND does NOT warn `"Users or Everyone may"`.
pub fn parse_insbx_pool_line(report: &str) -> bool {
    report.lines().any(|line| {
        let trimmed = line.trim_start();
        trimmed.starts_with("filesystem:")
            && trimmed.contains("run-pool account")
            && !trimmed.contains("Users or Everyone may")
    })
}

/// True ONLY on Windows when `insbx` is installed AND `insbx check -w <temp_dir>` confirms
/// a confined run-pool account that cannot write where Users or Everyone may.
pub fn sandbox_pool_available() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let Some(insbx) = resolve_insbx() else {
        return false;
    };
    let dir = std::env::temp_dir();
    let mut cmd = Command::new(insbx);
    cmd.args(["check", "-w"])
        .arg(&dir)
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut cmd);
    cmd.output()
        .map(|o| parse_insbx_pool_line(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or(false)
}

/// True on Windows when the `insbx` binary is present and can be initialized with UAC setup.
pub fn sandbox_pool_can_set_up() -> bool {
    cfg!(windows) && resolve_insbx().is_some()
}

/// Real zero-false-positive detection: `(can_set_up, ready)`.
pub fn detect_windows_sandbox_real() -> (bool, bool) {
    (sandbox_pool_can_set_up(), sandbox_pool_available())
}

struct SetupGuard;

impl Drop for SetupGuard {
    fn drop(&mut self) {
        SETTING_UP.store(false, Ordering::SeqCst);
    }
}

fn last_non_empty_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join(" | ")
}

#[cfg(any(windows, test))]
fn build_setup_cmd_argument_list(insbx: &Path, log: &Path) -> String {
    format!(
        "/c \"\"{}\" setup-windows --pool {POOL_SIZE} > \"{}\" 2>&1\"",
        insbx.display(),
        log.display()
    )
}

#[cfg(any(windows, test))]
fn ps_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Single-flight guarded pure-Rust UAC elevation for `insbx setup-windows --pool 4`.
/// Returns `Ok("ready")`, `Ok("declined")`, or `Err(detail)`.
pub fn run_windows_sandbox_setup() -> Result<String, String> {
    if SETTING_UP.swap(true, Ordering::SeqCst) {
        return Err("The sandbox is already being set up.".into());
    }
    let _guard = SetupGuard;

    #[cfg(not(windows))]
    {
        Err("The sandbox run pool is for Windows; on this system agy asks before its edits.".into())
    }

    #[cfg(windows)]
    {
        let Some(insbx) = resolve_insbx() else {
            return Err("Watchman's sandbox (insbx) is missing from this install.".into());
        };
        let log = std::env::temp_dir().join("watchman-sandbox-setup.log");
        let _ = fs::remove_file(&log);
        let arg_list = build_setup_cmd_argument_list(&insbx, &log);
        let ps_cmd = format!(
            "$ErrorActionPreference = 'Stop'; \
             try {{ \
               $p = Start-Process cmd.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList {}; \
               Write-Output (\"EXIT:\" + $p.ExitCode) \
             }} catch {{ \
               $msg = $_.Exception.Message; \
               if ($msg -match 'cancel|denied|1223') {{ Write-Output 'DECLINED'; exit 0 }} \
               Write-Error $msg; exit 1 \
             }}",
            ps_single_quote(&arg_list)
        );

        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &ps_cmd])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        hide_window(&mut cmd);

        let out = cmd
            .output()
            .map_err(|e| format!("Windows could not start the sandbox setup: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);

        if stdout.lines().any(|l| l.trim() == "DECLINED")
            || stderr.to_ascii_lowercase().contains("canceled by the user")
            || stderr.to_ascii_lowercase().contains("cancelled by the user")
        {
            crate::app::app_log_line("sandbox.setup", "outcome=declined");
            return Ok("declined".into());
        }

        if sandbox_pool_available() {
            crate::app::app_log_line("sandbox.setup", "outcome=ready");
            return Ok("ready".into());
        }

        let tail = fs::read_to_string(&log)
            .map(|t| last_non_empty_lines(&t, 6))
            .unwrap_or_default();
        let detail = if !tail.is_empty() {
            format!(
                "Sandbox setup ended but the run pool is not ready. {tail} (full log: {})",
                log.display()
            )
        } else if !stderr.trim().is_empty() {
            format!(
                "Sandbox setup failed: {} (full log: {})",
                last_non_empty_lines(&stderr, 4),
                log.display()
            )
        } else {
            format!(
                "Sandbox setup ended without readying the run pool (full log: {}).",
                log.display()
            )
        };
        crate::app::app_log_line("sandbox.setup", &format!("outcome=failed detail={detail}"));
        Err(detail)
    }
}

/// Returns the repository's shared `.git` directory for a checkout or worktree (`None` outside git).
pub fn git_common_dir(cwd: &str) -> Option<String> {
    if cwd.trim().is_empty() {
        return None;
    }
    let mut cmd = Command::new("git");
    cmd.args([
        "-C",
        cwd,
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    hide_window(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!dir.is_empty()).then_some(dir)
}

fn expand_home(path: &str, home: Option<&Path>) -> String {
    match (
        path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")),
        home,
    ) {
        (Some(rest), Some(h)) => h.join(rest).to_string_lossy().into_owned(),
        _ => path.to_string(),
    }
}

/// Builds `insbx run -w <cwd> [-w <git_common_dir>] --keep-w <agy_cli_dir> --keep-w <~/.gemini/config> --set-env AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 -- <agy_bin> <agy_args...>`.
pub fn wrap_agy_sandbox_args(
    insbx: &Path,
    cwd: &str,
    git_common: Option<&str>,
    agy_bin: &Path,
    agy_args: &[String],
) -> (PathBuf, Vec<String>) {
    wrap_agy_sandbox_args_with_profile(insbx, cwd, git_common, None, agy_bin, agy_args)
}

/// Resolves the shared project-scoped tools directory (`<project_root>/.incord/temp/tools`)
/// from a main checkout or `.incord/worktrees/<name>` path so toolchains installed by the Lead
/// (e.g. Lean, Zig, pinned compilers) remain accessible to every `insbx` sandboxed worker instead
/// of failing `Access is denied` under private `%USERPROFILE%\.*`.
/// Topic: worker sandbox
pub fn resolve_project_shared_tools_dir(cwd: &str, git_common: Option<&str>) -> Option<PathBuf> {
    if let Some(common) = git_common.map(str::trim).filter(|s| !s.is_empty()) {
        let p = Path::new(common);
        if let Some(root) = p.parent().filter(|r| r.join(".incord").is_dir()) {
            return Some(root.join(".incord").join("temp").join("tools"));
        }
    }
    let c = Path::new(cwd.trim());
    if c.join(".incord").is_dir() {
        return Some(c.join(".incord").join("temp").join("tools"));
    }
    // Worktree layout: `<project_root>/.incord/worktrees/<wt_name>`
    c.parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .filter(|root| root.join(".incord").is_dir())
        .map(|root| root.join(".incord").join("temp").join("tools"))
}

/// Same as [`wrap_agy_sandbox_args`], also supporting a named isolated Antigravity account profile dir
/// and mounting `<project_root>/.incord/temp/tools` (`WATCHMAN_TOOLS_DIR`) for shared toolchains.
/// Topic: worker sandbox
pub fn wrap_agy_sandbox_args_with_profile(
    insbx: &Path,
    cwd: &str,
    git_common: Option<&str>,
    profile_dir: Option<&Path>,
    agy_bin: &Path,
    agy_args: &[String],
) -> (PathBuf, Vec<String>) {
    let home = user_home();
    let mut args = vec!["run".to_string(), "-w".to_string(), cwd.to_string()];
    if let Some(common) = git_common.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("-w".into());
        args.push(common.to_string());
    }
    let shared_tools = resolve_project_shared_tools_dir(cwd, git_common);
    if let Some(ref tools_dir) = shared_tools {
        let _ = fs::create_dir_all(tools_dir);
        args.push("-w".into());
        args.push(tools_dir.to_string_lossy().into_owned());
    }

    let (kept_dirs, extra_env) = match profile_dir {
        Some(dir) => {
            let cli_dir = dir.join(".gemini").join("antigravity-cli");
            let profile_cfg_dir = dir.join(".gemini").join("config");
            let profile_projects_dir = dir.join(".gemini").join("projects");
            // Pre-create isolated Antigravity config/projects dirs on the host before `insbx`
            // runs so Go's `os.MkdirAll` never walks up into untraversable parent folders on Windows.
            let _ = fs::create_dir_all(&cli_dir);
            let _ = fs::create_dir_all(profile_cfg_dir.join("projects"));
            let _ = fs::create_dir_all(&profile_projects_dir);
            let dir_s = dir.to_string_lossy().into_owned();
            let mut env_pairs = vec![
                ("HOME".to_string(), dir_s.clone()),
                ("USERPROFILE".to_string(), dir_s),
            ];
            if let Some(inc) = std::env::var_os("INCORD_HOME")
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .or_else(|| home.as_ref().map(|h| h.join(".incord")))
            {
                env_pairs.push(("INCORD_HOME".to_string(), inc.to_string_lossy().into_owned()));
            }
            (
                vec![
                    cli_dir.to_string_lossy().into_owned(),
                    profile_cfg_dir.to_string_lossy().into_owned(),
                    profile_projects_dir.to_string_lossy().into_owned(),
                ],
                env_pairs,
            )
        }
        None => (
            vec![
                expand_home("~/.gemini/antigravity-cli", home.as_deref()),
                expand_home("~/.gemini/config", home.as_deref()),
            ],
            Vec::new(),
        ),
    };

    for keep_dir in kept_dirs {
        args.push("--keep-w".into());
        args.push(keep_dir);
    }

    args.push("--set-env".into());
    args.push(format!("{AGY_FILE_MODE_KEY}={AGY_FILE_MODE_VAL}"));
    if let Some(exe_dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        let inmem_bin = exe_dir.join(format!("inmem{}", std::env::consts::EXE_SUFFIX));
        if inmem_bin.is_file() {
            args.push("--set-env".into());
            args.push(format!("INCORD_ENGINE_BIN={}", inmem_bin.display()));
        }
    }
    #[cfg(windows)]
    {
        let ps_cache = std::env::temp_dir().join("watchman-ps-module-cache");
        args.push("--set-env".into());
        args.push(format!("PSModuleAnalysisCachePath={}", ps_cache.display()));
    }
    if let Some(ref tools_dir) = shared_tools {
        // Expose `<project_root>/.incord/temp/tools` to sandboxed workers via `WATCHMAN_TOOLS_DIR`.
        args.push("--set-env".into());
        args.push(format!("WATCHMAN_TOOLS_DIR={}", tools_dir.display()));
    }
    // Enable automatic `inmem trim` output compression inside sandboxed workers to cut token burn.
    args.push("--set-env".into());
    args.push(format!("{}=1", super::orch_efficiency::INMEM_TRIM_AUTO_ENV));
    for (k, v) in extra_env {
        args.push("--set-env".into());
        args.push(format!("{k}={v}"));
    }

    args.push("--".into());
    args.push(agy_bin.to_string_lossy().into_owned());
    args.extend(agy_args.iter().cloned());

    (insbx.to_path_buf(), args)
}

/// On Windows, prepends Git for Windows `<git-root>\bin` to `PATH` so `bash -c` inside a sandboxed
/// worker resolves Git Bash instead of WSL `System32\bash.exe` (which fails with `E_ACCESSDENIED`).
pub fn prefer_git_bash_path() -> Option<String> {
    #[cfg(windows)]
    {
        let current = std::env::var_os("PATH")?;
        let mut git_exe: Option<PathBuf> = None;
        for dir in std::env::split_paths(&current) {
            let cand = dir.join("git.exe");
            if cand.is_file() {
                git_exe = Some(cand);
                break;
            }
        }
        let git = git_exe?;
        let git_bin = git.parent().and_then(Path::parent).map(|r| r.join("bin"))?;
        if !git_bin.join("bash.exe").is_file() {
            return None;
        }
        let mut parts = vec![git_bin];
        parts.extend(std::env::split_paths(&current));
        let joined = std::env::join_paths(parts).ok()?;
        Some(joined.to_string_lossy().into_owned())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn sanitize_session_id(session_id: &str) -> String {
    let cleaned: String = session_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "worker".into()
    } else {
        cleaned
    }
}

/// Creates and registers a worker scratch directory inside `<project_root>/.incord/temp/scratchpad/<sid>`
/// (ensuring `.incord/temp/.gitignore` exists so Git never sees temp scratchpad files as untracked),
/// falling back to the OS temp directory when no valid project root is supplied.
/// Topic: worker scratchpad
pub fn prepare_worker_scratch_dir_in_project(
    session_id: &str,
    project_root: &str,
) -> Option<PathBuf> {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let root = project_root.trim();
    if !root.is_empty() {
        let proj = Path::new(root);
        if proj.is_dir() {
            let temp_root = proj.join(".incord").join("temp");
            let scratch_dir = temp_root
                .join("scratchpad")
                .join(sanitize_session_id(trimmed));
            if fs::create_dir_all(&scratch_dir).is_ok() {
                let gi = temp_root.join(".gitignore");
                if !gi.exists() {
                    let _ = fs::write(&gi, "*\n!.gitignore\n");
                }
                let sp = scratch_dir.join("scratchpad.md");
                if !sp.exists() {
                    let _ = fs::write(&sp, format!("# Worker Scratchpad — {trimmed}\n\n"));
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&scratch_dir, fs::Permissions::from_mode(0o700));
                }
                if let Ok(mut g) = worker_scratch_dirs().lock() {
                    g.insert(trimmed.to_string(), scratch_dir.clone());
                }
                return Some(scratch_dir);
            }
        }
    }
    prepare_worker_scratch_dir(session_id)
}

/// Creates and registers an isolated scratch temp directory `<temp>/watchman-worker-<sanitized_sid>`
/// (mode `0700` on Unix) so worker `TMPDIR`/`TMP`/`TEMP` stay isolated from other processes.
pub fn prepare_worker_scratch_dir(session_id: &str) -> Option<PathBuf> {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let dir = std::env::temp_dir().join(format!("watchman-worker-{}", sanitize_session_id(trimmed)));
    fs::create_dir_all(&dir).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    if let Ok(mut g) = worker_scratch_dirs().lock() {
        g.insert(trimmed.to_string(), dir.clone());
    }
    Some(dir)
}

/// Looks up a previously prepared worker scratch directory for `session_id`.
pub fn get_worker_scratch_dir(session_id: &str) -> Option<PathBuf> {
    worker_scratch_dirs()
        .lock()
        .ok()
        .and_then(|g| g.get(session_id.trim()).cloned())
}

/// Removes a worker scratch directory from the registry and cleans it up best-effort on disk.
pub fn cleanup_worker_scratch_dir(session_id: &str) {
    let dir = worker_scratch_dirs()
        .lock()
        .ok()
        .and_then(|mut g| g.remove(session_id.trim()));
    if let Some(d) = dir {
        let _ = fs::remove_dir_all(d);
    }
}

/// Applies worker `TMPDIR`/`TMP`/`TEMP` isolation plus coordinated Rust Cargo build settings
/// (`CARGO_TARGET_DIR`, `CARGO_BUILD_JOBS`, optional `RUSTC_WRAPPER=sccache`) when the worker's
/// scratch dir belongs to a Rust project workspace.
/// Topic: build coordination
pub fn apply_worker_scratch_env(cmd: &mut Command, session_id: &str) {
    let active_workers = worker_scratch_dirs()
        .lock()
        .map(|g| g.len().max(1))
        .unwrap_or(1);
    if let Some(dir) = get_worker_scratch_dir(session_id) {
        cmd.env("TMPDIR", &dir).env("TMP", &dir).env("TEMP", &dir);
        // Derive `<project_root>` from `<project_root>/.incord/temp/scratchpad/<sid>` to share
        // Rust dependency compilation artifacts and bound per-worker Cargo parallelism.
        if let Some(project_root) = dir
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .filter(|root| root.join(".incord").is_dir())
        {
            for (k, v) in crate::projects::coordinated_cargo_env(project_root, active_workers) {
                if std::env::var_os(&k).is_none() {
                    cmd.env(k, v);
                }
            }
        }
    }
}

/// Applies hosted Incode environment markers (`INCODE_HOST=watchman` and `INCODE_SANDBOX_ENGINE=insbx`
/// when `sandbox_ready` is true; removes stale `INCODE_SANDBOX_ENGINE` otherwise).
pub fn apply_incode_host_env(cmd: &mut Command, sandbox_ready: bool) {
    cmd.env(INCODE_HOST_ENV, INCODE_HOST_WATCHMAN);
    if sandbox_ready {
        cmd.env(INCODE_SANDBOX_ENGINE_ENV, "insbx");
    } else {
        cmd.env_remove(INCODE_SANDBOX_ENGINE_ENV);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_insbx_check_ready_vs_unconfined_and_non_pool() {
        assert!(parse_insbx_pool_line(
            "filesystem: enforced - a run-pool account of its own (4 accounts)\nnetwork: not restricted"
        ));
        assert!(!parse_insbx_pool_line(
            "filesystem: enforced - a run-pool account of its own (4 accounts); it also may write where Users or Everyone may\nnetwork: not restricted"
        ));
        assert!(!parse_insbx_pool_line(
            "filesystem: enforced - write-restricted token: reads anywhere\nnetwork: not restricted"
        ));
        assert!(!parse_insbx_pool_line(
            "network: a run-pool account\nfilesystem: none"
        ));
    }

    #[test]
    fn wraps_agy_sandbox_args_in_exact_order() {
        let (prog, args) = wrap_agy_sandbox_args(
            Path::new("C:/Watchman/insbx.exe"),
            "D:/repo-wt",
            Some("D:/repo/.git"),
            Path::new("C:/agy/agy.exe"),
            &["--input-format=stream-json".into(), "--model".into(), "gemini".into()],
        );
        assert_eq!(prog, PathBuf::from("C:/Watchman/insbx.exe"));
        assert_eq!(args[0], "run");
        assert_eq!(&args[1..5], ["-w", "D:/repo-wt", "-w", "D:/repo/.git"]);
        assert!(args.windows(2).any(|w| w[0] == "--keep-w" && w[1].replace('\\', "/").ends_with(".gemini/antigravity-cli")));
        assert!(args.windows(2).any(|w| w[0] == "--keep-w" && w[1].replace('\\', "/").ends_with(".gemini/config")));
        assert!(args.windows(2).any(|w| w == ["--set-env", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1"]));
        let dash = args.iter().position(|a| a == "--").expect("-- separator");
        assert_eq!(
            &args[dash + 1..],
            ["C:/agy/agy.exe", "--input-format=stream-json", "--model", "gemini"]
        );
    }

    /// Named Antigravity profiles must grant `--keep-w` on the profile's own `.gemini/config`
    /// and `.gemini/projects` (and pre-create `.gemini/config/projects`) so `insbx` workers
    /// never fail `os.MkdirAll` against an ungranted parent `provider-accounts/antigravity` dir.
    /// Topic: tests
    #[test]
    fn wraps_named_agy_profile_with_profile_config_keep_w_and_precreates_projects() {
        let profile = std::env::temp_dir().join(format!("watchman-agy-prof-{}", std::process::id()));
        let _ = fs::remove_dir_all(&profile);
        fs::create_dir_all(&profile).expect("create temp profile");
        let (_, args) = wrap_agy_sandbox_args_with_profile(
            Path::new("C:/Watchman/insbx.exe"),
            "D:/repo-wt",
            Some("D:/repo/.git"),
            Some(&profile),
            Path::new("C:/agy/agy.exe"),
            &["--input-format=stream-json".into()],
        );
        let norm_profile = profile.to_string_lossy().replace('\\', "/");
        assert!(profile.join(".gemini").join("config").join("projects").is_dir());
        assert!(args.windows(2).any(|w| {
            w[0] == "--keep-w"
                && w[1].replace('\\', "/") == format!("{norm_profile}/.gemini/config")
        }));
        assert!(args.windows(2).any(|w| {
            w[0] == "--keep-w"
                && w[1].replace('\\', "/") == format!("{norm_profile}/.gemini/antigravity-cli")
        }));
        let _ = fs::remove_dir_all(&profile);
    }

    #[test]
    fn prepares_and_cleans_worker_scratch_dir() {
        let sid = format!("test-worker-{}", std::process::id());
        let dir = prepare_worker_scratch_dir(&sid).expect("scratch dir created");
        assert!(dir.is_dir());
        assert_eq!(get_worker_scratch_dir(&sid).as_deref(), Some(dir.as_path()));
        cleanup_worker_scratch_dir(&sid);
        assert!(get_worker_scratch_dir(&sid).is_none());
        assert!(!dir.exists());
    }

    /// Project-scoped worker scratchpads must live inside `<project>/.incord/temp/scratchpad/<sid>`
    /// with a seeded `scratchpad.md` and `.incord/temp/.gitignore` so Git stays clean.
    /// Topic: tests
    #[test]
    fn prepares_worker_scratch_dir_inside_project_incord_folder() {
        let proj = std::env::temp_dir().join(format!("watchman-proj-sp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&proj);
        fs::create_dir_all(&proj).expect("create temp proj");
        let sid = format!("w-sp-{}", std::process::id());
        let dir = prepare_worker_scratch_dir_in_project(&sid, &proj.to_string_lossy())
            .expect("project scratch dir created");
        let norm = dir.to_string_lossy().replace('\\', "/");
        assert!(norm.contains("/.incord/temp/scratchpad/"));
        assert!(dir.join("scratchpad.md").is_file());
        assert!(proj.join(".incord/temp/.gitignore").is_file());
        cleanup_worker_scratch_dir(&sid);
        assert!(!dir.exists());
        let _ = fs::remove_dir_all(&proj);
    }

    #[test]
    fn setup_cmd_quotes_paths_and_incode_env_sets_or_clears_sandbox() {
        let line = build_setup_cmd_argument_list(
            Path::new(r"C:\Program Files\Watchman\insbx.exe"),
            Path::new(r"C:\Temp\watchman-sandbox-setup.log"),
        );
        assert!(line.contains("setup-windows --pool 4"));
        assert!(line.contains("watchman-sandbox-setup.log"));

        let mut cmd = Command::new("incode");
        apply_incode_host_env(&mut cmd, true);
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|x| x.to_string_lossy().into_owned())))
            .collect();
        assert!(envs.contains(&("INCODE_HOST".into(), Some("watchman".into()))));
        assert!(envs.contains(&("INCODE_SANDBOX_ENGINE".into(), Some("insbx".into()))));
    }
}
