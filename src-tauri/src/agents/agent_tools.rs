// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The guard and the administrator run behind the Watchman CLI's agent tools
//! (`control_cli.rs` TOOL_ACTIONS: terminal.open, terminal.send, terminal.read,
//! terminal.list, terminal.run_admin and browser.open).
//!
//! Owner Ravi, 2026-10-24: every agent Watchman runs gets Watchman's terminal
//! and browser, not only a /operator thread, on one condition: what an agent
//! types into a terminal passes the same pre-tool guard its own shell call
//! would. So `agent_guard` asks the memory engine's guard (`<engine> hook
//! pre-tool`, the very command the agents' PreToolUse hooks run; the engine has
//! no HTTP route for that decision) with the text as a Bash call, and refuses
//! whenever the guard does not clearly allow it: a block, an "ask", a crash, a
//! timeout, or an engine that is not answering. Nothing is ever typed unguarded.
//!
//! `agent_run_admin` (owner addition, same day) runs one command elevated, so
//! the OS shows its own administrator prompt: a branch per OS, never a
//! Windows-only path. The elevated process never reads code from a file: the
//! exact text the owner approved travels inline, as its own argv element
//! (pkexec, osascript) or base64 inside an encoded command (Windows), and it
//! must still hash to the digest shown on the owner's card. A script file in a
//! temp folder could be swapped by the agent between approval and elevation
//! (security review, 2026-10-24).
//!
//! Called by the window's CLI handler, `src/features/agent-app/model/agentTools.ts`
//! (reached through `src/app/App.tsx`'s `watchman-control-request` listener):
//! it resolves every folder with `agent_resolve_cwd`, calls `agent_guard`
//! before `pty_write` (`pty.rs`, only while `pty_shell_state` says the shell
//! itself holds the terminal) and before an admin run, shows the owner the
//! command and its `agent_command_digest`, and only on Allow calls
//! `agent_run_admin` with that digest.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// How long the guard may think. Its own hooks allow it far longer, but the
/// agent's CLI call waits on this one (`control.rs` serve), so a guard that is
/// still waiting on something here is a refusal, not an allow.
pub(crate) const GUARD_TIMEOUT: Duration = Duration::from_secs(25);
/// How long an elevated command may run before Watchman stops waiting for it.
pub(crate) const ADMIN_RUN_TIMEOUT: Duration = Duration::from_secs(120);
/// `agentTools.ts` START_WAIT_MS: how long a new terminal's shell may take to
/// start before terminal.open gives up on typing its command.
pub(crate) const TERMINAL_START_WAIT: Duration = Duration::from_secs(10);
/// `agentTools.ts` ADMIN_ASK_MS: how long the owner's card waits for an answer.
pub(crate) const OWNER_ASK_WAIT: Duration = Duration::from_secs(120);
/// The window's own steps around those waits: resolving the folder, the
/// Ctrl-C and Escape pauses before a line is typed, the digest. 2026-10-24:
/// `control.rs` reply_timeout adds it so a slow guard plus a slow shell start
/// is answered, not cut off as a timeout the agent then retries.
pub(crate) const TOOL_STEP_MARGIN: Duration = Duration::from_secs(15);
/// The exit code of the Windows elevated script when it could not set up its
/// output file: it stops there, before the command (security review,
/// 2026-10-24).
const WINDOWS_SETUP_FAILED: i32 = 98;
/// The first line the Windows elevated script writes once its setup is done
/// and before the command runs: its absence, not an exit code, tells a run
/// that never started.
const STARTED_MARK: &str = "WATCHMAN_ADMIN_STARTED";
/// Told to the guard with a terminal's starting folder (finding 9, 2026-10-24):
/// cmd, PowerShell and macOS shells do not report the folder they are in now,
/// so the guard must not treat that one as where the line runs.
const START_FOLDER_NOTE: &str = "cwd is the folder this terminal started in; its shell may have changed folder since, so it is not authoritative";
/// The most blank lines in a row an admin command may hold: more could push
/// the rest of the command below what the owner's card shows at a glance.
const ADMIN_MAX_BLANK_RUN: usize = 2;
/// The characters of an admin run's output handed back: its end, where the
/// result and the error usually are.
const OUTPUT_KEEP: usize = 32_000;
/// The most of any output read at all.
const OUTPUT_READ_LIMIT: u64 = 4 * 1024 * 1024;
/// The longest admin command, in UTF-8 bytes. On Windows it rides base64 in a
/// script that is itself base64 UTF-16 on the elevated command line, which
/// Windows caps at 32767 characters; 4000 bytes stays well inside that.
pub(crate) const ADMIN_COMMAND_MAX_BYTES: usize = 4000;
/// Printed by the Windows launcher when the owner cancels the UAC prompt.
const CANCELLED_MARK: &str = "WATCHMAN_ELEVATION_CANCELLED";
/// Printed by the POSIX runner after the command, with its exit code: the
/// prompts' own exit codes cannot tell a failed command from a refusal.
const EXIT_MARK: &str = "\nWATCHMAN_EXIT:";
/// The fixed POSIX runner. `$1` is the folder and `$2` the command, both their
/// own argv elements: nothing is spliced into this text.
const POSIX_RUNNER: &str =
    r#"cd -- "$1" || exit 97; /bin/sh -c "$2" 2>&1; printf '\nWATCHMAN_EXIT:%s\n' "$?""#;
/// macOS: the runner, folder and command come from `argv`, each quoted by
/// AppleScript's own `quoted form of` for the root shell.
const APPLESCRIPT_RUN: &str = "do shell script \"/bin/sh -c \" & quoted form of (item 1 of argv) & \" sh \" & quoted form of (item 2 of argv) & \" \" & quoted form of (item 3 of argv) with administrator privileges without altering line endings";
/// The environment variable that carries the elevated script to the Windows
/// launcher: set by Watchman when it spawns the launcher, so it lives only in
/// that process's memory, never on disk.
const ADMIN_SCRIPT_ENV: &str = "WATCHMAN_ADMIN_SCRIPT";

const ENGINE_DOWN: &str = "The memory engine is not answering, so its guard cannot check this command. Nothing was run. Ask the owner to start memory (Settings > Account) and try again.";
const NO_GUARD: &str = "The memory engine's guard was not found on this computer, so this command cannot be checked. Nothing was run.";
pub(crate) const OWNER_DECLINED: &str =
    "The owner declined the administrator prompt. Nothing was run.";

/// The pre-tool event the guard reads, shaped as the Bash call the agent's own
/// shell would have made (Claude's hook contract: no `--agy`/`--cursor`/`--codex`
/// flag, so an "ask" comes back as an ask and is refused here, never run).
/// `cwd_is_start` marks `cwd` as the terminal's starting folder rather than
/// the shell's current one (`START_FOLDER_NOTE`).
pub(crate) fn guard_event(session: &str, cwd: &str, command: &str, cwd_is_start: bool) -> Value {
    let mut event = json!({
        "hook_event_name": "PreToolUse",
        "session_id": session,
        "cwd": cwd,
        "tool_name": "Bash",
        "tool_input": { "command": command },
    });
    if cwd_is_start {
        event["cwd_note"] = json!(START_FOLDER_NOTE);
    }
    event
}

fn or_none(text: &str) -> String {
    if text.trim().is_empty() {
        "no reason given".to_string()
    } else {
        text.trim().to_string()
    }
}

/// What a guard that exited 0 said on stdout. Security review, 2026-10-24:
/// the WHOLE stdout is one JSON answer (the engine prints exactly one object,
/// `reply.rs`), read in full. Reading it line by line let a stray first line
/// hide a deny behind a later allow, and let unreadable output count as a
/// silent allow; now only an empty stdout is silent, and anything that is not
/// one readable object refuses.
fn stdout_verdict(stdout: &str) -> Result<(), String> {
    let text = stdout.trim();
    if text.is_empty() {
        return Ok(());
    }
    let unreadable = || {
        "The memory engine's guard gave an answer Watchman could not read, so nothing was run."
            .to_string()
    };
    let value: Value = serde_json::from_str(text).map_err(|_| unreadable())?;
    let object = value.as_object().ok_or_else(unreadable)?;
    let field = |name: &str| {
        object
            .get(name)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    // Claude Code's universal fields: `continue: false` stops the agent, and
    // the older `decision: "block"` is a block.
    if object.get("continue") == Some(&Value::Bool(false)) {
        return Err(format!(
            "The guard stopped this: {}",
            or_none(&field("stopReason"))
        ));
    }
    match object.get("decision") {
        None => {}
        Some(Value::String(decision)) if decision == "block" => {
            return Err(format!(
                "The guard refused this: {}",
                or_none(&field("reason"))
            ))
        }
        Some(Value::String(decision)) if decision == "approve" || decision == "allow" => {}
        Some(_) => return Err(unreadable()),
    }
    let Some(specific) = object.get("hookSpecificOutput") else {
        return Ok(());
    };
    let specific = specific.as_object().ok_or_else(unreadable)?;
    let reason = specific
        .get("permissionDecisionReason")
        .and_then(Value::as_str)
        .unwrap_or("");
    match specific.get("permissionDecision") {
        None => Ok(()),
        Some(Value::String(decision)) if decision == "allow" => Ok(()),
        Some(Value::String(decision)) if decision == "ask" => Err(format!(
            "The guard wants the owner's approval for this, so it was not run: {}",
            or_none(reason)
        )),
        // deny, defer, or a decision this build does not know: never an allow.
        Some(Value::String(_)) => Err(format!("The guard refused this: {}", or_none(reason))),
        Some(_) => Err(unreadable()),
    }
}

/// The guard's answer, read the way Claude Code reads it
/// (`Inmem/src/agents/providers/claude/reply.rs`): exit 2 is a block
/// with its reason on stderr; exit 0 is an allow unless its stdout
/// (`stdout_verdict`) says otherwise. Anything else failed, and a failed guard
/// refuses.
pub(crate) fn guard_verdict(code: Option<i32>, stdout: &str, stderr: &str) -> Result<(), String> {
    match code {
        Some(0) => stdout_verdict(stdout),
        Some(2) => Err(format!("The guard refused this: {}", or_none(stderr))),
        Some(code) => Err(format!(
            "The memory engine's guard failed (exit {code}), so nothing was run.{}",
            if stderr.trim().is_empty() {
                String::new()
            } else {
                format!(" {}", stderr.trim().chars().take(400).collect::<String>())
            }
        )),
        None => {
            Err("The memory engine's guard stopped before it answered, so nothing was run.".into())
        }
    }
}

/// What a bounded child process left behind.
struct Finished {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

/// Runs `cmd` with `input` on stdin, and kills it at `limit`. The pipes are
/// drained on their own threads so a chatty child cannot block on a full pipe.
fn run_bounded(
    mut cmd: Command,
    input: Option<String>,
    limit: Duration,
) -> Result<Finished, String> {
    cmd.stdin(if input.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    crate::hide_window_console(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        let _ = stdin.write_all(text.as_bytes());
    }
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(OUTPUT_READ_LIMIT).read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let out = drain(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let err = drain(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn Read + Send>),
    );
    let deadline = Instant::now() + limit;
    let code = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status.code(),
            None if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                // Not joined: a grandchild may still hold the pipes open.
                drop((out, err));
                return Err("timed out".into());
            }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    };
    Ok(Finished {
        code,
        stdout: out.join().unwrap_or_default(),
        stderr: err.join().unwrap_or_default(),
    })
}

/// Asks the memory engine's guard about `command`, run by session `session_id`
/// in `cwd`. `Ok` only when the guard allows it; otherwise the guard's message,
/// which the agent is shown. Off the main thread: the guard may take seconds.
/// `cwd_is_start`: `cwd` is a terminal's starting folder, not where its shell
/// is now (`agentTools.ts` terminal.send, when the shell's folder is unknown).
#[tauri::command(async)]
pub fn agent_guard(
    session_id: String,
    cwd: String,
    command: String,
    cwd_is_start: Option<bool>,
) -> Result<(), String> {
    if command.trim().is_empty() {
        return Err("Nothing to run".into());
    }
    if !crate::memory_engine::engine_answering() {
        return Err(ENGINE_DOWN.into());
    }
    let engine = crate::memory_engine::engine_cli().ok_or_else(|| NO_GUARD.to_string())?;
    let mut cmd = Command::new(engine);
    cmd.args(["hook", "pre-tool"]);
    if Path::new(&cwd).is_dir() {
        cmd.current_dir(&cwd);
    }
    let event = guard_event(&session_id, &cwd, &command, cwd_is_start.unwrap_or(false)).to_string();
    let finished = run_bounded(cmd, Some(event), GUARD_TIMEOUT).map_err(|e| {
        format!("The memory engine's guard could not answer ({e}), so nothing was run.")
    })?;
    guard_verdict(finished.code, &finished.stdout, &finished.stderr)
}

/// The SHA-256 of `command`'s exact text, lowercase hex: shown on the owner's
/// card and checked again just before elevation (`approved_command`).
pub(crate) fn command_digest(command: &str) -> String {
    Sha256::digest(command.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The digest the owner's card shows (`agentTools.ts`).
#[tauri::command]
pub fn agent_command_digest(command: String) -> String {
    command_digest(&command)
}

/// Refuses a command that is not the text the owner approved.
pub(crate) fn approved_command(command: &str, approved_digest: &str) -> Result<(), String> {
    if command_digest(command) == approved_digest.trim().to_ascii_lowercase() {
        Ok(())
    } else {
        Err("The command is not the one the owner approved. Nothing was run.".into())
    }
}

/// Characters that make text read differently from what it is: bidi
/// overrides and isolates (U+202A-202E, U+2066-2069), the marks U+200E, U+200F
/// and U+061C, zero-width ones (U+200B-200D, U+2060, U+FEFF) and the line and
/// paragraph separators U+2028/2029. `agentTools.ts` SPOOFING agrees.
fn spoofing(ch: char) -> bool {
    matches!(ch,
        '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200b}'..='\u{200f}'
        | '\u{2060}' | '\u{feff}' | '\u{061c}' | '\u{2028}' | '\u{2029}')
}

/// Why `command` cannot be shown to the owner as what it is, or `None`.
/// Security review, 2026-10-24: the owner approves what the card shows, so a
/// command that reorders itself on screen (bidi), hides characters (zero
/// width), rewrites its own line (control characters such as CR) or hides
/// its tail below blank lines is refused before anyone is asked; the window
/// checks first (`agentTools.ts` adminTextProblem), this is the last word.
pub(crate) fn admin_text_problem(command: &str) -> Option<String> {
    if let Some(ch) = command.chars().find(|&ch| spoofing(ch)) {
        return Some(format!(
            "command contains U+{:04X}, an invisible or text-reordering character; write it without one",
            ch as u32
        ));
    }
    if let Some(ch) = command.chars().find(|&ch| ch != '\n' && ch.is_control()) {
        return Some(format!(
            "command contains the control character U+{:04X}; only line breaks are allowed",
            ch as u32
        ));
    }
    let mut blank_run = 0;
    for line in command.split('\n') {
        blank_run = if line.trim().is_empty() {
            blank_run + 1
        } else {
            0
        };
        if blank_run > ADMIN_MAX_BLANK_RUN {
            return Some(format!(
                "command has more than {ADMIN_MAX_BLANK_RUN} blank lines in a row; remove them"
            ));
        }
    }
    None
}

/// A canonical path without Windows' verbatim prefix: `\\?\C:\x` is `C:\x`
/// and `\\?\UNC\host\share` is `\\host\share`, the forms Set-Location and the
/// owner read.
pub(crate) fn plain_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// `path` resolved for real (`~`, `..`, symlinks, junctions) and checked to
/// be a folder, in `plain_path` form.
pub(crate) fn canonical_folder(path: &str) -> Result<String, String> {
    let canonical = std::fs::canonicalize(crate::fs::expand_home(path))
        .map_err(|e| format!("Folder {path}: {e}"))?;
    if !canonical.is_dir() {
        return Err(format!("{path} is not a folder"));
    }
    Ok(plain_path(&canonical.to_string_lossy()))
}

/// Whether canonical `path` is `root` or inside it, by whole path components
/// (`/repo-evil` is not inside `/repo`).
pub(crate) fn within_folder(path: &str, root: &str) -> bool {
    Path::new(path).starts_with(Path::new(root))
}

/// The folder an agent tool runs in. Security review, 2026-10-24: the
/// within-project check used to compare the agent's text, so `project/..`
/// or a symlink inside the project pointing out of it passed it. Now `cwd`
/// and every root are resolved first and compared as real folders, and the
/// resolved path is what the guard sees, the owner's card shows and the run
/// uses. With no `cwd`, the neutral folder: the user's home, where an admin
/// run finds no project scripts (`agentTools.ts` terminal.run_admin).
#[tauri::command(async)]
pub fn agent_resolve_cwd(cwd: Option<String>, roots: Vec<String>) -> Result<String, String> {
    let Some(cwd) = cwd else {
        let home = crate::dirs_home().ok_or("Could not find your home folder")?;
        return canonical_folder(&home);
    };
    let folder = canonical_folder(&cwd)?;
    let inside = roots
        .iter()
        .filter_map(|root| canonical_folder(root).ok())
        .any(|root| within_folder(&folder, &root));
    if inside {
        Ok(folder)
    } else {
        Err(format!(
            "cwd must be inside this session's project or worktree (it resolves to {folder})"
        ))
    }
}

/// The folder the owner approved, still resolving to itself. The card shows
/// `agent_resolve_cwd`'s canonical path; if a folder on it has since been
/// swapped for a link elsewhere, it no longer does, and nothing runs.
pub(crate) fn approved_folder(shown: &str) -> Result<String, String> {
    let folder = canonical_folder(shown)?;
    if folder == shown {
        Ok(folder)
    } else {
        Err(format!(
            "The folder is not the one the owner approved (it now resolves to {folder}). Nothing was run."
        ))
    }
}

/// What an elevated command did, for the agent.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AdminRun {
    exit_code: Option<i32>,
    output: String,
    truncated: bool,
}

/// The OS an elevated run is built for: each has its own prompt and shell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Platform {
    Windows,
    MacOs,
    Linux,
}

impl Platform {
    fn current() -> Result<Self, String> {
        if cfg!(windows) {
            Ok(Platform::Windows)
        } else if cfg!(target_os = "macos") {
            Ok(Platform::MacOs)
        } else if cfg!(target_os = "linux") {
            Ok(Platform::Linux)
        } else {
            Err("Running as administrator is not supported on this platform.".into())
        }
    }
}

fn base64_utf8(text: &str) -> String {
    base64::engine::general_purpose::STANDARD.encode(text.as_bytes())
}

/// `script` as PowerShell's `-EncodedCommand` reads it: UTF-16LE, base64.
pub(crate) fn encoded_powershell(script: &str) -> String {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// The elevated script on Windows. The command, folder and output path are
/// base64 inside it, so no character of theirs is ever PowerShell syntax
/// (a single-quoted literal is not enough: PowerShell also closes one on the
/// typographic quotes U+2018 to U+201B). It runs the command and writes what it
/// prints to `out`, which it creates new and refuses to reuse.
///
/// Security review, 2026-10-24: the setup (decoding, creating `out`, entering
/// `cwd`) runs under `$ErrorActionPreference = 'Stop'` inside its own `try`,
/// and any failure exits `WINDOWS_SETUP_FAILED` before the command. Before,
/// an `out` that already existed (planted by someone racing the run) only
/// wrote an error and the command still ran elevated, its output unseen.
/// The preference goes back to PowerShell's default just before the command,
/// so the owner's command behaves as it would at a prompt.
pub(crate) fn windows_elevated_script(command: &str, cwd: &str, out: &Path) -> String {
    format!(
        "$ErrorActionPreference = 'Stop'\n\
         function D($s) {{ [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }}\n\
         try {{\n\
           $command = D '{command}'\n\
           $cwd = D '{cwd}'\n\
           $out = D '{out}'\n\
           $file = [IO.File]::Open($out, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)\n\
           $writer = New-Object IO.StreamWriter($file, (New-Object Text.UTF8Encoding($false)))\n\
           Set-Location -LiteralPath $cwd\n\
           $writer.WriteLine('{started}')\n\
         }} catch {{\n\
           exit {setup_failed}\n\
         }}\n\
         $code = 0\n\
         try {{\n\
           $ErrorActionPreference = 'Continue'\n\
           $global:LASTEXITCODE = 0\n\
           & ([ScriptBlock]::Create($command)) *>&1 | ForEach-Object {{ $writer.WriteLine((($_ | Out-String) -replace '\\s+$', '')) }}\n\
           if ($LASTEXITCODE) {{ $code = $LASTEXITCODE }} elseif (-not $?) {{ $code = 1 }}\n\
         }} catch {{\n\
           $writer.WriteLine(($_ | Out-String))\n\
           $code = 1\n\
         }} finally {{\n\
           $writer.Close()\n\
         }}\n\
         exit $code\n",
        command = base64_utf8(command),
        cwd = base64_utf8(cwd),
        out = base64_utf8(&out.to_string_lossy()),
        setup_failed = WINDOWS_SETUP_FAILED,
        started = STARTED_MARK,
    )
}

/// The Windows run's output after `STARTED_MARK`, or `None` when the mark is
/// not its first line: the setup never finished, so the command never ran,
/// whatever exit code came back (a command may itself exit 98).
pub(crate) fn windows_result(output: &str) -> Option<String> {
    let rest = output.strip_prefix(STARTED_MARK)?;
    Some(rest.strip_prefix('\n').unwrap_or(rest).to_string())
}

/// The unelevated PowerShell that asks Windows for the elevated one
/// (`Start-Process -Verb RunAs`, which shows UAC) and waits for it. The elevated
/// script comes from `ADMIN_SCRIPT_ENV`, already encoded, so this text is fixed.
/// A cancelled prompt is error 1223 in the exception chain; it prints
/// `CANCELLED_MARK`.
pub(crate) fn windows_launcher() -> String {
    format!(
        "$ErrorActionPreference = 'Stop'\ntry {{\n  $ps = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\\v1.0\\powershell.exe'\n  $p = Start-Process -FilePath $ps -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',$env:{ADMIN_SCRIPT_ENV})\n  exit $p.ExitCode\n}} catch {{\n  $e = $_.Exception\n  while ($e) {{ if ($e -is [System.ComponentModel.Win32Exception] -and $e.NativeErrorCode -eq 1223) {{ Write-Output '{CANCELLED_MARK}'; exit 1 }}; $e = $e.InnerException }}\n  Write-Output $_.Exception.Message\n  exit 1\n}}\n"
    )
}

/// The elevation helpers, by fixed system path only, never looked up on PATH:
/// a program planted earlier on PATH could show a fake password prompt or
/// pretend a command ran as administrator (security review, 2026-10-24).
/// [`trusted_helper`] refuses one that is missing or not the system's own.
const LINUX_PKEXEC: [&str; 2] = ["/usr/bin/pkexec", "/bin/pkexec"];

/// Windows PowerShell in the system folder. `SystemRoot` is the same user's
/// environment Watchman itself runs in; the elevated script then finds its
/// own PowerShell through `[Environment]::SystemDirectory`, which asks Windows.
fn windows_powershell() -> String {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe")
}

/// Whether `program` may start an elevated run on `os`: an absolute path that
/// exists, and on Linux the root-owned setuid pkexec, or the run is refused.
fn trusted_helper(os: Platform, program: &str) -> Result<(), String> {
    let path = Path::new(program);
    if !path.is_absolute() || !path.is_file() {
        return Err(format!("The system's administrator prompt ({program}) is not installed here, so nothing was run."));
    }
    #[cfg(unix)]
    if os == Platform::Linux {
        use std::os::unix::fs::MetadataExt;
        let meta =
            std::fs::metadata(path).map_err(|e| format!("Could not check {program}: {e}"))?;
        if meta.uid() != 0 || meta.mode() & 0o4000 == 0 {
            return Err(format!(
                "{program} is not the system's root-owned pkexec, so nothing was run."
            ));
        }
    }
    let _ = os;
    Ok(())
}

/// How one elevated run is started.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

/// The process that runs `command` in `cwd` elevated on `os`. The command is
/// inline every time: one argv element for pkexec and osascript, base64 inside
/// the encoded script on Windows. `out` is Windows' output file.
pub(crate) fn elevation_launch(os: Platform, command: &str, cwd: &str, out: &Path) -> Launch {
    match os {
        // -EncodedCommand: the launcher reaches PowerShell exactly, with no
        // command-line quoting rules in between.
        Platform::Windows => Launch {
            program: windows_powershell(),
            args: vec![
                "-NoProfile".into(),
                "-NonInteractive".into(),
                "-ExecutionPolicy".into(),
                "Bypass".into(),
                "-EncodedCommand".into(),
                encoded_powershell(&windows_launcher()),
            ],
            env: vec![(
                ADMIN_SCRIPT_ENV.into(),
                encoded_powershell(&windows_elevated_script(command, cwd, out)),
            )],
        },
        Platform::MacOs => Launch {
            program: "/usr/bin/osascript".into(),
            args: vec![
                "-e".into(),
                "on run argv".into(),
                "-e".into(),
                APPLESCRIPT_RUN.into(),
                "-e".into(),
                "end run".into(),
                POSIX_RUNNER.into(),
                cwd.into(),
                command.into(),
            ],
            env: Vec::new(),
        },
        Platform::Linux => Launch {
            program: LINUX_PKEXEC
                .iter()
                .find(|p| Path::new(p).is_file())
                .unwrap_or(&LINUX_PKEXEC[0])
                .to_string(),
            args: vec![
                "/bin/sh".into(),
                "-c".into(),
                POSIX_RUNNER.into(),
                "sh".into(),
                cwd.into(),
                command.into(),
            ],
            env: Vec::new(),
        },
    }
}

/// Whether the prompt was refused rather than the command failing: the marker
/// on Windows, AppleScript's "User canceled" (-128) on macOS, and pkexec's 126
/// (dialog dismissed) or 127 (not authorized) on Linux; the runner itself only
/// ever exits 0 or 97 there.
pub(crate) fn prompt_declined(os: Platform, code: Option<i32>, stdout: &str, stderr: &str) -> bool {
    match os {
        Platform::Windows => stdout.contains(CANCELLED_MARK),
        Platform::MacOs => stderr.contains("-128"),
        Platform::Linux => matches!(code, Some(126 | 127)),
    }
}

/// The POSIX runner's output and the command's exit code, split at the last
/// `EXIT_MARK` (the command prints before it, so cannot forge what follows).
pub(crate) fn posix_result(stdout: &str) -> Option<(i32, String)> {
    let text = stdout.replace("\r\n", "\n");
    let at = text.rfind(EXIT_MARK)?;
    let code = text[at + EXIT_MARK.len()..].trim().parse().ok()?;
    Some((code, text[..at].to_string()))
}

/// The end of `text`, at most `OUTPUT_KEEP` characters, and whether any was cut.
pub(crate) fn truncate_output(text: &str) -> (String, bool) {
    let count = text.chars().count();
    if count <= OUTPUT_KEEP {
        return (text.to_string(), false);
    }
    let tail: String = text.chars().skip(count - OUTPUT_KEEP).collect();
    (format!("[earlier output cut]\n{tail}"), true)
}

/// A new folder with an unpredictable name, made just before a Windows run for
/// its output file. Only output is ever written there, never code, so a file
/// changed in it can at worst garble what the agent is told; and the elevated
/// script refuses an output file that already exists.
fn fresh_output_dir() -> Result<PathBuf, String> {
    let dir =
        std::env::temp_dir().join(format!("watchman-admin-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir(&dir)
        .map_err(|e| format!("Could not create a folder for the output: {e}"))?;
    Ok(dir)
}

fn read_output(path: &Path) -> String {
    let mut bytes = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(OUTPUT_READ_LIMIT).read_to_end(&mut bytes);
    }
    String::from_utf8_lossy(&bytes)
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
}

fn not_started(finished: &Finished) -> String {
    let why = format!("{} {}", finished.stdout.trim(), finished.stderr.trim());
    let why = why.trim();
    format!(
        "The administrator run did not start{}",
        if why.is_empty() {
            ".".to_string()
        } else {
            format!(": {why}")
        }
    )
}

fn run_elevated(os: Platform, command: &str, cwd: &str, out: &Path) -> Result<AdminRun, String> {
    let launch = elevation_launch(os, command, cwd, out);
    trusted_helper(os, &launch.program)?;
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args);
    for (key, value) in &launch.env {
        cmd.env(key, value);
    }
    let finished = run_bounded(cmd, None, ADMIN_RUN_TIMEOUT).map_err(|e| {
        if e == "timed out" {
            format!(
                "The command did not finish within {} s; Watchman stopped waiting. It may still be running as administrator.",
                ADMIN_RUN_TIMEOUT.as_secs()
            )
        } else {
            format!("Could not ask for administrator rights: {e}")
        }
    })?;
    if prompt_declined(os, finished.code, &finished.stdout, &finished.stderr) {
        return Err(OWNER_DECLINED.into());
    }
    let (exit_code, output) = match os {
        Platform::Windows => {
            if !out.exists() {
                return Err(not_started(&finished));
            }
            match windows_result(&read_output(out)) {
                Some(output) => (finished.code, output),
                None => {
                    return Err(format!(
                        "The administrator run could not set up its output file or enter {cwd}, so the command was not run."
                    ))
                }
            }
        }
        Platform::MacOs | Platform::Linux => match posix_result(&finished.stdout) {
            Some((code, output)) => (Some(code), output),
            None if finished.code == Some(97) => {
                return Err(format!("The administrator run could not enter {cwd}."))
            }
            None => return Err(not_started(&finished)),
        },
    };
    let (output, truncated) = truncate_output(&output);
    Ok(AdminRun {
        exit_code,
        output,
        truncated,
    })
}

/// Runs `command` in `cwd` as administrator, after the guard (`agent_guard`)
/// and the owner (`agentTools.ts`'s approval card) have both said yes; the OS
/// still shows its own prompt. `approved_digest` is the card's digest, and a
/// command that no longer hashes to it is refused. Returns the exit code and
/// the end of the output.
#[tauri::command(async)]
pub fn agent_run_admin(
    command: String,
    cwd: String,
    approved_digest: String,
) -> Result<AdminRun, String> {
    if command.trim().is_empty()
        || command.len() > ADMIN_COMMAND_MAX_BYTES
        || command.contains('\0')
    {
        return Err(format!(
            "command must be non-empty text of at most {ADMIN_COMMAND_MAX_BYTES} bytes"
        ));
    }
    if let Some(problem) = admin_text_problem(&command) {
        return Err(format!("{problem}. Nothing was run."));
    }
    // The canonical folder the owner's card showed (`agent_resolve_cwd`),
    // still resolving to itself.
    let cwd = approved_folder(&cwd)?;
    let os = Platform::current()?;
    // Defence in depth: the text launched is the text the owner saw.
    approved_command(&command, &approved_digest)?;
    if os == Platform::Windows {
        let dir = fresh_output_dir()?;
        let result = run_elevated(os, &command, &cwd, &dir.join("output.txt"));
        let _ = std::fs::remove_dir_all(&dir);
        result
    } else {
        run_elevated(os, &command, &cwd, Path::new(""))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NASTY: &str = r#"echo "a;b" ; rm -rf $(whoami) `id` 'x' && $HOME ‘y’"#;

    fn decode_utf16(b64: &str) -> String {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap();
        let units: Vec<u16> = bytes
            .chunks(2)
            .map(|p| u16::from_le_bytes([p[0], p[1]]))
            .collect();
        String::from_utf16(&units).unwrap()
    }

    fn decode_utf8(b64: &str) -> String {
        String::from_utf8(
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn the_guard_event_is_the_agents_own_bash_call() {
        let event = guard_event("abc", "/work", "npm test", false);
        assert_eq!(event["hook_event_name"], "PreToolUse");
        assert_eq!(event["tool_name"], "Bash");
        assert_eq!(event["tool_input"]["command"], "npm test");
        assert_eq!(event["session_id"], "abc");
        assert_eq!(event["cwd"], "/work");
        assert!(event.get("cwd_note").is_none());
    }

    /// Finding 9, 2026-10-24. Fails if a terminal's starting folder reaches
    /// the guard without the note that it may not be where the line runs.
    #[test]
    fn a_terminals_starting_folder_is_labelled_for_the_guard() {
        let event = guard_event("abc", "/work", "ls", true);
        assert_eq!(event["cwd"], "/work");
        assert!(event["cwd_note"]
            .as_str()
            .unwrap()
            .contains("not authoritative"));
    }

    /// Security review, 2026-10-24 (finding 6). Fails if `stdout_verdict` goes
    /// back to reading line by line, misses a universal block field, or lets
    /// unreadable output through as a silent allow.
    #[test]
    fn the_guards_whole_stdout_is_one_answer_and_only_an_allow_passes() {
        // Pretty-printed JSON is one answer across lines: its deny counts.
        let pretty = "{\n  \"hookSpecificOutput\": {\n    \"permissionDecision\": \"deny\",\n    \"permissionDecisionReason\": \"no\"\n  }\n}\n";
        assert!(guard_verdict(Some(0), pretty, "").is_err());
        // A deny followed by an allow line is not an allow.
        let two = format!(
            "{}\n{}",
            r#"{"hookSpecificOutput":{"permissionDecision":"deny"}}"#,
            r#"{"hookSpecificOutput":{"permissionDecision":"allow"}}"#
        );
        assert!(guard_verdict(Some(0), &two, "").is_err());
        let block = r#"{"decision":"block","reason":"Rule 4"}"#;
        assert!(guard_verdict(Some(0), block, "")
            .unwrap_err()
            .contains("Rule 4"));
        let stop = r#"{"continue":false,"stopReason":"owner paused agents"}"#;
        assert!(guard_verdict(Some(0), stop, "")
            .unwrap_err()
            .contains("owner paused"));
        let defer = r#"{"hookSpecificOutput":{"permissionDecision":"defer"}}"#;
        assert!(guard_verdict(Some(0), defer, "").is_err());
        for junk in [
            "ok",
            "allow",
            "[1]",
            "{\"hookSpecificOutput\":\"allow\"}",
            "{\"decision\":7}",
        ] {
            assert!(guard_verdict(Some(0), junk, "").is_err(), "{junk}");
        }
        // The engine's own allows still pass (`reply.rs` allow_decided, allow_with_rules).
        let decided = r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"read"}}"#;
        assert!(guard_verdict(Some(0), &format!("{decided}\n"), "").is_ok());
        assert!(guard_verdict(Some(0), "\n", "").is_ok());
    }

    /// Security review, 2026-10-24 (finding 4). Fails if `admin_text_problem`
    /// lets a reordering, invisible or control character, or a long blank
    /// run, onto the owner's card.
    #[test]
    fn an_admin_command_that_could_read_as_something_else_is_refused() {
        assert_eq!(admin_text_problem("net stop a\nnet start a"), None);
        assert_eq!(admin_text_problem("a\n\n\nb"), None);
        for bad in [
            "echo safe \u{202e}fr- mr",
            "echo \u{2066}x\u{2069}",
            "rm\u{200b} -rf",
            "a\u{2060}b",
            "\u{feff}whoami",
            "echo ok\rrm -rf /",
            "echo\tx",
            "a\0b",
            "echo a\n\n\n\nrm -rf /",
        ] {
            assert!(admin_text_problem(bad).is_some(), "{bad:?}");
        }
    }

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "watchman-cwd-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(dir.join("project").join("sub")).unwrap();
        std::fs::create_dir_all(dir.join("outside")).unwrap();
        dir
    }

    /// Security review, 2026-10-24 (finding 3). Fails if the within-project
    /// check compares text instead of resolved folders: `project/sub/../../outside`
    /// starts with the project's text and must still be refused.
    #[test]
    fn a_folder_is_resolved_before_it_is_checked_against_the_project() {
        let dir = scratch();
        let project = dir.join("project").to_string_lossy().into_owned();
        let canonical_project = canonical_folder(&project).unwrap();
        let escape = format!(
            "{project}{0}sub{0}..{0}..{0}outside",
            std::path::MAIN_SEPARATOR
        );
        let err = agent_resolve_cwd(Some(escape), vec![project.clone()]).unwrap_err();
        assert!(err.contains("inside this session's project"), "{err}");
        let back = format!("{project}{0}sub{0}..", std::path::MAIN_SEPARATOR);
        assert_eq!(
            agent_resolve_cwd(Some(back), vec![project.clone()]).unwrap(),
            canonical_project
        );
        // A sibling whose name starts with the project's is not inside it.
        assert!(!within_folder(
            &format!("{canonical_project}-evil"),
            &canonical_project
        ));
        // The neutral folder is a real folder, not the project.
        let neutral = agent_resolve_cwd(None, vec![]).unwrap();
        assert!(Path::new(&neutral).is_dir());
        // The run refuses a folder that does not resolve to itself.
        assert!(approved_folder(&canonical_project).is_ok());
        assert!(
            approved_folder(&format!("{project}{0}sub{0}..", std::path::MAIN_SEPARATOR)).is_err()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Fails if a symlink inside the project can carry an agent out of it.
    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_project_is_refused() {
        let dir = scratch();
        let project = dir.join("project");
        std::os::unix::fs::symlink(dir.join("outside"), project.join("link")).unwrap();
        let link = project.join("link").to_string_lossy().into_owned();
        assert!(
            agent_resolve_cwd(Some(link), vec![project.to_string_lossy().into_owned()]).is_err()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn verbatim_windows_paths_are_shown_plain() {
        assert_eq!(plain_path(r"\\?\C:\work"), r"C:\work");
        assert_eq!(plain_path(r"\\?\UNC\host\share\x"), r"\\host\share\x");
        assert_eq!(plain_path("/work"), "/work");
    }

    /// Security review, 2026-10-24 (finding 8). Fails if the Windows script
    /// can reach the command after its setup failed: Stop first, the output
    /// file created inside the setup's try, and an exit before the command.
    #[test]
    fn the_windows_script_stops_before_the_command_when_its_setup_fails() {
        let script = windows_elevated_script("whoami", r"C:\work", Path::new(r"C:\t\output.txt"));
        let at = |needle: &str| {
            script
                .find(needle)
                .unwrap_or_else(|| panic!("{needle} missing:\n{script}"))
        };
        assert!(
            script.starts_with("$ErrorActionPreference = 'Stop'\n"),
            "{script}"
        );
        let setup_try = at("try {");
        let create = at("[IO.FileMode]::CreateNew");
        let enter = at("Set-Location -LiteralPath $cwd");
        let started = at(&format!("WriteLine('{STARTED_MARK}')"));
        let bail = at(&format!("exit {WINDOWS_SETUP_FAILED}"));
        let run = at("[ScriptBlock]::Create($command)");
        assert!(
            setup_try < create && create < enter && enter < started && started < bail && bail < run,
            "{script}"
        );
        // Without the mark the command never ran, whatever its exit code.
        assert_eq!(windows_result(""), None);
        assert_eq!(windows_result("planted output"), None);
        assert_eq!(
            windows_result(&format!("{STARTED_MARK}\nok\n")),
            Some("ok\n".into())
        );
    }

    /// Fails if `guard_verdict` lets anything but a clear allow through.
    #[test]
    fn only_a_clear_allow_lets_a_command_through() {
        assert!(guard_verdict(Some(0), "", "").is_ok());
        let allow =
            r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}"#;
        assert!(guard_verdict(Some(0), allow, "").is_ok());
        let rules =
            r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"Rule 4"}}"#;
        assert!(guard_verdict(Some(0), rules, "").is_ok());

        let blocked = guard_verdict(Some(2), "", "BLOCKED by Rule 4: secret").unwrap_err();
        assert!(blocked.contains("BLOCKED by Rule 4"), "{blocked}");
        let ask = r#"{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"git push"}}"#;
        let asked = guard_verdict(Some(0), ask, "").unwrap_err();
        assert!(asked.contains("git push"), "{asked}");
        let deny = r#"{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"no"}}"#;
        assert!(guard_verdict(Some(0), deny, "").is_err());
        // A crashed or killed guard never opens the way.
        assert!(guard_verdict(Some(1), "", "panic").is_err());
        assert!(guard_verdict(Some(101), "", "").is_err());
        assert!(guard_verdict(None, "", "").is_err());
    }

    /// An elevation helper named by PATH, relative, or missing never runs
    /// (security review, 2026-10-24: a planted helper could fake the prompt).
    #[test]
    fn an_elevation_helper_must_be_the_systems_own_by_absolute_path() {
        for os in [Platform::Windows, Platform::MacOs, Platform::Linux] {
            assert!(
                trusted_helper(os, "pkexec").is_err(),
                "a bare name on {os:?}"
            );
            assert!(
                trusted_helper(os, "powershell.exe").is_err(),
                "a bare name on {os:?}"
            );
            assert!(
                trusted_helper(os, "./bin/pkexec").is_err(),
                "a relative path on {os:?}"
            );
        }
        let missing = std::env::temp_dir()
            .join("watchman-no-such-helper")
            .join("pkexec");
        assert!(trusted_helper(Platform::Linux, &missing.to_string_lossy()).is_err());
        #[cfg(windows)]
        assert!(
            trusted_helper(Platform::Windows, &windows_powershell()).is_ok(),
            "the real system PowerShell is accepted"
        );
    }

    /// Fails if the command reaches pkexec or osascript as anything but its
    /// own argv element, or if a script path appears in the argv.
    #[test]
    fn posix_launches_carry_the_command_inline_as_one_argument() {
        let cwd = "/work/it's; $(rm -rf /)";
        let linux = elevation_launch(Platform::Linux, NASTY, cwd, Path::new(""));
        assert!(
            LINUX_PKEXEC.contains(&linux.program.as_str()),
            "pkexec by fixed path, never PATH: {}",
            linux.program
        );
        assert_eq!(
            linux.args,
            vec!["/bin/sh", "-c", POSIX_RUNNER, "sh", cwd, NASTY]
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>()
        );
        assert!(linux.env.is_empty());

        let mac = elevation_launch(Platform::MacOs, NASTY, cwd, Path::new(""));
        assert_eq!(mac.program, "/usr/bin/osascript");
        assert_eq!(
            mac.args[mac.args.len() - 3..],
            [POSIX_RUNNER.to_string(), cwd.to_string(), NASTY.to_string()]
        );
        // The AppleScript itself is fixed text: no command, folder or path in it.
        for arg in &mac.args[..mac.args.len() - 3] {
            assert!(!arg.contains("rm -rf") && !arg.contains("/work"), "{arg}");
        }
        assert!(mac.args.contains(&APPLESCRIPT_RUN.to_string()));
        for launch in [&linux, &mac] {
            assert!(launch
                .args
                .iter()
                .all(|a| !a.ends_with(".sh") && !a.contains("watchman-admin")));
        }
    }

    /// Fails if the Windows command stops round-tripping exactly, or if the
    /// elevated script names a script file instead of carrying the command.
    #[test]
    fn the_windows_command_round_trips_inside_the_encoded_script() {
        let out = Path::new(r"C:\Users\A B\Temp\watchman-admin-1\output.txt");
        let cwd = r"C:\it's ‘odd’; $(x)";
        let launch = elevation_launch(Platform::Windows, NASTY, cwd, out);
        assert!(
            // Drive-rooted by its text, not by `Path::is_absolute`, which says no to a
            // Windows path when this test runs on a Mac or Linux host.
            launch
                .program
                .ends_with(r"\System32\WindowsPowerShell\v1.0\powershell.exe")
                && launch.program.get(1..3) == Some(r":\"),
            "PowerShell by its system path, never PATH: {}",
            launch.program
        );
        assert_eq!(launch.args[launch.args.len() - 2], "-EncodedCommand");
        let launcher = decode_utf16(launch.args.last().unwrap());
        assert_eq!(launcher, windows_launcher());
        assert!(launcher.contains("-Verb RunAs"));
        // The elevated PowerShell is found through the system folder, not PATH.
        assert!(launcher.contains("[Environment]::SystemDirectory"));
        assert!(!launcher.contains("-FilePath 'powershell.exe'"));
        assert!(launcher.contains(&format!("$env:{ADMIN_SCRIPT_ENV}")));

        let (key, encoded) = &launch.env[0];
        assert_eq!(key, ADMIN_SCRIPT_ENV);
        let script = decode_utf16(encoded);
        assert!(
            !script.contains("rm -rf") && !script.contains(".ps1"),
            "{script}"
        );
        let field = |name: &str| {
            let line = script
                .lines()
                .find(|l| l.starts_with(&format!("${name} = D '")))
                .unwrap();
            decode_utf8(
                line.trim_start_matches(&format!("${name} = D '"))
                    .trim_end_matches('\''),
            )
        };
        assert_eq!(field("command"), NASTY);
        assert_eq!(field("cwd"), cwd);
        assert_eq!(field("out"), out.to_string_lossy());
        assert!(script.contains("[IO.FileMode]::CreateNew"));
        // Every argv element is fixed text or base64: nothing to inject through.
        assert!(launch
            .args
            .iter()
            .all(|a| !a.contains("rm -rf") && !a.contains("watchman-admin")));
    }

    /// Fails if `approved_command` stops binding the run to the card's text.
    #[test]
    fn a_command_changed_after_approval_is_refused() {
        let approved = command_digest("net stop spooler");
        assert_eq!(approved.len(), 64);
        assert!(approved_command("net stop spooler", &approved).is_ok());
        assert!(approved_command("net stop spooler", &approved.to_uppercase()).is_ok());
        assert!(approved_command("net stop spooler; del C:\\x", &approved).is_err());
        assert!(approved_command("net stop spooler ", &approved).is_err());
        assert_eq!(
            command_digest("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn a_refused_prompt_is_told_apart_from_a_failed_command() {
        assert!(prompt_declined(
            Platform::Windows,
            Some(1),
            CANCELLED_MARK,
            ""
        ));
        assert!(!prompt_declined(Platform::Windows, Some(1), "", ""));
        assert!(prompt_declined(
            Platform::MacOs,
            Some(1),
            "",
            "execution error: User canceled. (-128)"
        ));
        assert!(!prompt_declined(Platform::MacOs, Some(0), "", ""));
        assert!(prompt_declined(Platform::Linux, Some(126), "", ""));
        assert!(prompt_declined(Platform::Linux, Some(127), "", ""));
        assert!(!prompt_declined(Platform::Linux, Some(0), "", ""));
    }

    #[test]
    fn the_posix_runner_reports_the_commands_own_exit_code() {
        assert_eq!(
            posix_result("hello\n\nWATCHMAN_EXIT:3\n"),
            Some((3, "hello\n".into()))
        );
        assert_eq!(
            posix_result("\nWATCHMAN_EXIT:0\n"),
            Some((0, String::new()))
        );
        // A command that prints the marker cannot hide the real one after it.
        let forged = "\nWATCHMAN_EXIT:0\n\nWATCHMAN_EXIT:1\n";
        assert_eq!(posix_result(forged).map(|r| r.0), Some(1));
        assert_eq!(posix_result("no marker"), None);
    }

    #[test]
    fn encoded_powershell_is_utf16le_base64() {
        // "a" is 0x61 0x00 in UTF-16LE.
        assert_eq!(encoded_powershell("a"), "YQA=");
    }

    #[test]
    fn long_output_keeps_its_end() {
        let (short, cut) = truncate_output("done");
        assert_eq!((short.as_str(), cut), ("done", false));
        let long = format!("{}END", "x".repeat(OUTPUT_KEEP + 10));
        let (kept, cut) = truncate_output(&long);
        assert!(cut);
        assert!(kept.ends_with("END"));
        assert!(kept.starts_with("[earlier output cut]"));
    }
}
