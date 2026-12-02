// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::fs::expand_home;

use super::accounts::apply_provider_account;
use super::env::{command_basename, prepare_child};
use super::launch_cmd::{agent_command, apply_incode_host_env, prefer_git_bash};
use super::process_tree::{spawn_managed, terminate};
use super::resolve::is_resolved_harness_binary;
use super::{Arguments, HarnessAccount, HarnessHost, LiveChild};

const STDOUT_EVENT: &str = "harness-stdout";
const STDERR_EVENT: &str = "harness-stderr";
const EXIT_EVENT: &str = "harness-exit";
/// The engine's subagent switch (engine `cli/subagent_switch.rs` ENV).
const SUBAGENTS_ENV: &str = "INCORD_SUBAGENTS";
/// Who records an agent's run. Read by the engine's hooks (`run_log.rs`).
const RECORDED_BY_ENV: &str = "INCORD_RECORDED_BY";
/// A spawn that was cancelled mid-fork. The session it was starting is already
/// gone or already replaced, so callers must not register this child.
const SPAWN_CANCELLED: &str = "Harness start was cancelled";

/// How long the exit event waits for the child's last stderr lines. A child
/// that dies on startup explains itself on stderr, and the listener has to see
/// that explanation before the exit that ends the startup attempt. The pipe
/// closes with the child, so the wait only reaches this bound when something
/// the child spawned is still holding stderr open.
const STDERR_DRAIN: Duration = Duration::from_millis(200);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HarnessLine {
    session_id: String,
    line: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HarnessExit {
    session_id: String,
    code: Option<i32>,
    pid: u32,
}

/// What `harness_spawn` is asked to start: by the page (`child.ts` spawnChild)
/// and by the control interface (`runtime/agents.rs` agents_spawn).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequest {
    pub(crate) session_id: String,
    pub(crate) command: String,
    pub(crate) args: Vec<String>,
    pub(crate) cwd: String,
    pub(crate) account: Option<HarnessAccount>,
    pub(crate) binary_provider: Option<String>,
    pub(crate) binary_path: Option<String>,
    pub(crate) subagents_off: Option<bool>,
    /// Set for a chat's agent: everything it says, and what Watchman sends it, goes to the
    /// session event log (`session_events.rs`). Helper spawns (titles, model probes) leave it
    /// out, so they are not logged as sessions.
    #[serde(default)]
    pub(crate) event_log: Option<crate::session_events::EventLogRequest>,
    /// A Chat page agy reply (`antigravityText.ts`): it runs in its own home, whose MCP config holds the chat's
    /// set alone (`memory_engine/chat_board.rs` chat_agy_home; the owner, 2026-11-17: every Chat page agent gets
    /// the same set). agy has no per-run MCP switch. Ignored for any other agent.
    #[serde(default)]
    pub(crate) chat_home: Option<bool>,
    /// An orchestration worker's agy, whose CLI cannot ask before an edit: it runs inside our sandbox's run pool, written
    /// only in its worktree and its own folders (`sandbox_pool.rs` `agy_launch`; the owner, 2026-11-25). Only the window's
    /// wish is carried: the program, the writable folders and the sign-in are decided here, never by the window. Refused
    /// for any other agent, and refused (never started unconfined) when the pool is not set up.
    #[serde(default)]
    pub(crate) sandboxed: Option<bool>,
}

/// Off the main thread: fork/exec, and `apply_gui_env` can wait on the first
/// login-shell read. Callers await this before writing to the child. Kill can
/// still race the fork, so a cancelled spawn must not reinsert the child.
#[tauri::command(async)]
pub fn harness_spawn(
    app: AppHandle,
    host: State<'_, HarnessHost>,
    request: Arguments<SpawnRequest>,
) -> Result<u32, String> {
    let req = request.0;
    let (workdir, mut cmd) = prepare_spawn_target(&app, &req)?;

    // FIRST, have the engine wire any agent installed since its last pass, and this
    // one even if it has never run (it is named), so its first session already has
    // memory (it waits for no timed pass). Quiet, bounded, and never fails the start
    // (`memory_engine::wire_agents_before_start`).
    crate::memory_engine::wire_agents_before_start(req.binary_provider.as_deref());

    let _reservation = crate::worktree_lifecycle::reserve_spawn(&workdir)?;
    let (epoch, kill_all, prev) = host.begin_spawn(&req.session_id);
    if let Some(prev) = prev {
        terminate(prev.pid);
    }

    configure_spawn_command(&app, &req, &workdir, &mut cmd)?;

    let mut child =
        spawn_managed(&mut cmd).map_err(|e| format!("Failed to start {}: {e}", req.command))?;
    let pid = child.id();
    // Its own group (`isolate_child`); stopped with Watchman if Watchman dies,
    // and so is whatever it leaves running.
    let watched = crate::reaper::watch_agent(pid);

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open harness stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to open harness stdout".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to open harness stderr".to_string())?;

    let live = Arc::new(LiveChild {
        cwd: workdir,
        stdin: Mutex::new(stdin),
        pid,
        account: req.account,
    });
    if let Some(rejected) = host.install_spawn(req.session_id.clone(), epoch, kill_all, live) {
        // A kill, or a newer spawn, won the race while this one was forking.
        // Returning `Ok` here would hand the caller a dead pid to store as the
        // session's live child, and this child's stdout would be parsed as the
        // stream that replaced it. Reap it without emitting anything.
        terminate(rejected.pid);
        thread::spawn(move || {
            let _ = child.wait();
            drop(watched);
        });
        return Err(SPAWN_CANCELLED.to_string());
    }

    // A chat's agent is logged in full as its output is read, here and not in the window, so
    // the record does not depend on the window being open, visible or keeping up
    // (`session_events.rs`).
    let event_log = req
        .event_log
        .as_ref()
        .and_then(|request| crate::session_events::register(&req.session_id, request));

    spawn_io_and_wait_threads(
        app,
        req.session_id,
        pid,
        ChildPipes {
            child,
            watched,
            stdout,
            stderr,
            event_log,
        },
    );

    Ok(pid)
}

fn prepare_spawn_target(app: &AppHandle, req: &SpawnRequest) -> Result<(PathBuf, Command), String> {
    let workdir = expand_home(&req.cwd);
    if !workdir.is_dir() {
        return Err(format!(
            "Working directory does not exist: {}",
            workdir.display()
        ));
    }
    if !is_resolved_harness_binary(
        &req.command,
        req.binary_provider.as_deref(),
        req.binary_path.as_deref(),
    ) {
        return Err("harness_spawn: not a resolved harness CLI".to_string());
    }
    let account_dir = match req.account.as_ref() {
        Some(account) if account.provider == "antigravity" => {
            super::provider_account_dir(app, &account.provider, Some(&account.id))?
        }
        _ => None,
    };
    // Decided before anything starts: a sandboxed spawn that cannot be confined is not started at all.
    let cmd = agent_command(
        &req.command,
        &req.args,
        req.binary_provider.as_deref(),
        req.sandboxed == Some(true),
        &workdir,
        account_dir.as_deref(),
    )?;
    Ok((workdir, cmd))
}

struct ChildPipes {
    child: Child,
    watched: crate::reaper::Watched,
    stdout: ChildStdout,
    stderr: ChildStderr,
    event_log: Option<u64>,
}

fn configure_spawn_command(
    app: &AppHandle,
    req: &SpawnRequest,
    workdir: &Path,
    cmd: &mut Command,
) -> Result<(), String> {
    cmd.current_dir(workdir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Keyed on the agent's own name, which a sandboxed start keeps.
    prepare_child(cmd, &req.command);
    if req.sandboxed == Some(true) {
        prefer_git_bash(cmd);
    }
    let control_session_id = req
        .event_log
        .as_ref()
        .and_then(|log| log.session_id.as_deref())
        .unwrap_or(&req.session_id);
    if command_basename(&req.command) == "incode" {
        let pool = !crate::control::has_control_grant(app, control_session_id)
            && crate::sandbox_pool::sandbox_pool_available();
        apply_incode_host_env(
            cmd,
            crate::web_reader::reader_path(app).as_deref(),
            pool,
        );
    }
    let sandboxed_named_antigravity = req.sandboxed == Some(true)
        && req.account.as_ref().is_some_and(|account| {
            account.provider == "antigravity"
                && account.id != super::account_id::DEFAULT_PROVIDER_ACCOUNT_ID
        });
    if !sandboxed_named_antigravity {
        apply_provider_account(app, cmd, req.account.as_ref())?;
    }
    if req.subagents_off == Some(true) {
        // Settings › Providers › Subagents off, for an agent with no switch of
        // its own (agy): the engine's pre-tool hook, which agy runs with this
        // environment, refuses its subagent tools (engine `cli/subagent_switch.rs`;
        // set from `subagentPrefs.ts` through `child.ts` spawnChild).
        cmd.env(SUBAGENTS_ENV, "off");
    }
    if req.chat_home == Some(true) && req.binary_provider.as_deref() == Some("agy") {
        let account_dir = match req.account.as_ref() {
            Some(account) if account.provider == "antigravity" => {
                super::provider_account_dir(app, &account.provider, Some(&account.id))?
            }
            _ => None,
        };
        let home = match (req.account.as_ref(), account_dir.as_deref()) {
            (Some(account), Some(profile_dir)) => {
                crate::memory_engine::chat_board::prepare_agy_account_chat_home(
                    app,
                    &account.id,
                    profile_dir,
                )?
            }
            _ => {
                let home = crate::memory_engine::chat_board::agy_chat_home(app)?;
                std::fs::create_dir_all(&home)
                    .map_err(|e| format!("{}: {e}", home.display()))?;
                home
            }
        };
        // agy finds its config under the home (os.UserHomeDir: USERPROFILE on Windows, HOME elsewhere).
        cmd.env("HOME", &home).env("USERPROFILE", &home);
        if account_dir.is_some() {
            cmd.env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
            #[cfg(target_os = "linux")]
            cmd.env("DBUS_SESSION_BUS_ADDRESS", "");
        }
    }
    // An agent running here is recorded by Watchman, so the engine's hooks stay out of the way
    // (engine `run_log.rs` `watchman_records`, `sessionRunLog.ts`).
    cmd.env(RECORDED_BY_ENV, "watchman");

    crate::control::configure_child(app, control_session_id, cmd);
    Ok(())
}

fn spawn_io_and_wait_threads(app: AppHandle, session_id: String, pid: u32, pipes: ChildPipes) {
    let ChildPipes {
        mut child,
        watched,
        stdout,
        stderr,
        event_log,
    } = pipes;
    let stdout_app = app.clone();
    let stdout_id = session_id.clone();
    thread::spawn(move || {
        for_each_line(BufReader::new(stdout), |line| {
            if event_log.is_some() {
                crate::session_events::record_line(&stdout_id, &line);
            }
            let _ = stdout_app.emit(
                STDOUT_EVENT,
                HarnessLine {
                    session_id: stdout_id.clone(),
                    line,
                },
            );
        });
        // The output has ended: what has gathered is written before this thread does.
        if let Some(token) = event_log {
            crate::session_events::finish(&stdout_id, token);
        }
    });

    let stderr_app = app.clone();
    let stderr_id = session_id.clone();
    let (stderr_drained, stderr_done) = mpsc::channel::<()>();
    thread::spawn(move || {
        for_each_line(BufReader::new(stderr), |line| {
            let _ = stderr_app.emit(
                STDERR_EVENT,
                HarnessLine {
                    session_id: stderr_id.clone(),
                    line,
                },
            );
        });
        drop(stderr_drained);
    });

    thread::spawn(move || {
        let code = child.wait().ok().and_then(|status| status.code());
        drop(watched);
        if let Some(host) = app.try_state::<HarnessHost>() {
            if host.remove_if_pid(&session_id, pid).is_some() {
                host.stop_sse(&session_id);
            }
        }
        // Dropping the sender ends this wait, so it returns as soon as stderr
        // has run dry rather than always costing the full bound.
        let _ = stderr_done.recv_timeout(STDERR_DRAIN);
        let _ = app.emit(
            EXIT_EVENT,
            HarnessExit {
                session_id,
                code,
                pid,
            },
        );
    });
}

/// Hands each line of a child's output to `each`, without its line ending. A line that is not
/// valid UTF-8 is decoded with replacement characters instead of ending the read: `lines()`
/// returns an error for it, and stopping there meant every later line of the child (its tool
/// calls, its end-of-turn result) was never read, with nothing to say so. Only a read that
/// really fails (the pipe closed) ends it.
fn for_each_line<R: BufRead>(mut reader: R, mut each: impl FnMut(String)) {
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        match reader.read_until(b'\n', &mut bytes) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if bytes.last() == Some(&b'\n') {
            bytes.pop();
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
        }
        each(String::from_utf8_lossy(&bytes).into_owned());
    }
}

#[cfg(test)]
mod line_reading_tests {
    use super::for_each_line;
    use std::io::Cursor;

    fn read(bytes: &[u8]) -> Vec<String> {
        let mut lines = Vec::new();
        for_each_line(Cursor::new(bytes.to_vec()), |line| lines.push(line));
        lines
    }

    /// A line that is not valid UTF-8 must not end the read: `BufRead::lines()` failed on it
    /// and the loop stopped, so every later line of the child was lost without a word.
    /// FAILS if the lines after the bad one are not read, or the bad one is dropped.
    #[test]
    fn a_line_that_is_not_utf8_does_not_end_the_read() {
        let lines = read(b"{\"n\":1}\n{\"bad\":\"\xff\xfe\"}\n{\"n\":3}\n");
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], "{\"n\":1}");
        assert!(lines[1].contains('\u{fffd}'));
        assert_eq!(lines[2], "{\"n\":3}");
    }

    /// Line endings are removed as `lines()` removed them, and a last line with none is kept.
    /// FAILS if a carriage return stays on a line, or the unterminated last line is lost.
    #[test]
    fn line_endings_are_removed_and_the_last_line_is_kept() {
        assert_eq!(read(b"a\r\nb\n\nc"), vec!["a", "b", "", "c"]);
        assert!(read(b"").is_empty());
    }

    /// A long line comes back whole, as a 177,184-character tool result does in the stream.
    /// FAILS if a long line is split or cut.
    #[test]
    fn a_long_line_is_not_cut() {
        let mut bytes = vec![b'x'; 177_184];
        bytes.push(b'\n');
        assert_eq!(read(&bytes)[0].len(), 177_184);
    }
}
