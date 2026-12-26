//! Local connectors registry (`connectors.json`, matching `src-tauri/src/integrations/connectors.rs`).
//! Keeps public metadata here; secret tokens/passwords stay separate in `vault`.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::providers::watchman_data_dir;

const FILE: &str = "connectors.json";
const MAX_LABEL: usize = 200;

pub const AGENT_MAIL_KIND: &str = "agent_mail";

/// Exact `connectors.rs` allowlist of `(kind, auth)` pairs.
pub fn connector_auth_allowed(kind: &str, auth: &str) -> bool {
    matches!(
        (kind, auth),
        ("database" | "email", "credentials")
            | ("agent_mail", "server" | "resend")
            | ("github" | "discord", "token")
            | ("reddit" | "x", "login-window" | "api")
            | (
                "linkedin"
                    | "youtube"
                    | "instagram"
                    | "facebook"
                    | "tiktok"
                    | "whatsapp"
                    | "telegram"
                    | "gmail_web",
                "login-window"
            )
    )
}

/// Exact `connectors.rs` secret field names per `(kind, auth)`.
pub fn connector_secret_fields(kind: &str, auth: &str) -> &'static [&'static str] {
    match (kind, auth) {
        ("github", "token") => &["GITHUB_TOKEN"],
        ("discord", "token") => &["DISCORD_BOT_TOKEN"],
        ("reddit", "api") => &["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"],
        ("x", "api") => &["X_BEARER_TOKEN"],
        ("email", "credentials") => &["EMAIL_APP_PASSWORD"],
        ("agent_mail", "server") => &["SMTP_PASSWORD", "IMAP_PASSWORD"],
        ("agent_mail", "resend") => &["RESEND_API_KEY"],
        ("database", "credentials") => &["DATABASE_URL"],
        _ => &[],
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ConnectorRecord {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub auth: String,
    pub enabled: bool,
    #[serde(default)]
    pub settings: BTreeMap<String, Value>,
    #[serde(default)]
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ConnectorStore {
    #[serde(default)]
    pub connectors: Vec<ConnectorRecord>,
}

fn store_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(FILE))
}

pub fn load_connectors() -> ConnectorStore {
    let Some(p) = store_path() else {
        return ConnectorStore::default();
    };
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_connectors(store: &ConnectorStore) -> Result<(), String> {
    let p = store_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    let tmp = p.with_extension("json.tmp");
    fs::write(&tmp, &body).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).or_else(|_| {
        let _ = fs::remove_file(&tmp);
        fs::write(&p, body).map_err(|e| e.to_string())
    })
}

pub fn upsert_connector(mut rec: ConnectorRecord) -> Result<ConnectorStore, String> {
    if !connector_auth_allowed(&rec.kind, &rec.auth) {
        return Err(format!("Unsupported connector auth `{}` for `{}`.", rec.auth, rec.kind));
    }
    rec.label = rec.label.trim().chars().take(MAX_LABEL).collect();
    if rec.id.trim().is_empty() {
        return Err("Connector id cannot be empty.".into());
    }
    let mut store = load_connectors();
    let rec_kind_low = rec.kind.trim().to_ascii_lowercase();
    let rec_label_low = rec.label.trim().to_ascii_lowercase();
    if let Some(existing) = store.connectors.iter_mut().find(|c| {
        c.id == rec.id
            || (c.kind.trim().to_ascii_lowercase() == rec_kind_low
                && c.label.trim().to_ascii_lowercase() == rec_label_low)
    }) {
        *existing = rec;
    } else {
        store.connectors.push(rec);
    }
    store.connectors = crate::integrations::connector_ops::dedupe_connectors(store.connectors);
    save_connectors(&store)?;
    Ok(store)
}

pub fn remove_connector(id: &str) -> Result<ConnectorStore, String> {
    let mut store = load_connectors();
    store.connectors.retain(|c| c.id != id);
    save_connectors(&store)?;
    Ok(store)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_connector_auth_matrix_and_secret_fields() {
        assert!(connector_auth_allowed("github", "token"));
        assert!(connector_auth_allowed("agent_mail", "resend"));
        assert!(connector_auth_allowed("linkedin", "login-window"));
        assert!(!connector_auth_allowed("github", "magic"));
        assert_eq!(connector_secret_fields("github", "token"), &["GITHUB_TOKEN"]);
        assert_eq!(
            connector_secret_fields("agent_mail", "server"),
            &["SMTP_PASSWORD", "IMAP_PASSWORD"]
        );
        assert!(connector_secret_fields("linkedin", "login-window").is_empty());
    }
}
