//! Embedded continuous benchmarking store (`agents/inmetric_service.rs` pure-Rust port).
//! Append-only JSONL telemetry (`<app_data>/inmetric/metrics.jsonl`, bounded rotation) + P50/P95 rollup.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

const FILE: &str = "metrics.jsonl";
const AUTO_BENCH_FILE: &str = "auto_task_benchmarks.jsonl";
const MAX_BYTES: u64 = 4 * 1024 * 1024;
const MAX_AUTO_RECORDS: usize = 300;
static LOCK: Mutex<()> = Mutex::new(());
static AUTO_BENCH_CACHE: LazyLock<Mutex<Option<Vec<AutoTaskBenchmarkRecord>>>> =
    LazyLock::new(|| Mutex::new(None));

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MetricSample {
    pub at_ms: i64,
    pub kind: String,
    pub name: String,
    pub latency_us: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub ok: bool,
}

/// Aggregate local Inmetric telemetry summary including estimated USD cost from `model_prices`.
/// Topic: token spend pricing
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct InmetricInsights {
    pub total_events: usize,
    pub success_count: usize,
    pub failure_count: usize,
    pub total_input_tokens: u64,
    pub total_output_tokens: u64,
    pub total_cost_usd: f64,
    pub p50_latency_us: u64,
    pub p95_latency_us: u64,
}

fn metrics_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("inmetric").join(FILE))
}

pub fn record_metric_sample(sample: MetricSample) {
    if let Some(p) = metrics_path() {
        record_metric_sample_in(&p, sample);
    }
}

pub(crate) fn record_metric_sample_in(path: &Path, sample: MetricSample) {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if fs::metadata(path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let rolled = path.with_extension("jsonl.1");
        let _ = fs::remove_file(&rolled);
        let _ = fs::rename(path, &rolled);
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(line) = serde_json::to_string(&sample)
        && let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path)
    {
        let _ = writeln!(f, "{line}");
    }
}

pub fn record_orch_action_metric(action_name: &str, latency_us: u64, ok: bool) {
    record_metric_sample(MetricSample {
        at_ms: crate::current_unix_ms(),
        kind: "orch_action".into(),
        name: action_name.to_string(),
        latency_us,
        input_tokens: 0,
        output_tokens: 0,
        ok,
    });
}

pub fn compute_inmetric_insights() -> InmetricInsights {
    metrics_path()
        .map(|p| compute_inmetric_insights_in(&p))
        .unwrap_or_default()
}

/// Estimates USD cost for one recorded sample using `memory-engine.json`'s `watchman.model_prices`.
/// Topic: token spend pricing
pub fn estimate_sample_cost_usd(
    model_name: &str,
    input_tokens: u64,
    output_tokens: u64,
    prices_root: &serde_json::Value,
) -> f64 {
    if input_tokens == 0 && output_tokens == 0 {
        return 0.0;
    }
    let mut norm = model_name.trim().to_ascii_lowercase();
    if let Some((_, rhs)) = norm.rsplit_once("::") {
        norm = rhs.to_string();
    }
    if let Some((_, rhs)) = norm.rsplit_once('/') {
        norm = rhs.to_string();
    }
    if let Some((_, rhs)) = norm.rsplit_once(':') {
        norm = rhs.to_string();
    }
    for suffix in ["-xhigh", "-high", "-medium", "-low", "-max", "-none"] {
        if let Some(stripped) = norm.strip_suffix(suffix) {
            norm = stripped.to_string();
            break;
        }
    }
    let Some(providers) = prices_root.as_object() else {
        return 0.0;
    };
    for (_prov_name, prov) in providers {
        let Some(models) = prov.get("models").and_then(|v| v.as_object()) else {
            continue;
        };
        let matched = models.get(&norm).or_else(|| {
            models.iter().find_map(|(k, v)| {
                let kl = k.to_ascii_lowercase();
                (norm == kl
                    || norm.starts_with(&format!("{kl}-"))
                    || kl.starts_with(&format!("{norm}-")))
                .then_some(v)
            })
        });
        let Some(tier) = matched.and_then(|v| v.as_array()).and_then(|a| a.first()) else {
            continue;
        };
        let in_rate = tier.get("input").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let out_rate = tier.get("output").and_then(|v| v.as_f64()).unwrap_or(0.0);
        return ((input_tokens as f64) * in_rate + (output_tokens as f64) * out_rate) / 1_000_000.0;
    }
    0.0
}

/// Aggregates recorded metric samples from a JSONL file into token, latency, and USD cost totals.
/// Topic: token spend pricing
pub(crate) fn compute_inmetric_insights_in(path: &Path) -> InmetricInsights {
    let Ok(raw) = fs::read_to_string(path) else {
        return InmetricInsights::default();
    };
    let prices_root = crate::memory_engine::load_engine_config()
        .map(|cfg| cfg.watchman.get("model_prices").cloned().unwrap_or(serde_json::Value::Null))
        .unwrap_or(serde_json::Value::Null);
    let mut latencies = Vec::new();
    let mut out = InmetricInsights::default();
    for line in raw.lines() {
        let Ok(s) = serde_json::from_str::<MetricSample>(line) else {
            continue;
        };
        out.total_events += 1;
        if s.ok {
            out.success_count += 1;
        } else {
            out.failure_count += 1;
        }
        out.total_input_tokens = out.total_input_tokens.saturating_add(s.input_tokens);
        out.total_output_tokens = out.total_output_tokens.saturating_add(s.output_tokens);
        out.total_cost_usd +=
            estimate_sample_cost_usd(&s.name, s.input_tokens, s.output_tokens, &prices_root);
        latencies.push(s.latency_us);
    }
    out.total_cost_usd = (out.total_cost_usd * 10_000.0).round() / 10_000.0;
    if !latencies.is_empty() {
        latencies.sort_unstable();
        let n = latencies.len();
        out.p50_latency_us = latencies[n / 2];
        out.p95_latency_us = latencies[((n * 95) / 100).min(n - 1)];
    }
    out
}

// ── Auto-Captured Personal Task Benchmarks (`modelUserBenchmark.ts` 1:1) ─────

pub const BENCHMARK_SUITE_SPECS: [(&str, &str, &str); 7] = [
    ("terminal-bench", "Terminal-Bench", "Shell commands, builds, tests & git"),
    ("swe-bench", "SWE-bench", "Multi-file bug fixes & patches"),
    ("livecodebench", "LiveCodeBench", "Algorithmic & pure code synthesis"),
    ("browsecomp", "BrowseComp", "Web research & browser navigation"),
    ("longmemeval", "LongMemEval", "Cross-session Inmem recall & handoff"),
    ("osworld", "OSWorld", "Desktop automation & Incu actions"),
    ("security-guard", "Security & Audit", "Code Auditor, Insi & guard checks"),
];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AutoTaskBenchmarkRecord {
    pub ts_ms: i64,
    pub source: String,
    pub category: String,
    pub suites: Vec<String>,
    pub agent: String,
    pub model: String,
    pub task_label: String,
    pub outcome: String,
    pub latency_ms: u64,
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub cost_usd: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AutoBenchmarkSuiteRow {
    pub id: String,
    pub label: String,
    pub scope: String,
    pub tasks: usize,
    pub passed: usize,
    pub corrected: usize,
    pub failed: usize,
    pub success_rate: Option<f64>,
    pub top_model: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AutoBenchmarkModelRow {
    pub key: String,
    pub agent: String,
    pub model: String,
    pub runs: usize,
    pub passed: usize,
    pub corrected: usize,
    pub failed: usize,
    pub avg_latency_ms: u64,
    pub total_tokens: u64,
    pub total_cost_usd: f64,
    pub pass_rate: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AutoBenchmarkSnapshot {
    pub observed_tasks: usize,
    pub success_rate: Option<f64>,
    pub failure_rate: Option<f64>,
    pub correction_rate: Option<f64>,
    pub total_cost_usd: f64,
    pub tasks_per_usd: Option<f64>,
    pub cache_hit_ratio: f64,
    pub models_observed: usize,
    pub suites: Vec<AutoBenchmarkSuiteRow>,
    pub leaderboard: Vec<AutoBenchmarkModelRow>,
}

pub fn classify_task_category(text: &str, source: &str) -> &'static str {
    if source == "research" {
        return "research";
    }
    let low = text.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| low.contains(w));
    if has(&["browser", "screenshot", "click", "navigate", "http://", "https://"]) {
        return "browser";
    }
    if has(&["docker", "ssh", "deploy", "terminal", "shell", "powershell", "cargo", "npm", "git", "build"]) {
        return "terminal";
    }
    if has(&["research", "news", "price", "bitcoin", "stock", "market", "compare", "docs"]) {
        return "research";
    }
    if source == "orchestrator"
        || source == "session"
        || has(&["fix", "bug", "error", "implement", "refactor", "create", "component", "function", "api", "test", "rust", "typescript"])
    {
        return "coding";
    }
    "chat"
}

pub fn classify_benchmark_suites(text: &str, source: &str, category: &str) -> Vec<String> {
    let low = text.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| low.contains(w));
    let mut suites = BTreeSet::new();
    if category == "terminal"
        || has(&["docker", "ssh", "deploy", "terminal", "shell", "powershell", "cargo", "npm", "git", "build", "script"])
    {
        suites.insert("terminal-bench");
    }
    if source == "orchestrator"
        || has(&["fix", "bug", "error", "crash", "fail", "patch", "regression", "test"])
    {
        suites.insert("swe-bench");
    }
    if category == "coding"
        || has(&["implement", "refactor", "write", "function", "component", "algorithm", "api", "schema", "rust", "typescript", "python"])
    {
        suites.insert("livecodebench");
    }
    if source == "research"
        || category == "research"
        || category == "browser"
        || has(&["research", "news", "price", "bitcoin", "crypto", "stock", "market", "docs", "search", "browse"])
    {
        suites.insert("browsecomp");
    }
    if has(&["remember", "memory", "recall", "yesterday", "earlier", "history", "dna", "profile", "handoff"]) {
        suites.insert("longmemeval");
    }
    if category == "browser"
        || has(&["whiteboard", "chart", "calendar", "email", "whatsapp", "browser", "screenshot", "desktop"])
    {
        suites.insert("osworld");
    }
    if has(&["audit", "review", "security", "secret", "leak", "guard", "insi", "proxy"]) {
        suites.insert("security-guard");
    }
    if suites.is_empty() {
        suites.insert(if source == "research" { "browsecomp" } else { "longmemeval" });
    }
    suites.into_iter().map(String::from).collect()
}

fn auto_bench_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("inmetric").join(AUTO_BENCH_FILE))
}

fn load_auto_benchmarks_from_disk(path: &Path) -> Vec<AutoTaskBenchmarkRecord> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut rows: Vec<AutoTaskBenchmarkRecord> = raw
        .lines()
        .filter_map(|l| serde_json::from_str::<AutoTaskBenchmarkRecord>(l).ok())
        .collect();
    if rows.len() > MAX_AUTO_RECORDS {
        let keep_from = rows.len() - MAX_AUTO_RECORDS;
        rows = rows.split_off(keep_from);
    }
    rows
}

fn ensure_auto_cache_loaded() -> Vec<AutoTaskBenchmarkRecord> {
    let mut guard = AUTO_BENCH_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(ref cached) = *guard {
        return cached.clone();
    }
    let loaded = auto_bench_path()
        .map(|p| load_auto_benchmarks_from_disk(&p))
        .unwrap_or_default();
    *guard = Some(loaded.clone());
    loaded
}

/// Passively records a real Chat, Research, Coding Session, or Orchestrator turn into the owner's
/// personal auto-captured benchmark store (`<app_data>/inmetric/auto_task_benchmarks.jsonl`).
#[allow(clippy::too_many_arguments)]
pub fn record_auto_task_benchmark(
    source: &str,
    agent: &str,
    model: &str,
    task_label: &str,
    outcome: &str,
    latency_ms: u64,
    input_tokens: u64,
    cached_input_tokens: u64,
    output_tokens: u64,
    cost_usd: f64,
) {
    let clean_label: String = task_label
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    let category = classify_task_category(&clean_label, source).to_string();
    let suites = classify_benchmark_suites(&clean_label, source, &category);
    let rec = AutoTaskBenchmarkRecord {
        ts_ms: crate::current_unix_ms(),
        source: source.to_string(),
        category,
        suites,
        agent: if agent.trim().is_empty() { "unknown".into() } else { agent.trim().to_string() },
        model: if model.trim().is_empty() { "default".into() } else { model.trim().to_string() },
        task_label: if clean_label.is_empty() { "Background task".into() } else { clean_label },
        outcome: outcome.to_string(),
        latency_ms,
        input_tokens,
        cached_input_tokens,
        output_tokens,
        cost_usd: if cost_usd.is_finite() && cost_usd >= 0.0 { cost_usd } else { 0.0 },
    };
    if let Some(path) = auto_bench_path() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(line) = serde_json::to_string(&rec)
            && let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path)
        {
            let _ = writeln!(f, "{line}");
        }
    }
    let mut cache = AUTO_BENCH_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let list = cache.get_or_insert_with(|| {
        auto_bench_path()
            .map(|p| load_auto_benchmarks_from_disk(&p))
            .unwrap_or_default()
    });
    list.push(rec);
    if list.len() > MAX_AUTO_RECORDS {
        let excess = list.len() - MAX_AUTO_RECORDS;
        list.drain(0..excess);
    }
}

pub fn clear_auto_task_benchmarks() {
    if let Some(path) = auto_bench_path() {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = fs::remove_file(path);
    }
    let mut cache = AUTO_BENCH_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    *cache = Some(Vec::new());
}

/// Computes live KPIs, 7 auto-matched suites, and per-model leaderboard from recorded user tasks.
pub fn compute_auto_benchmark_snapshot(category_filter: &str) -> AutoBenchmarkSnapshot {
    let all = ensure_auto_cache_loaded();
    compute_auto_benchmark_snapshot_from(&all, category_filter)
}

/// Computes live KPIs, suite rollups, and model leaderboard from a slice of task benchmark records.
/// Topic: benchmarks
pub(crate) fn compute_auto_benchmark_snapshot_from(
    all: &[AutoTaskBenchmarkRecord],
    category_filter: &str,
) -> AutoBenchmarkSnapshot {
    let n = all.len();
    let passed_all = all.iter().filter(|r| r.outcome == "pass").count();
    let corrected_all = all.iter().filter(|r| r.outcome == "corrected").count();
    let failed_all = all.iter().filter(|r| r.outcome == "fail" || r.outcome == "rolled_back").count();
    let total_cost: f64 = all.iter().map(|r| r.cost_usd).sum();
    let total_in: u64 = all.iter().map(|r| r.input_tokens + r.cached_input_tokens).sum();
    let total_cached: u64 = all.iter().map(|r| r.cached_input_tokens).sum();

    let suites = BENCHMARK_SUITE_SPECS
        .iter()
        .map(|(id, label, scope)| {
            let matching: Vec<&AutoTaskBenchmarkRecord> = all
                .iter()
                .filter(|r| r.suites.iter().any(|s| s == id))
                .collect();
            let tasks = matching.len();
            let passed = matching.iter().filter(|r| r.outcome == "pass").count();
            let corrected = matching.iter().filter(|r| r.outcome == "corrected").count();
            let failed = matching
                .iter()
                .filter(|r| r.outcome == "fail" || r.outcome == "rolled_back")
                .count();
            let mut by_model: BTreeMap<String, (usize, usize)> = BTreeMap::new();
            for r in &matching {
                let k = format!("{}/{}", r.agent, r.model);
                let e = by_model.entry(k).or_insert((0, 0));
                e.1 += 1;
                if r.outcome == "pass" || r.outcome == "corrected" {
                    e.0 += 1;
                }
            }
            let top_model = by_model
                .into_iter()
                .max_by(|a, b| {
                    let ra = a.1.0 as f64 / a.1.1.max(1) as f64;
                    let rb = b.1.0 as f64 / b.1.1.max(1) as f64;
                    ra.total_cmp(&rb).then_with(|| a.1.1.cmp(&b.1.1))
                })
                .map(|(k, _)| k);
            AutoBenchmarkSuiteRow {
                id: (*id).into(),
                label: (*label).into(),
                scope: (*scope).into(),
                tasks,
                passed,
                corrected,
                failed,
                success_rate: (tasks > 0).then_some((passed + corrected) as f64 / tasks as f64),
                top_model,
            }
        })
        .collect();

    let filtered: Vec<&AutoTaskBenchmarkRecord> = if category_filter.is_empty() || category_filter == "all" {
        all.iter().collect()
    } else {
        all.iter().filter(|r| r.category == category_filter).collect()
    };
    #[allow(clippy::type_complexity)]
    let mut by_model: BTreeMap<String, (String, String, usize, usize, usize, usize, u64, u64, f64)> =
        BTreeMap::new();
    for r in filtered {
        let key = format!("{}/{}", r.agent, r.model);
        let e = by_model.entry(key).or_insert_with(|| {
            (r.agent.clone(), r.model.clone(), 0, 0, 0, 0, 0, 0, 0.0)
        });
        e.2 += 1;
        match r.outcome.as_str() {
            "pass" => e.3 += 1,
            "corrected" => e.4 += 1,
            _ => e.5 += 1,
        }
        e.6 = e.6.saturating_add(r.latency_ms);
        e.7 = e.7.saturating_add(r.input_tokens + r.cached_input_tokens + r.output_tokens);
        e.8 += r.cost_usd;
    }
    let mut leaderboard: Vec<AutoBenchmarkModelRow> = by_model
        .into_iter()
        .map(|(key, (agent, model, runs, passed, corrected, failed, lat, tok, cost))| {
            let pass_rate = (runs > 0).then_some((passed + corrected) as f64 / runs as f64);
            AutoBenchmarkModelRow {
                key,
                agent,
                model,
                runs,
                passed,
                corrected,
                failed,
                avg_latency_ms: if runs > 0 { lat / runs as u64 } else { 0 },
                total_tokens: tok,
                total_cost_usd: cost,
                pass_rate,
            }
        })
        .collect();
    leaderboard.sort_by(|a, b| {
        b.pass_rate
            .unwrap_or(-1.0)
            .total_cmp(&a.pass_rate.unwrap_or(-1.0))
            .then_with(|| a.avg_latency_ms.cmp(&b.avg_latency_ms))
    });

    AutoBenchmarkSnapshot {
        observed_tasks: n,
        success_rate: (n > 0).then_some((passed_all + corrected_all) as f64 / n as f64),
        failure_rate: (n > 0).then_some(failed_all as f64 / n as f64),
        correction_rate: (n > 0).then_some(corrected_all as f64 / n as f64),
        total_cost_usd: total_cost,
        tasks_per_usd: (n > 0 && total_cost > 0.0001).then_some(n as f64 / total_cost),
        cache_hit_ratio: if total_in > 0 {
            total_cached as f64 / total_in as f64
        } else {
            0.0
        },
        models_observed: leaderboard.len(),
        suites,
        leaderboard,
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InmetricPrivacyConfig {
    pub monitoring_enabled: bool,
    pub share_enabled: bool,
    pub retention_days: u32,
}

impl Default for InmetricPrivacyConfig {
    fn default() -> Self {
        Self {
            monitoring_enabled: true,
            share_enabled: false,
            retention_days: 30,
        }
    }
}

fn privacy_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("inmetric").join("privacy.json"))
}

pub fn load_inmetric_privacy() -> InmetricPrivacyConfig {
    privacy_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_inmetric_privacy(cfg: &InmetricPrivacyConfig) -> Result<(), String> {
    let p = privacy_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

/// Prunes expired rows from `metrics.jsonl` older than `retention_days`, returning `(kept, removed)`.
pub fn prune_inmetric_samples(retention_days: u32) -> Result<(usize, usize), String> {
    let p = metrics_path().ok_or("Watchman data directory unavailable")?;
    prune_inmetric_samples_in(&p, retention_days, crate::current_unix_ms())
}

pub(crate) fn prune_inmetric_samples_in(
    path: &Path,
    retention_days: u32,
    now_ms: i64,
) -> Result<(usize, usize), String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(raw) = fs::read_to_string(path) else {
        return Ok((0, 0));
    };
    let cutoff = now_ms - (retention_days.max(1) as i64) * 86_400_000;
    let mut kept_lines = Vec::new();
    let mut removed = 0usize;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<MetricSample>(trimmed) {
            Ok(s) if s.at_ms >= cutoff => kept_lines.push(trimmed.to_string()),
            Ok(_) => removed += 1,
            Err(_) => removed += 1,
        }
    }
    let kept = kept_lines.len();
    let body = if kept_lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", kept_lines.join("\n"))
    };
    let tmp = path.with_extension("jsonl.tmp");
    fs::write(&tmp, &body).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).or_else(|_| {
        let _ = fs::remove_file(&tmp);
        fs::write(path, body).map_err(|e| e.to_string())
    })?;
    Ok((kept, removed))
}

/// Builds and cryptographically signs an anonymous aggregate Inmetric manifest with Ed25519
/// (keypair persisted securely inside Watchman's AES-256-GCM Master Vault).
pub fn export_signed_inmetric_manifest(
    memories: usize,
    spaces: usize,
    share_enabled: bool,
) -> Result<String, String> {
    use base64::Engine as _;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    let pkcs8_bytes: Vec<u8> = match crate::integrations::vault_get("inmetric", "ed25519_pkcs8") {
        Ok(Some(b64)) => base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .ok()
            .filter(|b| Ed25519KeyPair::from_pkcs8(b).is_ok())
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    let pkcs8_bytes = if pkcs8_bytes.is_empty() {
        let rng = SystemRandom::new();
        let doc = Ed25519KeyPair::generate_pkcs8(&rng)
            .map_err(|_| "Failed to generate Ed25519 signing key".to_string())?;
        let bytes = doc.as_ref().to_vec();
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let _ = crate::integrations::vault_set("inmetric", "ed25519_pkcs8", &b64);
        bytes
    } else {
        pkcs8_bytes
    };
    let keypair = Ed25519KeyPair::from_pkcs8(&pkcs8_bytes)
        .map_err(|_| "Invalid Ed25519 key material".to_string())?;
    let ins = compute_inmetric_insights();
    let signed_at_ms = crate::current_unix_ms();
    let payload = serde_json::json!({
        "schema": "inmetric.manifest.v1",
        "preview_only": !share_enabled,
        "signed_at_ms": signed_at_ms,
        "events_total": ins.total_events,
        "verified_pass": ins.success_count,
        "failed_events": ins.failure_count,
        "total_input_tokens": ins.total_input_tokens,
        "total_output_tokens": ins.total_output_tokens,
        "p50_latency_us": ins.p50_latency_us,
        "p95_latency_us": ins.p95_latency_us,
        "memories": memories,
        "spaces": spaces,
        "pii_scrubbed": true
    });
    let canonical = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let sig = keypair.sign(canonical.as_bytes());
    let out = serde_json::json!({
        "payload": payload,
        "algorithm": "Ed25519",
        "public_key_b64": base64::engine::general_purpose::STANDARD.encode(keypair.public_key().as_ref()),
        "signature_b64": base64::engine::general_purpose::STANDARD.encode(sig.as_ref()),
    });
    serde_json::to_string_pretty(&out).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregates_latency_percentiles_and_token_counts() {
        let p = std::env::temp_dir()
            .join(format!("watchman-inmetric-{}.jsonl", std::process::id()));
        let _ = fs::remove_file(&p);
        for (lat, ok) in [(100, true), (200, true), (300, false), (400, true), (500, true)] {
            record_metric_sample_in(
                &p,
                MetricSample {
                    at_ms: 1,
                    kind: "turn".into(),
                    name: "agy".into(),
                    latency_us: lat,
                    input_tokens: 10,
                    output_tokens: 5,
                    ok,
                },
            );
        }
        let ins = compute_inmetric_insights_in(&p);
        assert_eq!(ins.total_events, 5);
        assert_eq!(ins.success_count, 4);
        assert_eq!(ins.failure_count, 1);
        assert_eq!(ins.total_input_tokens, 50);
        assert_eq!(ins.p50_latency_us, 300);
        assert_eq!(ins.p95_latency_us, 500);
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn auto_task_benchmarks_classify_suites_and_rank_models() {
        let records = vec![
            AutoTaskBenchmarkRecord {
                ts_ms: 1,
                source: "session".into(),
                category: classify_task_category("Fix cargo build test failure", "session").into(),
                suites: classify_benchmark_suites("Fix cargo build test failure", "session", "terminal"),
                agent: "codex".into(),
                model: "gpt-5.6".into(),
                task_label: "Fix cargo build test failure".into(),
                outcome: "pass".into(),
                latency_ms: 1200,
                input_tokens: 800,
                cached_input_tokens: 200,
                output_tokens: 300,
                cost_usd: 0.02,
            },
            AutoTaskBenchmarkRecord {
                ts_ms: 2,
                source: "chat".into(),
                category: classify_task_category("Research latest Bitcoin market news", "chat").into(),
                suites: classify_benchmark_suites("Research latest Bitcoin market news", "chat", "research"),
                agent: "antigravity".into(),
                model: "gemini-4-neon".into(),
                task_label: "Research latest Bitcoin market news".into(),
                outcome: "pass".into(),
                latency_ms: 900,
                input_tokens: 400,
                cached_input_tokens: 100,
                output_tokens: 250,
                cost_usd: 0.01,
            },
        ];
        let snap = compute_auto_benchmark_snapshot_from(&records, "all");
        assert_eq!(snap.observed_tasks, 2);
        assert_eq!(snap.success_rate, Some(1.0));
        assert_eq!(snap.models_observed, 2);
        assert!(snap.suites.iter().any(|s| s.id == "terminal-bench" && s.tasks == 1));
        assert!(snap.suites.iter().any(|s| s.id == "browsecomp" && s.tasks == 1));
    }
}
