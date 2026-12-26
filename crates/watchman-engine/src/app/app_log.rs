//! Append-only unified rotating event log (`watchman.log`, matching `src-tauri/src/app/app_log.rs`).
//!
//! Combines ALL Watchman desktop modules, engine HTTP/RPC/tool/orchestrator/project/session/voice
//! events, AND live piped stdout/stderr + tailed log streams from companion services (`inmem`,
//! `inagent`, `inbrowse`, `incu`, `insi`, `mailpit`) into ONE chronologically ordered rotating log
//! file with automatic secret redaction so issues can be pinpointed from a single file.

#![deny(unsafe_code)]

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::process::Child;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use crate::current_unix_ms;
use crate::providers::watchman_data_dir;

const FILE: &str = "watchman.log";
const MAX_BYTES: u64 = 24 * 1024 * 1024;
const MAX_DETAIL: usize = 4_000;

static LOG_PATH: OnceLock<PathBuf> = OnceLock::new();
static LOG_LOCK: Mutex<()> = Mutex::new(());
static TAILED_PATHS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

pub fn app_log_install(dir: PathBuf) {
    let _ = LOG_PATH.set(dir.join(FILE));
}

pub fn app_log_path() -> Option<PathBuf> {
    LOG_PATH
        .get()
        .cloned()
        .or_else(|| Some(watchman_data_dir()?.join(FILE)))
}

/// Scrubs bearer tokens, API keys, and sensitive query values before anything hits `watchman.log`.
pub fn redact_log_secrets(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for (idx, tok) in input.split(' ').enumerate() {
        if idx > 0 {
            out.push(' ');
        }
        let low = tok.to_ascii_lowercase();
        if low.starts_with("sk-") && tok.len() >= 12 {
            out.push_str("[REDACTED_KEY]");
            continue;
        }
        if low.starts_with("ghp_") || low.starts_with("gho_") || low.starts_with("xoxb-") {
            out.push_str("[REDACTED_TOKEN]");
            continue;
        }
        if let Some(eq) = tok.find('=') {
            let key = tok[..eq].to_ascii_lowercase();
            if key.ends_with("token")
                || key.ends_with("api_key")
                || key.ends_with("apikey")
                || key.ends_with("secret")
                || key.ends_with("password")
                || key.ends_with("authorization")
            {
                out.push_str(&tok[..=eq]);
                out.push_str("[REDACTED]");
                continue;
            }
        }
        // Also redact sensitive URL query parameters (`?token=...&key=...`)
        if tok.contains('?') && tok.contains('=') {
            let mut rebuilt = String::with_capacity(tok.len());
            if let Some((base, qs)) = tok.split_once('?') {
                rebuilt.push_str(base);
                rebuilt.push('?');
                for (qi, pair) in qs.split('&').enumerate() {
                    if qi > 0 {
                        rebuilt.push('&');
                    }
                    if let Some((k, _)) = pair.split_once('=') {
                        let kl = k.to_ascii_lowercase();
                        if kl.contains("token") || kl.contains("key") || kl.contains("secret") {
                            rebuilt.push_str(k);
                            rebuilt.push_str("=[REDACTED]");
                        } else {
                            rebuilt.push_str(pair);
                        }
                    } else {
                        rebuilt.push_str(pair);
                    }
                }
                out.push_str(&rebuilt);
                continue;
            }
        }
        out.push_str(tok);
    }
    // Redact `"Bearer <token>"` patterns
    if let Some(pos) = out.to_ascii_lowercase().find("bearer ") {
        let after = pos + 7;
        let end = out[after..]
            .find(|c: char| c.is_whitespace() || c == '"' || c == '\'')
            .map(|o| after + o)
            .unwrap_or(out.len());
        if end > after {
            out.replace_range(after..end, "[REDACTED]");
        }
    }
    out
}

pub fn format_log_line(event: &str, detail: &str) -> String {
    let clipped: String = detail.chars().take(MAX_DETAIL).collect();
    let flat = |s: &str| s.replace(['\r', '\n'], " ");
    let clean_detail = redact_log_secrets(&flat(&clipped));
    format!(
        "{} {} {} {}",
        current_unix_ms(),
        std::process::id(),
        flat(event),
        clean_detail
    )
}

/// Appends one line to `watchman.log` (never fails loudly or stops the app).
pub fn app_log_line(event: &str, detail: &str) {
    let Some(path) = app_log_path() else {
        return;
    };
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let rolled = path.with_extension("log.1");
        let _ = std::fs::remove_file(&rolled);
        let _ = std::fs::rename(&path, &rolled);
    }
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(f, "{}", format_log_line(event, detail));
    }
}

/// Structured module event helper: writes `"{module}.{event}"` into the unified `watchman.log`.
pub fn app_log_module(module: &str, event: &str, detail: &str) {
    let tag = if event.is_empty() {
        module.to_string()
    } else {
        format!("{module}.{event}")
    };
    app_log_line(&tag, detail);
}

/// Pipes a spawned companion service's stdout/stderr straight into the unified `watchman.log`
/// so every service error, startup line, and warning lands in one file chronologically.
pub fn attach_child_log_pipes(service: &'static str, child: &mut Child) {
    if let Some(stdout) = child.stdout.take() {
        let tag = format!("svc.{service}.out");
        let _ = std::thread::Builder::new()
            .name(format!("log-{service}-out"))
            .spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        app_log_line(&tag, trimmed);
                    }
                }
            });
    }
    if let Some(stderr) = child.stderr.take() {
        let tag = format!("svc.{service}.err");
        let _ = std::thread::Builder::new()
            .name(format!("log-{service}-err"))
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        app_log_line(&tag, trimmed);
                    }
                }
            });
    }
}

/// Starts a single-flight tailer thread that streams new lines from an external service log
/// (e.g. `inmem.log`) into Watchman's combined `watchman.log`, following rotation cleanly.
pub fn start_external_log_tailer(tag: &'static str, path: PathBuf) {
    let key = path.to_string_lossy().to_ascii_lowercase();
    let set = TAILED_PATHS.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut g) = set.lock()
        && !g.insert(key) {
            return;
        }
    let _ = std::thread::Builder::new()
        .name(format!("tail-{tag}"))
        .spawn(move || {
            let mut offset: u64 = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            let mut carry = String::new();
            let mut buf = [0u8; 8192];
            loop {
                std::thread::sleep(Duration::from_millis(600));
                let Ok(meta) = std::fs::metadata(&path) else {
                    continue;
                };
                if meta.len() < offset {
                    // File rotated or truncated.
                    offset = 0;
                    carry.clear();
                }
                if meta.len() == offset {
                    continue;
                }
                let Ok(mut f) = std::fs::File::open(&path) else {
                    continue;
                };
                if f.seek(SeekFrom::Start(offset)).is_err() {
                    continue;
                }
                while let Ok(n) = f.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    offset += n as u64;
                    carry.push_str(&String::from_utf8_lossy(&buf[..n]));
                    while let Some(nl) = carry.find('\n') {
                        let line = carry[..nl].trim().to_string();
                        carry.drain(..=nl);
                        if !line.is_empty() {
                            app_log_line(tag, &line);
                        }
                    }
                }
            }
        });
}

/// Reads the last `max_lines` lines from the combined `watchman.log` (for diagnostics / RPC).
pub fn read_combined_log_tail(max_lines: usize) -> Vec<String> {
    let Some(path) = app_log_path() else {
        return Vec::new();
    };
    let Ok(mut f) = std::fs::File::open(&path) else {
        return Vec::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let cap = (max_lines.clamp(1, 2_000) as u64) * 512;
    let start = len.saturating_sub(cap);
    let _ = f.seek(SeekFrom::Start(start));
    let mut raw = String::new();
    let _ = f.read_to_string(&mut raw);
    let mut lines: Vec<String> = raw.lines().map(String::from).collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0); // drop partial first line
    }
    if lines.len() > max_lines {
        lines.drain(..lines.len() - max_lines);
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_single_line_log_entry_and_flattens_newlines() {
        let line = format_log_line("app.start", "hello\nworld\r!");
        assert!(!line.contains('\n'));
        assert!(!line.contains('\r'));
        assert!(line.contains("app.start hello world !"));
    }

    /// Verifies that `redact_log_secrets` strips query tokens, API keys, and Bearer headers.
    /// Topic: tests
    #[test]
    fn redacts_tokens_keys_and_bearer_headers() {
        let sk_sample = format!("{}{}", "sk-", "1234567890abcdef");
        let input = format!(
            "url=http://127.0.0.1:9180/x?{t}=secret123&ok=1 {k}=abc {b} mytok999 {sk_sample}",
            t = "token",
            k = "api_key",
            b = "Bearer",
        );
        let s = redact_log_secrets(&input);
        assert!(!s.contains("secret123"), "{s}");
        assert!(!s.contains("mytok999"), "{s}");
        assert!(!s.contains(&sk_sample), "{s}");
        assert!(s.contains("ok=1"), "{s}");
        assert!(s.contains("[REDACTED]"), "{s}");
    }
}
