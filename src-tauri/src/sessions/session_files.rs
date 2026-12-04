// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Files Watchman keeps on a conversation's behalf: the images and other
//! files pasted into its composer. Each conversation has its own folder,
//! `<app data>/session-files/<session id>/attachments/`, so the files outlive
//! a restart (the transcript still shows them) and go when the conversation
//! is deleted (`session_store.rs` session_delete). A sweep at start
//! (`session_store.rs` init_with) removes folders whose conversation no
//! longer exists. Nothing else removes them: they are not in the system's
//! temp folder, and no other cleanup looks in this one.
//!
//! Only files Watchman made are kept here. A pasted file is first staged in
//! `fs.rs` attachment_staging_dir (`write_attachment`); `adopt` moves it in
//! only when it really is inside that folder, so a file the owner attached
//! from elsewhere on disk is referenced where it is, never moved or deleted.

use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

/// The folder under the app's data folder that holds every conversation's files.
pub(crate) const DIR: &str = "session-files";
const ATTACHMENTS: &str = "attachments";

/// Where every conversation's folder lives. Called by the commands below and
/// by `session_store.rs` (session_delete); reads the app's data folder.
pub(crate) fn root<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(DIR))
}

/// A conversation's attachment folder. Called by `write` and `adopt`; checks
/// the id with `session_store.rs` validate_id, so it never names a folder
/// outside `root`.
fn attachments_dir(root: &Path, session_id: &str) -> Result<PathBuf, String> {
    crate::session_store::validate_id(session_id, "session")?;
    Ok(root.join(session_id).join(ATTACHMENTS))
}

/// A name no other file in the folder has: a time stamp, then the file's own
/// name made safe (`fs.rs` safe_attachment_name). Called by `write` and `adopt`.
fn unique_name(name: &str) -> String {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{stamp}-{}", crate::fs::safe_attachment_name(name))
}

/// Write a pasted file's bytes into the conversation's folder and return its
/// path. Called by `session_attachment_write`; the file is created new, and
/// readable by the owner only on Unix, as `fs.rs` write_attachment does.
pub(crate) fn write(
    root: &Path,
    session_id: &str,
    name: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let dir = attachments_dir(root, session_id)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(unique_name(name));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options
        .open(&path)
        .and_then(|mut file| file.write_all(bytes));
    if let Err(error) = written {
        let _ = std::fs::remove_file(&path);
        return Err(format!("{}: {error}", path.display()));
    }
    Ok(path)
}

/// Move a staged paste into the conversation's folder and return its new
/// path. A path that is not a file inside `staging` once resolved (a file the
/// owner attached from disk, a `..` or a link that leads out) is returned as
/// it is and left where it is. Called by `session_attachment_adopt`.
pub(crate) fn adopt(
    root: &Path,
    staging: &Path,
    session_id: &str,
    path: &Path,
) -> Result<PathBuf, String> {
    let dir = attachments_dir(root, session_id)?;
    let (Ok(staging), Ok(resolved)) = (staging.canonicalize(), path.canonicalize()) else {
        return Ok(path.to_path_buf());
    };
    let staged = resolved.starts_with(&staging)
        && resolved != staging
        && std::fs::symlink_metadata(&resolved).is_ok_and(|meta| meta.is_file());
    let Some(name) = resolved.file_name().and_then(|name| name.to_str()) else {
        return Ok(path.to_path_buf());
    };
    if !staged {
        return Ok(path.to_path_buf());
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(unique_name(name));
    if std::fs::rename(&resolved, &target).is_err() {
        // The staging folder may be on another drive than the app's data.
        std::fs::copy(&resolved, &target).map_err(|e| format!("{}: {e}", target.display()))?;
        let _ = std::fs::remove_file(&resolved);
    }
    Ok(target)
}

/// Remove a deleted conversation's folder. Called by `session_store.rs`
/// session_delete after its rows are gone; a folder that is not there is
/// fine, and one that cannot be removed now is left for the next `sweep`.
pub(crate) fn remove_session(root: &Path, session_id: &str) -> Result<(), String> {
    crate::session_store::validate_id(session_id, "session")?;
    match std::fs::remove_dir_all(root.join(session_id)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

/// Remove the folders of conversations that no longer exist, for example
/// after a crash between deleting a conversation and its folder. Only real
/// folders directly in `root` whose name is a session id are considered;
/// `exists` (a lookup in the session database) keeps every one it knows or
/// cannot answer for. Called by `session_store.rs` init_with at start;
/// returns how many were removed.
pub(crate) fn sweep(
    root: &Path,
    exists: impl Fn(&str) -> Result<bool, String>,
) -> Result<usize, String> {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error.to_string()),
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Some(id) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if crate::session_store::validate_id(&id, "session").is_err() {
            continue;
        }
        if exists(&id).unwrap_or(true) {
            continue;
        }
        if std::fs::remove_dir_all(entry.path()).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// Keep a file pasted into a conversation (an image held only in memory) in
/// the conversation's folder; resolves to its path. Called from
/// `sessions/model/sessionFiles.ts` keepSessionAttachments when a turn is
/// sent; runs `write` off the main thread.
#[tauri::command]
pub async fn session_attachment_write(
    app: AppHandle,
    session_id: String,
    name: String,
    data: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &data)
            .map_err(|_| "Attachment data is not valid base64.".to_string())?;
        if bytes.len() as u64 > crate::fs::MAX_ATTACHMENT_EMBED_BYTES {
            return Err(format!(
                "File is too large to attach (maximum {} MB).",
                crate::fs::MAX_ATTACHMENT_EMBED_BYTES / 1024 / 1024
            ));
        }
        let path = write(&root(&app)?, &session_id, &name, &bytes)?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Move a pasted file staged by `write_attachment` into the conversation's
/// folder; resolves to its new path, or the same path for a file that was not
/// staged. Called from `sessions/model/sessionFiles.ts`
/// keepSessionAttachments; runs `adopt` off the main thread.
#[tauri::command]
pub async fn session_attachment_adopt(
    app: AppHandle,
    session_id: String,
    path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let staging = crate::fs::attachment_staging_dir();
        let kept = adopt(&root(&app)?, &staging, &session_id, Path::new(&path))?;
        Ok(kept.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn temp() -> Temp {
        let dir =
            std::env::temp_dir().join(format!("watchman-session-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }

    #[test]
    fn a_pasted_image_is_kept_in_its_conversation_and_goes_with_it() {
        let temp = temp();
        let root = temp.0.join(DIR);
        let kept = write(&root, "s1", "shot.png", b"png").unwrap();
        let other = write(&root, "s2", "shot.png", b"other").unwrap();
        assert!(kept.starts_with(root.join("s1").join(ATTACHMENTS)));
        assert_eq!(std::fs::read(&kept).unwrap(), b"png");

        remove_session(&root, "s1").unwrap();
        assert!(!root.join("s1").exists());
        assert_eq!(std::fs::read(&other).unwrap(), b"other");
        // Already gone is fine; a name that is not an id never reaches the disk.
        remove_session(&root, "s1").unwrap();
        assert!(remove_session(&root, "..").is_err());
        assert!(write(&root, "../escape", "x.png", b"x").is_err());
        assert!(!temp.0.join("escape").exists());
    }

    #[test]
    fn only_a_staged_paste_is_moved_in() {
        let temp = temp();
        let root = temp.0.join(DIR);
        let staging = temp.0.join("staging");
        std::fs::create_dir_all(&staging).unwrap();
        let staged = staging.join("123-report.pdf");
        std::fs::write(&staged, b"pdf").unwrap();
        let owners = temp.0.join("photo.png");
        std::fs::write(&owners, b"photo").unwrap();

        let moved = adopt(&root, &staging, "s1", &staged).unwrap();
        assert!(moved.starts_with(root.join("s1").join(ATTACHMENTS)));
        assert_eq!(std::fs::read(&moved).unwrap(), b"pdf");
        assert!(!staged.exists());

        // The owner's own file, reached directly or through `..`, stays put.
        assert_eq!(adopt(&root, &staging, "s1", &owners).unwrap(), owners);
        let escape = staging.join("..").join("photo.png");
        assert_eq!(adopt(&root, &staging, "s1", &escape).unwrap(), escape);
        assert_eq!(std::fs::read(&owners).unwrap(), b"photo");
        // A path that is not there is handed back for the caller to report.
        let missing = staging.join("gone.png");
        assert_eq!(adopt(&root, &staging, "s1", &missing).unwrap(), missing);
        assert!(adopt(&root, &staging, "../escape", &staged).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_staging_folder_is_not_followed() {
        let temp = temp();
        let root = temp.0.join(DIR);
        let staging = temp.0.join("staging");
        std::fs::create_dir_all(&staging).unwrap();
        let owners = temp.0.join("photo.png");
        std::fs::write(&owners, b"photo").unwrap();
        std::os::unix::fs::symlink(&temp.0, staging.join("link")).unwrap();
        let through = staging.join("link").join("photo.png");
        assert_eq!(adopt(&root, &staging, "s1", &through).unwrap(), through);
        assert!(owners.exists());
    }

    #[test]
    fn the_sweep_removes_only_folders_of_conversations_that_are_gone() {
        let temp = temp();
        let root = temp.0.join(DIR);
        let live = write(&root, "live", "a.png", b"a").unwrap();
        let unsure = write(&root, "unsure", "b.png", b"b").unwrap();
        write(&root, "gone", "c.png", b"c").unwrap();
        std::fs::write(root.join("stray-file"), b"not a folder").unwrap();
        std::fs::create_dir_all(root.join("not.an.id")).unwrap();

        let removed = sweep(&root, |id| match id {
            "live" => Ok(true),
            "unsure" => Err("database busy".into()),
            _ => Ok(false),
        })
        .unwrap();
        assert_eq!(removed, 1);
        assert!(!root.join("gone").exists());
        assert!(live.exists() && unsure.exists());
        assert!(root.join("stray-file").exists() && root.join("not.an.id").exists());
        assert_eq!(sweep(&temp.0.join("missing"), |_| Ok(false)).unwrap(), 0);
    }
}
