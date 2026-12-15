// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Built-in Live Open Agent Challenge Arena client (`watchman-cli arena connect`).
//!
//! Because this lives directly inside Watchman, Machine A (Watchman) requires ZERO
//! extra downloads or Python dependencies to join a live 2-machine head-to-head race
//! hosted on the Incord Challenge Arena.
//!
//! Transport uses Watchman's existing `tungstenite` + `ureq::rustls` + `webpki-roots`
//! stack (zero new crate dependencies), connects outbound over WSS using a one-time
//! pairing key, attests local Watchman components (`inmem`, `insi`, `inagent`, `inveda`),
//! executes the locked task with Watchman's stack active, streams live move/tool/token
//! telemetry, runs the frozen independent test command + deterministic SHA-256 audit,
//! and submits the verified proof bundle for official 3-tier judging.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tungstenite::Message;
use ureq::rustls;
use url::Url;

use super::cli::{EXIT_FAILED, EXIT_OK, EXIT_USAGE};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const ENGINE_CONFIG_JSON: &str = include_str!("../../memory-engine.json");

fn configured_host(key: &str) -> String {
    serde_json::from_str::<Value>(ENGINE_CONFIG_JSON)
        .ok()
        .and_then(|v| v.get("hosts")?.get(key)?.as_str().map(str::to_string))
        .unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArenaArgs {
    pub server: String,
    pub match_id: String,
    pub pair_key: String,
    pub agent: String,
    pub model: Option<String>,
    pub workspace: Option<PathBuf>,
    pub custom_cmd: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ArenaMetrics {
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    pub cost_usd: f64,
    pub tool_calls: u32,
    pub turns: u32,
    pub elapsed_secs: f64,
}

impl ArenaMetrics {
    fn to_json(&self) -> Value {
        json!({
            "input_tokens": self.input_tokens,
            "cached_input_tokens": self.cached_input_tokens,
            "output_tokens": self.output_tokens,
            "total_tokens": self.total_tokens,
            "cost_usd": self.cost_usd,
            "tool_calls": self.tool_calls,
            "turns": self.turns,
            "elapsed_secs": self.elapsed_secs,
        })
    }
}

pub fn parse_arena_args(args: &[String]) -> Result<ArenaArgs, String> {
    if args.first().map(String::as_str) != Some("connect") {
        return Err(
            "usage: watchman-cli arena connect --match <ID> --key <PAIR_KEY> [--server <URL>] [--agent codex|agy|claude] [--model <ID>] [--workspace <DIR>]"
                .into(),
        );
    }
    let mut server = configured_host("cloud");
    let mut match_id = String::new();
    let mut pair_key = String::new();
    let mut agent = "codex".to_string();
    let mut model = None;
    let mut workspace = None;
    let mut custom_cmd = None;

    let mut i = 1;
    while i < args.len() {
        let flag = args[i].as_str();
        let next = |idx: usize| -> Result<String, String> {
            args.get(idx + 1)
                .cloned()
                .ok_or_else(|| format!("missing value for {flag}"))
        };
        match flag {
            "--server" => {
                server = next(i)?;
                i += 2;
            }
            "--match" => {
                match_id = next(i)?;
                i += 2;
            }
            "--key" => {
                pair_key = next(i)?;
                i += 2;
            }
            "--agent" | "--role" => {
                agent = next(i)?;
                i += 2;
            }
            "--model" => {
                model = Some(next(i)?);
                i += 2;
            }
            "--workspace" => {
                workspace = Some(PathBuf::from(next(i)?));
                i += 2;
            }
            "--cmd" => {
                custom_cmd = Some(next(i)?);
                i += 2;
            }
            other => return Err(format!("unknown arena option {other:?}")),
        }
    }
    if match_id.trim().is_empty() {
        return Err("missing required --match <ID>".into());
    }
    if pair_key.trim().is_empty() {
        return Err("missing required --key <PAIR_KEY>".into());
    }
    Ok(ArenaArgs {
        server,
        match_id,
        pair_key,
        agent,
        model,
        workspace,
        custom_cmd,
    })
}

pub fn worker_ws_url(server: &str, match_id: &str, pair_key: &str) -> Result<String, String> {
    let trimmed = server.trim().trim_end_matches('/');
    let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("wss://") || trimmed.starts_with("ws://") {
        trimmed.to_string()
    } else {
        format!("wss://{trimmed}")
    };
    let url = format!("{ws_base}/v1/arena/matches/{match_id}/worker?key={pair_key}");
    Url::parse(&url).map_err(|e| format!("invalid arena server URL: {e}"))?;
    Ok(url)
}

enum WsStream {
    Plain(TcpStream),
    Tls(Box<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>),
}

impl Read for WsStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(s) => s.read(buf),
            Self::Tls(s) => s.read(buf),
        }
    }
}

impl Write for WsStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(s) => s.write(buf),
            Self::Tls(s) => s.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Self::Plain(s) => s.flush(),
            Self::Tls(s) => s.flush(),
        }
    }
}

fn tls_client_config() -> Result<Arc<rustls::ClientConfig>, String> {
    static CFG: OnceLock<Result<Arc<rustls::ClientConfig>, String>> = OnceLock::new();
    CFG.get_or_init(|| {
        let roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map(|b| Arc::new(b.with_root_certificates(roots).with_no_client_auth()))
        .map_err(|e| format!("TLS unavailable: {e}"))
    })
    .clone()
}

fn dial_ws(ws_url: &str) -> Result<tungstenite::WebSocket<WsStream>, String> {
    let parsed = Url::parse(ws_url).map_err(|e| format!("bad URL: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "arena server URL has no host".to_string())?;
    let use_tls = parsed.scheme() == "wss";
    let port = parsed.port().unwrap_or(if use_tls { 443 } else { 80 });
    let addr = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("DNS lookup failed for {host}: {e}"))?
        .next()
        .ok_or_else(|| format!("no address for {host}"))?;
    let tcp = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("could not connect to {host}:{port}: {e}"))?;
    let stream = if use_tls {
        let sni = rustls::pki_types::ServerName::try_from(host.to_string())
            .map_err(|_| format!("invalid TLS host {host}"))?;
        let conn = rustls::ClientConnection::new(tls_client_config()?, sni)
            .map_err(|e| format!("TLS init failed: {e}"))?;
        let mut tls = rustls::StreamOwned::new(conn, tcp);
        while tls.conn.is_handshaking() {
            tls.conn
                .complete_io(&mut tls.sock)
                .map_err(|e| format!("TLS handshake failed: {e}"))?;
        }
        WsStream::Tls(Box::new(tls))
    } else {
        WsStream::Plain(tcp)
    };
    let (socket, _) = tungstenite::client(ws_url, stream)
        .map_err(|e| format!("WebSocket upgrade failed: {e}"))?;
    Ok(socket)
}

fn detect_watchman_components() -> Vec<String> {
    let mut out = vec![format!("watchman {}", env!("CARGO_PKG_VERSION"))];
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let incord = PathBuf::from(home).join(".incord");
        if incord.exists() {
            out.push("inmem+hooks".to_string());
        }
    }
    out
}

pub fn discover_cli_models(agent: &str) -> Vec<String> {
    let mut models = Vec::new();
    let mut push_unique = |slug: &str| {
        let s = slug.trim();
        if !s.is_empty() && !models.iter().any(|x: &String| x == s) {
            models.push(s.to_string());
        }
    };
    let norm = agent.trim().to_ascii_lowercase();
    if norm == "agy" || norm == "antigravity" {
        if let Ok(out) = Command::new("agy").arg("models").output() {
            let txt = String::from_utf8_lossy(&out.stdout);
            for raw in txt.lines() {
                let ln = raw.trim();
                if ln.is_empty() || ln.to_ascii_lowercase().starts_with("fetching") {
                    continue;
                }
                if let Some(slug) = ln
                    .split('\t')
                    .next()
                    .and_then(|s| s.split_whitespace().next())
                {
                    if slug.len() >= 3
                        && slug
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || "-_.:/".contains(c))
                    {
                        push_unique(slug);
                    }
                }
            }
        }
        models.truncate(25);
        return models;
    }

    let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) else {
        return models;
    };
    let home = PathBuf::from(home);
    if norm == "claude" || norm == "claude-code" {
        if let Ok(txt) = std::fs::read_to_string(home.join(".claude").join("settings.json")) {
            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                if let Some(m) = v.get("model").and_then(Value::as_str) {
                    push_unique(m);
                }
            }
        }
        return models;
    }

    // Default: Codex live models_cache.json
    if let Ok(txt) = std::fs::read_to_string(home.join(".codex").join("models_cache.json")) {
        if let Ok(v) = serde_json::from_str::<Value>(&txt) {
            if let Some(arr) = v.get("models").and_then(Value::as_array) {
                let mut ranked: Vec<(i64, String)> = arr
                    .iter()
                    .filter_map(|m| {
                        let vis = m
                            .get("visibility")
                            .and_then(Value::as_str)
                            .unwrap_or("list");
                        if vis != "list" && !vis.is_empty() {
                            return None;
                        }
                        let slug = m.get("slug").and_then(Value::as_str)?;
                        let prio = m.get("priority").and_then(Value::as_i64).unwrap_or(999);
                        Some((prio, slug.to_string()))
                    })
                    .collect();
                ranked.sort_by_key(|(p, _)| *p);
                for (_, slug) in ranked {
                    push_unique(&slug);
                }
            }
        }
    }
    models.truncate(25);
    models
}

pub fn estimate_cost_usd(model: &str, inp: u64, cached: u64, out: u64) -> f64 {
    let m = model.to_ascii_lowercase();
    let (in_r, c_r, out_r) = if m.contains("claude-opus") {
        (15.0, 1.5, 75.0)
    } else if m.contains("claude") {
        (3.0, 0.3, 15.0)
    } else if m.contains("gemini") {
        (1.25, 0.31, 10.0)
    } else {
        (1.50, 0.375, 6.0)
    };
    let uncached = inp.saturating_sub(cached);
    let usd = (uncached as f64 / 1_000_000.0) * in_r
        + (cached as f64 / 1_000_000.0) * c_r
        + (out as f64 / 1_000_000.0) * out_r;
    (usd * 1_000_000.0).round() / 1_000_000.0
}

pub fn parse_agent_jsonl_line(
    line: &str,
    metrics: &mut ArenaMetrics,
    model_id: &str,
) -> Option<(&'static str, String)> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return None;
    }
    let v: Value = serde_json::from_str(trimmed).ok()?;

    // Antigravity `agy` stream-json
    if let Some(ev) = v.get("event").and_then(Value::as_str) {
        if ev == "step_update" {
            let step = v.get("step_update")?;
            if step.get("step_type").and_then(Value::as_str) == Some("tool") {
                let state = step.get("state").and_then(Value::as_str).unwrap_or("");
                let name = step
                    .pointer("/tool_info/name")
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                if state.eq_ignore_ascii_case("ACTIVE") || state.is_empty() {
                    metrics.tool_calls += 1;
                    return Some(("TOOL", name.to_string()));
                }
                return Some(("TOOL_OK", format!("{name} done")));
            }
            if let Some(delta) = step.get("text_delta").and_then(Value::as_str) {
                if !delta.trim().is_empty() {
                    return Some(("MOVE", delta.trim().chars().take(240).collect()));
                }
            }
            return Some(("SYS", String::new()));
        }
        if ev == "result" {
            if let Some(u) = v.pointer("/result/usage") {
                let inp = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
                let cached = u
                    .get("cached_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let out = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
                metrics.input_tokens += inp;
                metrics.cached_input_tokens += cached;
                metrics.output_tokens += out;
                metrics.total_tokens = metrics.input_tokens + metrics.output_tokens;
                metrics.turns += 1;
                metrics.cost_usd = estimate_cost_usd(
                    model_id,
                    metrics.input_tokens,
                    metrics.cached_input_tokens,
                    metrics.output_tokens,
                );
                return Some((
                    "TOKEN",
                    format!(
                        "turn {} · in={} (cached={}) out={} · ${:.4}",
                        metrics.turns,
                        metrics.input_tokens,
                        metrics.cached_input_tokens,
                        metrics.output_tokens,
                        metrics.cost_usd
                    ),
                ));
            }
        }
    }

    // Codex JSONL
    let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "turn.completed" {
        if let Some(u) = v.get("usage") {
            let inp = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
            let cached = u
                .get("cached_input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let out = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
            metrics.input_tokens += inp;
            metrics.cached_input_tokens += cached;
            metrics.output_tokens += out;
            metrics.total_tokens = metrics.input_tokens + metrics.output_tokens;
            metrics.turns += 1;
            metrics.cost_usd = estimate_cost_usd(
                model_id,
                metrics.input_tokens,
                metrics.cached_input_tokens,
                metrics.output_tokens,
            );
            return Some((
                "TOKEN",
                format!(
                    "turn {} · +{inp} in ({cached} cached) / +{out} out · ${:.4}",
                    metrics.turns, metrics.cost_usd
                ),
            ));
        }
    }
    if kind == "item.started" || kind == "item.completed" {
        if let Some(item) = v.get("item") {
            let itype = item.get("type").and_then(Value::as_str).unwrap_or("");
            if matches!(
                itype,
                "command_execution" | "mcp_tool_call" | "function_call" | "file_change"
            ) {
                if kind == "item.started" {
                    metrics.tool_calls += 1;
                    let detail = item
                        .get("command")
                        .or_else(|| item.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(itype);
                    let short: String = detail.chars().take(180).collect();
                    return Some(("TOOL", format!("{itype}: {short}")));
                }
                return Some(("TOOL_OK", format!("{itype} completed")));
            }
            if itype == "agent_message" {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    return Some(("MOVE", t.trim().chars().take(240).collect()));
                }
            }
        }
        return Some(("SYS", String::new()));
    }
    if kind == "result" {
        if let Some(u) = v.get("usage") {
            let inp = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0)
                + u.get("cache_creation_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
            let cached = u
                .get("cache_read_input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let out = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
            metrics.input_tokens = metrics.input_tokens.max(inp + cached);
            metrics.cached_input_tokens = metrics.cached_input_tokens.max(cached);
            metrics.output_tokens = metrics.output_tokens.max(out);
            metrics.total_tokens = metrics.input_tokens + metrics.output_tokens;
        }
        if let Some(c) = v.get("total_cost_usd").and_then(Value::as_f64) {
            metrics.cost_usd = c;
        }
        if let Some(nt) = v.get("num_turns").and_then(Value::as_u64) {
            metrics.turns = metrics.turns.max(nt as u32);
        }
        return Some((
            "TOKEN",
            format!(
                "result · turns={} · ${:.4}",
                metrics.turns, metrics.cost_usd
            ),
        ));
    }
    None
}

pub fn parse_test_counts(output: &str, exit_code: i32) -> (u32, u32) {
    let mut passed: Option<u32> = None;
    let mut failed: Option<u32> = None;
    for token_pair in output.split_whitespace().collect::<Vec<_>>().windows(2) {
        let word = token_pair[1].trim_matches(|c: char| !c.is_ascii_alphabetic());
        if let Ok(n) = token_pair[0].parse::<u32>() {
            if word == "passed" {
                passed = Some(n);
            } else if word == "failed" {
                failed = Some(n);
            }
        }
    }
    if passed.is_some() || failed.is_some() {
        let p = passed.unwrap_or(0);
        let f = failed.unwrap_or(0);
        if p + f > 0 {
            return (p, p + f);
        }
    }
    if exit_code == 0 {
        (1, 1)
    } else {
        (0, 1)
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut s = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn spawn_agent_command(
    agent: &str,
    model_id: &str,
    prompt: &str,
    custom_cmd: Option<&str>,
    workspace: &Path,
) -> Result<std::process::Child, String> {
    if let Some(tpl) = custom_cmd {
        let rendered = tpl.replace("{model}", model_id).replace("{prompt}", prompt);
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd.exe");
            c.args(["/d", "/c", &rendered]);
            c
        } else {
            let mut c = Command::new("sh");
            c.args(["-c", &rendered]);
            c
        };
        return cmd
            .current_dir(workspace)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("failed to launch custom command: {e}"));
    }

    let normalized = agent.trim().to_ascii_lowercase();
    let (prog, args): (&str, Vec<String>) = match normalized.as_str() {
        "agy" | "antigravity" => {
            let mut a = vec![
                "--output-format".into(),
                "stream-json".into(),
                "--dangerously-skip-permissions".into(),
            ];
            if !model_id.trim().is_empty() {
                a.push("--model".into());
                a.push(model_id.trim().into());
            }
            a.push("-p".into());
            a.push(prompt.into());
            ("agy", a)
        }
        "claude" | "claude-code" => {
            let mut a = vec![
                "-p".into(),
                "--output-format".into(),
                "stream-json".into(),
                "--verbose".into(),
                "--dangerously-skip-permissions".into(),
            ];
            if !model_id.trim().is_empty() {
                a.push("--model".into());
                a.push(model_id.trim().into());
            }
            a.push(prompt.into());
            ("claude", a)
        }
        _ => {
            let mut a = vec![
                "exec".into(),
                "--json".into(),
                "-c".into(),
                "approval_policy=\"never\"".into(),
                "--sandbox".into(),
                "workspace-write".into(),
                "--skip-git-repo-check".into(),
            ];
            if !model_id.trim().is_empty() {
                a.push("-m".into());
                a.push(model_id.trim().into());
            }
            a.push(prompt.into());
            ("codex", a)
        }
    };

    let mut cmd = if cfg!(windows) && prog == "codex" {
        let mut c = Command::new("cmd.exe");
        c.args(["/d", "/c", "codex"]);
        c.args(&args);
        c
    } else {
        let mut c = Command::new(prog);
        c.args(&args);
        c
    };
    cmd.current_dir(workspace)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn {prog}: {e}"))
}

fn prepare_workspace(repo: &str, commit: &str, explicit: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(dir) = explicit {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        return Ok(dir.to_path_buf());
    }
    let dir = std::env::temp_dir().join(format!("watchman-arena-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if !repo.trim().is_empty() {
        let _ = Command::new("git")
            .args(["clone", "--depth", "50", repo.trim()])
            .arg(&dir)
            .status();
        if !commit.trim().is_empty() && !commit.trim().eq_ignore_ascii_case("HEAD") {
            let _ = Command::new("git")
                .arg("-C")
                .arg(&dir)
                .args(["checkout", commit.trim()])
                .status();
        }
    }
    Ok(dir)
}

fn run_tests_and_audit(workspace: &Path, test_cmd: &str, raw_log: &[u8]) -> Value {
    let mut proc = if cfg!(windows) {
        let mut c = Command::new("cmd.exe");
        c.args(["/d", "/c", test_cmd]);
        c
    } else {
        let mut c = Command::new("sh");
        c.args(["-c", test_cmd]);
        c
    };
    let output = proc.current_dir(workspace).output();
    let (passed, total, exit_code) = match output {
        Ok(o) => {
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            );
            let code = o.status.code().unwrap_or(1);
            let (p, t) = parse_test_counts(&combined, code);
            (p, t, code)
        }
        Err(_) => (0, 1, 1),
    };

    let diff_text = Command::new("git")
        .arg("-C")
        .arg(workspace)
        .arg("diff")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();

    let mut files_changed = 0u32;
    let mut lines_changed = 0u32;
    let mut security_findings = 0u32;
    let mut test_integrity_ok = true;
    for ln in diff_text.lines() {
        if ln.starts_with("diff --git ") {
            files_changed += 1;
            if ln.contains("independent-tests/") {
                test_integrity_ok = false;
            }
        } else if ln.starts_with('+') && !ln.starts_with("+++") {
            lines_changed += 1;
            if ln.contains("sk-") || ln.contains("PRIVATE KEY-----") {
                security_findings += 1;
            }
        } else if ln.starts_with('-') && !ln.starts_with("---") {
            lines_changed += 1;
        }
    }

    json!({
        "tests_passed": passed,
        "tests_total": total,
        "build_ok": exit_code == 0,
        "lint_warnings": 0,
        "security_findings": security_findings,
        "test_integrity_ok": test_integrity_ok,
        "files_changed": files_changed,
        "lines_changed": lines_changed,
        "quality_score": 0.0,
        "log_sha256": sha256_hex(raw_log),
        "diff_sha256": sha256_hex(diff_text.as_bytes()),
        "notes": [format!("test_cmd exit={exit_code} ({passed}/{total})")],
    })
}

pub fn run(args: &[String], out: &mut dyn Write) -> i32 {
    let parsed = match parse_arena_args(args) {
        Ok(a) => a,
        Err(e) => {
            let _ = writeln!(out, "{{\"ok\":false,\"error\":{}}}", json!(e));
            return EXIT_USAGE;
        }
    };
    let ws_url = match worker_ws_url(&parsed.server, &parsed.match_id, &parsed.pair_key) {
        Ok(u) => u,
        Err(e) => {
            let _ = writeln!(out, "{{\"ok\":false,\"error\":{}}}", json!(e));
            return EXIT_USAGE;
        }
    };
    let _ = writeln!(
        out,
        "[WATCHMAN-ARENA] Connecting outbound to {} (match={})",
        parsed.server, parsed.match_id
    );
    let mut ws = match dial_ws(&ws_url) {
        Ok(s) => s,
        Err(e) => {
            let _ = writeln!(out, "{{\"ok\":false,\"error\":{}}}", json!(e));
            return EXIT_FAILED;
        }
    };

    let hostname = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "watchman-host".into());
    let live_models = discover_cli_models(&parsed.agent);
    let hello = json!({
        "t": "hello",
        "attestation": {
            "hostname": hostname,
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "cli_name": "watchman-cli",
            "cli_version": env!("CARGO_PKG_VERSION"),
            "model_id": parsed.model.clone().or_else(|| live_models.first().cloned()).unwrap_or_default(),
            "clean_native_verified": false,
            "clean_checks": [],
            "watchman_components": detect_watchman_components(),
            "available_models": live_models,
        }
    });
    let _ = ws.send(Message::Text(hello.to_string().into()));
    let site_origin = configured_host("site");
    let _ = writeln!(
        out,
        "[WATCHMAN-ARENA] Paired & attested! Waiting for synchronized START from {site_origin}/challenges/#live-arena ..."
    );

    // Wait for synchronized START frame.
    let start_msg: Value = loop {
        match ws.read() {
            Ok(Message::Text(txt)) => {
                if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                    match v.get("t").and_then(Value::as_str) {
                        Some("ping") => {
                            let _ = ws.send(Message::Text(json!({"t": "pong"}).to_string().into()));
                        }
                        Some("start") => break v,
                        Some("stop") => {
                            let _ = writeln!(out, "[WATCHMAN-ARENA] Match stopped before start.");
                            return EXIT_OK;
                        }
                        _ => {}
                    }
                }
            }
            Ok(Message::Close(_)) | Err(_) => {
                let _ = writeln!(out, "[WATCHMAN-ARENA] Connection closed before start.");
                return EXIT_FAILED;
            }
            _ => {}
        }
    };

    let model_id = parsed
        .model
        .clone()
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| {
            start_msg
                .get("model_id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        });
    let repo = start_msg
        .get("starter_repo")
        .and_then(Value::as_str)
        .unwrap_or("");
    let commit = start_msg
        .get("starter_commit")
        .and_then(Value::as_str)
        .unwrap_or("HEAD");
    let prompt = start_msg
        .get("task_prompt")
        .and_then(Value::as_str)
        .unwrap_or("");
    let test_cmd = start_msg
        .get("test_command")
        .and_then(Value::as_str)
        .unwrap_or("pytest -q");

    let workspace = match prepare_workspace(repo, commit, parsed.workspace.as_deref()) {
        Ok(w) => w,
        Err(e) => {
            let _ = writeln!(out, "[WATCHMAN-ARENA] Workspace error: {e}");
            return EXIT_FAILED;
        }
    };

    let _ = ws.send(Message::Text(
        json!({
            "t": "log",
            "tag": "EXEC",
            "text": format!("Watchman built-in runner · workspace={} · agent={} · model={}", workspace.display(), parsed.agent, model_id)
        })
        .to_string()
        .into(),
    ));

    let mut child = match spawn_agent_command(
        &parsed.agent,
        &model_id,
        prompt,
        parsed.custom_cmd.as_deref(),
        &workspace,
    ) {
        Ok(c) => c,
        Err(e) => {
            let _ = ws.send(Message::Text(
                json!({"t": "log", "tag": "ERR", "text": e})
                    .to_string()
                    .into(),
            ));
            let _ = writeln!(out, "[WATCHMAN-ARENA] {e}");
            return EXIT_FAILED;
        }
    };

    let started = Instant::now();
    let mut metrics = ArenaMetrics::default();
    let mut raw_log = Vec::<u8>::new();
    let mut last_push = Instant::now();

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            raw_log.extend_from_slice(line.as_bytes());
            raw_log.push(b'\n');
            metrics.elapsed_secs = (started.elapsed().as_secs_f64() * 100.0).round() / 100.0;

            if let Some((tag, display)) = parse_agent_jsonl_line(&line, &mut metrics, &model_id) {
                if tag != "SYS" && !display.is_empty() {
                    let _ = writeln!(out, "[watchman:{tag}] {display}");
                    let _ = ws.send(Message::Text(
                        json!({"t": "log", "tag": tag, "text": display})
                            .to_string()
                            .into(),
                    ));
                }
            } else if !line.trim().is_empty() {
                let short: String = line.chars().take(400).collect();
                let _ = ws.send(Message::Text(
                    json!({"t": "log", "tag": "TERM", "text": short})
                        .to_string()
                        .into(),
                ));
            }

            if last_push.elapsed() >= Duration::from_secs(1) {
                last_push = Instant::now();
                let _ = ws.send(Message::Text(
                    json!({"t": "metrics", "metrics": metrics.to_json()})
                        .to_string()
                        .into(),
                ));
            }
        }
    }
    let _ = child.wait();
    metrics.elapsed_secs = (started.elapsed().as_secs_f64() * 100.0).round() / 100.0;

    let _ = ws.send(Message::Text(
        json!({
            "t": "log",
            "tag": "VERIFY",
            "text": format!("Running frozen independent tests: {test_cmd}")
        })
        .to_string()
        .into(),
    ));

    let quality = run_tests_and_audit(&workspace, test_cmd, &raw_log);
    let _ = ws.send(Message::Text(
        json!({
            "t": "finish",
            "status": "finished",
            "metrics": metrics.to_json(),
            "quality": quality,
        })
        .to_string()
        .into(),
    ));
    let _ = writeln!(
        out,
        "[WATCHMAN-ARENA] Completed & submitted verified proof bundle (in={}, cost=${:.4})",
        metrics.input_tokens, metrics.cost_usd
    );
    EXIT_OK
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cli_flags_and_builds_wss_url() {
        let argv: Vec<String> = vec![
            "connect",
            "--server",
            "https://api.incord.ai/",
            "--match",
            "arena-1234",
            "--key",
            "wm_secret",
            "--agent",
            "agy",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let parsed = parse_arena_args(&argv).expect("valid args");
        assert_eq!(parsed.match_id, "arena-1234");
        assert_eq!(parsed.agent, "agy");
        let url = worker_ws_url(&parsed.server, &parsed.match_id, &parsed.pair_key).unwrap();
        assert_eq!(
            url,
            "wss://api.incord.ai/v1/arena/matches/arena-1234/worker?key=wm_secret"
        );
    }

    #[test]
    fn parses_codex_and_agy_metrics_and_test_counts() {
        let mut m = ArenaMetrics::default();
        let codex = r#"{"type":"turn.completed","usage":{"input_tokens":50000,"cached_input_tokens":20000,"output_tokens":800}}"#;
        let evt = parse_agent_jsonl_line(codex, &mut m, "gpt-5.3-codex");
        assert_eq!(evt.unwrap().0, "TOKEN");
        assert_eq!(m.input_tokens, 50_000);
        assert_eq!(m.turns, 1);

        let mut am = ArenaMetrics::default();
        let agy_tool = r#"{"event":"step_update","step_update":{"step_type":"tool","state":"ACTIVE","tool_info":{"name":"write_file"}}}"#;
        assert_eq!(
            parse_agent_jsonl_line(agy_tool, &mut am, "gemini-2.5-pro"),
            Some(("TOOL", "write_file".to_string()))
        );
        assert_eq!(am.tool_calls, 1);

        assert_eq!(parse_test_counts("5 passed, 1 failed in 0.4s", 1), (5, 6));
        assert_eq!(parse_test_counts("14 passed; 0 failed", 0), (14, 14));
    }
}
