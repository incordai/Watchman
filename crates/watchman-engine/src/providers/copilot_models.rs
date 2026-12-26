//! GitHub Copilot account-available models reader (`integrations/copilot_models.rs` 1:1 port).
//!
//! Reads `~/.copilot/session-state/<id>/events.jsonl` (or `$COPILOT_HOME/session-state`)
//! for the newest `session.auto_mode_resolved` event's `data.availableModels`.

#![deny(unsafe_code)]

use std::path::{Path, PathBuf};

use super::registry::user_home;

const SESSIONS_READ: usize = 30;

fn copilot_home() -> Option<PathBuf> {
    std::env::var_os("COPILOT_HOME")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .or_else(|| user_home().map(|home| home.join(".copilot")))
}

/// Extracts the newest `data.availableModels` list from one Copilot `events.jsonl` file.
pub fn newest_copilot_available(lines: &str) -> Option<(String, Vec<String>)> {
    let mut found: Option<(String, Vec<String>)> = None;
    for line in lines
        .lines()
        .filter(|l| l.contains("\"session.auto_mode_resolved\""))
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

/// Reads the newest `availableModels` across the `SESSIONS_READ` most recent session logs under `root`.
pub fn copilot_available_in(root: &Path) -> Vec<String> {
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
        .filter_map(|text| newest_copilot_available(&text))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, models)| models)
        .unwrap_or_default()
}

/// Returns the Copilot models available to the local account, newest list first.
pub fn copilot_available_models() -> Vec<String> {
    copilot_home()
        .map(|home| copilot_available_in(&home.join("session-state")))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESOLVED: &str = r#"{"type":"session.auto_mode_resolved","data":{"chosenModel":"mai-code-2-flash","availableModels":["mai-code-2-flash"]},"timestamp":"2026-11-20T02:17:31.921Z"}"#;

    #[test]
    fn reads_newest_copilot_available_models() {
        let older = r#"{"type":"session.auto_mode_resolved","data":{"availableModels":["old-model"]},"timestamp":"2026-11-19T01:00:00.000Z"}"#;
        let lines = format!("{older}\n{RESOLVED}\nnot json\n");
        let (at, models) = newest_copilot_available(&lines).unwrap();
        assert_eq!(models, vec!["mai-code-2-flash"]);
        assert_eq!(at, "2026-11-20T02:17:31.921Z");

        let root = std::env::temp_dir().join(format!(
            "watchman-copilot-models-{}-{}",
            std::process::id(),
            crate::current_unix_ms()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::create_dir_all(root.join("b")).unwrap();
        std::fs::write(root.join("a/events.jsonl"), older).unwrap();
        std::fs::write(root.join("b/events.jsonl"), RESOLVED).unwrap();
        assert_eq!(copilot_available_in(&root), vec!["mai-code-2-flash"]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
