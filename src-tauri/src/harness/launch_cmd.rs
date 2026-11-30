// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::path::Path;
use std::process::Command;

#[cfg(windows)]
use super::env::which_in_path;

const INCODE_HOST_ENV: &str = "INCODE_HOST";
const INCODE_HOST_WATCHMAN: &str = "watchman";
const INCODE_HOST_INBROWSE_ENV: &str = "INCODE_HOST_INBROWSE";
/// incord-code `src/sandbox/mod.rs` `SANDBOX_ENGINE_ENV`.
const INCODE_SANDBOX_ENGINE_ENV: &str = "INCODE_SANDBOX_ENGINE";

/// Incode run by Watchman (the owner, 2026-11-26: Incode is Watchman's own coder, its features that Watchman already has
/// are off): `INCODE_HOST=watchman` turns off Incode's own orchestrator (`/run`, `/roadmap`), worktrees (`/worktree`)
/// and web tools, since Watchman's run; its `/undo` and `/rewind` stay (the owner, 2026-11-26: they put files back as a
/// turn found them, which Watchman's rewind does not). `INCODE_HOST_INBROWSE` names the browser Watchman ships
/// (its web reader, started by Incode as an MCP server, `<reader> mcp`) with the engine for its OCR. The reader's path is
/// set here, never by the webview, so the window cannot name a program for Incode to run. Incode side:
/// incord-code `src/hosted.rs`. Where Watchman's sandbox run pool is set up and confines writes (`pool`), Incode runs
/// every command through that same insbx (`INCODE_SANDBOX_ENGINE=insbx`, found beside Incode, both shipped beside
/// Watchman), confined to the session's folders like agy's workers; elsewhere Incode keeps its own built-in sandbox.
/// Called by `harness_spawn` for an `incode` command.
pub(super) fn apply_incode_host_env(cmd: &mut Command, reader: Option<&Path>, pool: bool) {
    cmd.env(INCODE_HOST_ENV, INCODE_HOST_WATCHMAN);
    if let Some(engine) = crate::memory_engine::engine_cli() {
        cmd.env("INCORD_ENGINE_BIN", engine);
    }
    if pool {
        cmd.env(INCODE_SANDBOX_ENGINE_ENV, "insbx");
    } else {
        cmd.env_remove(INCODE_SANDBOX_ENGINE_ENV);
    }
    match reader {
        Some(reader) => {
            cmd.env(INCODE_HOST_INBROWSE_ENV, reader)
                .env("INBROWSE_OCR_URL", crate::runtime::engine::default_origin());
        }
        None => {
            cmd.env_remove(INCODE_HOST_INBROWSE_ENV);
        }
    }
}

/// A sandboxed agent's `bash` is Git Bash: Git for Windows' `bin` folder goes ahead of the rest of its PATH. On the PATH
/// Windows gives, `bash` is `System32\bash.exe`, the WSL launcher, which a sandbox account may not use (measured
/// 2026-11-26: a sandboxed agy's `bash -c` failed with "Access is denied", Bash/E_ACCESSDENIED, while Git Bash works in
/// the sandbox). Git's root is found from `git.exe` on the agent's PATH (`<root>\cmd\git.exe`). Nothing changes when
/// Git for Windows is not there. Called by `harness_spawn` after `prepare_child` set the PATH.
pub(super) fn prefer_git_bash(cmd: &mut Command) {
    #[cfg(windows)]
    {
        let current: std::ffi::OsString = cmd
            .get_envs()
            .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
            .and_then(|(_, v)| v.map(std::ffi::OsStr::to_os_string))
            .unwrap_or_default();
        let Some(git) = which_in_path(&current.to_string_lossy(), "git") else {
            return;
        };
        let Some(bin) = git
            .parent()
            .and_then(Path::parent)
            .map(|root| root.join("bin"))
        else {
            return;
        };
        if !bin.join("bash.exe").is_file() {
            return;
        }
        let mut parts = vec![bin];
        parts.extend(std::env::split_paths(&current));
        if let Ok(joined) = std::env::join_paths(parts) {
            cmd.env("PATH", joined);
        }
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// The agent's process for `harness_spawn`: the verified `command` itself, or, for a `sandboxed` agy worker, that
/// command run by insbx inside the run pool (`sandbox_pool.rs` `agy_launch`), whose pipes are the agent's. A sandboxed
/// spawn of any other agent, or one this machine cannot confine, is refused rather than started unconfined.
pub(super) fn agent_command(
    command: &str,
    args: &[String],
    binary_provider: Option<&str>,
    sandboxed: bool,
    workdir: &Path,
    account_dir: Option<&Path>,
) -> Result<Command, String> {
    if !sandboxed {
        let mut cmd = Command::new(command);
        cmd.args(args);
        return Ok(cmd);
    }
    if binary_provider != Some("agy") {
        return Err("harness_spawn: only an agy worker runs in the sandbox pool".to_string());
    }
    let launch = crate::sandbox_pool::agy_launch(&workdir.to_string_lossy(), account_dir)?;
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args).arg(command).args(args);
    Ok(cmd)
}

#[cfg(test)]
mod agy_resolution_tests {
    use super::*;
    #[cfg(windows)]
    use crate::harness::env::prepare_child;
    #[cfg(windows)]
    use std::process::Stdio;
    #[cfg(windows)]
    use std::time::Duration;

    // Fails if a sandboxed spawn could start another agent, or if an ordinary spawn were changed: the window only asks
    // `sandboxed`, and only an agy worker may be wrapped (`agent_command`).
    #[test]
    fn only_an_agy_worker_is_started_in_the_sandbox() {
        let dir = std::env::temp_dir();
        let plain = agent_command(
            "/bin/agent",
            &["--x".to_string()],
            Some("claude"),
            false,
            &dir,
            None,
        )
        .unwrap();
        assert_eq!(plain.get_program(), "/bin/agent");
        assert_eq!(plain.get_args().collect::<Vec<_>>(), ["--x"]);
        let refused = agent_command("/bin/agent", &[], Some("claude"), true, &dir, None);
        assert!(refused.unwrap_err().contains("only an agy worker"));
    }

    // Fails if an agy worker could start unconfined: off Windows there is no run pool, so the sandboxed spawn is refused.
    #[cfg(not(windows))]
    #[test]
    fn a_sandboxed_agy_with_no_pool_is_not_started() {
        let refused = agent_command(
            "/bin/agy",
            &[],
            Some("agy"),
            true,
            &std::env::temp_dir(),
            None,
        );
        assert!(refused.unwrap_err().contains("not set up"));
    }

    // Live, on a Windows machine whose run pool is set up: the agy worker's process is insbx, with the worker folder,
    // agy's folders and its sign-in, then the agent command after `--`.
    #[cfg(windows)]
    #[test]
    fn a_sandboxed_agy_runs_through_insbx_with_its_folders() {
        if !crate::sandbox_pool::sandbox_pool_available() {
            let refused = agent_command(
                "C:/agy.exe",
                &[],
                Some("agy"),
                true,
                &std::env::temp_dir(),
                None,
            );
            assert!(refused.unwrap_err().contains("not set up"));
            return;
        }
        let dir = std::env::temp_dir();
        let cmd = agent_command(
            "C:/agy.exe",
            &["--mode".to_string()],
            Some("agy"),
            true,
            &dir,
            None,
        )
        .unwrap();
        assert!(
            cmd.get_program()
                .to_string_lossy()
                .to_lowercase()
                .ends_with("insbx.exe")
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let dash = args.iter().position(|a| a == "--").expect("--");
        assert_eq!(&args[dash + 1..], ["C:/agy.exe", "--mode"]);
        assert_eq!(args[0], "run");
        assert!(
            args.iter()
                .any(|a| a.replace('\\', "/").ends_with(".gemini/antigravity-cli")),
            "{args:?}"
        );
        assert!(
            args.windows(2)
                .any(|w| w == ["--set-env", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1"]),
            "{args:?}"
        );
    }

    /// Incode run by Watchman is told so, and is given Watchman's browser and the engine for its OCR; without a
    /// bundled reader it is given no browser path, never a stale one from Watchman's own environment.
    #[test]
    fn incode_is_told_watchman_hosts_it_and_given_the_browser() {
        let env_of = |cmd: &Command, key: &str| -> Option<Option<String>> {
            cmd.get_envs()
                .find(|(k, _)| *k == std::ffi::OsStr::new(key))
                .map(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
        };
        let mut cmd = Command::new("incode");
        apply_incode_host_env(&mut cmd, Some(Path::new("C:/W/web-reader.exe")), true);
        assert_eq!(env_of(&cmd, "INCODE_HOST"), Some(Some("watchman".into())));
        assert_eq!(
            env_of(&cmd, "INCODE_HOST_INBROWSE"),
            Some(Some("C:/W/web-reader.exe".into()))
        );
        assert!(
            env_of(&cmd, "INBROWSE_OCR_URL")
                .flatten()
                .is_some_and(|u| u.starts_with("http://"))
        );
        assert_eq!(
            env_of(&cmd, "INCODE_SANDBOX_ENGINE"),
            Some(Some("insbx".into()))
        );
        let mut cmd = Command::new("incode");
        apply_incode_host_env(&mut cmd, None, false);
        assert_eq!(env_of(&cmd, "INCODE_HOST"), Some(Some("watchman".into())));
        assert_eq!(env_of(&cmd, "INCODE_HOST_INBROWSE"), Some(None));
        assert_eq!(env_of(&cmd, "INCODE_SANDBOX_ENGINE"), Some(None));
    }

    // Live, on a Windows machine with Git for Windows and the run pool: a sandboxed agent's `bash` is Git Bash, not the
    // WSL launcher a sandbox account may not use (2026-11-26: agy's `bash -c` failed with Access is denied).
    #[cfg(windows)]
    #[test]
    fn a_sandboxed_agents_bash_is_git_bash() {
        use std::io::Read as _;
        if !crate::sandbox_pool::sandbox_pool_available() {
            return;
        }
        let dir =
            std::env::temp_dir().join(format!("watchman-sandboxed-bash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cmd_exe = r"C:\Windows\System32\cmd.exe";
        // Single quotes: Rust escapes an inner `"` as `\"`, which cmd does not read.
        let args = ["/c".to_string(), "bash -c 'echo git-bash-ok'".to_string()];
        let mut cmd = agent_command(cmd_exe, &args, Some("agy"), true, &dir, None).unwrap();
        cmd.current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare_child(&mut cmd, cmd_exe);
        prefer_git_bash(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let started = std::time::Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if started.elapsed() > Duration::from_secs(60) {
                let _ = child.kill();
                panic!("the sandboxed bash did not finish within a minute");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let mut out = String::new();
        child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut out)
            .unwrap();
        let mut err = String::new();
        child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut err)
            .unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(
            status.success() && out.contains("git-bash-ok"),
            "{status:?} out: {out} err: {err}"
        );
    }

    // Live, on a Windows machine whose run pool is set up: a sandboxed spawn started the way `harness_spawn` starts one
    // (the command from `agent_command`, `prepare_child`, all three pipes) runs as a pool account and answers on its
    // pipes, within a minute. Fails if Watchman's own launch hangs or loses the agent's output.
    #[cfg(windows)]
    #[test]
    fn a_sandboxed_spawn_runs_and_answers_on_its_pipes() {
        use std::io::Read as _;
        if !crate::sandbox_pool::sandbox_pool_available() {
            return;
        }
        let dir =
            std::env::temp_dir().join(format!("watchman-sandboxed-spawn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cmd_exe = r"C:\Windows\System32\cmd.exe";
        let args = ["/c".to_string(), "whoami".to_string()];
        let mut cmd = agent_command(cmd_exe, &args, Some("agy"), true, &dir, None).unwrap();
        cmd.current_dir(&dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare_child(&mut cmd, cmd_exe);
        let mut child = cmd.spawn().unwrap();
        drop(child.stdin.take());
        let started = std::time::Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if started.elapsed() > Duration::from_secs(60) {
                let _ = child.kill();
                panic!("the sandboxed spawn did not finish within a minute");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let mut out = String::new();
        child
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut out)
            .unwrap();
        let mut err = String::new();
        child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut err)
            .unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(status.success(), "{status:?} out: {out} err: {err}");
        assert!(out.to_lowercase().contains("insbx-run-"), "ran as {out:?}");
    }
}
