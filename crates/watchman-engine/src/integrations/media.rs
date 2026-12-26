//! Content-addressed inbox media cache (`inbox_media.rs`), cross-platform screen capture
//! (`live_screen.rs`), and local recordings catalog (`live_recordings.rs`).

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::providers::claude_plugins::sha256_hex;
use crate::providers::watchman_data_dir;

const MAX_MEDIA_BYTES: usize = 20 * 1024 * 1024;
const RECORDINGS_FILE: &str = "recordings.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordingEntry {
    pub id: String,
    pub title: String,
    pub path: String,
    pub duration_secs: u64,
    pub created_at_ms: i64,
}

fn media_cache_dir() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("media-cache"))
}

/// Saves raw attachment bytes into a content-addressed SHA-256 cache file (20 MB cap).
pub fn cache_inbox_media(ext: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let dir = media_cache_dir().ok_or("Watchman data directory unavailable")?;
    cache_inbox_media_in(&dir, ext, bytes)
}

pub(crate) fn cache_inbox_media_in(dir: &Path, ext: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.is_empty() || bytes.len() > MAX_MEDIA_BYTES {
        return Err("Media payload empty or exceeds 20 MB limit.".into());
    }
    let clean_ext: String = ext
        .trim()
        .trim_start_matches('.')
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(10)
        .collect();
    let suffix = if clean_ext.is_empty() { "bin" } else { &clean_ext };
    let digest = sha256_hex(bytes);
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{digest}.{suffix}"));
    if !dest.is_file() {
        fs::write(&dest, bytes).map_err(|e| e.to_string())?;
    }
    Ok(dest)
}

/// Captures a PNG screenshot of the primary display across macOS, Windows, and Linux.
pub fn capture_screen_png(dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        let st = Command::new("screencapture")
            .args(["-x", "-t", "png"])
            .arg(dest)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        return if st.success() { Ok(()) } else { Err("screencapture failed".into()) };
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let script = r#"
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save($env:WM_SHOT, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"#;
        let st = Command::new("powershell")
            .args(["-NoProfile", "-Command", script])
            .env("WM_SHOT", dest)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status()
            .map_err(|e| e.to_string())?;
        if st.success() { Ok(()) } else { Err("Windows screen capture failed".into()) }
    }
    #[cfg(target_os = "linux")]
    {
        for (bin, args) in [("grim", &[][..]), ("scrot", &[][..])] {
            if let Ok(st) = Command::new(bin)
                .args(args)
                .arg(dest)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                && st.success()
            {
                return Ok(());
            }
        }
        Err("Install grim (Wayland) or scrot (X11) for screenshots on Linux.".into())
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        let _ = dest;
        Err("Screen capture not supported on this OS.".into())
    }
}

fn recordings_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(RECORDINGS_FILE))
}

pub fn list_recordings() -> Vec<RecordingEntry> {
    recordings_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_recording_entry(entry: RecordingEntry) -> Result<Vec<RecordingEntry>, String> {
    let p = recordings_path().ok_or("Watchman data directory unavailable")?;
    let mut rows = list_recordings();
    rows.push(entry);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(&rows).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_content_addressed_media_cache() {
        let dir = std::env::temp_dir().join(format!("watchman-media-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let p1 = cache_inbox_media_in(&dir, ".png", b"imgbytes").unwrap();
        let p2 = cache_inbox_media_in(&dir, "png", b"imgbytes").unwrap();
        assert_eq!(p1, p2);
        assert!(p1.is_file());
        let _ = fs::remove_dir_all(&dir);
    }
}
