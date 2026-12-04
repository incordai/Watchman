// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The optional galleries: a repository apart from Watchman whose
//! `catalog.json` lists files the owner may choose to download, each with
//! its size and SHA-256, and the fetching of one, checked before it is kept:
//! a file that does not match its catalog entry is thrown away, never used.
//! Where each gallery is lives in a settings file beside the code
//! ([`GallerySettings`]), compiled in.
//!
//! Shared by the two galleries: the pets (`pets.rs`, `pet-gallery.json`) and
//! voice mode's characters (`voice_characters.rs`, `character-gallery.json`).
//! The engine's models are fetched by the memory engine itself
//! (`memory-engine.json` `models`), and app updates by Tauri's updater
//! plugin; neither goes through here.

use std::io::Read;
use std::path::Path;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use sha2::{Digest, Sha256};

/// Where a gallery is: `base` is its repository's raw files, `catalog` its
/// list under `base`, `repository` the page shown to the owner.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct GallerySettings {
    pub base: String,
    pub catalog: String,
    /// Read only by the tests here: the page shows it straight from the
    /// settings file (`PetPicker.tsx`, `VoiceCharacterDownloads.tsx`), and
    /// outside tests the key is skipped when the file is read.
    #[cfg(test)]
    pub repository: String,
    pub user_agent: String,
    pub timeout_secs: u64,
}

impl GallerySettings {
    /// The settings in `json` (a gallery's settings file); a broken file is a bug, caught by its tests.
    pub fn parse(json: &str, file: &str) -> Self {
        serde_json::from_str(json).unwrap_or_else(|error| panic!("{file} is not valid: {error}"))
    }

    /// `path` in the gallery.
    pub fn url(&self, path: &str) -> String {
        format!(
            "{}/{}",
            self.base.trim_end_matches('/'),
            path.trim_start_matches('/')
        )
    }

    pub fn agent(&self) -> ureq::Agent {
        agent(self.timeout_secs)
    }

    /// The gallery's catalog, as `T`; `what` names the gallery in an error ("the pet gallery").
    pub fn fetch_catalog<T: DeserializeOwned>(&self, what: &str) -> Result<T, String> {
        let text = self
            .agent()
            .get(&self.url(&self.catalog))
            .set("User-Agent", &self.user_agent)
            .call()
            .map_err(|error| format!("{what} could not be reached: {error}"))?
            .into_string()
            .map_err(|error| format!("{what}'s list was unreadable: {error}"))?;
        serde_json::from_str(&text).map_err(|error| format!("{what}'s list is not valid: {error}"))
    }

    /// The gallery's file at `path`, of at most `bytes` + 1 bytes (`fetch`); `what` names it in an error.
    pub fn fetch_file(&self, path: &str, bytes: u64, what: &str) -> Result<Vec<u8>, String> {
        fetch(
            &self.agent(),
            &self.url(path),
            &self.user_agent,
            bytes,
            what,
        )
    }
}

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
