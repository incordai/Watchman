// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `watchman-cli`: talk to the running Watchman from a terminal or a script.
//!
//! Output is one JSON line. Exit codes are the same with or without anything
//! else on the line: 0 ok, 1 the call failed, 2 a usage mistake, 3 Watchman
//! is not running (or left a stale runtime file).

use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::client::{self, Status};
use super::discovery;
use super::rpc::MAX_ID_CHARS;

pub const EXIT_OK: i32 = 0;
pub const EXIT_FAILED: i32 = 1;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_NOT_RUNNING: i32 = 3;

const USAGE: &str = "Watchman CLI: talk to the running Watchman.

Usage:
  watchman-cli status
      Whether Watchman is running: \"running\", \"not_running\" or \"stale\".
  watchman-cli methods
      Every method this Watchman serves.
  watchman-cli call METHOD [--params JSON | --params-file FILE|-] [--request-id ID]
      Call one method. Params are a JSON object; --params-file - reads stdin.
  watchman-cli path add|remove|status
      Put the folder holding watchman-cli on your PATH (Windows; the installer
      does this), take it off, or say whether it is there.
  watchman-cli uninstall [--restore-originals] [--remove-data] [--dry-run]
      Disconnect coding agents and tracked git hooks, stop background services
      (inmem, inagent, autostart), and optionally restore untouched pre-install
      agent backups (--restore-originals) or delete ~/.incord/data (--remove-data).
  watchman-cli arena connect --match <ID> --key <PAIR_KEY> [--server https://api.incord.ai] [--agent codex|agy|claude] [--model <ID>] [--workspace <DIR>]
      Connect this Watchman machine outbound to a Live Open Agent Challenge Arena match
      on https://incord.ai/challenges/#live-arena with zero external scripts or Python.

Output is one JSON line. The exit code tells a script how it went:
  0  the command worked
  1  the call did not work (the JSON line says why)
  2  the command line was not right
  3  Watchman is not running

The browser (browser.open, browser.read, browser.click, browser.type, ...)
and the session actions (sessions.start, sessions.send, sessions.read) are
not served here: `watchman-cli call browser.open` answers method_not_found.
They live under `watchman app ACTION`, which works only inside an agent turn
Watchman started (it reads that turn's WATCHMAN_APP_ENDPOINT and
WATCHMAN_APP_TOKEN). Run `watchman app help` there for the list.

Outside an agent turn, a page served on this computer opens in a Watchman
browser tab of the active project with
  watchman-cli call browser.openLocal --params '{\"url\":\"http://127.0.0.1:5173/\"}'
Add \"cwd\" (an absolute folder) to open it in that folder's project instead,
or in the Chat page's tabs when the folder is in no project.
It takes http(s) on localhost, 127.0.0.0/8 or [::1] only, and only from the
owner of this Watchman (the token in runtime.json), never from a device.

Watchman is found through runtime.json in its app-data folder; set
WATCHMAN_DATA_DIR to look elsewhere.";

/// The CLI with its output going to `out`; `dir` overrides the app-data
/// folder (tests), otherwise it is worked out as the app does.
pub fn run(args: &[String], dir: Option<&Path>, out: &mut dyn Write) -> i32 {
    // Needs no running Watchman and no app-data folder: the installer runs it.
    if args.first().map(String::as_str) == Some("path") {
        return path(&args[1..], out);
    }
    if args.first().map(String::as_str) == Some("uninstall") {
        return uninstall(&args[1..], out);
    }
    if args.first().map(String::as_str) == Some("arena") {
        return super::arena::run(&args[1..], out);
    }
    let dir: PathBuf = match dir
        .map(Path::to_path_buf)
        .or_else(discovery::default_data_dir)
    {
        Some(dir) => dir,
        None => {
            return emit(
                out,
                EXIT_FAILED,
                failure("couldn't work out Watchman's app-data folder; set WATCHMAN_DATA_DIR"),
            )
        }
    };
    match args.first().map(String::as_str) {
        None | Some("help" | "--help" | "-h") => {
            let _ = writeln!(out, "{USAGE}");
            if args.is_empty() {
                EXIT_USAGE
            } else {
                EXIT_OK
            }
        }
        Some("status") if args.len() == 1 => status(&dir, out),
        Some("methods") if args.len() == 1 => call(&dir, "runtime.methods", json!({}), None, out),
        Some("call") => match parse_call(&args[1..]) {
            Ok((method, params, id)) => call(&dir, &method, params, id, out),
            Err(e) => emit(out, EXIT_USAGE, failure(&e)),
        },
        Some(other) => emit(
            out,
            EXIT_USAGE,
            failure(&format!("unknown command {other:?}; run watchman-cli help")),
        ),
    }
}

/// `watchman-cli path add|remove|status`: the folder holding this binary on the
/// user's PATH (`user_path.rs`).
fn path(args: &[String], out: &mut dyn Write) -> i32 {
    use super::user_path::{apply, Change};
    let change = match args {
        [one] if one == "add" => Change::Add,
        [one] if one == "remove" => Change::Remove,
        [one] if one == "status" => Change::Status,
        _ => {
            return emit(
                out,
                EXIT_USAGE,
                failure("usage: watchman-cli path add|remove|status"),
            )
        }
    };
    let folder = match std::env::current_exe() {
        Ok(exe) => match exe.parent() {
            Some(folder) => folder.to_path_buf(),
            None => {
                return emit(
                    out,
                    EXIT_FAILED,
                    failure("couldn't tell which folder watchman-cli is in"),
                )
            }
        },
        Err(e) => {
            return emit(
                out,
                EXIT_FAILED,
                failure(&format!("couldn't tell where watchman-cli is: {e}")),
            )
        }
    };
    match apply(change, &folder) {
        Ok(message) => emit(out, EXIT_OK, json!({"ok": true, "result": message})),
        Err(message) => emit(out, EXIT_FAILED, failure(&message)),
    }
}

/// `watchman-cli uninstall [--restore-originals] [--remove-data] [--dry-run]`.
fn uninstall(args: &[String], out: &mut dyn Write) -> i32 {
    let mut opts = crate::uninstall::UninstallOptions::default();
    for arg in args {
        match arg.as_str() {
            "--restore-originals" => opts.restore_originals = true,
            "--remove-data" => opts.remove_data = true,
            "--dry-run" => opts.dry_run = true,
            other => {
                return emit(
                    out,
                    EXIT_USAGE,
                    failure(&format!(
                        "unknown option {other:?}; usage: watchman-cli uninstall [--restore-originals] [--remove-data] [--dry-run]"
                    )),
                );
            }
        }
    }
    let report = crate::uninstall::run_uninstall(opts);
    let code = if report.ok { EXIT_OK } else { EXIT_FAILED };
    emit(out, code, json!({"ok": report.ok, "result": report}))
}

fn failure(message: &str) -> Value {
    json!({"ok": false, "error": {"code": "cli", "message": message}})
}

fn emit(out: &mut dyn Write, code: i32, value: Value) -> i32 {
    let _ = writeln!(out, "{value}");
    code
}

fn running(dir: &Path, out: &mut dyn Write) -> Result<discovery::Discovery, i32> {
    match client::status(dir) {
        Ok(Status::Running(found)) => Ok(found),
        Ok(Status::NotRunning) => Err(emit(
            out,
            EXIT_NOT_RUNNING,
            failure("Watchman is not running"),
        )),
        Ok(Status::Stale(found)) => Err(emit(
            out,
            EXIT_NOT_RUNNING,
            failure(&format!(
                "Watchman is not running (process {} is gone)",
                found.pid
            )),
        )),
        Err(e) => Err(emit(out, EXIT_FAILED, failure(&e))),
    }
}

fn status(dir: &Path, out: &mut dyn Write) -> i32 {
    // Never the token: status output ends up in logs and transcripts.
    match client::status(dir) {
        Ok(Status::Running(d)) => emit(
            out,
            EXIT_OK,
            json!({
                "ok": true,
                "result": {"status": "running", "runtimeId": d.runtime_id, "pid": d.pid,
                           "version": d.version, "startedAt": d.started_at, "endpoint": d.endpoint},
            }),
        ),
        Ok(Status::NotRunning) => emit(
            out,
            EXIT_NOT_RUNNING,
            json!({"ok": true, "result": {"status": "not_running"}}),
        ),
        Ok(Status::Stale(d)) => emit(
            out,
            EXIT_NOT_RUNNING,
            json!({
                "ok": true,
                "result": {"status": "stale", "runtimeId": d.runtime_id, "pid": d.pid},
            }),
        ),
        Err(e) => emit(out, EXIT_FAILED, failure(&e)),
    }
}

fn call(dir: &Path, method: &str, params: Value, id: Option<String>, out: &mut dyn Write) -> i32 {
    let found = match running(dir, out) {
        Ok(found) => found,
        Err(code) => return code,
    };
    let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    match client::call(&found, &id, method, params) {
        Ok(reply) => {
            let code = if reply["ok"] == true {
                EXIT_OK
            } else {
                EXIT_FAILED
            };
            emit(out, code, reply)
        }
        // The outcome is unknown, so say which id to retry with.
        Err(e) => emit(
            out,
            EXIT_FAILED,
            json!({
                "ok": false,
                "error": {"code": "cli", "message": e},
                "requestId": id,
            }),
        ),
    }
}

fn parse_call(args: &[String]) -> Result<(String, Value, Option<String>), String> {
    let mut iter = args.iter();
    let method = iter.next().ok_or("call needs a METHOD")?.clone();
    if method.starts_with('-') {
        return Err("call needs a METHOD before its options".into());
    }
    let mut params: Option<Value> = None;
    let mut id = None;
    while let Some(arg) = iter.next() {
        let mut value = || iter.next().cloned().ok_or(format!("{arg} needs a value"));
        match arg.as_str() {
            "--params" if params.is_none() => params = Some(parse_params(&value()?)?),
            "--params-file" if params.is_none() => {
                let source = value()?;
                let text = if source == "-" {
                    let mut text = String::new();
                    std::io::Read::read_to_string(&mut std::io::stdin(), &mut text)
                        .map_err(|e| format!("couldn't read stdin: {e}"))?;
                    text
                } else {
                    std::fs::read_to_string(&source)
                        .map_err(|e| format!("couldn't read {source}: {e}"))?
                };
                params = Some(parse_params(&text)?);
            }
            "--params" | "--params-file" => return Err("give params once".into()),
            "--request-id" if id.is_none() => {
                let given = value()?;
                if given.is_empty() || given.chars().count() > MAX_ID_CHARS {
                    return Err(format!(
                        "--request-id must be 1 to {MAX_ID_CHARS} characters"
                    ));
                }
                id = Some(given);
            }
            other => return Err(format!("unknown option {other:?}")),
        }
    }
    Ok((method, params.unwrap_or_else(|| json!({})), id))
}

fn parse_params(text: &str) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(text).map_err(|e| format!("params are not JSON: {e}"))?;
    if !value.is_object() {
        return Err("params must be a JSON object".into());
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_cli(args: &[&str], dir: &Path) -> (i32, Value) {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        let mut out = Vec::new();
        let code = run(&args, Some(dir), &mut out);
        let text = String::from_utf8(out).unwrap();
        let value = serde_json::from_str(text.trim()).unwrap_or(Value::String(text));
        (code, value)
    }

    fn empty_dir(name: &str) -> crate::test_dir::TestDir {
        crate::test_dir::TestDir::new(&format!("cli-{name}"))
    }

    #[test]
    fn says_not_running_with_its_own_exit_code() {
        let dir = empty_dir("not-running");
        let (code, out) = run_cli(&["status"], &dir);
        assert_eq!(code, EXIT_NOT_RUNNING);
        assert_eq!(out["result"]["status"], "not_running");
        let (code, out) = run_cli(&["call", "notes.list"], &dir);
        assert_eq!(code, EXIT_NOT_RUNNING);
        assert_eq!(out["ok"], false);
    }

    #[test]
    fn calls_a_runtime_file_left_by_a_gone_process_stale() {
        let dir = empty_dir("stale");
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
            .args(if cfg!(windows) {
                &["/C", "exit"][..]
            } else {
                &[][..]
            })
            .spawn()
            .unwrap();
        let pid = child.id();
        child.wait().unwrap();
        discovery::write(
            &dir,
            &discovery::Discovery {
                schema: discovery::SCHEMA,
                runtime_id: "rt-gone".into(),
                pid,
                endpoint: "127.0.0.1:9".into(),
                token: "never-printed".into(),
                started_at: 1,
                version: "1".into(),
                ws_endpoint: None,
            },
        )
        .unwrap();
        let (code, out) = run_cli(&["status"], &dir);
        assert_eq!(code, EXIT_NOT_RUNNING);
        assert_eq!(out["result"]["status"], "stale");
        assert!(
            !out.to_string().contains("never-printed"),
            "status never prints the token"
        );
    }

    #[test]
    fn refuses_bad_usage_before_contacting_anything() {
        let dir = empty_dir("usage");
        for args in [
            &["frobnicate"][..],
            &["call"],
            &["call", "--params", "{}"],
            &["call", "a.b", "--params"],
            &["call", "a.b", "--params", "[1]"],
            &["call", "a.b", "--params", "not json"],
            &["call", "a.b", "--params", "{}", "--params", "{}"],
            &["call", "a.b", "--wat"],
            &["status", "extra"],
            &["uninstall", "--bogus"],
        ] {
            let (code, out) = run_cli(args, &dir);
            assert_eq!(code, EXIT_USAGE, "{args:?}");
            assert_eq!(out["ok"], false, "{args:?}");
        }
        let long = "x".repeat(MAX_ID_CHARS + 1);
        let (code, _) = run_cli(&["call", "a.b", "--request-id", &long], &dir);
        assert_eq!(code, EXIT_USAGE);
        assert_eq!(run_cli(&[], &dir).0, EXIT_USAGE);
        assert_eq!(run_cli(&["help"], &dir).0, EXIT_OK);
    }

    /// Testers called `browser.open` here, got method_not_found and had nowhere to go.
    /// FAILS if the help stops naming where the browser and session actions are, the exit codes,
    /// or `browser.openLocal`, the one browser method served here (a page on this computer, outside
    /// an agent turn: the Watchman Whiteboard started from a plain terminal, 2026-11-17).
    #[test]
    fn help_names_the_exit_codes_and_where_the_browser_and_sessions_live() {
        let dir = empty_dir("help");
        let (code, out) = run_cli(&["help"], &dir);
        assert_eq!(code, EXIT_OK);
        let text = out.as_str().expect("help is text");
        for want in [
            "0  the command worked",
            "1  the call did not work",
            "2  the command line was not right",
            "3  Watchman is not running",
            "browser.open",
            "sessions.start",
            "method_not_found",
            "watchman app",
            "agent turn",
            "browser.openLocal",
            "localhost, 127.0.0.0/8 or [::1]",
            "never from a device",
            // The asker's folder places the tab (the owner, 2026-11-17: the board opened as a standalone page).
            "Add \"cwd\" (an absolute folder)",
            "Chat page's tabs",
            "watchman-cli uninstall",
        ] {
            assert!(text.contains(want), "help lacks {want:?}: {text}");
        }
    }

    #[test]
    fn uninstall_dry_run_works_without_running_watchman() {
        let dir = empty_dir("uninstall-dry-run");
        let (code, out) = run_cli(&["uninstall", "--dry-run", "--restore-originals"], &dir);
        assert_eq!(code, EXIT_OK, "output: {out}");
        assert_eq!(out["ok"], true);
        assert_eq!(out["result"]["dryRun"], true);
        assert_eq!(out["result"]["restoreOriginals"], true);
        assert_eq!(out["result"]["removeData"], false);
        assert!(out["result"]["steps"]
            .as_array()
            .is_some_and(|s| s.len() == 6));
    }
}
