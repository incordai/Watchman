// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Our own sandbox's run pool (`insbx`, incord-code `crates/sandbox`), for an orchestration worker whose agent cannot
//! ask before an edit (the owner, 2026-11-25: agy workers edit inside insbx). Windows only: `insbx setup-windows
//! --pool` makes local run accounts, and a run with its writes confined and the network allowed runs as one of them
//! with its own token, written only where the run grants it (its worktree, the main repository's `.git`, the agent's
//! own folders), with the user's sign-in copied in for the run (`--pass-credential`). Elsewhere these answer "no
//! sandbox": on macOS and Linux agy runs through its ACP server, which asks before every edit.
//!
//! Called by `harness.rs` `harness_spawn` (a spawn asked `sandboxed`: the already verified agy command is wrapped here,
//! so the window never names the program, the writable folders or the credentials) and, through
//! [`sandbox_pool_available`], by `src/integrations/harness/core/sandboxPool.ts` (`antigravityCli.ts` before a
//! worker's turn, `antigravityAdapter.ts` `workRefusal` for whether agy may take editing tasks). Siblings: `harness.rs`
//! finds the agent CLIs the same way ([`crate::harness::which_via_login_shell`]); `worktrees.rs` makes the worktrees
//! this confines.

use std::path::{Path, PathBuf};

/// How to start a command inside the run pool: `program` (insbx) and the `args` that come before the command itself
/// (`run`, the writable roots, the credentials to copy, `--`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxLaunch {
    pub program: String,
    pub args: Vec<String>,
}

/// The insbx binary: the one Watchman ships beside itself first (every user has it: scripts/stage-built-tool.mjs insbx,
/// the owner, 2026-11-26), then on the PATH as the user's shell finds it, or where incode's installer puts it.
fn resolve_insbx() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let exe = format!("insbx{}", std::env::consts::EXE_SUFFIX);
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        candidates.push(dir.join(&exe));
    }
    if let Some(found) = crate::harness::which_via_login_shell("insbx") {
        candidates.push(found);
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("incode")
                .join("bin")
                .join("insbx.exe"),
        );
    }
    if let Some(home) = crate::dirs_home() {
        candidates.push(
            PathBuf::from(&home)
                .join(".incode")
                .join("bin")
                .join("insbx.exe"),
        );
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Whether this machine has insbx with its run pool set up AND that pool confines writes: `insbx check` says a confined
/// run with the network allowed is a run-pool account's, and does not say it may also write where Users or Everyone
/// may. False off Windows, without insbx, before `insbx setup-windows --pool`, or while the pool leaves that opening.
#[tauri::command]
pub fn sandbox_pool_available() -> bool {
    if !cfg!(windows) {
        return false;
    }
    let Some(insbx) = resolve_insbx() else {
        return false;
    };
    let dir = std::env::temp_dir();
    std::process::Command::new(insbx)
        .args(["check", "-w"])
        .arg(&dir)
        .current_dir(&dir)
        .output()
        .map(|o| pool_line(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or(false)
}

/// Whether this machine can be given the run pool: Windows, with insbx (the bundled one, or the user's). Asked by
/// `src/integrations/harness/core/sandboxPool.ts` before Watchman offers [`sandbox_pool_setup`].
#[tauri::command]
pub fn sandbox_pool_can_set_up() -> bool {
    cfg!(windows) && resolve_insbx().is_some()
}

/// How [`sandbox_pool_setup`] ended: `ready` (the pool is set up and confines writes), `declined` (the user said no to
/// Windows' permission prompt), or `failed` with what went wrong, for the card to show.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "lowercase")]
pub enum SetupOutcome {
    #[cfg(any(windows, test))]
    Ready,
    #[cfg(any(windows, test))]
    Declined,
    Failed {
        detail: String,
    },
}

/// The run accounts the setup makes: enough for the orchestrator's workers at once.
#[cfg(any(windows, test))]
const POOL_SIZE: &str = "4";

/// One setup at a time: a second click while Windows' prompt is open waits for nothing and says so.
static SETTING_UP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Set up the run pool: `insbx setup-windows --pool 4`, run with administrator rights through Windows' own permission
/// prompt (the owner, 2026-11-25: Watchman asks the first time an agy worker would edit, and Settings has a button),
/// waited for, its output kept in a log in the temp folder. The answer is read back from `insbx check`, never assumed.
/// Called from `sandboxPool.ts` `setUpSandboxPool` (the card in `SandboxSetupCard.tsx`, and Settings › Agents).
#[tauri::command]
pub async fn sandbox_pool_setup() -> SetupOutcome {
    if SETTING_UP.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return SetupOutcome::Failed {
            detail: "The sandbox is already being set up.".into(),
        };
    }
    let outcome = tauri::async_runtime::spawn_blocking(setup_blocking)
        .await
        .unwrap_or_else(|e| SetupOutcome::Failed {
            detail: format!("The setup stopped unexpectedly: {e}"),
        });
    SETTING_UP.store(false, std::sync::atomic::Ordering::SeqCst);
    outcome
}

#[cfg(windows)]
fn setup_blocking() -> SetupOutcome {
    let Some(insbx) = resolve_insbx() else {
        return SetupOutcome::Failed {
            detail: "Watchman's sandbox (insbx) is missing from this install.".into(),
        };
    };
    let log = std::env::temp_dir().join("watchman-sandbox-setup.log");
    match run_elevated(&insbx, &log) {
        Elevated::Declined => SetupOutcome::Declined,
        Elevated::Failed(detail) => SetupOutcome::Failed { detail },
        Elevated::Exited(code) => {
            if sandbox_pool_available() {
                SetupOutcome::Ready
            } else {
                let tail = std::fs::read_to_string(&log)
                    .map(|text| last_lines(&text, 6))
                    .unwrap_or_default();
                SetupOutcome::Failed {
                    detail: format!(
                        "The setup ended (exit {code}) but the sandbox is not ready. {tail} (full log: {})",
                        log.display()
                    ),
                }
            }
        }
    }
}

#[cfg(not(windows))]
fn setup_blocking() -> SetupOutcome {
    SetupOutcome::Failed {
        detail: "The sandbox run pool is for Windows; on this system agy asks before its edits."
            .into(),
    }
}

#[cfg(any(windows, test))]
fn last_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(n)..].join(" | ")
}

#[cfg(windows)]
enum Elevated {
    Exited(u32),
    Declined,
    Failed(String),
}

/// The `cmd.exe /c` line that runs the setup with its output in `log`. cmd drops the outer quotes of a `/c` line
/// that starts with one, so the quoted program and log path survive.
#[cfg(any(windows, test))]
fn setup_command_line(insbx: &std::path::Path, log: &std::path::Path) -> String {
    format!(
        "/c \"\"{}\" setup-windows --pool {POOL_SIZE} > \"{}\" 2>&1\"",
        insbx.display(),
        log.display()
    )
}

/// Run the setup through Windows' permission prompt (ShellExecuteEx, verb `runas`, no window) and wait for it.
#[cfg(windows)]
fn run_elevated(insbx: &std::path::Path, log: &std::path::Path) -> Elevated {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_CANCELLED};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, WaitForSingleObject, INFINITE,
    };
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;
    let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let verb = wide("runas");
    let cmd = std::env::var("ComSpec").unwrap_or_else(|_| r"C:\Windows\System32\cmd.exe".into());
    let file = wide(&cmd);
    let params = wide(&setup_command_line(insbx, log));
    // SAFETY: every pointer is a NUL-terminated buffer alive for the call; the process handle is closed below.
    unsafe {
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = params.as_ptr();
        info.nShow = SW_HIDE;
        if ShellExecuteExW(&mut info) == 0 {
            let error = GetLastError();
            return if error == ERROR_CANCELLED {
                Elevated::Declined
            } else {
                Elevated::Failed(format!(
                    "Windows could not start the setup (error {error})."
                ))
            };
        }
        if info.hProcess.is_null() {
            return Elevated::Failed(
                "Windows started the setup but gave no way to wait for it.".into(),
            );
        }
        WaitForSingleObject(info.hProcess, INFINITE);
        let mut code = 0u32;
        GetExitCodeProcess(info.hProcess, &mut code);
        CloseHandle(info.hProcess);
        Elevated::Exited(code)
    }
}

/// Whether `insbx check`'s report names the run pool for the filesystem with nothing writable beyond the run's roots.
/// MEASURED 2026-11-25: a pool run confined to one folder wrote into another project under `D:\Projects`, which grants
/// Authenticated Users Modify (the usual ACL of a folder made at a drive root), exactly as insbx's report warns ("may
/// write where Users or Everyone may"). A worker there is not confined to its worktree, so the pool is not used until
/// insbx's report no longer says so.
fn pool_line(report: &str) -> bool {
    report.lines().any(|l| {
        l.starts_with("filesystem:")
            && l.contains("run-pool account")
            && !l.contains("Users or Everyone may")
    })
}

/// The folders agy writes besides the worker's own (its conversations, settings and, in file mode, its sign-in; see
/// [`AGY_SIGNIN_FILE`]). agy's own folders are
/// KEPT writable roots (`insbx --keep-w`): granted and labelled once, not per run, since `antigravity-cli` holds agy's
/// whole history (30,000 files: walking it cost 40 s at every worker start, measured 2026-11-25). Any sandboxed agy may
/// write them, as every agy shares them anyway; the worker's own folders stay this run's alone.
const AGY_KEEP_WRITE: &[&str] = &["~/.gemini/antigravity-cli", "~/.gemini/config"];

/// agy's sign-in for a sandboxed run. Windows' Credential Manager refuses a restricted (sandboxed) process (measured
/// 2026-11-26: error 5), so the sandboxed agy keeps its sign-in in a file instead (agy's own file mode), and Watchman,
/// which runs as the user, writes the account the user is already signed in with into that file first (the owner,
/// 2026-11-26: no second sign-in; Watchman already holds the accounts). The file and the Credential Manager entry have
/// the same JSON shape (measured: token, auth_method, id_token_email).
#[cfg(windows)]
const AGY_SIGNIN_TARGET: &str = "gemini:antigravity";
#[cfg(windows)]
const AGY_SIGNIN_FILE: &str = "~/.gemini/antigravity-cli/antigravity-oauth-token";
const AGY_FILE_MODE: (&str, &str) = ("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");

/// Kept writable folders and `--set-env` variables for a sandboxed agy run:
/// - Default account (`account_dir == None`): uses host `~/.gemini/antigravity-cli`
///   and `~/.gemini/config` with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`.
/// - Named account (`account_dir == Some(dir)`): uses `<dir>/.gemini/antigravity-cli`
///   and `~/.gemini/config`, and sets `HOME` + `USERPROFILE` to `<dir>` alongside
///   `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, so sandboxed workers read that account's
///   isolated token file instead of host Credential Manager.
fn agy_launch_spec(account_dir: Option<&Path>) -> (Vec<String>, Vec<(String, String)>) {
    match account_dir {
        Some(dir) => {
            let cli_dir = dir
                .join(".gemini")
                .join("antigravity-cli")
                .to_string_lossy()
                .into_owned();
            let dir_str = dir.to_string_lossy().into_owned();
            let kept = vec![cli_dir, "~/.gemini/config".to_string()];
            let env = vec![
                (AGY_FILE_MODE.0.to_string(), AGY_FILE_MODE.1.to_string()),
                ("HOME".to_string(), dir_str.clone()),
                ("USERPROFILE".to_string(), dir_str),
            ];
            (kept, env)
        }
        None => (
            AGY_KEEP_WRITE.iter().map(|s| s.to_string()).collect(),
            vec![(AGY_FILE_MODE.0.to_string(), AGY_FILE_MODE.1.to_string())],
        ),
    }
}

/// How to start agy inside the run pool for the worker folder `cwd` (`harness_spawn`, a `sandboxed` spawn), after
/// writing the user's agy sign-in where the sandboxed agy reads it ([`agy_signin_to_file`]) for the default account.
/// When `account_dir` is `Some(dir)` (a named antigravity account), the worker reads `<dir>/.gemini/antigravity-cli/antigravity-oauth-token`
/// directly and never touches host Credential Manager. An error, never an unconfined start, when the pool is not set up here.
pub(crate) fn agy_launch(cwd: &str, account_dir: Option<&Path>) -> Result<SandboxLaunch, String> {
    let (kept, env_owned) = agy_launch_spec(account_dir);
    let env_refs: Vec<(&str, &str)> = env_owned
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let launch = launch(cwd, &kept, &env_refs)?.ok_or_else(|| {
        "The sandbox run pool is not set up on this machine, or does not yet keep writes inside the worker's folders, \
         so this worker's edits were not started."
            .to_string()
    })?;
    if account_dir.is_none() {
        agy_signin_to_file()?;
    }
    Ok(launch)
}

/// Write the user's agy sign-in (the Credential Manager entry agy itself keeps) into agy's sign-in file, replacing the
/// file only through a temp file renamed over it. Nothing is written when the user has no agy sign-in yet: the
/// sandboxed agy then asks for one, as agy does anywhere.
#[cfg(windows)]
fn agy_signin_to_file() -> Result<(), String> {
    use std::sync::Mutex;
    use windows_sys::Win32::Security::Credentials::{
        CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
    };
    static SIGNIN_LOCK: Mutex<()> = Mutex::new(());
    let _guard = SIGNIN_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let target: Vec<u16> = AGY_SIGNIN_TARGET
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
    // SAFETY: a NUL-terminated target; on success `cred` is freed with CredFree below, after its blob is copied.
    let blob = unsafe {
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) == 0 || cred.is_null() {
            return Ok(());
        }
        let c = &*cred;
        let bytes =
            std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec();
        CredFree(cred.cast());
        bytes
    };
    let home = crate::dirs_home().ok_or("no home folder to keep agy's sign-in in")?;
    let file = PathBuf::from(expand_home(AGY_SIGNIN_FILE, Some(&home)));
    if std::fs::read(&file).is_ok_and(|now| now == blob) {
        return Ok(());
    }
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let staged = file.with_extension(format!("watchman-new-{}", std::process::id()));
    std::fs::write(&staged, &blob).map_err(|e| format!("{}: {e}", staged.display()))?;
    std::fs::rename(&staged, &file).map_err(|e| format!("{}: {e}", file.display()))
}

#[cfg(not(windows))]
fn agy_signin_to_file() -> Result<(), String> {
    Ok(())
}

/// The launch of a worker's command inside the run pool, for the worker folder `cwd`: this run's writable roots `cwd`
/// and the main repository's `.git` (a worktree's commits are written there), the agent's own `kept` folders (`~/`
/// expanded) as kept roots, and `env` set for the command alone. `None` when the pool is not available here
/// ([`sandbox_pool_available`]).
fn launch(
    cwd: &str,
    kept: &[String],
    env: &[(&str, &str)],
) -> Result<Option<SandboxLaunch>, String> {
    if !sandbox_pool_available() {
        return Ok(None);
    }
    let insbx = resolve_insbx().ok_or("insbx was found a moment ago and is gone")?;
    let home = crate::dirs_home();
    let mut roots = vec![cwd.to_string()];
    if let Some(common) = git_common_dir(cwd) {
        roots.push(common);
    }
    let kept: Vec<String> = kept
        .iter()
        .map(|folder| expand_home(folder, home.as_deref()))
        .collect();
    Ok(Some(SandboxLaunch {
        program: insbx.to_string_lossy().into_owned(),
        args: launch_args(&roots, &kept, env),
    }))
}

/// `run -w <root>… --keep-w <kept>… --set-env <K=V>… --`, the arguments before the command.
fn launch_args(roots: &[String], kept: &[String], env: &[(&str, &str)]) -> Vec<String> {
    let mut args = vec!["run".to_string()];
    for root in roots {
        args.push("-w".into());
        args.push(root.clone());
    }
    for folder in kept {
        args.push("--keep-w".into());
        args.push(folder.clone());
    }
    for (key, value) in env {
        args.push("--set-env".into());
        args.push(format!("{key}={value}"));
    }
    args.push("--".into());
    args
}

/// `~/…` made absolute under `home`; anything else as it is.
fn expand_home(path: &str, home: Option<&str>) -> String {
    match (
        path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")),
        home,
    ) {
        (Some(rest), Some(home)) => PathBuf::from(home)
            .join(rest)
            .to_string_lossy()
            .into_owned(),
        _ => path.to_string(),
    }
}

/// The repository's shared `.git` for a checkout (a worktree's main `.git`), absolute; `None` outside a repository.
fn git_common_dir(cwd: &str) -> Option<String> {
    let out = std::process::Command::new("git")
        .args([
            "-C",
            cwd,
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!dir.is_empty()).then_some(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The elevated line keeps the program and the log quoted inside cmd's outer quotes, and asks for the pool.
    #[test]
    fn the_setup_line_quotes_the_program_and_the_log() {
        let line = setup_command_line(
            std::path::Path::new(r"C:\Program Files\Watchman\insbx.exe"),
            std::path::Path::new(r"C:\Users\a b\AppData\Local\Temp\watchman-sandbox-setup.log"),
        );
        assert_eq!(
            line,
            r#"/c ""C:\Program Files\Watchman\insbx.exe" setup-windows --pool 4 > "C:\Users\a b\AppData\Local\Temp\watchman-sandbox-setup.log" 2>&1""#
        );
    }

    /// The card shows the setup's last lines, blank ones dropped.
    #[test]
    fn the_failure_detail_is_the_logs_last_lines() {
        assert_eq!(last_lines("a\n\nb\nc\n", 2), "b | c");
        assert_eq!(last_lines("", 3), "");
    }

    /// Live, by hand on Windows (it shows Windows' permission prompt): `cargo test --lib -- --ignored
    /// live_setup_through_windows_prompt --nocapture`. Yes there must end `Ready`; No must end `Declined`
    /// (`INSBX_EXPECT_DECLINED=1`).
    #[cfg(windows)]
    #[test]
    #[ignore = "live: shows Windows' permission prompt"]
    fn live_setup_through_windows_prompt() {
        let outcome = setup_blocking();
        eprintln!("setup outcome: {outcome:?}");
        let want = if std::env::var_os("INSBX_EXPECT_DECLINED").is_some() {
            SetupOutcome::Declined
        } else {
            SetupOutcome::Ready
        };
        assert_eq!(outcome, want);
    }

    /// The outcome reaches TypeScript as `{ outcome, detail? }`.
    #[test]
    fn the_outcome_serializes_with_its_tag() {
        assert_eq!(
            serde_json::to_string(&SetupOutcome::Ready).unwrap(),
            r#"{"outcome":"ready"}"#
        );
        assert_eq!(
            serde_json::to_string(&SetupOutcome::Declined).unwrap(),
            r#"{"outcome":"declined"}"#
        );
        assert_eq!(
            serde_json::to_string(&SetupOutcome::Failed { detail: "x".into() }).unwrap(),
            r#"{"outcome":"failed","detail":"x"}"#
        );
    }

    /// The pool is told by insbx's own filesystem line, never by another line naming it.
    #[test]
    fn the_pool_is_read_from_the_filesystem_line() {
        assert!(pool_line("filesystem: enforced - a run-pool account of its own (4 accounts)\nnetwork: not restricted"));
        assert!(!pool_line("filesystem: enforced - write-restricted token: reads anywhere\nnetwork: not restricted"));
        assert!(!pool_line("network: a run-pool account"));
    }

    /// A pool that may still write where Users or Everyone may is not used: a worker would reach other projects.
    #[test]
    fn a_pool_that_writes_where_users_may_is_not_used() {
        assert!(!pool_line(
            "filesystem: enforced - a run-pool account of its own (4 accounts, insbx-run-N), with its normal token so \
             Windows TLS works: writes only beneath the writable roots and the run's private temp directory, each \
             granted to that account for this run alone and taken back after it; it also may write where Users or \
             Everyone may (as any standard account), and reads what Users may"
        ));
    }

    /// The arguments put every root, kept folder and variable before `--`, in order; agy's sign-in goes by file mode,
    /// never a Credential Manager pass-through (a sandboxed process may not read Credential Manager).
    #[test]
    fn the_launch_arguments_name_the_roots_then_the_kept_folders_then_the_variables() {
        let args = launch_args(
            &["C:/wt".into(), "C:/main/.git".into()],
            &["C:/u/.gemini/antigravity-cli".into()],
            &[AGY_FILE_MODE],
        );
        assert_eq!(
            args,
            [
                "run",
                "-w",
                "C:/wt",
                "-w",
                "C:/main/.git",
                "--keep-w",
                "C:/u/.gemini/antigravity-cli",
                "--set-env",
                "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1",
                "--"
            ]
        );
        assert!(!args.iter().any(|a| a == "--pass-credential"));
    }

    /// `~/` is the home folder; an absolute path is left alone.
    #[test]
    fn home_is_expanded() {
        let home = if cfg!(windows) {
            r"C:\Users\me"
        } else {
            "/home/me"
        };
        let expanded = expand_home("~/.gemini/config", Some(home));
        assert!(
            expanded.starts_with(home) && expanded.ends_with("config"),
            "{expanded}"
        );
        assert_eq!(expand_home("D:/x", Some(home)), "D:/x");
        assert_eq!(expand_home("~/.gemini", None), "~/.gemini");
    }

    #[test]
    fn named_antigravity_account_uses_isolated_cli_dir_and_home_env() {
        let profile = Path::new(if cfg!(windows) {
            r"C:\AppData\provider-accounts\antigravity\acct-2"
        } else {
            "/app-data/provider-accounts/antigravity/acct-2"
        });
        let (kept, env) = agy_launch_spec(Some(profile));
        assert!(
            kept.iter().any(|p| p
                .replace('\\', "/")
                .ends_with("acct-2/.gemini/antigravity-cli")),
            "{kept:?}"
        );
        assert!(kept.iter().any(|p| p == "~/.gemini/config"), "{kept:?}");
        assert!(
            !kept.iter().any(|p| p == "~/.gemini/antigravity-cli"),
            "must not grant default host antigravity-cli dir to named account: {kept:?}"
        );
        assert!(env.contains(&("AGY_CLI_FORCE_FILE_TOKEN_STORAGE".into(), "1".into())));
        let profile_str = profile.to_string_lossy().into_owned();
        assert!(env.contains(&("HOME".into(), profile_str.clone())));
        assert!(env.contains(&("USERPROFILE".into(), profile_str)));
    }
}
