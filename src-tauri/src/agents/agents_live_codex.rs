// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Codex sessions working outside Watchman (parity row 24), for the floating bar beside the Claude Code ones
//! (`agents_live.rs`). Codex keeps no per-process status file; each session writes its rollout,
//! `<CODEX_HOME>/sessions/<yyyy>/<mm>/<dd>/rollout-<time>-<id>.jsonl`, as it works (read on codex-cli 0.167):
//! the first line is the session's `session_meta` (its id, folder, `originator` and `source`), and each turn is
//! an `event_msg` `task_started` ... `task_complete` or `turn_aborted`, with its `response_item`s between.
//!
//! A session counts while its last turn is open and its rollout was written within `QUIET` (a crashed Codex
//! leaves an open turn behind, and a turn writes at every step). Left out: Watchman's own (`originator`
//! "watchman", and the ids in `skip`), headless runs (`codex exec`: source "exec", Incord's background jobs among
//! them) and subagents (their lead is the one shown). Only the two newest day folders are read, and of each
//! rollout only its first line and its tail.

use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::Value;

use crate::agents_live::LiveAgent;

/// A rollout not written to for this long is no longer taken as running.
const QUIET: Duration = Duration::from_secs(15 * 60);
/// How much of a rollout's end is read for its last turn and step.
const TAIL: u64 = 2 * 1024 * 1024;
/// How many day folders are read, newest first: a turn that started before midnight is still in yesterday's.
const DAYS: usize = 2;

/// Codex's home: `CODEX_HOME`, else `~/.codex`.
pub(crate) fn codex_home() -> Option<PathBuf> {
    match std::env::var_os("CODEX_HOME") {
        Some(path) if !path.is_empty() => Some(PathBuf::from(path)),
        _ => crate::dirs_home().map(|home| PathBuf::from(home).join(".codex")),
    }
}

/// The Codex sessions at work outside Watchman under `home`, but for `skip`, as of `now`.
pub(crate) fn busy_codex(home: &Path, skip: &[String], now: SystemTime) -> Vec<LiveAgent> {
    let mut live: Vec<LiveAgent> = newest_days(&home.join("sessions"))
        .iter()
        .flat_map(|day| std::fs::read_dir(day).into_iter().flatten().flatten())
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
        .filter(|path| {
            let written = std::fs::metadata(path).and_then(|m| m.modified()).ok();
            written.is_some_and(|at| now.duration_since(at).map_or(true, |age| age <= QUIET))
        })
        .filter_map(|path| busy_rollout(&path, skip))
        .collect();
    live.sort_by(|a, b| a.session_id.cmp(&b.session_id));
    live
}

/// The `DAYS` newest `yyyy/mm/dd` folders under `sessions`, newest first.
fn newest_days(sessions: &Path) -> Vec<PathBuf> {
    let children = |dir: &Path| -> Vec<PathBuf> {
        let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        found.sort();
        found.reverse();
        found
    };
    let mut days = Vec::new();
    for year in children(sessions) {
        for month in children(&year) {
            for day in children(&month) {
                days.push(day);
                if days.len() == DAYS {
                    return days;
                }
            }
        }
    }
    days
}

/// One rollout as a session at work, or None: finished, Watchman's own, headless, a subagent or unreadable.
fn busy_rollout(path: &Path, skip: &[String]) -> Option<LiveAgent> {
    let mut first = String::new();
    BufReader::new(std::fs::File::open(path).ok()?)
        .read_line(&mut first)
        .ok()?;
    let meta: Value = serde_json::from_str(&first).ok()?;
    let meta = &meta["payload"];
    let id = meta["id"].as_str()?;
    let outside = meta["originator"].as_str() != Some("watchman")
        && meta["source"].as_str() != Some("exec")
        && meta["source"].get("subagent").is_none()
        && !skip.iter().any(|s| s == id);
    if !outside {
        return None;
    }
    let (open, doing) = last_turn(&tail(path)?);
    open.then(|| LiveAgent {
        session_id: id.to_string(),
        cwd: meta["cwd"].as_str().unwrap_or("").to_string(),
        doing: doing.unwrap_or("Working").to_string(),
        harness: "codex".into(),
    })
}

/// The last `TAIL` bytes of `path`, its first line dropped when it was cut in two.
fn tail(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Some(if start > 0 {
        text.split_once('\n')
            .map(|(_, rest)| rest.to_string())
            .unwrap_or_default()
    } else {
        text
    })
}

/// Whether the last turn in `text` is still open (a tail that holds no turn event at all, from a turn longer
/// than it, counts as open: the rollout was written within `QUIET`), and what its latest step is doing.
fn last_turn(text: &str) -> (bool, Option<&'static str>) {
    let mut open: Option<bool> = None;
    let mut doing = None;
    for record in text
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
    {
        let payload = &record["payload"];
        match (record["type"].as_str(), payload["type"].as_str()) {
            (Some("event_msg"), Some("task_started")) => {
                open = Some(true);
                doing = Some("Thinking");
            }
            (Some("event_msg"), Some("task_complete" | "turn_aborted")) => {
                open = Some(false);
                doing = None;
            }
            (Some("response_item"), Some(kind)) => {
                if let Some(step) = step(kind, payload) {
                    doing = Some(step);
                }
            }
            _ => {}
        }
    }
    (open.unwrap_or(true), doing)
}

/// One rollout item as the bar's word for the step, in the words of `agents_live.rs` `tool_doing`.
fn step(kind: &str, payload: &Value) -> Option<&'static str> {
    Some(match kind {
        "reasoning" => "Thinking",
        "message" if payload["role"] == "assistant" => "Typing",
        "message" if payload["role"] == "user" => "Thinking",
        "function_call_output" | "custom_tool_call_output" => "Thinking",
        "function_call" | "custom_tool_call" => match payload["name"].as_str().unwrap_or("") {
            "exec" | "exec_command" | "shell" | "local_shell" | "write_stdin" => {
                "Running a command"
            }
            "apply_patch" => "Editing",
            "spawn_agent" | "wait" | "wait_agent" | "send_input" => "Running an agent",
            name if name.starts_with("request_user_input") => "Waiting for you",
            _ => "Working",
        },
        "web_search_call" => "Searching the web",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;
    use serde_json::json;

    const ID: &str = "01a1eb06-f74a-75d0-8a09-686cb73ca42a";

    fn meta(id: &str, originator: &str, source: Value) -> Value {
        json!({ "type": "session_meta", "payload": { "id": id, "cwd": "D:\\Projects\\app", "originator": originator, "source": source } })
    }
    fn event(kind: &str) -> Value {
        json!({ "type": "event_msg", "payload": { "type": kind } })
    }
    fn item(kind: &str, extra: Value) -> Value {
        let mut payload = json!({ "type": kind });
        payload
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!({ "type": "response_item", "payload": payload })
    }
    fn rollout(home: &Path, day: &str, name: &str, records: &[Value]) {
        let dir = home.join("sessions").join(day);
        std::fs::create_dir_all(&dir).unwrap();
        let lines: Vec<String> = records.iter().map(Value::to_string).collect();
        std::fs::write(
            dir.join(format!("rollout-{name}.jsonl")),
            lines.join("\n") + "\n",
        )
        .unwrap();
    }
    fn busy_after(records: &[Value]) -> Vec<LiveAgent> {
        let home = TestDir::new("codex-live");
        let mut all = vec![meta(ID, "codex-tui", json!("cli"))];
        all.extend_from_slice(records);
        rollout(&home, "2026/11/17", ID, &all);
        busy_codex(&home, &[], SystemTime::now())
    }

    /// Fails if a Codex session at work in a terminal is not shown, or not with what its turn is doing now.
    #[test]
    fn an_open_turn_says_what_it_is_doing_now() {
        let cases: [(Vec<Value>, &str); 6] = [
            (vec![event("task_started")], "Thinking"),
            (
                vec![event("task_started"), item("reasoning", json!({}))],
                "Thinking",
            ),
            (
                vec![
                    event("task_started"),
                    item("message", json!({ "role": "assistant" })),
                ],
                "Typing",
            ),
            (
                vec![
                    event("task_started"),
                    item("custom_tool_call", json!({ "name": "exec" })),
                ],
                "Running a command",
            ),
            (
                vec![
                    event("task_started"),
                    item("function_call", json!({ "name": "spawn_agent" })),
                ],
                "Running an agent",
            ),
            (
                vec![
                    event("task_started"),
                    item("custom_tool_call", json!({ "name": "exec" })),
                    item("custom_tool_call_output", json!({})),
                ],
                "Thinking",
            ),
        ];
        for (records, want) in cases {
            let live = busy_after(&records);
            assert_eq!(live.len(), 1, "{records:?}");
            assert_eq!(
                (
                    live[0].session_id.as_str(),
                    live[0].doing.as_str(),
                    live[0].harness.as_str()
                ),
                (ID, want, "codex")
            );
            assert_eq!(live[0].cwd, "D:\\Projects\\app");
        }
    }

    /// Fails if a finished or stopped turn still shows, or a session that went quiet (a crashed Codex) does.
    #[test]
    fn a_finished_stopped_or_quiet_session_is_not_shown() {
        assert!(busy_after(&[
            event("task_started"),
            item("message", json!({ "role": "assistant" })),
            event("task_complete")
        ])
        .is_empty());
        assert!(busy_after(&[event("task_started"), event("turn_aborted")]).is_empty());
        let home = TestDir::new("codex-live-quiet");
        rollout(
            &home,
            "2026/11/17",
            ID,
            &[meta(ID, "codex-tui", json!("cli")), event("task_started")],
        );
        let later = SystemTime::now() + QUIET + Duration::from_secs(60);
        assert!(busy_codex(&home, &[], later).is_empty());
    }

    /// Fails if Watchman's own Codex chats, headless `codex exec` runs, a lead's subagents or an id Watchman
    /// names are shown, or an old day folder is read.
    #[test]
    fn only_outside_chats_count() {
        let home = TestDir::new("codex-live-filter");
        let open = |id: &str, originator: &str, source: Value| {
            vec![meta(id, originator, source), event("task_started")]
        };
        rollout(
            &home,
            "2026/11/17",
            "a",
            &open(
                "aaaaaaaa-0000-0000-0000-000000000001",
                "codex-tui",
                json!("cli"),
            ),
        );
        rollout(
            &home,
            "2026/11/17",
            "b",
            &open(
                "aaaaaaaa-0000-0000-0000-000000000002",
                "watchman",
                json!("vscode"),
            ),
        );
        rollout(
            &home,
            "2026/11/17",
            "c",
            &open(
                "aaaaaaaa-0000-0000-0000-000000000003",
                "codex_exec",
                json!("exec"),
            ),
        );
        let child =
            json!({ "subagent": { "thread_spawn": { "parent_thread_id": "x", "depth": 1 } } });
        rollout(
            &home,
            "2026/11/17",
            "d",
            &open("aaaaaaaa-0000-0000-0000-000000000004", "codex-tui", child),
        );
        rollout(
            &home,
            "2026/11/16",
            "e",
            &open(
                "aaaaaaaa-0000-0000-0000-000000000005",
                "codex_vscode",
                json!("vscode"),
            ),
        );
        rollout(
            &home,
            "2026/11/16",
            "f",
            &open(
                "aaaaaaaa-0000-0000-0000-000000000006",
                "codex-tui",
                json!("cli"),
            ),
        );
        rollout(
            &home,
            "2026/11/01",
            "g",
            &open(
                "aaaaaaaa-0000-0000-0000-000000000007",
                "codex-tui",
                json!("cli"),
            ),
        );
        let live = busy_codex(
            &home,
            &["aaaaaaaa-0000-0000-0000-000000000006".into()],
            SystemTime::now(),
        );
        let ids: Vec<&str> = live.iter().map(|a| a.session_id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "aaaaaaaa-0000-0000-0000-000000000001",
                "aaaaaaaa-0000-0000-0000-000000000005"
            ]
        );
    }

    /// Fails if a turn longer than the tail read (its start not in it) is dropped while its rollout is written.
    #[test]
    fn a_turn_longer_than_the_tail_read_still_counts() {
        let huge = "x".repeat((TAIL + 1024) as usize);
        let live = busy_after(&[
            event("task_started"),
            item("message", json!({ "role": "user", "content": huge })),
            item("reasoning", json!({})),
        ]);
        assert_eq!(live.len(), 1);
        assert_eq!(live[0].doing, "Thinking");
    }
}
