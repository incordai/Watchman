//! Per-session file checkpoint store (direct pure-Rust port of Watchman's `projects/checkpoint.rs`).
//!
//! Snapshots the pre-edit state of files touched by a session so `SessionReview`:
//! - lists ONLY files edited by THIS session (never unrelated repo-wide `git status`),
//! - computes real `+add / -del` line stats,
//! - supports safe **Undo** (restores pre-edit content, refuses if modified externally since)
//!   and **Keep** (clears checkpoint once accepted).

#![deny(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

const MAX_SNAPSHOT_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointFileStatus {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
    pub undoable: bool,
    pub existed_before: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct FileSnapshot {
    existed: bool,
    is_too_large: bool,
    /// Relative path inside `<session_dir>/files/` when `existed && !is_too_large`.
    blob_name: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Manifest {
    cwd: String,
    /// Original pre-edit snapshot captured before the session's first edit to each file.
    before: BTreeMap<String, FileSnapshot>,
    /// Post-edit bytes hash (FNV-1a 64) used to verify no external edit diverged the file.
    after_hash: BTreeMap<String, u64>,
    touched: BTreeSet<String>,
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn safe_session_id(id: &str) -> Result<&str, String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid checkpoint session id.".into());
    }
    Ok(id)
}

fn checkpoint_root() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("checkpoints"))
}

fn normalize_rel(cwd: &Path, raw: &str) -> Option<String> {
    let p = Path::new(raw.trim());
    if p.as_os_str().is_empty() {
        return None;
    }
    let rel = if p.is_absolute() {
        p.strip_prefix(cwd).ok()?
    } else {
        p
    };
    let mut clean = Vec::new();
    for c in rel.components() {
        match c {
            std::path::Component::Normal(s) => clean.push(s.to_string_lossy().into_owned()),
            std::path::Component::CurDir => {}
            _ => return None,
        }
    }
    if clean.is_empty() {
        None
    } else {
        Some(clean.join("/"))
    }
}

fn blob_key(rel: &str) -> String {
    format!("{:016x}.snap", fnv1a_64(rel.as_bytes()))
}

fn read_manifest(dir: &Path) -> Option<Manifest> {
    let raw = fs::read_to_string(dir.join("manifest.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_manifest(dir: &Path, m: &Manifest) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join("manifest.json");
    let tmp = dir.join("manifest.json.tmp");
    let body = serde_json::to_string_pretty(m).map_err(|e| e.to_string())?;
    fs::write(&tmp, body).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).or_else(|_| {
        let data = fs::read(&tmp).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&tmp);
        fs::write(&path, data).map_err(|e| e.to_string())
    })
}

fn line_diff_counts(before: &[u8], after: &[u8]) -> (u32, u32) {
    let b_lines: Vec<&str> = std::str::from_utf8(before)
        .map(|s| s.lines().collect())
        .unwrap_or_default();
    let a_lines: Vec<&str> = std::str::from_utf8(after)
        .map(|s| s.lines().collect())
        .unwrap_or_default();
    let mut b_counts: BTreeMap<&str, usize> = BTreeMap::new();
    for l in &b_lines {
        *b_counts.entry(l).or_default() += 1;
    }
    let mut matched = 0usize;
    for l in &a_lines {
        if let Some(c) = b_counts.get_mut(l)
            && *c > 0
        {
            *c -= 1;
            matched += 1;
        }
    }
    (
        a_lines.len().saturating_sub(matched) as u32,
        b_lines.len().saturating_sub(matched) as u32,
    )
}

/// Captures the pre-edit snapshot of `raw_path` BEFORE a session tool writes to it.
pub fn checkpoint_prepare_file(session_id: &str, cwd: &str, raw_path: &str) -> Result<(), String> {
    let Some(root) = checkpoint_root() else {
        return Ok(());
    };
    checkpoint_prepare_in(&root, session_id, cwd, raw_path)
}

pub(crate) fn checkpoint_prepare_in(
    root: &Path,
    session_id: &str,
    cwd: &str,
    raw_path: &str,
) -> Result<(), String> {
    let sid = safe_session_id(session_id)?;
    let cwd_path = Path::new(cwd);
    let Some(rel) = normalize_rel(cwd_path, raw_path) else {
        return Ok(());
    };
    let dir = root.join(sid);
    let mut manifest = read_manifest(&dir).unwrap_or_else(|| Manifest {
        cwd: cwd.to_string(),
        ..Default::default()
    });
    // Preserve the FIRST pre-edit boundary across repeated edits to the same file.
    if manifest.before.contains_key(&rel) {
        return Ok(());
    }
    let abs = cwd_path.join(&rel);
    let snap = if abs.is_file() {
        let len = fs::metadata(&abs).map(|m| m.len()).unwrap_or(0);
        if len > MAX_SNAPSHOT_BYTES {
            FileSnapshot {
                existed: true,
                is_too_large: true,
                blob_name: None,
            }
        } else {
            let bytes = fs::read(&abs).map_err(|e| e.to_string())?;
            let bname = blob_key(&rel);
            let files_dir = dir.join("files");
            fs::create_dir_all(&files_dir).map_err(|e| e.to_string())?;
            fs::write(files_dir.join(&bname), bytes).map_err(|e| e.to_string())?;
            FileSnapshot {
                existed: true,
                is_too_large: false,
                blob_name: Some(bname),
            }
        }
    } else {
        FileSnapshot {
            existed: false,
            is_too_large: false,
            blob_name: None,
        }
    };
    manifest.before.insert(rel, snap);
    write_manifest(&dir, &manifest)
}

/// Marks `raw_path` as edited by this session after its edit tool finishes successfully.
pub fn checkpoint_mark_edited(session_id: &str, cwd: &str, raw_path: &str) -> Result<(), String> {
    let Some(root) = checkpoint_root() else {
        return Ok(());
    };
    checkpoint_mark_edited_in(&root, session_id, cwd, raw_path)
}

pub(crate) fn checkpoint_mark_edited_in(
    root: &Path,
    session_id: &str,
    cwd: &str,
    raw_path: &str,
) -> Result<(), String> {
    let sid = safe_session_id(session_id)?;
    let cwd_path = Path::new(cwd);
    let Some(rel) = normalize_rel(cwd_path, raw_path) else {
        return Ok(());
    };
    let dir = root.join(sid);
    let mut manifest = read_manifest(&dir).unwrap_or_else(|| Manifest {
        cwd: cwd.to_string(),
        ..Default::default()
    });
    let abs = cwd_path.join(&rel);
    if abs.is_file()
        && let Ok(bytes) = fs::read(&abs)
    {
        manifest.after_hash.insert(rel.clone(), fnv1a_64(&bytes));
    }
    manifest.touched.insert(rel);
    write_manifest(&dir, &manifest)
}

/// Lists ONLY files actually edited by `session_id` with real `+add/-del` and undo safety check.
pub fn checkpoint_status(session_id: &str, cwd: &str) -> Vec<CheckpointFileStatus> {
    let Some(root) = checkpoint_root() else {
        return Vec::new();
    };
    checkpoint_status_in(&root, session_id, cwd)
}

pub(crate) fn checkpoint_status_in(
    root: &Path,
    session_id: &str,
    cwd: &str,
) -> Vec<CheckpointFileStatus> {
    let Ok(sid) = safe_session_id(session_id) else {
        return Vec::new();
    };
    let dir = root.join(sid);
    let Some(manifest) = read_manifest(&dir) else {
        return Vec::new();
    };
    let cwd_path = Path::new(if manifest.cwd.is_empty() { cwd } else { &manifest.cwd });
    let mut out = Vec::new();
    for rel in &manifest.touched {
        let snap = manifest.before.get(rel);
        let before_bytes = snap
            .and_then(|s| s.blob_name.as_deref())
            .and_then(|n| fs::read(dir.join("files").join(n)).ok())
            .unwrap_or_default();
        let abs = cwd_path.join(rel);
        let after_bytes = if abs.is_file() {
            fs::read(&abs).unwrap_or_default()
        } else {
            Vec::new()
        };
        let (add, del) = line_diff_counts(&before_bytes, &after_bytes);
        let hash_ok = match manifest.after_hash.get(rel) {
            Some(&expected) => abs.is_file() && fnv1a_64(&after_bytes) == expected,
            None => false,
        };
        let undoable = snap.is_some_and(|s| !s.is_too_large) && hash_ok;
        out.push(CheckpointFileStatus {
            path: rel.clone(),
            additions: add,
            deletions: del,
            undoable,
            existed_before: snap.is_some_and(|s| s.existed),
        });
    }
    out
}

/// Computes a real unified diff between the pre-edit snapshot and current disk bytes for one file.
pub fn checkpoint_file_diff(session_id: &str, cwd: &str, rel_path: &str) -> Result<String, String> {
    let Some(root) = checkpoint_root() else {
        return Err("Checkpoint directory unavailable.".into());
    };
    checkpoint_file_diff_in(&root, session_id, cwd, rel_path)
}

pub(crate) fn checkpoint_file_diff_in(
    root: &Path,
    session_id: &str,
    cwd: &str,
    rel_path: &str,
) -> Result<String, String> {
    let sid = safe_session_id(session_id)?;
    let dir = root.join(sid);
    let manifest = read_manifest(&dir).ok_or("No checkpoint recorded for this session.")?;
    let cwd_path = Path::new(if manifest.cwd.is_empty() { cwd } else { &manifest.cwd });
    let rel = normalize_rel(cwd_path, rel_path)
        .ok_or_else(|| format!("Invalid relative path `{rel_path}`"))?;
    let snap = manifest
        .before
        .get(&rel)
        .ok_or_else(|| format!("No checkpoint snapshot recorded for `{rel}`"))?;
    if snap.is_too_large {
        return Err(format!(
            "Pre-edit snapshot for `{rel}` exceeded the 4 MB checkpoint limit; diff unavailable."
        ));
    }
    let before_bytes = if snap.existed {
        match snap.blob_name.as_deref() {
            Some(n) => fs::read(dir.join("files").join(n))
                .map_err(|e| format!("Failed reading checkpoint snapshot for `{rel}`: {e}"))?,
            None => {
                return Err(format!(
                    "Pre-edit snapshot blob is missing for `{rel}`; diff unavailable."
                ));
            }
        }
    } else {
        Vec::new()
    };
    let abs = cwd_path.join(&rel);
    let after_bytes = if abs.is_file() {
        fs::read(&abs).unwrap_or_default()
    } else {
        Vec::new()
    };
    let before_text = String::from_utf8_lossy(&before_bytes);
    let after_text = String::from_utf8_lossy(&after_bytes);
    let b_lines: Vec<&str> = before_text.lines().collect();
    let a_lines: Vec<&str> = after_text.lines().collect();
    Ok(render_lcs_unified_diff(&rel, &b_lines, &a_lines))
}

fn render_lcs_unified_diff(rel: &str, b_lines: &[&str], a_lines: &[&str]) -> String {
    let mut out = format!(
        "--- a/{rel}\n+++ b/{rel}\n@@ -1,{} +1,{} @@\n",
        b_lines.len(),
        a_lines.len()
    );
    // Strip common prefix and suffix first so LCS table stays tiny for typical edits.
    let mut prefix = 0usize;
    while prefix < b_lines.len() && prefix < a_lines.len() && b_lines[prefix] == a_lines[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix + prefix < b_lines.len()
        && suffix + prefix < a_lines.len()
        && b_lines[b_lines.len() - 1 - suffix] == a_lines[a_lines.len() - 1 - suffix]
    {
        suffix += 1;
    }
    for &line in &b_lines[..prefix] {
        out.push(' ');
        out.push_str(line);
        out.push('\n');
    }
    let bm = &b_lines[prefix..b_lines.len() - suffix];
    let am = &a_lines[prefix..a_lines.len() - suffix];
    let m = bm.len();
    let n = am.len();
    if m.saturating_mul(n) <= 4_000_000 {
        let cols = n + 1;
        let mut dp = vec![0u32; (m + 1) * cols];
        for i in (0..m).rev() {
            for j in (0..n).rev() {
                dp[i * cols + j] = if bm[i] == am[j] {
                    dp[(i + 1) * cols + (j + 1)] + 1
                } else {
                    dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)])
                };
            }
        }
        let (mut i, mut j) = (0usize, 0usize);
        while i < m && j < n {
            if bm[i] == am[j] {
                out.push(' ');
                out.push_str(bm[i]);
                out.push('\n');
                i += 1;
                j += 1;
            } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
                out.push('-');
                out.push_str(bm[i]);
                out.push('\n');
                i += 1;
            } else {
                out.push('+');
                out.push_str(am[j]);
                out.push('\n');
                j += 1;
            }
        }
        while i < m {
            out.push('-');
            out.push_str(bm[i]);
            out.push('\n');
            i += 1;
        }
        while j < n {
            out.push('+');
            out.push_str(am[j]);
            out.push('\n');
            j += 1;
        }
    } else {
        for &line in bm {
            out.push('-');
            out.push_str(line);
            out.push('\n');
        }
        for &line in am {
            out.push('+');
            out.push_str(line);
            out.push('\n');
        }
    }
    for &line in &b_lines[b_lines.len() - suffix..] {
        out.push(' ');
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// Safely restores a single file edited by `session_id` back to its pre-edit snapshot.
pub fn checkpoint_undo_file(session_id: &str, cwd: &str, rel_path: &str) -> Result<(), String> {
    let Some(root) = checkpoint_root() else {
        return Err("Checkpoint directory unavailable.".into());
    };
    checkpoint_undo_file_in(&root, session_id, cwd, rel_path)
}

pub(crate) fn checkpoint_undo_file_in(
    root: &Path,
    session_id: &str,
    cwd: &str,
    rel_path: &str,
) -> Result<(), String> {
    let sid = safe_session_id(session_id)?;
    let dir = root.join(sid);
    let mut manifest = read_manifest(&dir).ok_or("No checkpoint recorded for this session.")?;
    let cwd_path = Path::new(if manifest.cwd.is_empty() { cwd } else { &manifest.cwd });
    let rel = normalize_rel(cwd_path, rel_path)
        .ok_or_else(|| format!("Invalid relative path `{rel_path}`"))?;
    let statuses = checkpoint_status_in(root, sid, cwd);
    let st = statuses
        .iter()
        .find(|s| s.path == rel)
        .ok_or_else(|| format!("`{rel}` is not in this session's checkpoint."))?;
    if !st.undoable {
        return Err(format!(
            "Cannot undo `{rel}` because it was modified outside this session."
        ));
    }
    let snap = manifest
        .before
        .get(&rel)
        .ok_or_else(|| format!("Snapshot missing for `{rel}`"))?;
    let abs = cwd_path.join(&rel);
    if snap.existed {
        if let Some(ref bname) = snap.blob_name {
            let bytes = fs::read(dir.join("files").join(bname)).map_err(|e| e.to_string())?;
            if let Some(parent) = abs.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::write(&abs, bytes).map_err(|e| e.to_string())?;
        }
    } else if abs.is_file() {
        fs::remove_file(&abs).map_err(|e| e.to_string())?;
    }
    manifest.touched.remove(&rel);
    manifest.before.remove(&rel);
    manifest.after_hash.remove(&rel);
    if manifest.touched.is_empty() {
        let _ = fs::remove_dir_all(&dir);
    } else {
        write_manifest(&dir, &manifest)?;
    }
    Ok(())
}

/// Restores every undoable file edited by `session_id` back to its pre-edit snapshot.
pub fn checkpoint_undo_all(session_id: &str, cwd: &str) -> Result<usize, String> {
    let Some(root) = checkpoint_root() else {
        return Ok(0);
    };
    checkpoint_undo_all_in(&root, session_id, cwd)
}

pub(crate) fn checkpoint_undo_all_in(
    root: &Path,
    session_id: &str,
    cwd: &str,
) -> Result<usize, String> {
    let sid = safe_session_id(session_id)?;
    let dir = root.join(sid);
    let mut manifest = read_manifest(&dir).ok_or("No checkpoint recorded for this session.")?;
    let cwd_path = Path::new(if manifest.cwd.is_empty() { cwd } else { &manifest.cwd });
    let statuses = checkpoint_status_in(root, sid, cwd);
    if statuses.iter().any(|s| !s.undoable) {
        return Err("Undo is unavailable because a file changed outside this session.".into());
    }
    let mut restored = 0usize;
    for st in &statuses {
        let Some(snap) = manifest.before.get(&st.path) else {
            continue;
        };
        let abs = cwd_path.join(&st.path);
        if snap.existed {
            if let Some(ref bname) = snap.blob_name {
                let bytes = fs::read(dir.join("files").join(bname)).map_err(|e| e.to_string())?;
                if let Some(parent) = abs.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                fs::write(&abs, bytes).map_err(|e| e.to_string())?;
                restored += 1;
            }
        } else if abs.is_file() {
            fs::remove_file(&abs).map_err(|e| e.to_string())?;
            restored += 1;
        }
        manifest.touched.remove(&st.path);
        manifest.before.remove(&st.path);
        manifest.after_hash.remove(&st.path);
    }
    let _ = fs::remove_dir_all(&dir);
    Ok(restored)
}

/// Accepts/keeps all changes made by `session_id` and removes its temporary snapshots.
pub fn checkpoint_keep_all(session_id: &str) -> Result<(), String> {
    let Some(root) = checkpoint_root() else {
        return Ok(());
    };
    let sid = safe_session_id(session_id)?;
    let dir = root.join(sid);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_tracks_diffs_and_undoes_safely() {
        let base = std::env::temp_dir().join(format!("watchman-ckpt-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        let ckpt = base.join("ckpt");
        fs::create_dir_all(&repo).unwrap();
        let file = repo.join("a.rs");
        fs::write(&file, "line1\nline2\n").unwrap();

        checkpoint_prepare_in(&ckpt, "sess-1", &repo.to_string_lossy(), "a.rs").unwrap();
        fs::write(&file, "line1\nline2\nline3\n").unwrap();
        checkpoint_mark_edited_in(&ckpt, "sess-1", &repo.to_string_lossy(), "a.rs").unwrap();

        let status = checkpoint_status_in(&ckpt, "sess-1", &repo.to_string_lossy());
        assert_eq!(status.len(), 1);
        assert_eq!(status[0].additions, 1);
        assert_eq!(status[0].deletions, 0);
        assert!(status[0].undoable);

        let diff = checkpoint_file_diff_in(&ckpt, "sess-1", &repo.to_string_lossy(), "a.rs").unwrap();
        assert!(diff.contains("--- a/a.rs"));
        assert!(diff.contains("+line3"));

        // External edit makes undo refuse safely
        fs::write(&file, "external change\n").unwrap();
        assert!(checkpoint_undo_file_in(&ckpt, "sess-1", &repo.to_string_lossy(), "a.rs").is_err());
        assert!(checkpoint_undo_all_in(&ckpt, "sess-1", &repo.to_string_lossy()).is_err());

        // Restore expected hash and single-file undo succeeds
        fs::write(&file, "line1\nline2\nline3\n").unwrap();
        checkpoint_undo_file_in(&ckpt, "sess-1", &repo.to_string_lossy(), "a.rs").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "line1\nline2\n");

        // Verify LCS unified diff aligns insertions and deletions cleanly without desync
        let ins_diff = render_lcs_unified_diff("x.rs", &["a", "b", "c"], &["NEW", "a", "b", "c"]);
        assert!(ins_diff.contains("+NEW\n a\n b\n c\n"));
        assert!(!ins_diff.contains("-a\n"));

        let del_diff = render_lcs_unified_diff("x.rs", &["DEL", "a", "b"], &["a", "b"]);
        assert!(del_diff.contains("-DEL\n a\n b\n"));
        assert!(!del_diff.contains("+a\n"));

        let _ = fs::remove_dir_all(&base);
    }
}
