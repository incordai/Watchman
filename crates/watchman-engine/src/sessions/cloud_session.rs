//! Portable versioned session bundle export/import (`sessions/cloud_session.rs` counterpart).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

use super::memory::SavedSessionRecord;

pub const BUNDLE_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionBundle {
    pub schema_version: u32,
    pub exported_at_ms: i64,
    pub session: SavedSessionRecord,
}

pub fn export_session_bundle(session: &SavedSessionRecord) -> Result<String, String> {
    let bundle = SessionBundle {
        schema_version: BUNDLE_SCHEMA_VERSION,
        exported_at_ms: crate::current_unix_ms(),
        session: session.clone(),
    };
    serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())
}

pub fn import_session_bundle(raw_json: &str) -> Result<SavedSessionRecord, String> {
    let bundle: SessionBundle = serde_json::from_str(raw_json).map_err(|e| e.to_string())?;
    if bundle.schema_version != BUNDLE_SCHEMA_VERSION {
        return Err(format!("Unsupported session bundle schema v{}.", bundle.schema_version));
    }
    if bundle.session.id.trim().is_empty() {
        return Err("Session bundle is missing session id.".into());
    }
    Ok(bundle.session)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_versioned_session_bundle() {
        let s = SavedSessionRecord {
            id: "s-42".into(),
            title: "Cloud sync test".into(),
            ..Default::default()
        };
        let raw = export_session_bundle(&s).unwrap();
        let parsed = import_session_bundle(&raw).unwrap();
        assert_eq!(parsed.id, "s-42");
        assert!(import_session_bundle(r#"{"schema_version":99,"exported_at_ms":0,"session":{}}"#).is_err());
    }
}
