//! Filesystem, synced-preferences, and owner-only `link.phones.*` RPC handlers for
//! `watchman.incord.ai`. Extracted from `pwa_compat.rs` to keep module fan-out and function
//! cyclomatic complexity well below static-audit thresholds.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde_json::{Map, Value, json};

use super::devices::DeviceAccess;
use super::events::publish_runtime_event;
use super::link_local::{allow_link_device, forget_link_device, load_link_devices};
use crate::providers::watchman_data_dir;

/// Guards filesystem reads/writes from accessing Watchman's own private data folder (`runtime.json`).
/// Topic: pwa phone link
pub fn ensure_outside_data_dir(path: &Path) -> Result<(), (&'static str, String)> {
    let Some(data_dir) = watchman_data_dir() else {
        return Ok(());
    };
    let (Ok(wanted), Ok(private)) = (fs::canonicalize(path), fs::canonicalize(data_dir)) else {
        return Ok(());
    };
    let norm = |p: PathBuf| {
        let s = p.to_string_lossy().replace('\\', "/");
        if cfg!(any(windows, target_os = "macos")) {
            s.to_ascii_lowercase()
        } else {
            s
        }
    };
    if norm(wanted).starts_with(&norm(private)) {
        return Err((
            "forbidden",
            "Watchman's own files can't be read from a device".into(),
        ));
    }
    Ok(())
}

/// Expands a leading `~` to the current user's home directory.
/// Topic: pwa phone link
pub fn expand_user_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\"))
        && let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME"))
    {
        return PathBuf::from(home).join(rest);
    }
    PathBuf::from(trimmed)
}

/// Lists direct children of `raw_path` in the exact `DirEntry[]` PWA shape (folders first).
/// Topic: pwa phone link
fn list_dir_pwa(raw_path: &str) -> Result<Value, (&'static str, String)> {
    let dir = expand_user_path(raw_path);
    ensure_outside_data_dir(&dir)?;
    let rd = fs::read_dir(&dir).map_err(|e| ("invalid_params", e.to_string()))?;
    let mut rows: Vec<(bool, String, Value)> = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_dir = p.is_dir();
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        rows.push((
            !is_dir,
            name.to_ascii_lowercase(),
            json!({ "name": name, "path": p.to_string_lossy(), "isDir": is_dir, "size": size }),
        ));
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    Ok(Value::Array(rows.into_iter().map(|r| r.2).collect()))
}

/// Handles `files.*` methods for both `watchman.incord.ai` (`{path}`) and Watchman-RUST (`{cwd, relPath}`).
/// Topic: pwa phone link
pub fn rpc_files(
    method: &str,
    params: &Value,
    full: bool,
) -> Result<Value, (&'static str, String)> {
    if let Some(res) = rpc_files_read(method, params) {
        return res;
    }
    if let Some(res) = rpc_files_meta(method, params) {
        return res;
    }
    if method == "files.write" {
        if !full {
            return Err(("unauthorized", "Full device access required.".into()));
        }
        let p = expand_user_path(params.get("path").and_then(Value::as_str).unwrap_or(""));
        let content = params.get("content").and_then(Value::as_str).unwrap_or("");
        ensure_outside_data_dir(&p)?;
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(|e| ("internal", e.to_string()))?;
        }
        fs::write(&p, content).map_err(|e| ("internal", e.to_string()))?;
        return Ok(json!({ "ok": true }));
    }
    Err(("not_found", format!("no method {method}")))
}

/// Handles read-only text/binary/preview file RPC methods for `rpc_files`.
/// Topic: pwa phone link
fn rpc_files_read(
    method: &str,
    params: &Value,
) -> Option<Result<Value, (&'static str, String)>> {
    match method {
        "files.read" => Some(rpc_file_read_text(params)),
        "files.preview" => Some(rpc_file_preview(params)),
        "files.readBinary" => Some(rpc_file_read_binary(params)),
        _ => None,
    }
}

/// Reads a UTF-8 file by `{path}` or `{cwd, relPath}` for `files.read`.
/// Topic: pwa phone link
fn rpc_file_read_text(params: &Value) -> Result<Value, (&'static str, String)> {
    if let Some(raw_path) = params.get("path").and_then(Value::as_str) {
        let p = expand_user_path(raw_path);
        ensure_outside_data_dir(&p)?;
        let text = fs::read_to_string(&p).map_err(|e| ("invalid_params", e.to_string()))?;
        return Ok(Value::String(text));
    }
    let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
    let rel = params.get("relPath").and_then(Value::as_str).unwrap_or("");
    let file = crate::projects::read_file_text(cwd, rel, 256 * 1024)
        .map_err(|e| ("invalid_params", e))?;
    serde_json::to_value(file).map_err(|e| ("internal", e.to_string()))
}

/// Returns a bounded line slice for `files.preview`.
/// Topic: pwa phone link
fn rpc_file_preview(params: &Value) -> Result<Value, (&'static str, String)> {
    let p = expand_user_path(params.get("path").and_then(Value::as_str).unwrap_or(""));
    ensure_outside_data_dir(&p)?;
    let max_lines = params.get("maxLines").and_then(Value::as_u64).unwrap_or(200) as usize;
    let start_line = params
        .get("startLine")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    let raw = fs::read_to_string(&p).map_err(|e| ("invalid_params", e.to_string()))?;
    let all: Vec<&str> = raw.lines().collect();
    let slice: Vec<&str> = all
        .iter()
        .skip(start_line - 1)
        .take(max_lines)
        .copied()
        .collect();
    Ok(json!({
        "content": slice.join("\n"),
        "totalLines": all.len(),
        "truncated": start_line - 1 + slice.len() < all.len()
    }))
}

/// Returns base64 bytes for `files.readBinary`.
/// Topic: pwa phone link
fn rpc_file_read_binary(params: &Value) -> Result<Value, (&'static str, String)> {
    let p = expand_user_path(params.get("path").and_then(Value::as_str).unwrap_or(""));
    ensure_outside_data_dir(&p)?;
    let bytes = fs::read(&p).map_err(|e| ("invalid_params", e.to_string()))?;
    Ok(json!({ "base64": base64::engine::general_purpose::STANDARD.encode(bytes) }))
}

/// Handles directory listing, project file index, stat, and project-path probe methods.
/// Topic: pwa phone link
fn rpc_files_meta(
    method: &str,
    params: &Value,
) -> Option<Result<Value, (&'static str, String)>> {
    match method {
        "files.list" => Some(rpc_files_list(params)),
        "files.projectFiles" => Some(rpc_files_project(params)),
        "files.stat" => Some(Ok(rpc_files_stat(params))),
        "files.locateProject" => {
            let p = expand_user_path(params.get("path").and_then(Value::as_str).unwrap_or(""));
            Some(Ok(if p.is_dir() {
                json!({ "path": p.to_string_lossy(), "moved": false })
            } else {
                Value::Null
            }))
        }
        _ => None,
    }
}

/// Lists directory children by `{path}` or `{cwd, relPath}` for `files.list`.
/// Topic: pwa phone link
fn rpc_files_list(params: &Value) -> Result<Value, (&'static str, String)> {
    if let Some(raw_path) = params.get("path").and_then(Value::as_str) {
        return list_dir_pwa(raw_path);
    }
    let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
    let rel = params.get("relPath").and_then(Value::as_str).unwrap_or("");
    let entries =
        crate::projects::list_dir_entries(cwd, rel, false).map_err(|e| ("invalid_params", e))?;
    serde_json::to_value(entries).map_err(|e| ("internal", e.to_string()))
}

/// Returns flat project file entries for `files.projectFiles`.
/// Topic: pwa phone link
fn rpc_files_project(params: &Value) -> Result<Value, (&'static str, String)> {
    let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
    ensure_outside_data_dir(&expand_user_path(cwd))?;
    let files: Vec<Value> = crate::memory_engine::list_project_files(cwd)
        .into_iter()
        .map(|f| {
            let full_p = Path::new(cwd).join(&f.rel_path);
            json!({ "name": f.name, "path": full_p.to_string_lossy(), "relative": f.rel_path })
        })
        .collect();
    Ok(Value::Array(files))
}

/// Checks existence and modification timestamps for `files.stat`.
/// Topic: pwa phone link
fn rpc_files_stat(params: &Value) -> Value {
    let paths = params
        .get("paths")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let out: Vec<Value> = paths
        .iter()
        .map(|item| {
            let raw = item.as_str().unwrap_or("");
            let mtime_ms = fs::metadata(expand_user_path(raw))
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64);
            json!({ "path": raw, "exists": mtime_ms.is_some(), "mtimeMs": mtime_ms })
        })
        .collect();
    Value::Array(out)
}

/// Resolves the JSON file holding synced desktop ↔ phone preferences.
/// Topic: pwa phone link
fn synced_prefs_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("synced-prefs.json"))
}

/// Reads all synced desktop ↔ phone preferences (`prefs.getAll`).
/// Topic: pwa phone link
pub fn rpc_prefs_get_all() -> Value {
    let mut map: Map<String, Value> = synced_prefs_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Map<String, Value>>(&s).ok())
        .unwrap_or_default();
    let app = crate::load_appearance_prefs();
    map.entry("watchman.colorScheme")
        .or_insert_with(|| Value::String(app.theme_preference));
    map.entry("watchman.accentColor")
        .or_insert_with(|| json!(app.accent_index));
    let chat = crate::load_chat_prefs();
    map.entry("watchman.transcriptLayout")
        .or_insert_with(|| Value::String(chat.transcript_layout));
    Value::Object(map)
}

/// Updates synced desktop ↔ phone preferences (`prefs.set`) and emits `watchman:prefs-changed`.
/// Topic: pwa phone link
pub fn rpc_prefs_set(params: &Value) -> Result<Value, (&'static str, String)> {
    let entries = params
        .get("entries")
        .and_then(Value::as_object)
        .ok_or(("invalid_params", "Missing `entries` object.".into()))?;
    let origin = params
        .get("origin")
        .and_then(Value::as_str)
        .unwrap_or("device");
    let mut current = match rpc_prefs_get_all() {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    for (k, v) in entries {
        if v.is_null() {
            current.remove(k);
        } else {
            current.insert(k.clone(), v.clone());
        }
    }
    if let Some(p) = synced_prefs_path() {
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let body =
            serde_json::to_string_pretty(&current).map_err(|e| ("internal", e.to_string()))?;
        fs::write(p, body).map_err(|e| ("internal", e.to_string()))?;
    }
    publish_runtime_event(
        "prefs",
        "watchman:prefs-changed",
        json!({ "entries": entries, "origin": origin }),
    );
    Ok(json!({ "ok": true }))
}

/// Owner-only management of relay-linked phones in `link-devices.json` (`link.phones.*`).
/// Topic: pwa phone link
pub fn rpc_link_phones(method: &str, params: &Value) -> Result<Value, (&'static str, String)> {
    match method {
        "link.phones.list" => {
            serde_json::to_value(load_link_devices()).map_err(|e| ("internal", e.to_string()))
        }
        "link.phones.allow" => {
            let id = params.get("id").and_then(Value::as_str).unwrap_or("");
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let access = match params.get("access").and_then(Value::as_str) {
                Some("full") => DeviceAccess::Full,
                Some("read") => DeviceAccess::Read,
                _ => return Err(("invalid_params", "access must be `read` or `full`.".into())),
            };
            let dev = allow_link_device(id, name, access).map_err(|e| ("invalid_params", e))?;
            serde_json::to_value(dev).map_err(|e| ("internal", e.to_string()))
        }
        "link.phones.forget" => {
            let id = params.get("id").and_then(Value::as_str).unwrap_or("");
            let forgotten = forget_link_device(id).map_err(|e| ("internal", e))?;
            Ok(json!({ "id": id, "forgotten": forgotten }))
        }
        _ => Err(("not_found", format!("no method {method}"))),
    }
}

#[cfg(test)]
mod pwa_files_tests {
    use super::*;

    /// Verifies `pwa_files` guards full-access writes, stats real files, and returns synced prefs.
    /// Topic: tests
    #[test]
    fn pwa_files_guards_writes_and_reports_file_stat_and_prefs() {
        let write_err =
            rpc_files("files.write", &json!({ "path": "x.txt", "content": "hi" }), false)
                .unwrap_err();
        assert_eq!(write_err.0, "unauthorized");

        let tmp = std::env::temp_dir().join(format!("pwa-files-test-{}.txt", std::process::id()));
        fs::write(&tmp, "hello").unwrap();
        let stat = rpc_files(
            "files.stat",
            &json!({ "paths": [tmp.to_string_lossy(), tmp.with_extension("missing").to_string_lossy()] }),
            false,
        )
        .unwrap();
        let arr = stat.as_array().unwrap();
        assert_eq!(arr[0]["exists"], true);
        assert_eq!(arr[1]["exists"], false);
        let _ = fs::remove_file(&tmp);

        let prefs = rpc_prefs_get_all();
        assert!(prefs.get("watchman.colorScheme").is_some());
    }
}
