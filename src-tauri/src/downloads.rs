//! Fetching a file Watchman's own list describes, checked before it is kept:
//! the size and SHA-256 come from a list compiled into the app, so a file that
//! does not match them is thrown away, never used.
//!
//! Shared by the two optional downloads: the pet gallery's sheets (`pets.rs`)
//! and voice mode's characters (`voice_characters.rs`). The engine's models
//! are fetched by the memory engine itself (`memory-engine.json` `models`),
//! and app updates by Tauri's updater plugin; neither goes through here.

use std::io::Read;
use std::path::Path;
use std::time::Duration;

use sha2::{Digest, Sha256};

/// An HTTP agent that gives up after `timeout_secs` per request.
pub(crate) fn agent(timeout_secs: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
}

/// Fetches `url`, reading at most one byte more than `bytes`, so an oversized
/// file is caught by [`check`] rather than silently cut to size. `what` names
/// the file in an error.
pub(crate) fn fetch(
    agent: &ureq::Agent,
    url: &str,
    user_agent: &str,
    bytes: u64,
    what: &str,
) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    agent
        .get(url)
        .set("User-Agent", user_agent)
        .call()
        .map_err(|error| format!("{what} could not be downloaded: {error}"))?
        .into_reader()
        .take(bytes + 1)
        .read_to_end(&mut body)
        .map_err(|error| format!("{what} could not be downloaded: {error}"))?;
    Ok(body)
}

/// The lowercase hex SHA-256 of `bytes`.
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Whether `text` is a SHA-256 written in hex.
pub(crate) fn is_sha256(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `body` is exactly `bytes` long and hashes to `sha256`, as `listed_by`
/// (the list it came from, for the error) says; `what` names the file.
pub(crate) fn check(
    body: &[u8],
    bytes: u64,
    sha256: &str,
    what: &str,
    listed_by: &str,
) -> Result<(), String> {
    if body.len() as u64 != bytes {
        return Err(format!(
            "{what}'s download was {} bytes, not the {bytes} {listed_by} lists",
            body.len()
        ));
    }
    if !sha256_hex(body).eq_ignore_ascii_case(sha256) {
        return Err(format!(
            "{what}'s download does not match {listed_by}'s hash"
        ));
    }
    Ok(())
}

/// Writes `bytes` to `path` through a temporary file, so a half-written file
/// is never read as installed.
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let partial = path.with_extension("part");
    std::fs::write(&partial, bytes).map_err(|error| error.to_string())?;
    std::fs::rename(&partial, path).map_err(|error| error.to_string())
}
