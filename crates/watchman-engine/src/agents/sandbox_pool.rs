//! Pooled isolated Git worktree sandboxes (`agents/sandbox_pool.rs` pure-Rust port).
//! Keeps parallel agent runs isolated inside `<watchman_data_dir>/sandboxes/` with bounded size.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::projects::{
    copy_worktree_includes, create_git_worktree, remove_git_worktree,
};
use crate::providers::watchman_data_dir;

const MAX_SANDBOXES: usize = 8;
const POOL_FILE: &str = "sandbox-pool.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SandboxSlot {
    pub id: String,
    pub repo_root: String,
    pub worktree_path: String,
    pub branch: String,
    pub busy: bool,
    pub created_at_ms: i64,
}

fn pool_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("sandboxes").join(POOL_FILE))
}

fn load_pool_in(path: &Path) -> Vec<SandboxSlot> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_pool_in(path: &Path, slots: &[SandboxSlot]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(slots).map_err(|e| e.to_string())?;
    fs::write(path, body).map_err(|e| e.to_string())
}

pub fn list_sandboxes() -> Vec<SandboxSlot> {
    pool_path().map(|p| load_pool_in(&p)).unwrap_or_default()
}

/// Acquires an idle sandbox for `repo_root`, or creates a new Git worktree sandbox if under cap.
pub fn acquire_sandbox(repo_root: &str, base_ref: Option<&str>) -> Result<SandboxSlot, String> {
    let p = pool_path().ok_or("Watchman data directory unavailable")?;
    let mut slots = load_pool_in(&p);
    if let Some(slot) = slots
        .iter_mut()
        .find(|s| !s.busy && s.repo_root == repo_root && Path::new(&s.worktree_path).is_dir())
    {
        slot.busy = true;
        let out = slot.clone();
        save_pool_in(&p, &slots)?;
        return Ok(out);
    }
    if slots.len() >= MAX_SANDBOXES {
        return Err(format!("Sandbox pool limit ({MAX_SANDBOXES}) reached; release or prune one first."));
    }
    let now = crate::current_unix_ms();
    let branch = format!("incord/sandbox-{now}");
    let wt = create_git_worktree(repo_root, &branch, base_ref.unwrap_or("HEAD"), false)?;
    let _ = copy_worktree_includes(Path::new(repo_root), Path::new(&wt.path));
    let slot = SandboxSlot {
        id: format!("sbx-{now}"),
        repo_root: repo_root.to_string(),
        worktree_path: wt.path,
        branch: wt.branch,
        busy: true,
        created_at_ms: now,
    };
    slots.push(slot.clone());
    save_pool_in(&p, &slots)?;
    Ok(slot)
}

/// Marks a sandbox idle so subsequent agent runs can reuse it cleanly.
pub fn release_sandbox(id: &str) -> Result<bool, String> {
    let p = pool_path().ok_or("Watchman data directory unavailable")?;
    let mut slots = load_pool_in(&p);
    let Some(slot) = slots.iter_mut().find(|s| s.id == id) else {
        return Ok(false);
    };
    slot.busy = false;
    save_pool_in(&p, &slots)?;
    Ok(true)
}

/// Removes all idle sandboxes from Git worktrees and disk.
pub fn prune_idle_sandboxes() -> Result<usize, String> {
    let p = pool_path().ok_or("Watchman data directory unavailable")?;
    let slots = load_pool_in(&p);
    let mut kept = Vec::new();
    let mut removed = 0usize;
    for slot in slots {
        if slot.busy {
            kept.push(slot);
        } else {
            let _ = remove_git_worktree(&slot.repo_root, &slot.worktree_path, true);
            removed += 1;
        }
    }
    save_pool_in(&p, &kept)?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_and_loads_sandbox_slots() {
        let p = std::env::temp_dir()
            .join(format!("watchman-sbx-pool-{}.json", std::process::id()));
        let _ = fs::remove_file(&p);
        let slots = vec![SandboxSlot {
            id: "sbx-1".into(),
            repo_root: "D:/repo".into(),
            worktree_path: "D:/repo-wt".into(),
            branch: "incord/sandbox-1".into(),
            busy: false,
            created_at_ms: 100,
        }];
        save_pool_in(&p, &slots).unwrap();
        let loaded = load_pool_in(&p);
        assert_eq!(loaded, slots);
        let _ = fs::remove_file(&p);
    }
}
