//! Quick Composer delivery helpers (`quick_composer/{delivery,git_popup,screenshots}.rs` port).

#![deny(unsafe_code)]

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::integrations::media::capture_screen_png;
use crate::memory_engine::inspect_git;
use crate::providers::watchman_data_dir;
use crate::workspace_meta::{NoteRecord, save_note};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickGitPopup {
    pub branch: String,
    pub changed_files: usize,
    pub total_additions: u32,
    pub total_deletions: u32,
    #[serde(default)]
    pub files: Vec<String>,
}

/// Returns a compact Git summary for the Quick Composer git popup.
pub fn quick_git_summary(cwd: &str) -> QuickGitPopup {
    let (branch, _, changes) = inspect_git(cwd);
    QuickGitPopup {
        branch,
        changed_files: changes.len(),
        total_additions: changes.iter().map(|c| c.additions).sum(),
        total_deletions: changes.iter().map(|c| c.deletions).sum(),
        files: changes
            .iter()
            .take(12)
            .map(|c| format!("{} {}", c.status, c.path))
            .collect(),
    }
}

/// Delivers a quick-composer capture directly into Workspace Notes (`notes.json`).
pub fn deliver_quick_note(title: &str, body: &str) -> Result<NoteRecord, String> {
    let clean_title = if title.trim().is_empty() {
        "Quick Note"
    } else {
        title.trim()
    };
    save_note(None, clean_title, body, false)
}

/// Captures a screenshot into `<watchman_data_dir>/quick-shots/shot-<ts>.png` for attachment.
pub fn capture_quick_screenshot() -> Result<PathBuf, String> {
    let dir = watchman_data_dir()
        .ok_or("Watchman data directory unavailable")?
        .join("quick-shots");
    let dest = dir.join(format!("shot-{}.png", crate::current_unix_ms()));
    capture_screen_png(&dest)?;
    Ok(dest)
}
