// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Privacy controls, consent gating, and strict allowlist sanitization.
//!
//! Guarantees:
//! - Local monitoring is enabled by default, with a user-accessible instant disable toggle.
//! - External telemetry sharing is DISABLED by default until explicit user consent is recorded.
//! - Public / anonymous exports NEVER contain source code, prompts, file paths, credentials,
//!   emails, project names, or raw tool outputs.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Explicit consent record required before any external telemetry or signed manifest export leaves local storage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConsentRecord {
    pub granted: bool,
    pub granted_at: Option<DateTime<Utc>>,
    /// Policy version the user consented to (e.g. `"2026-12-v1"`).
    pub policy_version: String,
    /// Anonymous rotating installation salt (never tied to username, email, or machine hostname).
    pub anonymous_install_id: String,
}

impl Default for ConsentRecord {
    fn default() -> Self {
        Self {
            granted: false,
            granted_at: None,
            policy_version: "2026-12-v1".to_string(),
            anonymous_install_id: uuid::Uuid::new_v4().to_string(),
        }
    }
}

/// User-controlled monitoring & privacy configuration persisted locally.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrivacyConfig {
    /// Local monitoring enabled by default; user can disable at any time.
    pub local_monitoring_enabled: bool,
    /// External aggregate sharing disabled until explicit consent is granted.
    pub external_sharing_enabled: bool,
    /// Consent record backing `external_sharing_enabled`.
    pub consent: ConsentRecord,
    /// Number of days to retain raw local events in SQLite before automatic pruning.
    pub retention_days: u32,
}

impl Default for PrivacyConfig {
    fn default() -> Self {
        Self {
            local_monitoring_enabled: true,
            external_sharing_enabled: false,
            consent: ConsentRecord::default(),
            retention_days: 30,
        }
    }
}

impl PrivacyConfig {
    /// Returns true ONLY when both `external_sharing_enabled` AND explicit `consent.granted` are true.
    pub fn may_share_externally(&self) -> bool {
        self.external_sharing_enabled && self.consent.granted && self.consent.granted_at.is_some()
    }

    /// Grant explicit external sharing consent with a UTC timestamp.
    pub fn grant_external_consent(&mut self, policy_version: impl Into<String>) {
        self.external_sharing_enabled = true;
        self.consent.granted = true;
        self.consent.granted_at = Some(Utc::now());
        self.consent.policy_version = policy_version.into();
    }

    /// Revoke external sharing consent immediately.
    pub fn revoke_external_consent(&mut self) {
        self.external_sharing_enabled = false;
        self.consent.granted = false;
    }
}

/// One-way salted hash of an identifier (e.g. project or session bucket) for local grouping
/// without storing raw filesystem paths or user-identifying strings.
pub fn anonymize_id(raw: &str, salt: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(salt.as_bytes());
    hasher.update(b"::");
    hasher.update(raw.as_bytes());
    let digest = hasher.finalize();
    format!("anon_{}", hex_prefix(&digest, 8))
}

fn hex_prefix(bytes: &[u8], len: usize) -> String {
    bytes
        .iter()
        .take(len)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Allowed safe categorical tags (model names, component names, OS family, verdict enums).
/// Rejects anything looking like a path, secret, prompt, email, URL, or code snippet.
pub fn sanitize_categorical_label(raw: &str, max_len: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || contains_sensitive_pattern(trimmed) {
        return "redacted".to_string();
    }
    let clean: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/'))
        .take(max_len)
        .collect();
    if clean.is_empty() || looks_like_filesystem_path(&clean) {
        "redacted".to_string()
    } else {
        clean
    }
}

/// Detects credentials, tokens, paths, emails, multiline prompts, or code-like payloads.
pub fn contains_sensitive_pattern(s: &str) -> bool {
    if s.contains('\n') || s.contains('\r') || s.len() > 128 {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    let secret_prefixes = [
        "sk-",
        "ghp_",
        "gho_",
        "github_pat_",
        "akia",
        "xoxb-",
        "xoxp-",
        "bearer ",
        "eyj", // JWT header base64
        "password",
        "secret",
        "api_key",
        "apikey",
        "private_key",
        "-----begin",
    ];
    if secret_prefixes.iter().any(|p| lower.contains(p)) {
        return true;
    }
    if s.contains('@') && s.contains('.') {
        return true;
    }
    if s.contains("://") || looks_like_filesystem_path(s) {
        return true;
    }
    false
}

/// Detects Windows or POSIX filesystem paths (`C:\`, `D:/`, `/Users/`, `/home/`, `/app/`).
pub fn looks_like_filesystem_path(s: &str) -> bool {
    if s.contains('\\') {
        return true;
    }
    let bytes = s.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'/' || bytes[2] == b'\\') {
        return true;
    }
    if s.starts_with('/') || s.starts_with("~/") || s.starts_with("./") || s.starts_with("../") {
        return true;
    }
    false
}
