// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Sign a Codex account profile in with an API key (Settings › Providers ›
//! Accounts).
//!
//! Codex ignores API keys in its environment when it runs as `app-server`;
//! its own route is `codex login --with-api-key`, which reads the key from
//! stdin and keeps it in the profile's `auth.json` — Codex's storage, not
//! Watchman's. The key only ever goes to that child's stdin: never argv,
//! never a log, never back to the UI. Removing the account removes the
//! profile, and the key with it (`harness::provider_account_remove`).

use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use tauri::AppHandle;

/// The login only writes a file; a run this long is stuck, not slow.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(60);
const POLL: Duration = Duration::from_millis(50);
const MAX_ERROR_LEN: usize = 400;

#[tauri::command(async)]
pub fn provider_account_codex_api_login(
    app: AppHandle,
    account_id: String,
    key: String,
) -> Result<(), String> {
    let key = crate::provider_keys::clean_key(&key)?;
    crate::harness::validate_provider_account("codex", &account_id)?;
    let home = crate::harness::provider_account_dir(&app, "codex", Some(&account_id))?
        .ok_or_else(|| "The default Codex account signs in through Codex itself.".to_string())?;
    // This flow signs in with the key, so unlike `cli_not_found` it does not tell
    // the owner to run `codex login`.
    let codex = crate::harness::resolve_codex().ok_or_else(|| {
        let entry = &crate::memory_engine::settings().watchman["agent_cli"]["codex"];
        format!(
            "{} not found. Install it from {}, then retry.",
            entry["name"].as_str().unwrap_or("Codex CLI"),
            entry["install_url"].as_str().unwrap_or("its website")
        )
    })?;
    codex_api_login(&codex, &home, key)
}

/// Run `codex login --with-api-key` against the profile at `home`, with the
/// key on stdin. On failure, Codex's own message (with the key redacted).
pub(crate) fn codex_api_login(codex: &Path, home: &Path, key: &str) -> Result<(), String> {
    let mut cmd = Command::new(codex);
    cmd.args(["login", "--with-api-key"])
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::harness::prepare_child(&mut cmd, &codex.to_string_lossy());
    // The same isolation a Codex account's turns get (`apply_account_env`).
    cmd.env("CODEX_HOME", home)
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .env_remove("CODEX_ACCESS_TOKEN");

    // Managed like an agent: if Watchman dies mid-sign-in, so does Codex.
    let mut child = crate::harness::spawn_managed(&mut cmd)
        .map_err(|e| format!("Couldn't start Codex: {e}"))?;
    let _watched = crate::reaper::watch(child.id());
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let written = match child.stdin.take() {
        // Dropping stdin at the end of this arm is the end of input.
        Some(mut stdin) => stdin
            .write_all(key.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .map_err(|e| e.to_string()),
        None => Err("no stdin".to_string()),
    };

    let deadline = Instant::now() + LOGIN_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(POLL),
            Ok(None) => {
                // The whole tree: an npm-installed `codex` is a Node wrapper
                // whose native binary would outlive the wrapper alone.
                crate::harness::terminate_all(&[child.id()]);
                let _ = child.wait();
                return Err("Codex sign-in timed out. Please try again.".into());
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Codex sign-in failed: {e}"));
            }
        }
    };
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    if status.success() && written.is_ok() {
        return Ok(());
    }
    Err(failure_message(
        &stderr,
        &stdout,
        key,
        status.code(),
        written.err(),
    ))
}

fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> JoinHandle<String> {
    thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut pipe) = pipe {
            let mut bytes = Vec::new();
            let _ = pipe.read_to_end(&mut bytes);
            text = String::from_utf8_lossy(&bytes).into_owned();
        }
        text
    })
}

/// Codex's own words for the failure: the last lines it wrote, key redacted.
fn failure_message(
    stderr: &str,
    stdout: &str,
    key: &str,
    code: Option<i32>,
    write_error: Option<String>,
) -> String {
    let said = [stderr, stdout]
        .into_iter()
        .map(|text| strip_ansi(text).replace(key, "[key]"))
        .map(|text| {
            text.lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .find(|text| !text.is_empty());
    let detail = match (said, write_error) {
        (Some(text), _) => text,
        (None, Some(e)) => format!("Couldn't hand the key to Codex: {e}"),
        (None, None) => match code {
            Some(code) => format!("Codex sign-in exited with code {code}."),
            None => "Codex sign-in exited unexpectedly.".to_string(),
        },
    };
    if detail.chars().count() > MAX_ERROR_LEN {
        let cut: String = detail.chars().take(MAX_ERROR_LEN - 1).collect();
        format!("{cut}…")
    } else {
        detail
    }
}

/// Drop terminal colour codes (`ESC [ … letter`) from CLI output.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() {
                if next.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};

    fn placeholder_key() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        format!("probe-{nanos}")
    }

    #[test]
    fn a_failure_reports_codex_words_without_the_key() {
        let key = placeholder_key();
        let stderr = format!("\u{1b}[31mError:\u{1b}[0m could not save {key}\n\n  try again\n");
        let message = failure_message(&stderr, "", &key, Some(1), None);
        assert_eq!(message, "Error: could not save [key] try again");
        assert!(!message.contains(&key));

        assert_eq!(
            failure_message("", "", &key, Some(2), None),
            "Codex sign-in exited with code 2."
        );
        assert_eq!(
            failure_message("", "", &key, Some(0), Some("broken pipe".into())),
            "Couldn't hand the key to Codex: broken pipe"
        );
        let long = "x".repeat(MAX_ERROR_LEN * 2);
        assert_eq!(
            failure_message(&long, "", &key, Some(1), None)
                .chars()
                .count(),
            MAX_ERROR_LEN
        );
    }

    /// Ask `codex app-server` (with `CODEX_HOME=home`) who is signed in.
    fn codex_account_read(codex: &Path, home: &Path) -> serde_json::Value {
        let mut cmd = Command::new(codex);
        cmd.arg("app-server")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        crate::harness::prepare_child(&mut cmd, &codex.to_string_lossy());
        cmd.env("CODEX_HOME", home);
        let mut child = cmd.spawn().expect("start codex app-server");
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let send = |stdin: &mut std::process::ChildStdin, value: serde_json::Value| {
            writeln!(stdin, "{value}")
                .and_then(|_| stdin.flush())
                .expect("write");
        };
        let wait_for = |id: u64| -> serde_json::Value {
            let deadline = Instant::now() + Duration::from_secs(20);
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                let line = rx.recv_timeout(left).expect("app-server answered in time");
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                    if value.get("id").and_then(|v| v.as_u64()) == Some(id) {
                        return value;
                    }
                }
            }
        };
        send(
            &mut stdin,
            serde_json::json!({"id": 1, "method": "initialize", "params": {
                "clientInfo": {"name": "watchman", "title": "Watchman", "version": "0.1.0"}
            }}),
        );
        wait_for(1);
        send(&mut stdin, serde_json::json!({"method": "initialized"}));
        send(
            &mut stdin,
            serde_json::json!({"id": 2, "method": "account/read", "params": {}}),
        );
        let answer = wait_for(2);
        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();
        answer
    }

    /// Live: the command's own path signs a throwaway profile in with a
    /// placeholder key, and Codex then reports an API-key account for it.
    /// Opt-in (`-- --ignored`); set TMP/TMPDIR to choose where the profile goes.
    #[test]
    #[ignore = "live: needs the Codex CLI installed; signs a throwaway profile in"]
    fn a_placeholder_key_signs_a_throwaway_profile_in() {
        let codex = crate::harness::resolve_codex().expect("codex installed");
        let home =
            std::env::temp_dir().join(format!("watchman-codex-apikey-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let key = placeholder_key();

        let login = codex_api_login(&codex, &home, &key);
        let account = login
            .as_ref()
            .ok()
            .map(|_| codex_account_read(&codex, &home));
        let kept_in_profile = home.join("auth.json").is_file();
        std::fs::remove_dir_all(&home).unwrap();

        login.expect("codex login --with-api-key");
        let account = account.unwrap();
        println!(
            "account/read -> {}",
            account.get("result").unwrap_or(&account)
        );
        assert_eq!(account["result"]["account"]["type"], "apiKey");
        assert!(
            kept_in_profile,
            "Codex keeps the key in the profile's auth.json"
        );
        assert!(
            !home.exists(),
            "removing the profile removes the key with it"
        );
    }
}
