// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Zoom-style local meeting recording storage for Watchman Live.
//!
//! Saves recordings inside the OS standard video folder under `Watchman Live`:
//! - macOS: `~/Movies/Watchman Live`
//! - Windows: `%USERPROFILE%\Videos\Watchman Live`
//! - Linux: `~/Videos/Watchman Live`
//!
//! Chunks are streamed incrementally as the meeting records so footage is
//! preserved automatically on Stop, Meeting End, or unexpected Window Close.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use base64::Engine as _;

const FOLDER_NAME: &str = "Watchman Live";
const VISION_TEMP_FOLDER: &str = "watchman-live-vision";

fn home_dir() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Could not locate user home directory.".to_string())
}

/// Resolves the OS recordings folder (`~/Movies/Watchman Live` on macOS,
/// `%USERPROFILE%\Videos\Watchman Live` on Windows, `~/Videos/Watchman Live` on Linux).
pub(crate) fn recordings_dir_from_home(home: &Path, is_macos: bool) -> PathBuf {
    let base = if is_macos { "Movies" } else { "Videos" };
    home.join(base).join(FOLDER_NAME)
}

pub(crate) fn ensure_recordings_dir() -> Result<PathBuf, String> {
    let dir = recordings_dir_from_home(&home_dir()?, cfg!(target_os = "macos"));
    fs::create_dir_all(&dir).map_err(|e| {
        format!(
            "Failed to create Watchman Live folder ({}): {e}",
            dir.display()
        )
    })?;
    Ok(dir)
}

pub(crate) fn sanitize_recording_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 140 {
        return Err("Recording filename must be 1–140 characters.".to_string());
    }
    let path = Path::new(trimmed);
    let mut comps = path.components();
    let Some(Component::Normal(name)) = comps.next() else {
        return Err("Recording filename must not contain directory traversal.".to_string());
    };
    if comps.next().is_some() {
        return Err("Recording filename must be a plain filename without slashes.".to_string());
    }
    let clean = name.to_string_lossy();
    let lower = clean.to_ascii_lowercase();
    if !(lower.ends_with(".webm") || lower.ends_with(".mp4")) {
        return Err("Recording filename must end with .webm or .mp4.".to_string());
    }
    if !clean
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err("Recording filename contains unsupported characters.".to_string());
    }
    Ok(clean.into_owned())
}

fn ensure_path_inside_recordings_dir(dir: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let canonical_dir = fs::canonicalize(dir)
        .map_err(|e| format!("Failed to resolve Watchman Live folder: {e}"))?;
    let parent = candidate
        .parent()
        .ok_or_else(|| "Invalid recording path.".to_string())?;
    let canonical_parent =
        fs::canonicalize(parent).map_err(|e| format!("Invalid recording parent folder: {e}"))?;
    if canonical_parent != canonical_dir {
        return Err("Recording path must stay inside the Watchman Live folder.".to_string());
    }
    let file_name = candidate
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid recording filename.".to_string())?;
    let clean = sanitize_recording_filename(file_name)?;
    Ok(canonical_dir.join(clean))
}

pub(crate) fn sanitize_vision_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 140 {
        return Err("Vision frame filename must be 1–140 characters.".to_string());
    }
    let path = Path::new(trimmed);
    let mut comps = path.components();
    let Some(Component::Normal(name)) = comps.next() else {
        return Err("Vision frame filename must not contain directory traversal.".to_string());
    };
    if comps.next().is_some() {
        return Err("Vision frame filename must be a plain filename without slashes.".to_string());
    }
    let clean = name.to_string_lossy();
    let lower = clean.to_ascii_lowercase();
    if !(lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".png")
        || lower.ends_with(".webp"))
    {
        return Err("Vision frame filename must end with .jpg, .jpeg, .png, or .webp.".to_string());
    }
    if !clean
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err("Vision frame filename contains unsupported characters.".to_string());
    }
    Ok(clean.into_owned())
}

#[tauri::command]
pub(crate) fn live_vision_save_frame(
    filename: String,
    data_base64: String,
) -> Result<String, String> {
    let dir = std::env::temp_dir().join(VISION_TEMP_FOLDER);
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create live vision frame folder: {e}"))?;
    let clean = sanitize_vision_filename(&filename)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|e| format!("Invalid base64 vision frame: {e}"))?;
    let full = dir.join(clean);
    fs::write(&full, &bytes).map_err(|e| format!("Failed to write live vision frame: {e}"))?;
    Ok(full.to_string_lossy().into_owned())
}

/// Deletes temporary live camera/screen vision frames strictly inside `<temp>/watchman-live-vision`.
/// Passing `None` or an empty list sweeps all temporary frames in that folder (used on Live close).
#[tauri::command]
pub(crate) fn live_vision_cleanup(paths: Option<Vec<String>>) -> Result<u32, String> {
    let dir = std::env::temp_dir().join(VISION_TEMP_FOLDER);
    if !dir.exists() {
        return Ok(0);
    }
    let canonical_dir =
        fs::canonicalize(&dir).map_err(|e| format!("Failed to resolve live vision folder: {e}"))?;
    let mut removed: u32 = 0;

    match paths {
        Some(list) if !list.is_empty() => {
            for raw in list {
                let candidate = Path::new(raw.trim());
                let Ok(canon) = fs::canonicalize(candidate) else {
                    continue;
                };
                if canon.parent() == Some(canonical_dir.as_path())
                    && canon.is_file()
                    && fs::remove_file(&canon).is_ok()
                {
                    removed += 1;
                }
            }
        }
        _ => {
            if let Ok(entries) = fs::read_dir(&canonical_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_file() && fs::remove_file(&path).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }

    Ok(removed)
}

#[tauri::command]
pub(crate) fn live_recording_dir() -> Result<String, String> {
    let dir = ensure_recordings_dir()?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) fn live_recording_start(filename: String) -> Result<String, String> {
    let dir = ensure_recordings_dir()?;
    let clean = sanitize_recording_filename(&filename)?;
    let full = dir.join(clean);
    OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&full)
        .map_err(|e| format!("Failed to create recording file: {e}"))?;
    Ok(full.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) fn live_recording_append(path: String, chunk_base64: String) -> Result<u64, String> {
    let dir = ensure_recordings_dir()?;
    let safe_path = ensure_path_inside_recordings_dir(&dir, Path::new(path.trim()))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(chunk_base64.trim())
        .map_err(|e| format!("Invalid base64 recording chunk: {e}"))?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&safe_path)
        .map_err(|e| format!("Failed to append recording chunk: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Failed writing recording chunk: {e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("Failed reading recording metadata: {e}"))?;
    Ok(meta.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_movies_on_macos_and_videos_on_windows() {
        let home = Path::new("/Users/tester");
        assert_eq!(
            recordings_dir_from_home(home, true),
            PathBuf::from("/Users/tester/Movies/Watchman Live")
        );
        assert_eq!(
            recordings_dir_from_home(home, false),
            PathBuf::from("/Users/tester/Videos/Watchman Live")
        );
    }

    #[test]
    fn sanitizes_recording_filenames_and_blocks_traversal() {
        assert_eq!(
            sanitize_recording_filename("watchman-uma-2026-12-15.webm").unwrap(),
            "watchman-uma-2026-12-15.webm"
        );
        assert_eq!(
            sanitize_recording_filename("watchman-team-alpha.mp4").unwrap(),
            "watchman-team-alpha.mp4"
        );
        for bad in [
            "",
            "../evil.webm",
            "sub/file.webm",
            "file.txt",
            "bad name.webm",
        ] {
            assert!(sanitize_recording_filename(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn refuses_writing_outside_watchman_live_directory() {
        let tmp =
            std::env::temp_dir().join(format!("watchman-live-rec-test-{}", std::process::id()));
        let live_dir = tmp.join("Watchman Live");
        fs::create_dir_all(&live_dir).unwrap();

        let inside = live_dir.join("meeting.webm");
        assert!(ensure_path_inside_recordings_dir(&live_dir, &inside).is_ok());

        let outside = tmp.join("escaped.webm");
        assert!(ensure_path_inside_recordings_dir(&live_dir, &outside).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn sanitizes_vision_frame_filenames_and_saves_frame() {
        assert_eq!(
            sanitize_vision_filename("live-camera-me.jpg").unwrap(),
            "live-camera-me.jpg"
        );
        assert!(sanitize_vision_filename("../secret.jpg").is_err());
        assert!(sanitize_vision_filename("frame.exe").is_err());

        let saved = live_vision_save_frame(
            format!("test-frame-{}.jpg", std::process::id()),
            base64::engine::general_purpose::STANDARD.encode(b"\xff\xd8\xff\xd9"),
        )
        .unwrap();
        let path = PathBuf::from(&saved);
        assert!(path.exists());
        assert_eq!(fs::read(&path).unwrap(), b"\xff\xd8\xff\xd9");
        let removed = live_vision_cleanup(Some(vec![saved])).unwrap();
        assert_eq!(removed, 1);
        assert!(!path.exists());
    }
}
