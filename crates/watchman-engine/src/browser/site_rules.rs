//! Persistent domain rules matcher (`browser/site_rules.rs` port).

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

const RULES_FILE: &str = "browser-site-rules.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SitePermission {
    Allow,
    Ask,
    Deny,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteRule {
    pub pattern: String,
    pub permission: SitePermission,
    pub note: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteRulesStore {
    #[serde(default)]
    pub rules: Vec<SiteRule>,
}

fn rules_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(RULES_FILE))
}

pub fn load_site_rules() -> SiteRulesStore {
    rules_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_site_rules(store: &SiteRulesStore) -> Result<(), String> {
    let p = rules_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

fn host_matches(host: &str, pattern: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    let p = pattern.trim().to_ascii_lowercase();
    if let Some(suffix) = p.strip_prefix("*.") {
        h == suffix || h.ends_with(&format!(".{suffix}"))
    } else {
        h == p
    }
}

/// Evaluates the first matching rule for `url`; defaults to `SitePermission::Ask`.
pub fn evaluate_site_rule(store: &SiteRulesStore, host: &str) -> SitePermission {
    for r in &store.rules {
        if host_matches(host, &r.pattern) {
            return r.permission;
        }
    }
    SitePermission::Ask
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_exact_and_wildcard_site_rules() {
        let store = SiteRulesStore {
            rules: vec![
                SiteRule {
                    pattern: "*.incord.ai".into(),
                    permission: SitePermission::Allow,
                    note: "trusted".into(),
                },
                SiteRule {
                    pattern: "evil.example".into(),
                    permission: SitePermission::Deny,
                    note: "blocked".into(),
                },
            ],
        };
        assert_eq!(evaluate_site_rule(&store, "app.incord.ai"), SitePermission::Allow);
        assert_eq!(evaluate_site_rule(&store, "evil.example"), SitePermission::Deny);
        assert_eq!(evaluate_site_rule(&store, "other.example"), SitePermission::Ask);
    }
}
