// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The models a GitHub Copilot account can use, as Copilot itself last said (the owner, 2026-11-19: "Copilot uses
//! its own models"). `copilot help config` lists every model Copilot knows, not the account's: on the owner's plan
//! it listed Claude models Copilot then refused ("Model \"claude-haiku-4.5\" is not available") and left out the one
//! the plan has (`mai-code-2-flash`). Copilot writes the account's list into its own session log each time it picks
//! a model on Auto: `~/.copilot/session-state/<id>/events.jsonl`, an event `session.auto_mode_resolved` whose
//! `data.availableModels` names them (measured on Copilot CLI 1.0.114). The newest such event is read here, from
//! the most recently written sessions, so the list costs no request of its own.
//! Called by the window (`providers/copilot/copilotCatalog.ts`).

use std::path::{Path, PathBuf};

/// How many of the newest sessions are read for the list: a session started on Auto writes it near its top.
const SESSIONS_READ: usize = 30;

/// Copilot's folder: `$COPILOT_HOME`, else `~/.copilot`.
fn copilot_home() -> Option<PathBuf> {
    std::env::var_os("COPILOT_HOME")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .or_else(|| crate::dirs_home().map(|home| PathBuf::from(home).join(".copilot")))
}

/// The newest `availableModels` among `lines` (one session's events), with its timestamp; None when it has none.
pub(crate) fn newest_available(lines: &str) -> Option<(String, Vec<String>)> {
    let mut found: Option<(String, Vec<String>)> = None;
    for line in lines
        .lines()
        .filter(|line| line.contains("\"session.auto_mode_resolved\""))
    {
        let Ok(event) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let models: Vec<String> = event
            .pointer("/data/availableModels")
            .and_then(|m| m.as_array())
            .map(|list| {
                list.iter()
                    .filter_map(|m| m.as_str())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        if models.is_empty() {
            continue;
        }
        let at = event
            .get("timestamp")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        if found.as_ref().is_none_or(|(seen, _)| at > *seen) {
            found = Some((at, models));
        }
    }
    found
}

/// The account's models from the session logs under `root`: the newest list of the `SESSIONS_READ` most recently
/// written sessions. Empty when none says.
pub(crate) fn available_in(root: &Path) -> Vec<String> {
    let mut sessions: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path().join("events.jsonl"))
        .filter_map(|events| {
            std::fs::metadata(&events)
                .and_then(|m| m.modified())
                .ok()
                .map(|at| (at, events))
        })
        .collect();
    sessions.sort_by_key(|a| std::cmp::Reverse(a.0));
    sessions
        .into_iter()
        .take(SESSIONS_READ)
        .filter_map(|(_, events)| std::fs::read_to_string(events).ok())
        .filter_map(|text| newest_available(&text))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, models)| models)
        .unwrap_or_default()
}

/// The models this machine's Copilot account can use, newest list first found; empty before Copilot has run on Auto.
#[tauri::command(async)]
pub fn copilot_available_models() -> Vec<String> {
    copilot_home()
        .map(|home| available_in(&home.join("session-state")))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESOLVED: &str = r#"{"type":"session.auto_mode_resolved","data":{"chosenModel":"mai-code-2-flash","availableModels":["mai-code-2-flash"]},"timestamp":"2026-11-20T02:17:31.921Z"}"#;

    /// The list Copilot wrote on Auto, the newest one, from a real event's shape (Copilot CLI 1.0.114).
    #[test]
    fn reads_the_newest_list_copilot_wrote() {
        let older = r#"{"type":"session.auto_mode_resolved","data":{"availableModels":["old-model"]},"timestamp":"2026-11-19T01:00:00.000Z"}"#;
        let other = r#"{"type":"assistant.message","data":{"content":"PONG"}}"#;
        let lines = format!("{older}\n{other}\n{RESOLVED}\nnot json\n");
        let (at, models) = newest_available(&lines).unwrap();
        assert_eq!(models, vec!["mai-code-2-flash"]);
        assert_eq!(at, "2026-11-20T02:17:31.921Z");
        assert!(newest_available(other).is_none());
    }

    /// Across sessions the newest list wins; a folder with none gives nothing.
    #[test]
    fn the_newest_session_list_wins_and_none_gives_nothing() {
        let root = std::env::temp_dir().join(format!(
            "watchman-copilot-models-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        assert!(available_in(&root).is_empty());
        let write = |id: &str, text: &str| {
            std::fs::create_dir_all(root.join(id)).unwrap();
            std::fs::write(root.join(id).join("events.jsonl"), text).unwrap();
        };
        write(
            "a",
            r#"{"type":"session.auto_mode_resolved","data":{"availableModels":["old-model"]},"timestamp":"2026-11-19T01:00:00.000Z"}"#,
        );
        write("b", RESOLVED);
        write("c", r#"{"type":"session.start","data":{}}"#);
        assert_eq!(available_in(&root), vec!["mai-code-2-flash"]);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
