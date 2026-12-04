// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Claude Code sessions working outside Watchman — in a terminal or an editor —
//! and what each is doing now, for the floating bar (`minibar.rs`,
//! `src/features/minibar/ui/MiniBar.tsx`), which would otherwise say "Idle"
//! while the owner chats with an agent somewhere else.
//!
//! Claude Code keeps one file per running session, `<config>/sessions/<pid>.json`,
//! whose `status` is "busy" while a turn runs. Only a busy one's transcript
//! (`<config>/projects/<folder>/<session>.jsonl`) is read, and only its tail:
//! the latest step it wrote says what the turn is doing. Codex sessions are found
//! from their rollouts instead (`agents_live_codex.rs`, parity row 24).

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How much of a transcript's end is read, growing until a step is found in it
/// (a single tool result can be longer than the first).
const TAILS: [u64; 3] = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveAgent {
    pub session_id: String,
    pub cwd: String,
    /// "Thinking", "Typing", "Editing"…, in the words of the bar's own sessions
    /// (`sessionDoing`, src/features/minibar/hooks/useMinimizeToBar.ts).
    pub doing: String,
    /// The agent CLI it runs in: "claude", or "codex" (`agents_live_codex.rs`).
    pub harness: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionFile {
    pid: u32,
    session_id: String,
    #[serde(default)]
    cwd: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    entrypoint: String,
}

/// The Claude Code and Codex sessions busy outside Watchman, leaving out `skip`
/// (the sessions Watchman runs itself, which the bar already counts).
#[tauri::command(async)]
pub fn agents_live(skip: Vec<String>) -> Vec<LiveAgent> {
    let mut live = claude_config_dir()
        .map(|config| busy_sessions(&config, &skip, crate::runtime::discovery::pid_alive))
        .unwrap_or_default();
    if let Some(home) = crate::agents_live_codex::codex_home() {
        live.extend(crate::agents_live_codex::busy_codex(
            &home,
            &skip,
            std::time::SystemTime::now(),
        ));
    }
    live
}

/// Claude Code's config folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`. Also
/// read by `claude_plugins.rs` for the official marketplace's catalog.
pub(crate) fn claude_config_dir() -> Option<PathBuf> {
    match std::env::var_os("CLAUDE_CONFIG_DIR") {
        Some(path) if !path.is_empty() => Some(PathBuf::from(path)),
        _ => crate::dirs_home().map(|home| PathBuf::from(home).join(".claude")),
    }
}

/// Every session file under `config` that is busy, alive (`alive(pid)`: a
/// session that crashed leaves its file behind) and a chat: headless runs
/// (`claude -p`, the SDK — Watchman's own chats and Incord's background jobs)
/// are not.
fn busy_sessions(config: &Path, skip: &[String], alive: impl Fn(u32) -> bool) -> Vec<LiveAgent> {
    let Ok(entries) = std::fs::read_dir(config.join("sessions")) else {
        return Vec::new();
    };
    let mut live: Vec<LiveAgent> = entries
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        .filter_map(|entry| {
            serde_json::from_slice::<SessionFile>(&std::fs::read(entry.path()).ok()?).ok()
        })
        .filter(|s| s.status == "busy" && s.entrypoint != "sdk-cli")
        .filter(|s| is_session_id(&s.session_id) && !skip.contains(&s.session_id))
        .filter(|s| alive(s.pid))
        .map(|s| {
            let transcript = config
                .join("projects")
                .join(folder_name(&s.cwd))
                .join(format!("{}.jsonl", s.session_id));
            let doing = transcript_doing(&transcript)
                .unwrap_or("Working")
                .to_string();
            LiveAgent {
                session_id: s.session_id,
                cwd: s.cwd,
                doing,
                harness: "claude".into(),
            }
        })
        .collect();
    live.sort_by(|a, b| a.session_id.cmp(&b.session_id));
    live
}

/// A session id is a UUID; anything else never becomes part of a path.
fn is_session_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Claude Code's folder for a working directory: every character but a letter
/// or a digit becomes `-` (`D:\Projects\app` → `D--Projects-app`).
fn folder_name(cwd: &str) -> String {
    cwd.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// What the turn in `transcript` is doing, from the latest step in its tail;
/// None when there is none to read.
fn transcript_doing(transcript: &Path) -> Option<&'static str> {
    let mut file = std::fs::File::open(transcript).ok()?;
    let len = file.metadata().ok()?.len();
    for tail in TAILS {
        let start = len.saturating_sub(tail);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut bytes = Vec::with_capacity((len - start) as usize);
        file.by_ref().take(tail).read_to_end(&mut bytes).ok()?;
        let text = String::from_utf8_lossy(&bytes);
        // Mid-file, the first line is a record cut in two.
        let lines = text.lines().skip(usize::from(start > 0));
        if let Some(step) = lines
            .filter_map(|line| step(&serde_json::from_str(line).ok()?))
            .last()
        {
            // A busy session whose transcript says the turn is over is starting
            // the next one, before its prompt is written.
            return Some(step.unwrap_or("Working"));
        }
        if start == 0 {
            break;
        }
    }
    None
}

/// One transcript record as a step of the turn: `Some(Some(doing))` while it
/// works, `Some(None)` where a turn ended, `None` for a record that says
/// neither (bookkeeping, a slash command, the owner's own `!` command).
fn step(record: &Value) -> Option<Option<&'static str>> {
    if record["isSidechain"] == true || record["isMeta"] == true {
        return None;
    }
    let content = &record["message"]["content"];
    match record["type"].as_str()? {
        "system" => (record["subtype"] == "turn_duration").then_some(None),
        "assistant" if record["isApiErrorMessage"] == true => Some(None),
        "assistant" => {
            let last = content.as_array()?.last()?;
            Some(Some(match last["type"].as_str()? {
                "thinking" | "redacted_thinking" => "Thinking",
                "text" => "Typing",
                "tool_use" => tool_doing(last["name"].as_str().unwrap_or("")),
                _ => return None,
            }))
        }
        "user" => {
            let said = match content {
                Value::String(text) => text.as_str(),
                Value::Array(items) => items
                    .iter()
                    .find_map(|item| match item["type"].as_str() {
                        Some("text") => item["text"].as_str(),
                        Some("tool_result") => Some(item["content"].as_str().unwrap_or("")),
                        _ => None,
                    })
                    .unwrap_or(""),
                _ => return None,
            };
            if said.starts_with("[Request interrupted") {
                return Some(None);
            }
            const NO_TURN: [&str; 5] = [
                "<command-name>",
                "<local-command-",
                "<bash-input>",
                "<bash-stdout>",
                "<bash-stderr>",
            ];
            if NO_TURN.iter().any(|tag| said.starts_with(tag)) {
                return None;
            }
            // A prompt, or a tool's result: the model is working out what next.
            Some(Some("Thinking"))
        }
        _ => None,
    }
}

/// A tool call in the bar's words, by the kind of work it is.
fn tool_doing(name: &str) -> &'static str {
    match name {
        "Bash" | "PowerShell" | "BashOutput" | "KillShell" | "Monitor" => "Running a command",
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => "Editing",
        "Read" | "Grep" | "Glob" | "LS" | "NotebookRead" => "Reading",
        "Agent" | "Task" => "Running an agent",
        "WebFetch" | "WebSearch" => "Searching the web",
        "AskUserQuestion" | "ExitPlanMode" => "Waiting for you",
        _ => "Working",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;
    use serde_json::json;

    const ID: &str = "180622b3-f647-4dee-8ff7-60f4dad1c983";

    fn session(dir: &Path, pid: u32, id: &str, status: &str, entrypoint: &str) {
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let file = json!({ "pid": pid, "sessionId": id, "cwd": "D:\\Projects\\app", "status": status, "entrypoint": entrypoint, "kind": "interactive" });
        std::fs::write(
            dir.join("sessions").join(format!("{pid}.json")),
            file.to_string(),
        )
        .unwrap();
    }

    fn transcript(dir: &Path, id: &str, records: &[Value]) {
        let folder = dir.join("projects").join("D--Projects-app");
        std::fs::create_dir_all(&folder).unwrap();
        let lines: Vec<String> = records.iter().map(Value::to_string).collect();
        std::fs::write(folder.join(format!("{id}.jsonl")), lines.join("\n") + "\n").unwrap();
    }

    fn prompt(text: &str) -> Value {
        json!({ "type": "user", "message": { "role": "user", "content": text } })
    }
    fn said(kind: &str, extra: Value) -> Value {
        let mut block = json!({ "type": kind });
        block
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!({ "type": "assistant", "message": { "role": "assistant", "content": [block] } })
    }
    fn result(text: &str) -> Value {
        json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "t", "content": text }] } })
    }
    fn ended() -> Value {
        json!({ "type": "system", "subtype": "turn_duration", "durationMs": 1200 })
    }
    fn bookkeeping() -> Value {
        json!({ "type": "attachment" })
    }

    fn doing_after(records: &[Value]) -> Vec<LiveAgent> {
        let dir = TestDir::new("agents-live");
        session(&dir, 7, ID, "busy", "cli");
        transcript(&dir, ID, records);
        busy_sessions(&dir, &[], |_| true)
    }

    #[test]
    fn a_busy_session_says_what_its_turn_is_doing_now() {
        let cases: [(Vec<Value>, &str); 8] = [
            (vec![prompt("Fix the build")], "Thinking"),
            (
                vec![
                    prompt("Fix it"),
                    said("thinking", json!({ "thinking": "…" })),
                ],
                "Thinking",
            ),
            (
                vec![
                    prompt("Fix it"),
                    said("text", json!({ "text": "The build fails because" })),
                ],
                "Typing",
            ),
            (
                vec![
                    prompt("Fix it"),
                    said("tool_use", json!({ "name": "Bash", "input": {} })),
                ],
                "Running a command",
            ),
            (
                vec![
                    prompt("Fix it"),
                    said("tool_use", json!({ "name": "Edit", "input": {} })),
                ],
                "Editing",
            ),
            (
                vec![
                    prompt("Fix it"),
                    said("tool_use", json!({ "name": "Grep", "input": {} })),
                ],
                "Reading",
            ),
            (
                vec![
                    prompt("Fix it"),
                    said("tool_use", json!({ "name": "Read", "input": {} })),
                    result("…"),
                    bookkeeping(),
                ],
                "Thinking",
            ),
            (
                vec![prompt("<task-notification>a job ended</task-notification>")],
                "Thinking",
            ),
        ];
        for (records, want) in cases {
            let live = doing_after(&records);
            assert_eq!(live.len(), 1, "{records:?}");
            assert_eq!(live[0].doing, want, "{records:?}");
            assert_eq!(live[0].session_id, ID);
        }
    }

    #[test]
    fn a_turn_that_ended_or_was_stopped_is_not_shown_as_still_at_work() {
        // Claude Code still says busy for a moment: the next turn is starting.
        let done = doing_after(&[
            prompt("Fix it"),
            said("text", json!({ "text": "Done." })),
            ended(),
            bookkeeping(),
        ]);
        assert_eq!(done[0].doing, "Working");
        let stopped = doing_after(&[
            prompt("Fix it"),
            said("tool_use", json!({ "name": "Bash" })),
            result("[Request interrupted by user for tool use]"),
        ]);
        assert_eq!(stopped[0].doing, "Working");
        // The owner's own `!` command and a slash command start no turn.
        let own = doing_after(&[
            prompt("Fix it"),
            said("text", json!({ "text": "Done." })),
            ended(),
            prompt("<bash-input>ls</bash-input>"),
        ]);
        assert_eq!(own[0].doing, "Working");
    }

    #[test]
    fn only_busy_live_chats_count_and_never_the_ones_watchman_runs() {
        let dir = TestDir::new("agents-live-filter");
        session(
            &dir,
            1,
            "aaaaaaaa-0000-0000-0000-000000000001",
            "busy",
            "cli",
        );
        session(
            &dir,
            2,
            "aaaaaaaa-0000-0000-0000-000000000002",
            "idle",
            "cli",
        );
        session(
            &dir,
            3,
            "aaaaaaaa-0000-0000-0000-000000000003",
            "busy",
            "sdk-cli",
        );
        session(
            &dir,
            4,
            "aaaaaaaa-0000-0000-0000-000000000004",
            "busy",
            "claude-vscode",
        );
        session(
            &dir,
            5,
            "aaaaaaaa-0000-0000-0000-000000000005",
            "busy",
            "cli",
        );
        session(
            &dir,
            6,
            "aaaaaaaa-0000-0000-0000-000000000006",
            "busy",
            "cli",
        );
        session(&dir, 8, "../../escape", "busy", "cli");
        std::fs::write(dir.join("sessions").join("9.json"), "not json").unwrap();
        // 5 has crashed, leaving its file; 6 is one of Watchman's own.
        let live = busy_sessions(
            &dir,
            &["aaaaaaaa-0000-0000-0000-000000000006".into()],
            |pid| pid != 5,
        );
        let ids: Vec<&str> = live.iter().map(|a| a.session_id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "aaaaaaaa-0000-0000-0000-000000000001",
                "aaaaaaaa-0000-0000-0000-000000000004"
            ]
        );
        // No transcript to read: still at work.
        assert!(live.iter().all(|a| a.doing == "Working"));
    }

    #[test]
    fn a_long_transcript_is_read_from_its_end_past_a_record_cut_in_two() {
        let dir = TestDir::new("agents-live-tail");
        session(&dir, 7, ID, "busy", "cli");
        let huge = "x".repeat(300 * 1024);
        transcript(
            &dir,
            ID,
            &[
                prompt("Fix it"),
                said("tool_use", json!({ "name": "Read" })),
                result(&huge),
                said("tool_use", json!({ "name": "Write" })),
            ],
        );
        assert_eq!(busy_sessions(&dir, &[], |_| true)[0].doing, "Editing");
        // The step itself longer than the first tail: read further back.
        transcript(
            &dir,
            ID,
            &[prompt("Fix it"), said("text", json!({ "text": huge }))],
        );
        assert_eq!(busy_sessions(&dir, &[], |_| true)[0].doing, "Typing");
    }

    #[test]
    fn claude_names_a_folder_after_its_path() {
        assert_eq!(
            folder_name("D:\\Projects\\watchman"),
            "D--Projects-watchman"
        );
        assert_eq!(folder_name("/Users/me/my_app.v2"), "-Users-me-my-app-v2");
    }
}
