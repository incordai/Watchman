//! Safe local attachment reader (`sessions/attachment_read.rs` pure-Rust port).
//! Size-capped, refuses empty/non-file paths, sniffs MIME type from extension, returns UTF-8 text preview.

#![deny(unsafe_code)]

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

const MAX_ATTACHMENT_BYTES: u64 = 10 * 1024 * 1024;
const MAX_TEXT_PREVIEW: usize = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentInfo {
    pub name: String,
    pub mime: String,
    pub byte_len: u64,
    pub text_preview: Option<String>,
}

pub fn sniff_mime_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("txt" | "log") => "text/plain",
        Some("md") => "text/markdown",
        Some("json") => "application/json",
        Some("toml") => "application/toml",
        Some("rs") => "text/x-rust",
        Some("ts" | "tsx") => "text/typescript",
        Some("js" | "jsx") => "text/javascript",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

pub fn read_attachment_info(path: &Path) -> Result<AttachmentInfo, String> {
    if !path.is_file() {
        return Err("Attachment path is not a regular file.".into());
    }
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_ATTACHMENT_BYTES {
        return Err("Attachment exceeds 10 MB limit.".into());
    }
    let mime = sniff_mime_type(path);
    let text_preview = if mime.starts_with("text/")
        || matches!(mime, "application/json" | "application/toml" | "image/svg+xml")
    {
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        let slice = &bytes[..bytes.len().min(MAX_TEXT_PREVIEW)];
        Some(String::from_utf8_lossy(slice).into_owned())
    } else {
        None
    };
    Ok(AttachmentInfo {
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        mime: mime.into(),
        byte_len: meta.len(),
        text_preview,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_mime_and_reads_text_preview() {
        let p = std::env::temp_dir()
            .join(format!("watchman-attach-test-{}.md", std::process::id()));
        fs::write(&p, "# Hello").unwrap();
        let info = read_attachment_info(&p).unwrap();
        assert_eq!(info.mime, "text/markdown");
        assert_eq!(info.text_preview.as_deref(), Some("# Hello"));
        let _ = fs::remove_file(&p);
    }
}
