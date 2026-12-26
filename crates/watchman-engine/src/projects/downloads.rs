//! Safe HTTPS download helper (`projects/downloads.rs` pure-Rust port).
//! Refuses non-HTTPS URLs, caps download size at 50 MB, writes atomically.

#![deny(unsafe_code)]

use std::fs;
use std::io::Read;
use std::path::Path;

use crate::client_with_timeout;

const MAX_DOWNLOAD_BYTES: u64 = 50 * 1024 * 1024;

pub fn download_https_to_file(url: &str, dest: &Path) -> Result<u64, String> {
    if !url.trim().starts_with("https://") {
        return Err("Only https:// downloads are allowed.".into());
    }
    let client = client_with_timeout(30_000);
    let mut resp = client.get(url.trim()).call().map_err(|e| e.to_string())?;
    if resp.status().as_u16() >= 400 {
        return Err(format!("Download HTTP {}", resp.status().as_u16()));
    }
    let mut buf = Vec::new();
    resp.body_mut()
        .as_reader()
        .take(MAX_DOWNLOAD_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    if buf.len() as u64 > MAX_DOWNLOAD_BYTES {
        return Err("Download exceeds 50 MB cap.".into());
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = dest.with_extension("part");
    fs::write(&tmp, &buf).map_err(|e| e.to_string())?;
    fs::rename(&tmp, dest).or_else(|_| {
        let _ = fs::remove_file(&tmp);
        fs::write(dest, &buf).map_err(|e| e.to_string())
    })?;
    Ok(buf.len() as u64)
}
