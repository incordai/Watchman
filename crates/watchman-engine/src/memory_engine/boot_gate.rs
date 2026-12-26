//! 1:1 port of Watchman's startup readiness gate (`ready_window.rs` + `boot_status.rs` + `engineGate.ts`).
//!
//! Tracks:
//! 1. Engine setup/install stage + `~/.incord/engine-boot.json` (15-min freshness window)
//! 2. All 11 `ready_paths` from `memory-engine.json`, checked ONE AT A TIME in order
//! 3. Live `/v1/memory/models/status` download bytes AND warm status (`text` is `WARM_EXEMPT`)
//! 4. Exact `percentReady` (`0..=99`, `100` only when every counted model is downloaded & warm
//!    and every ready API answered HTTP 200) and exact terminal step text (`"› warming… 3/19"`).

#![deny(unsafe_code)]

use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use super::config::inmem_base_url;
use super::setup_sources::load_engine_config;
use crate::{client_with_timeout, engine_api, format_bytes, get_json, read_owner_token};

const BOOT_FILE_NAME: &str = "engine-boot.json";
const BOOT_FRESH_SECS: u64 = 15 * 60;
const NEARLY_WHOLE: f64 = 0.99;
const SHOW_SECONDS_AFTER_SECS: f64 = 3.0;

/// Returns the ordered startup readiness paths from `memory-engine.json` (`ready_paths`),
/// falling back dynamically to `engine_api` / `api_version()` without hardcoding `/v1/` literals.
pub fn default_ready_paths() -> Vec<String> {
    if let Ok(cfg) = load_engine_config()
        && !cfg.ready_paths.is_empty()
    {
        return cfg.ready_paths;
    }
    let v = crate::api_version();
    [
        "memory/health",
        "memory/skills",
        "memory/user/profile",
        "memory/rules",
        "memory/catalog",
        "memory/settings/projects",
        "memory/registry/spaces",
        "memory/notifications",
        "owner/pending",
        "owner/proxy",
        "owner/history",
    ]
    .into_iter()
    .map(|rel| format!("/{v}/{rel}"))
    .collect()
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EngineBootStep {
    pub stage: String, // "opening" | "serving"
    pub step: u32,
    pub of: u32,
    pub label: String,
    pub sub_done: Option<u32>,
    pub sub_of: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BootModelInfo {
    pub id: String,
    pub label: String,
    pub choice: Option<String>,
    pub installed: Option<String>,
    pub restart_needed: bool,
    pub download_state: String, // "none"|"queued"|"downloading"|"installing"|"ready"|"failed"|"low_disk"|"blocked"
    pub received_bytes: u64,
    pub total_bytes: u64,
    pub reason: String,
    pub retry_in_secs: Option<u64>,
    pub warm_state: Option<String>, // "warming"|"warm"|"failed"|"exempt"
    pub warm_reason: String,
}

#[derive(Clone, Debug, Default)]
pub struct BootGateSnapshot {
    pub ready: bool,
    pub health_ok: bool,
    pub waiting_paths: Vec<String>,
    pub total_paths: usize,
    pub stage: String, // "checking"|"preparing"|"starting"|"ready"|"error"
    pub stage_message: String,
    pub boot_step: Option<EngineBootStep>,
    pub models: Option<Vec<BootModelInfo>>,
    pub percent: u8,
    pub status_text: String,
    pub overdue: bool,
    pub stopped: bool,
    pub restart_needed_for_search: bool,
    pub auto_skipped_notice: Option<String>,
    pub skip_model: Option<(String, String)>, // (id, sentence_name)
}

fn speech_ids(setting: &str) -> HashSet<&'static str> {
    match setting.trim().to_ascii_lowercase().as_str() {
        "small" => HashSet::from(["speech-small"]),
        "both" => HashSet::from(["speech", "speech-small"]),
        _ => HashSet::from(["speech"]),
    }
}

fn listed_models_for(speech_setting: &str) -> HashSet<String> {
    let sp = speech_ids(speech_setting);
    let mut set = HashSet::new();
    if let Ok(cfg) = load_engine_config()
        && let Some(packs) = cfg.setup_sources.get("model_packs").and_then(Value::as_array)
    {
        for p in packs {
            if let Some(id) = p.get("id").and_then(Value::as_str)
                && (!id.starts_with("speech") || sp.contains(id)) {
                    set.insert(id.to_string());
                }
        }
    }
    if set.is_empty() {
        for id in ["search", "voice", "language", "text"] {
            set.insert(id.to_string());
        }
        for id in sp {
            set.insert(id.to_string());
        }
    }
    set
}

fn is_warm_exempt(id: &str) -> bool {
    id == "text"
}

/// Optional local mini LLM (`language`) never blocks Watchman startup when disk space,
/// download, or GPU VRAM / system RAM is insufficient — it auto-skips cleanly!
fn is_auto_skippable_optional(m: &BootModelInfo) -> bool {
    if m.id != "language" {
        return false;
    }
    matches!(m.download_state.as_str(), "failed" | "low_disk" | "blocked")
        || m.warm_state.as_deref() == Some("failed")
}

fn is_downloaded(m: &BootModelInfo) -> bool {
    m.download_state == "ready"
        || (m.installed.as_deref().is_some_and(|s| !s.trim().is_empty())
            && m.download_state == "none")
}

fn is_warmed_up(m: &BootModelInfo) -> bool {
    if is_warm_exempt(&m.id) || is_auto_skippable_optional(m) {
        return true;
    }
    // A freshly downloaded search pack that only awaits an engine restart is already unpacked.
    if m.restart_needed && is_downloaded(m) {
        return false;
    }
    matches!(m.warm_state.as_deref(), None | Some("warm" | "exempt"))
}

fn is_in_place(m: &BootModelInfo) -> bool {
    if is_auto_skippable_optional(m) {
        return true;
    }
    is_downloaded(m) && is_warmed_up(m)
}

fn model_share(m: &BootModelInfo) -> f64 {
    if is_in_place(m) {
        return 1.0;
    }
    match m.download_state.as_str() {
        "ready" => NEARLY_WHOLE,
        "none" if is_downloaded(m) => NEARLY_WHOLE,
        "installing" => NEARLY_WHOLE,
        "downloading" if m.total_bytes > 0 => {
            ((m.received_bytes as f64) / (m.total_bytes as f64)).min(NEARLY_WHOLE)
        }
        _ => 0.0,
    }
}

pub fn api_name(path: &str) -> &str {
    path.split('?')
        .next()
        .unwrap_or(path)
        .rsplit('/')
        .find(|s| !s.is_empty())
        .unwrap_or(path)
}

fn in_sentence(label: &str) -> String {
    if let Some(rest) = label.strip_prefix("The ") {
        format!("the {rest}")
    } else {
        label.to_string()
    }
}

/// Reads `~/.incord/engine-boot.json` when recent (<= 15 min) matching `boot_status.rs`.
pub fn read_engine_boot_step() -> Option<EngineBootStep> {
    let cfg = load_engine_config().ok()?;
    let path = cfg.log_file.with_file_name(BOOT_FILE_NAME);
    read_engine_boot_step_from(&path, SystemTime::now())
}

pub fn read_engine_boot_step_from(path: &Path, now: SystemTime) -> Option<EngineBootStep> {
    let raw = fs::read_to_string(path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let at_ms = val.get("at_ms")?.as_u64()?;
    let now_ms = u64::try_from(now.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()?;
    if now_ms.saturating_sub(at_ms) > BOOT_FRESH_SECS * 1000 {
        return None;
    }
    let stage = val.get("stage")?.as_str()?;
    if stage != "opening" && stage != "serving" {
        return None;
    }
    let step = val.get("step")?.as_u64()? as u32;
    let of = val.get("of")?.as_u64()? as u32;
    if of < 1 || step < 1 {
        return None;
    }
    let label = val
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let (sub_done, sub_of) = val
        .get("sub")
        .and_then(Value::as_object)
        .and_then(|sub| {
            let done = sub.get("done")?.as_u64()? as u32;
            let total = sub.get("of")?.as_u64()? as u32;
            (total >= 1).then_some((Some(done.min(total)), Some(total)))
        })
        .unwrap_or((None, None));
    Some(EngineBootStep {
        stage: stage.to_string(),
        step: step.min(of),
        of,
        label,
        sub_done,
        sub_of,
    })
}

/// Reusable keep-alive HTTP probe client for the boot gate so startup checks do not rebuild
/// `ureq::Agent` pools on every path/tick.
pub struct BootProbeClient {
    health_client: ureq::Agent,
    probe_client: ureq::Agent,
    token: Option<String>,
}

impl BootProbeClient {
    pub fn new(health_timeout_ms: u64, probe_timeout_ms: u64) -> Self {
        Self {
            health_client: client_with_timeout(health_timeout_ms),
            probe_client: client_with_timeout(probe_timeout_ms),
            token: read_owner_token(),
        }
    }

    pub fn refresh_token(&mut self) {
        if self.token.is_none() {
            self.token = read_owner_token();
        }
    }

    pub fn probe_health(&mut self, path: &str) -> bool {
        self.refresh_token();
        let ok = probe_ready_path_with_client(&self.health_client, self.token.as_deref(), path);
        if ok {
            self.token = read_owner_token();
        }
        ok
    }

    pub fn probe_path(&self, path: &str) -> bool {
        probe_ready_path_with_client(&self.probe_client, self.token.as_deref(), path)
    }

    pub fn fetch_models(&self) -> Option<Vec<BootModelInfo>> {
        fetch_boot_models_with_client(&self.probe_client, self.token.as_deref())
    }
}

/// Fetches `/v1/memory/models/status` as typed `BootModelInfo` list (exact `modelDownloads.ts` shape),
/// reusing a caller-provided keep-alive HTTP client so boot polling doesn't rebuild pools per tick.
fn fetch_boot_models_with_client(
    client: &ureq::Agent,
    token: Option<&str>,
) -> Option<Vec<BootModelInfo>> {
    let v = get_json(client, &engine_api::voice::models_status(), token).ok()?;
    let arr = v.get("models").and_then(Value::as_array)?;
    let mut out = Vec::with_capacity(arr.len());
    for m in arr {
        let Some(id) = m.get("id").and_then(Value::as_str) else {
            continue;
        };
        let label = m
            .get("label")
            .or_else(|| m.get("name"))
            .and_then(Value::as_str)
            .unwrap_or(id)
            .to_string();
        let choice = m.get("choice").and_then(Value::as_str).map(String::from);
        let installed = m
            .get("installed")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let restart_needed = m
            .get("restart_needed")
            .or_else(|| m.get("restartNeeded"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let dl = m.get("download");
        let download_state = dl
            .and_then(|d| d.get("state"))
            .and_then(Value::as_str)
            .unwrap_or("none")
            .to_string();
        let received_bytes = dl
            .and_then(|d| d.get("received_bytes").or_else(|| d.get("receivedBytes")))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let total_bytes = dl
            .and_then(|d| d.get("total_bytes").or_else(|| d.get("totalBytes")))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let reason = dl
            .and_then(|d| d.get("reason"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let retry_in_secs = dl
            .and_then(|d| d.get("retry_in_secs").or_else(|| d.get("retryInSecs")))
            .and_then(Value::as_u64);
        let warm = m.get("warm");
        let warm_state = warm
            .and_then(|w| w.get("state"))
            .and_then(Value::as_str)
            .map(String::from);
        let warm_reason = warm
            .and_then(|w| w.get("reason"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        out.push(BootModelInfo {
            id: id.to_string(),
            label,
            choice,
            installed,
            restart_needed,
            download_state,
            received_bytes,
            total_bytes,
            reason,
            retry_in_secs,
            warm_state,
            warm_reason,
        });
    }
    Some(out)
}

/// Fetches `/v1/memory/models/status` as typed `BootModelInfo` list (exact `modelDownloads.ts` shape).
pub fn fetch_boot_models(timeout_ms: u64) -> Option<Vec<BootModelInfo>> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    fetch_boot_models_with_client(&client, tok.as_deref())
}

/// Probes one `ready_path` on `inmem` returning true on HTTP 200, reusing a keep-alive client.
fn probe_ready_path_with_client(
    client: &ureq::Agent,
    token: Option<&str>,
    path: &str,
) -> bool {
    let base = inmem_base_url();
    let url = format!("{}{}", base.trim_end_matches('/'), path);
    get_json(client, &url, token).is_ok()
}

/// Probes one `ready_path` on `inmem` returning true on HTTP 200.
pub fn probe_ready_path(path: &str, timeout_ms: u64) -> bool {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    probe_ready_path_with_client(&client, tok.as_deref(), path)
}

/// Evaluates the exact `engineGate.ts` percent, terminal status line, skip button, and restart button.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_boot_snapshot(
    waiting_paths: &[String],
    total_paths: usize,
    stage: &str,
    stage_message: &str,
    boot_step: Option<&EngineBootStep>,
    raw_models: Option<&[BootModelInfo]>,
    skipped_models: &HashSet<String>,
    overdue: bool,
    step_elapsed_secs: f64,
) -> BootGateSnapshot {
    let speech_setting = load_engine_config()
        .ok()
        .and_then(|c| {
            c.setup_sources
                .get("speech_model")
                .and_then(Value::as_str)
                .map(String::from)
        })
        .unwrap_or_else(|| "fast".into());
    let listed_set = listed_models_for(&speech_setting);
    let expected_models = listed_set.len();

    let health_ok = waiting_paths.is_empty()
        || !waiting_paths.iter().any(|p| api_name(p) == "health");

    let counted_models: Option<Vec<BootModelInfo>> = raw_models.map(|list| {
        list.iter()
            .filter(|m| !skipped_models.contains(&m.id))
            .filter(|m| {
                if m.download_state != "none" {
                    return true;
                }
                if m.id.starts_with("speech")
                    && let Some(ch) = m.choice.as_deref()
                {
                    return speech_ids(ch).contains(m.id.as_str());
                }
                listed_set.contains(&m.id)
            })
            .cloned()
            .collect()
    });

    let models_unread = health_ok && counted_models.is_none();
    let models_waiting = counted_models
        .as_ref()
        .is_some_and(|list| list.iter().any(|m| !is_in_place(m)));

    let apis_ready = waiting_paths.is_empty();
    let all_done = apis_ready && !models_unread && !models_waiting;

    // Start stage shares
    let past_check = health_ok
        || boot_step.is_some()
        || matches!(stage, "preparing" | "starting" | "provisioning" | "ready");
    let past_prepare = health_ok
        || boot_step.is_some()
        || matches!(stage, "starting" | "provisioning" | "ready");
    let stages_done_count = (past_check as usize) + (past_prepare as usize);

    let (start_steps, start_done) = if let Some(b) = boot_step {
        let steps = b.of.max(1) as f64;
        if health_ok || b.stage == "serving" {
            (steps, steps)
        } else {
            let part = match (b.sub_done, b.sub_of) {
                (Some(d), Some(o)) if o > 0 => ((d as f64) / (o as f64)).min(NEARLY_WHOLE),
                _ => 0.0,
            };
            let done = ((b.step.saturating_sub(1)) as f64 + part).clamp(0.0, steps);
            (steps, done)
        }
    } else if health_ok {
        (1.0, 1.0)
    } else {
        (1.0, 0.0)
    };

    let model_count = counted_models
        .as_ref()
        .map(|l| l.len())
        .unwrap_or(expected_models) as f64;
    let models_done: f64 = counted_models
        .as_ref()
        .map(|l| l.iter().map(model_share).sum())
        .unwrap_or(0.0);
    let apis_done = total_paths.saturating_sub(waiting_paths.len()) as f64;

    let total_steps = (2.0 + start_steps + (total_paths as f64) + model_count).max(1.0);
    let done_steps = (stages_done_count as f64) + start_done + apis_done + models_done;

    let percent = if all_done {
        100
    } else {
        let p = ((done_steps / total_steps) * 100.0).floor() as i32;
        p.clamp(0, 99) as u8
    };

    let fmt_line = |what: &str, tail: &str| {
        let tot = total_steps.round().max(1.0) as usize;
        let cur = ((done_steps.floor() as usize) + 1).min(tot);
        format!("{what}… {cur}/{tot}{tail}")
    };

    let spent = if step_elapsed_secs >= SHOW_SECONDS_AFTER_SECS {
        format!(" ({} s)", step_elapsed_secs.floor() as u64)
    } else {
        String::new()
    };

    let restart_needed_for_search = counted_models
        .as_ref()
        .is_some_and(|l| l.iter().any(|m| m.id == "search" && m.restart_needed && is_downloaded(m)));

    let auto_skipped_notice = counted_models.as_ref().and_then(|l| {
        l.iter().find(|m| is_auto_skippable_optional(m)).map(|m| {
            let why = if !m.warm_reason.trim().is_empty() {
                m.warm_reason.trim()
            } else if !m.reason.trim().is_empty() {
                m.reason.trim()
            } else {
                "skipped due to low memory/disk space"
            };
            format!("{} skipped: {why}", m.label)
        })
    });

    let stopped = stage == "error"
        || counted_models.as_ref().is_some_and(|l| {
            l.iter().any(|m| {
                !is_auto_skippable_optional(m)
                    && matches!(m.download_state.as_str(), "failed" | "low_disk" | "blocked")
            })
        });

    let skip_model = counted_models.as_ref().and_then(|l| {
        l.iter()
            .find(|m| {
                !is_auto_skippable_optional(m)
                    && ((is_downloaded(m)
                        && !is_warm_exempt(&m.id)
                        && m.warm_state.as_deref() == Some("failed"))
                        || matches!(m.download_state.as_str(), "failed" | "low_disk" | "blocked"))
            })
            .map(|m| (m.id.clone(), in_sentence(&m.label)))
    });

    let effective_overdue = overdue && !models_waiting && !apis_ready;

    let status_text = if all_done {
        "All good".to_string()
    } else if effective_overdue {
        let names: Vec<&str> = waiting_paths.iter().map(|p| api_name(p)).collect();
        format!("Memory isn't answering: {}. Still trying.", names.join(", "))
    } else if stage == "error" && !stage_message.is_empty() {
        stage_message.to_string()
    } else if !past_check {
        fmt_line("checking the memory engine", "")
    } else if !past_prepare {
        fmt_line(
            "setting up the memory engine on this computer, its first start also downloads the search model",
            &spent,
        )
    } else if !health_ok {
        if let Some(b) = boot_step
            && b.stage == "opening"
            && !b.label.is_empty()
        {
            let sub = match (b.sub_done, b.sub_of) {
                (Some(d), Some(o)) => format!(", {d} of {o} parts"),
                _ => String::new(),
            };
            fmt_line(
                &format!("starting the memory engine: {}{sub}", b.label.to_lowercase()),
                &spent,
            )
        } else {
            fmt_line("starting the memory engine and opening its stores", &spent)
        }
    } else if models_unread {
        "Asking the memory engine where its models stand".to_string()
    } else if models_waiting {
        let focus = counted_models.as_ref().and_then(|list| {
            let waiting: Vec<&BootModelInfo> = list.iter().filter(|m| !is_in_place(m)).collect();
            waiting
                .iter()
                .find(|m| m.download_state == "downloading")
                .or_else(|| waiting.iter().find(|m| m.download_state == "installing"))
                .or_else(|| {
                    waiting
                        .iter()
                        .find(|m| is_downloaded(m) && m.warm_state.as_deref() == Some("warming"))
                })
                .or_else(|| {
                    waiting
                        .iter()
                        .find(|m| is_downloaded(m) && m.warm_state.as_deref() == Some("failed"))
                })
                .or_else(|| waiting.first())
                .copied()
        });
        if let Some(m) = focus {
            let name = in_sentence(&m.label);
            match m.download_state.as_str() {
                "downloading" => {
                    let msg = if m.total_bytes > 0 {
                        format!(
                            "downloading {name}, {} of {}",
                            format_bytes(m.received_bytes),
                            format_bytes(m.total_bytes)
                        )
                    } else {
                        format!("downloading {name}")
                    };
                    fmt_line(&msg, "")
                }
                "queued" => fmt_line(&format!("waiting to download {name}"), ""),
                "installing" => fmt_line(&format!("setting up {name}"), ""),
                "failed" | "low_disk" | "blocked" => {
                    let why = if m.reason.trim().is_empty() {
                        "it could not be downloaded"
                    } else {
                        m.reason.trim().trim_end_matches(['.', '!'])
                    };
                    let again = m
                        .retry_in_secs
                        .map(|s| format!(", trying again in {} s", s.max(1)))
                        .unwrap_or_default();
                    format!("{} is not here yet: {why}{again}.", m.label)
                }
                "ready" => {
                    if m.warm_state.as_deref() == Some("failed") {
                        let why = if m.warm_reason.trim().is_empty() {
                            "it did not answer"
                        } else {
                            m.warm_reason.trim().trim_end_matches(['.', '!'])
                        };
                        format!("{} could not start: {why}. Trying again.", m.label)
                    } else if m.warm_state.as_deref() == Some("warming") {
                        fmt_line(&format!("warming {name}"), "")
                    } else {
                        fmt_line(&format!("waiting to warm {name}"), "")
                    }
                }
                "none" if m.restart_needed && is_downloaded(m) => {
                    fmt_line(&format!("restarting engine to activate {name}"), "")
                }
                _ => fmt_line(&format!("{name} is not installed yet"), ""),
            }
        } else {
            fmt_line("checking the models", "")
        }
    } else {
        let next_api = waiting_paths
            .first()
            .map(|p| api_name(p))
            .unwrap_or("memory");
        fmt_line(&format!("checking {next_api}"), "")
    };

    BootGateSnapshot {
        ready: all_done,
        health_ok,
        waiting_paths: waiting_paths.to_vec(),
        total_paths,
        stage: stage.to_string(),
        stage_message: stage_message.to_string(),
        boot_step: boot_step.cloned(),
        models: counted_models,
        percent,
        status_text,
        overdue: effective_overdue,
        stopped,
        restart_needed_for_search,
        auto_skipped_notice,
        skip_model,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boot_gate_percent_tracks_real_downloads_and_warm_state() {
        let all_paths = default_ready_paths();
        let waiting: Vec<String> = all_paths.iter().skip(1).cloned().collect();
        let models = vec![
            BootModelInfo {
                id: "search".into(),
                label: "The memory embedder and reranker".into(),
                download_state: "ready".into(),
                warm_state: Some("warm".into()),
                ..Default::default()
            },
            BootModelInfo {
                id: "speech".into(),
                label: "The speech model".into(),
                download_state: "downloading".into(),
                received_bytes: 200_000_000,
                total_bytes: 400_000_000,
                ..Default::default()
            },
        ];
        let snap = evaluate_boot_snapshot(
            &waiting,
            all_paths.len(),
            "ready",
            "",
            None,
            Some(&models),
            &HashSet::new(),
            false,
            0.0,
        );
        assert!(!snap.ready);
        assert!(snap.percent > 0 && snap.percent < 100);
        assert!(snap.status_text.contains("downloading the speech model"));

        let ready_models = vec![
            BootModelInfo {
                id: "search".into(),
                label: "The memory embedder and reranker".into(),
                download_state: "ready".into(),
                warm_state: Some("warm".into()),
                ..Default::default()
            },
            BootModelInfo {
                id: "text".into(),
                label: "The text-recognition model".into(),
                download_state: "ready".into(),
                warm_state: None,
                ..Default::default()
            },
        ];
        let done = evaluate_boot_snapshot(
            &[],
            all_paths.len(),
            "ready",
            "",
            None,
            Some(&ready_models),
            &HashSet::new(),
            false,
            0.0,
        );
        assert!(done.ready);
        assert_eq!(done.percent, 100);
        assert_eq!(done.status_text, "All good");
    }
}
