//! Local Codex CLI live session file inspector (`agents/agents_live_codex.rs` pure-Rust port).
//! Scans `~/.codex/sessions/` (or `CODEX_HOME/sessions/`) for recently active JSONL session files.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodexSessionFile {
    pub id: String,
    pub path: String,
    pub modified_ms: i64,
    pub byte_len: u64,
}

fn codex_sessions_dir() -> Option<PathBuf> {
    if let Ok(home) = std::env::var("CODEX_HOME")
        && !home.trim().is_empty()
    {
        return Some(PathBuf::from(home.trim()).join("sessions"));
    }
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    Some(home.join(".codex").join("sessions"))
}

fn collect_jsonl(dir: &Path, depth: usize, out: &mut Vec<CodexSessionFile>) {
    if depth > 4 || out.len() >= 100 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_jsonl(&p, depth + 1, out);
        } else if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            let meta = entry.metadata().ok();
            let modified_ms = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let id = p
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            out.push(CodexSessionFile {
                id,
                path: p.to_string_lossy().into_owned(),
                modified_ms,
                byte_len: meta.map(|m| m.len()).unwrap_or(0),
            });
        }
    }
}

/// Lists local Codex CLI session files touched within the last `max_age_secs` (newest first).
pub fn inspect_live_codex_sessions(max_age_secs: u64) -> Vec<CodexSessionFile> {
    let Some(root) = codex_sessions_dir() else {
        return Vec::new();
    };
    inspect_live_codex_sessions_in(&root, max_age_secs)
}

pub(crate) fn inspect_live_codex_sessions_in(root: &Path, max_age_secs: u64) -> Vec<CodexSessionFile> {
    if !root.is_dir() {
        return Vec::new();
    }
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let cutoff = now_ms.saturating_sub((max_age_secs as i64) * 1000);
    let mut rows = Vec::new();
    collect_jsonl(root, 0, &mut rows);
    rows.retain(|r| r.modified_ms >= cutoff);
    rows.sort_by_key(|r| std::cmp::Reverse(r.modified_ms));
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_recent_codex_jsonl_files() {
        let base = std::env::temp_dir().join(format!("watchman-codex-live-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let sub = base.join("2026").join("12");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("rollout-1.jsonl"), "{}\n").unwrap();
        let found = inspect_live_codex_sessions_in(&base, 3600);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "rollout-1");
        let _ = fs::remove_dir_all(&base);
    }
}
