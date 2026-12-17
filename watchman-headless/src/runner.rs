// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Topic: Watchman headless end-to-end task runner
//!
//! Runs Watchman's complete pipeline in one unified process:
//!   1. Connector discovery & isolated `inmem` lifecycle
//!   2. Phase 1: Worker under Watchman's native Rust activity heartbeat
//!   3. Deterministic `insi check --json` verification
//!   4. Phase 2: Cold independent read-only Auditor
//!   5. Phase 3: Surgical Remediation + automatic post-fix `insi` regression guard
//!   6. Structured JSON run report (`watchman-run.json`)

use crate::auth_pair::ensure_headless_owner_ready;
use crate::connectors::{
    discover_inventory, ensure_all_connectors, ensure_persistent_inmem, ensure_updates_if_due,
    home_dir, http_json_local, resolve_binary, run_insi_check, run_insi_check_stage,
    wait_for_models_settled_then_check_apis, ConnectorInventory, EphemeralInmem, InsiCheckResult,
};
use crate::heartbeat::{
    discover_account_tokens, run_with_heartbeat_harness, HeartbeatReport, HeartbeatSpec,
};
use crate::orch::url_encode;
use crate::prompts::{
    build_auditor_prompt, build_remediation_prompt, build_worker_prompt, extract_audit_verdict,
    extract_text_from_stream, AuditVerdict,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

/// Task difficulty tier used by Watchman's model router (general domain signals only).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskDifficulty {
    Standard,
    Hard,
}

impl TaskDifficulty {
    pub fn as_str(self) -> &'static str {
        match self {
            TaskDifficulty::Standard => "standard",
            TaskDifficulty::Hard => "hard",
        }
    }
}

/// Topic: Watchman difficulty-aware model router
/// Classify a task prompt into `Standard` vs `Hard` using purely general technical domain signals
/// (numerical PDEs/physics/CFD, native C/SIMD/assembly/binary analysis, quantum circuits, formal
/// proofs, and algorithmic optimization). Contains zero benchmark-specific task names.
pub fn classify_task_difficulty(prompt: &str) -> TaskDifficulty {
    let lower = prompt.to_ascii_lowercase();

    // High-signal frontier technical domains: a single unambiguous match routes directly to `Hard`.
    const STRONG_SIGNALS: &[&str] = &[
        "partial differential equation",
        "navier-stokes",
        "navier stokes",
        "pde solver",
        "finite volume",
        "finite element",
        "spectral method",
        "runge-kutta",
        "crank-nicolson",
        "advection-diffusion",
        "reaction-diffusion",
        "burgers equation",
        "shallow water",
        "quantum circuit",
        "hamiltonian",
        "theorem proving",
        "formal proof",
        "lean 4",
        "avx-512",
        "avx2",
        "inline assembly",
        "lock-free",
        "memory ordering",
        "decompiler",
        "cryptanalysis",
        "sat solver",
        "smt solver",
    ];
    if STRONG_SIGNALS.iter().any(|s| lower.contains(s)) {
        return TaskDifficulty::Hard;
    }

    // Moderate technical complexity signals: 2+ distinct hits route to `Hard`.
    const MODERATE_SIGNALS: &[&str] = &[
        "finite difference",
        "discretiz",
        "cfl",
        "nrmse",
        "eigenvalue",
        "cholesky",
        "laplacian",
        "jacobian",
        "hessian",
        "simd",
        "vectoriz",
        "cython",
        "meson",
        "intrinsics",
        "bytecode",
        "assembly",
        "disassembl",
        "qubit",
        "unitary",
        "entangl",
        "polynomial-time",
        "np-hard",
        "dynamic programming",
        "min-cost",
        "flow network",
        "cryptograph",
        "modular arithmetic",
        "number theory",
        "combinatori",
        "spatial grid",
        "hot loop",
        "native extension",
        "mips",
        "risc-v",
    ];
    let hits = MODERATE_SIGNALS
        .iter()
        .filter(|s| lower.contains(*s))
        .count();
    if hits >= 2 {
        TaskDifficulty::Hard
    } else {
        TaskDifficulty::Standard
    }
}

/// Configuration for a single `watchman run` invocation.
#[derive(Debug, Clone)]
pub struct RunOptions {
    pub prompt: String,
    pub workdir: PathBuf,
    pub log_dir: PathBuf,
    pub harness: String,
    pub model: String,
    pub auditor_model: Option<String>,
    pub fallback_model: Option<String>,
    /// Optional cross-harness fallback CLI (e.g. `codex`) used on exhaustion/filter/stall
    /// and as cross-family auditor when `Hard` tasks route Phase 1 to `auditor_model`.
    pub fallback_harness: Option<String>,
    /// Model slug for `fallback_harness` (e.g. `gpt-6.3-astra`).
    pub fallback_harness_model: Option<String>,
    pub effort: Option<String>,
    pub idle_timeout_secs: u64,
    pub retries: u32,
    pub print_timeout_secs: u64,
    pub enable_auditor: bool,
    pub ephemeral_inmem: bool,
    pub disable_owner_popups: bool,
    pub skip_pair_check: bool,
}

/// Telemetry for one executed phase.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhaseOutcome {
    pub phase: String,
    pub model: String,
    pub stream_log: String,
    pub stderr_log: String,
    pub heartbeat_log: String,
    pub heartbeat: HeartbeatReport,
}

/// Structured top-level JSON report written to `<log_dir>/watchman-run.json` and stdout.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunReport {
    pub watchman_version: String,
    pub harness: String,
    pub workdir: String,
    pub log_dir: String,
    pub primary_model: String,
    pub auditor_model: String,
    pub task_difficulty: TaskDifficulty,
    pub worker_model_routed: String,
    pub auditor_model_routed: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_harness: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_harness_model: Option<String>,
    pub inventory: ConnectorInventory,
    pub inmem_ephemeral_started: bool,
    pub phases: Vec<PhaseOutcome>,
    pub insi_pre_audit: Option<InsiCheckResult>,
    pub audit_verdict: Option<AuditVerdict>,
    pub insi_post_remediation: Option<InsiCheckResult>,
    pub elapsed_ms: u64,
    pub exit_code: i32,
}

pub fn strip_provider_prefix(model: &str) -> String {
    let trimmed = model.trim();
    if let Some((_, slug)) = trimmed.split_once('/') {
        slug.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn build_harness_args(
    harness: &str,
    model_slug: &str,
    effort: Option<&str>,
    print_timeout_secs: u64,
    workdir: &Path,
    prompt_text: &str,
) -> Vec<String> {
    match harness {
        "claude" => {
            let mut args = vec![
                "--dangerously-skip-permissions".to_string(),
                "--output-format".to_string(),
                "stream-json".to_string(),
                "--verbose".to_string(),
                "-p".to_string(),
                prompt_text.to_string(),
            ];
            if !model_slug.is_empty() {
                args.push("--model".to_string());
                args.push(model_slug.to_string());
            }
            args
        }
        "codex" => {
            let mut args = vec![
                "exec".to_string(),
                "--dangerously-bypass-approvals-and-sandbox".to_string(),
                "--skip-git-repo-check".to_string(),
                "--json".to_string(),
                "-c".to_string(),
                "features.code_mode_host=false".to_string(),
                "-C".to_string(),
                workdir.display().to_string(),
            ];
            if !model_slug.is_empty() {
                args.push("--model".to_string());
                args.push(model_slug.to_string());
            }
            if let Some(eff) = effort.filter(|s| !s.trim().is_empty()) {
                args.push("-c".to_string());
                args.push(format!("model_reasoning_effort={}", eff.trim()));
            }
            args.push("--".to_string());
            args.push(prompt_text.to_string());
            args
        }
        // Default: Antigravity (`agy`)
        _ => {
            let mut args = vec![
                "--dangerously-skip-permissions".to_string(),
                "--print-timeout".to_string(),
                format!("{print_timeout_secs}s"),
                "--output-format".to_string(),
                "stream-json".to_string(),
                "--add-dir".to_string(),
                workdir.display().to_string(),
            ];
            if !model_slug.is_empty() {
                args.push("--model".to_string());
                args.push(model_slug.to_string());
            }
            // Skip `--effort` when the model slug already encodes its effort tier
            // (e.g. `claude-sonnet-5-5-high`, `claude-opus-5-5-high`, `gemini-4-neon-high`);
            // `agy` rejects `--model <slug>-high --effort high` with an invalid model selection error.
            let model_has_effort_suffix = [
                "-minimal", "-low", "-medium", "-high", "-xhigh", "-max",
            ]
            .iter()
            .any(|sfx| model_slug.to_ascii_lowercase().ends_with(sfx));
            if !model_has_effort_suffix {
                if let Some(eff) = effort.filter(|s| !s.trim().is_empty()) {
                    args.push("--effort".to_string());
                    args.push(eff.trim().to_string());
                }
            }
            args.push(format!("--prompt={prompt_text}"));
            args
        }
    }
}

/// Resolve the actual project repository directory for deterministic checks (`insi`) and `git diff`.
///
/// Some container environments launch with `workdir = "/"` while the real git repo sits at
/// `/testbed`, `/workspace/<repo>`, or an explicit path mentioned in the task prompt.
/// Never let `insi` scan the OS root filesystem `/`.
pub(crate) fn resolve_project_repo_dir(workdir: &Path, prompt: &str) -> Option<PathBuf> {
    let is_fs_root = |p: &Path| p.parent().is_none();

    if !is_fs_root(workdir) && workdir.join(".git").exists() {
        return Some(workdir.to_path_buf());
    }

    // 1. Check explicit absolute paths mentioned in the prompt (e.g. `/workspace/numpy__numpy`, `/testbed`).
    for raw_tok in prompt.split(|c: char| {
        c.is_whitespace() || matches!(c, '`' | '\'' | '"' | ',' | ';' | '(' | ')' | '[' | ']')
    }) {
        let tok = raw_tok.trim_end_matches('.');
        if tok.starts_with('/') && tok.len() > 1 {
            let cand = Path::new(tok);
            if cand.is_dir() && !is_fs_root(cand) && cand.join(".git").exists() {
                return Some(cand.canonicalize().unwrap_or_else(|_| cand.to_path_buf()));
            }
        }
    }

    // 2. Check conventional container workspace repo roots (`/testbed` or single git repo in `/workspace`).
    let testbed = Path::new("/testbed");
    if testbed.is_dir() && testbed.join(".git").exists() {
        return Some(testbed.to_path_buf());
    }
    let workspace = Path::new("/workspace");
    if workspace.is_dir() {
        if workspace.join(".git").exists() {
            return Some(workspace.to_path_buf());
        }
        if let Ok(rd) = fs::read_dir(workspace) {
            let git_children: Vec<PathBuf> = rd
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir() && p.join(".git").exists())
                .collect();
            if git_children.len() == 1 {
                let p = &git_children[0];
                return Some(p.canonicalize().unwrap_or_else(|_| p.clone()));
            }
        }
    }

    if is_fs_root(workdir) {
        None
    } else {
        Some(workdir.to_path_buf())
    }
}

/// Collect a compact 0-AI git diff & status summary so the Cold Auditor immediately sees every touched file/symbol.
fn collect_git_diff_summary(workdir: &Path) -> Option<String> {
    if !workdir.join(".git").exists() {
        return None;
    }
    let mut parts = Vec::new();
    if let Ok(out) = Command::new("git")
        .args(["status", "--short"])
        .current_dir(workdir)
        .stdin(Stdio::null())
        .output()
    {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                parts.push(format!("status:\n{s}"));
            }
        }
    }
    if let Ok(out) = Command::new("git")
        .args(["diff", "--stat", "HEAD"])
        .current_dir(workdir)
        .stdin(Stdio::null())
        .output()
    {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                parts.push(format!("diff_stat:\n{s}"));
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
}

/// Write clean headless Antigravity settings.json and register any custom model slugs.
fn bootstrap_agy_settings(
    agy_bin: &Path,
    candidate_slugs: &[String],
    env_map: &BTreeMap<String, String>,
) {
    let Some(home) = home_dir() else {
        return;
    };
    let settings_dir = home.join(".gemini").join("antigravity-cli");
    let _ = fs::create_dir_all(&settings_dir);
    let settings_path = settings_dir.join("settings.json");

    let write_cfg = |custom_models: &[String]| {
        let mut root = serde_json::Map::new();
        root.insert(
            "allowNonWorkspaceAccess".into(),
            serde_json::Value::Bool(true),
        );
        root.insert("experimental".into(), serde_json::json!({ "skills": true }));
        if !custom_models.is_empty() {
            let mut cm = serde_json::Map::new();
            for m in custom_models {
                if !m.is_empty() {
                    cm.insert(m.clone(), serde_json::json!({ "modelName": m }));
                }
            }
            root.insert(
                "customModelsConfig".into(),
                serde_json::json!({ "customModels": cm }),
            );
        }
        if let Ok(text) = serde_json::to_string_pretty(&serde_json::Value::Object(root)) {
            let _ = fs::write(&settings_path, text);
        }
    };

    write_cfg(&[]);
    // Never poison settings.json with customModelsConfig for models missing on account #0
    // when multi-account failover is configured; let heartbeat rotate to an account that natively
    // exposes the model (or cleanly fall back to fallback_model).
    let _ = (agy_bin, candidate_slugs, env_map);
}

/// Execute a full Watchman headless run with all available connectors (`inmem`, `insi`, `incode`, etc.).
pub fn run_task(opts: &RunOptions) -> Result<RunReport, String> {
    let started = Instant::now();
    fs::create_dir_all(&opts.log_dir)
        .map_err(|e| format!("create log dir {}: {e}", opts.log_dir.display()))?;

    let harness_bin = resolve_binary(&opts.harness).ok_or_else(|| {
        format!(
            "Watchman could not find harness binary '{}' in PATH or ~/.local/bin",
            opts.harness
        )
    })?;
    // Auto-ensure all Watchman connectors, sidecar tools, host CLIs (gh/docker/colima), and periodic updates.
    if env::var("WATCHMAN_SKIP_AUTO_INSTALL").ok().as_deref() != Some("1") {
        let _ = ensure_all_connectors(None, None);
        if !opts.ephemeral_inmem {
            ensure_updates_if_due();
        }
    }
    let inmem_bin = resolve_binary("inmem");
    let insi_bin = resolve_binary("insi");

    let run_tmp = env::temp_dir().join(format!(
        "watchman-run-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..10]
    ));
    fs::create_dir_all(&run_tmp)
        .map_err(|e| format!("create temp dir {}: {e}", run_tmp.display()))?;

    // Start isolated ephemeral `inmem` if requested and available.
    let mut ephemeral_guard: Option<EphemeralInmem> = None;
    let mut active_inmem_url: Option<String> = None;
    let mut inmem_ephemeral_started = false;

    if opts.ephemeral_inmem {
        if let Some(bin) = inmem_bin.as_deref() {
            match EphemeralInmem::start(bin, run_tmp.join("inmem"), opts.disable_owner_popups) {
                Ok(guard) => {
                    active_inmem_url = Some(guard.url.clone());
                    inmem_ephemeral_started = guard.healthy;
                    ephemeral_guard = Some(guard);
                }
                Err(err) => {
                    eprintln!("[watchman] warning: failed to start ephemeral inmem: {err}");
                }
            }
        }
    } else if let Some(bin) = inmem_bin.as_deref() {
        // Normal day-to-day headless usage: wire hooks/MCP idempotently (Gap #1) & auto-boot persistent `inmem serve`.
        let _ = Command::new(bin)
            .args(["setup", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let default_url =
            env::var("INCORD_MEMORY_URL").unwrap_or_else(|_| "http://127.0.0.1:9180".to_string());
        let _ = ensure_persistent_inmem(bin, &default_url);
        let tok = env::var("MEMORY_ADMIN_TOKEN").ok();
        let _ = wait_for_models_settled_then_check_apis(&default_url, tok.as_deref(), 120);
        ensure_headless_owner_ready(&default_url, bin, opts.skip_pair_check);
        active_inmem_url = Some(default_url);
    }

    // Gap #2: auto-read saved heartbeat-timeout defaults & prior session handoff from live `inmem`.
    let admin_tok_for_api = ephemeral_guard
        .as_ref()
        .map(|g| g.admin_token.clone())
        .or_else(|| env::var("MEMORY_ADMIN_TOKEN").ok());
    let mut effective_idle_secs = opts.idle_timeout_secs;
    let mut effective_retries = opts.retries;
    let mut effective_fallback = opts.fallback_model.clone();
    let mut prior_handoff: Option<String> = None;

    if let Some(ref url) = active_inmem_url {
        if let Ok((200, val)) = http_json_local(
            url,
            "GET",
            "/v1/memory/settings/heartbeat-timeout",
            None,
            admin_tok_for_api.as_deref(),
        ) {
            let cfg = val.get("settings").unwrap_or(&val);
            if effective_idle_secs == 300 {
                if let Some(v) = cfg.get("idle_timeout_secs").and_then(|x| x.as_u64()) {
                    if v >= 30 {
                        effective_idle_secs = v;
                    }
                }
            }
            if effective_retries == 1 {
                if let Some(v) = cfg.get("retries").and_then(|x| x.as_u64()) {
                    effective_retries = v as u32;
                }
            }
            if effective_fallback.is_none() {
                if let Some(fb) = cfg
                    .get("fallback_model")
                    .and_then(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    effective_fallback = Some(fb.to_string());
                }
            }
        }
        if !opts.ephemeral_inmem {
            let cwd_q = url_encode(&opts.workdir.display().to_string());
            if let Ok((200, val)) = http_json_local(
                url,
                "GET",
                &format!("/v1/memory/handoff?cwd={cwd_q}"),
                None,
                admin_tok_for_api.as_deref(),
            ) {
                prior_handoff = val
                    .get("text")
                    .or_else(|| val.get("handoff"))
                    .and_then(|x| x.as_str())
                    .map(ToString::to_string);
            }
        }
    }

    let inventory = discover_inventory(active_inmem_url.as_deref());
    let active_connectors: Vec<String> = inventory
        .connectors
        .values()
        .filter(|c| c.available)
        .map(|c| c.name.clone())
        .collect();

    // Build shared child env pointing agents to our live `inmem` instance and ensuring
    // all Watchman connectors (`watchman`, `inmem`, `insi`, `incode`, `inagent`, `inbrowse`) are on PATH.
    let mut child_env: BTreeMap<String, String> = env::vars().collect();
    let mut extra_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            extra_dirs.push(dir.to_path_buf());
        }
    }
    if let Some(home) = home_dir() {
        extra_dirs.push(home.join(".local").join("bin"));
        extra_dirs.push(home.join(".incord").join("bin"));
    }
    if !extra_dirs.is_empty() {
        let mut combined: Vec<PathBuf> = extra_dirs;
        if let Some(existing) = child_env.get("PATH") {
            combined.extend(env::split_paths(existing));
        }
        if let Ok(joined) = env::join_paths(combined) {
            child_env.insert("PATH".into(), joined.to_string_lossy().into_owned());
        }
    }
    if let Some(ref guard) = ephemeral_guard {
        child_env.insert("INCORD_MEMORY_URL".into(), guard.url.clone());
        child_env.insert("MEMORY_BIND".into(), guard.bind.clone());
        child_env.insert("MEMORY_SERVICE_BIND".into(), guard.bind.clone());
        child_env.insert("MEMORY_ADMIN_TOKEN".into(), guard.admin_token.clone());
        child_env.insert("INCORD_HOME".into(), guard.root_dir.display().to_string());
    }

    let primary_slug = strip_provider_prefix(&opts.model);
    let auditor_model_full = opts
        .auditor_model
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| opts.model.clone());
    let auditor_slug = strip_provider_prefix(&auditor_model_full);
    let fallback_slug = effective_fallback
        .as_deref()
        .map(strip_provider_prefix)
        .filter(|s| !s.is_empty());

    // Optional cross-harness fallback binary (e.g. `codex` + `gpt-6.3-astra`).
    let fb_harness_name = opts
        .fallback_harness
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != opts.harness.as_str())
        .map(ToString::to_string);
    let fb_harness_bin = fb_harness_name.as_deref().and_then(|name| {
        let found = resolve_binary(name);
        if found.is_none() {
            eprintln!(
                "[watchman] warning: --fallback-harness '{name}' not found in PATH or ~/.local/bin; continuing without cross-harness failover"
            );
        }
        found
    });
    let fb_harness_model_slug = opts
        .fallback_harness_model
        .as_deref()
        .map(strip_provider_prefix)
        .filter(|s| !s.is_empty());

    // Difficulty-aware model router:
    // - `Standard`: primary_model (e.g. Sonnet) writes, auditor_model (e.g. Opus) audits.
    // - `Hard`: auditor_model (Opus) writes directly for higher first-pass accuracy; Phase 2
    //   audits cross-family via `fallback_harness` (e.g. `codex` / `gpt-6.3-astra`) when
    //   available, else cross-model via `primary_model` (Sonnet).
    let task_difficulty = classify_task_difficulty(&opts.prompt);
    let route_hard_to_auditor = task_difficulty == TaskDifficulty::Hard
        && !auditor_slug.is_empty()
        && auditor_slug != primary_slug;

    let (worker_model_full, worker_slug) = if route_hard_to_auditor {
        (auditor_model_full.clone(), auditor_slug.clone())
    } else {
        (opts.model.clone(), primary_slug.clone())
    };
    let worker_fallback_slug = fallback_slug.clone().or_else(|| {
        if route_hard_to_auditor && !primary_slug.is_empty() {
            Some(primary_slug.clone())
        } else {
            None
        }
    });

    let use_fb_harness_as_hard_auditor = route_hard_to_auditor
        && fb_harness_bin.is_some()
        && fb_harness_name.is_some();

    let (
        p2_harness_name,
        p2_program,
        p2_model_full,
        p2_primary_slug,
        p2_fallback_slug,
        p2_fb_program,
        p2_fb_harness,
        p2_fb_harness_model,
    ) = if use_fb_harness_as_hard_auditor {
        let h_name = fb_harness_name.clone().unwrap();
        let h_bin = fb_harness_bin.clone().unwrap();
        let h_model = fb_harness_model_slug.clone().unwrap_or_default();
        let full_label = if h_model.is_empty() {
            h_name.clone()
        } else {
            format!("{h_name}/{h_model}")
        };
        (
            h_name,
            h_bin,
            full_label,
            h_model,
            None,
            Some(harness_bin.clone()),
            Some(opts.harness.clone()),
            Some(primary_slug.clone()),
        )
    } else if route_hard_to_auditor {
        let alt_fb = fallback_slug
            .as_ref()
            .filter(|m| !m.is_empty() && *m != &primary_slug)
            .cloned();
        (
            opts.harness.clone(),
            harness_bin.clone(),
            opts.model.clone(),
            primary_slug.clone(),
            alt_fb,
            fb_harness_bin.clone(),
            fb_harness_name.clone(),
            fb_harness_model_slug.clone(),
        )
    } else {
        let std_fb = fallback_slug
            .as_ref()
            .filter(|m| !m.is_empty() && *m != &auditor_slug)
            .cloned()
            .or_else(|| {
                if !primary_slug.is_empty() && primary_slug != auditor_slug {
                    Some(primary_slug.clone())
                } else {
                    None
                }
            });
        (
            opts.harness.clone(),
            harness_bin.clone(),
            auditor_model_full.clone(),
            auditor_slug.clone(),
            std_fb,
            fb_harness_bin.clone(),
            fb_harness_name.clone(),
            fb_harness_model_slug.clone(),
        )
    };

    eprintln!(
        "[watchman] router: difficulty={} worker={} ({}) auditor={} ({}) exhaustion_fallback={}",
        task_difficulty.as_str(),
        worker_model_full,
        opts.harness,
        p2_model_full,
        p2_harness_name,
        match (fb_harness_name.as_deref(), fb_harness_model_slug.as_deref()) {
            (Some(h), Some(m)) if fb_harness_bin.is_some() => format!("{h}/{m}"),
            (Some(h), None) if fb_harness_bin.is_some() => h.to_string(),
            _ => "none".to_string(),
        }
    );

    if opts.harness == "agy" {
        let mut candidates = vec![primary_slug.clone(), auditor_slug.clone()];
        if let Some(ref fb) = fallback_slug {
            candidates.push(fb.clone());
        }
        candidates.retain(|s| !s.is_empty());
        bootstrap_agy_settings(&harness_bin, &candidates, &child_env);
    }

    let (account_tokens, active_token_dest) = discover_account_tokens(home_dir().as_deref());
    // When multiple backup Antigravity accounts are mounted (e.g. 5 synced accounts), allow
    // rotating through all available accounts on quota/429 before falling back to Codex.
    if opts.harness == "agy" && effective_retries == 1 && account_tokens.len() > 2 {
        effective_retries = (account_tokens.len() - 1).min(6) as u32;
    }

    let mut phases: Vec<PhaseOutcome> = Vec::new();
    let mut overall_exit = 0;

    // Reserve a 90s wall-clock safety margin inside the total run budget so Watchman
    // always wraps up and exits cleanly before an outer harness/container deadline kills it.
    let total_safe_budget_secs = opts.print_timeout_secs.saturating_sub(90).max(120);
    let remaining_budget_secs = || -> u64 {
        total_safe_budget_secs.saturating_sub(started.elapsed().as_secs())
    };

    // ── Phase 1: Worker ──────────────────────────────────────────────────
    let p1_prompt = build_worker_prompt(&opts.prompt, &active_connectors, prior_handoff.as_deref());
    let p1_stream = opts.log_dir.join("watchman-phase1.stream.jsonl");
    let p1_stderr = opts.log_dir.join("watchman-phase1.stderr.log");
    let p1_hb_log = opts.log_dir.join("watchman-phase1.heartbeat.json");
    let p1_budget_secs = remaining_budget_secs().max(60);
    let p1_started = Instant::now();
    let p1_spec = HeartbeatSpec {
        program: harness_bin.clone(),
        workdir: opts.workdir.clone(),
        env: child_env.clone(),
        primary_model: worker_slug.clone(),
        fallback_model: worker_fallback_slug.clone(),
        fallback_program: fb_harness_bin.clone(),
        fallback_harness: fb_harness_name.clone(),
        fallback_harness_model: fb_harness_model_slug.clone(),
        idle_timeout_secs: effective_idle_secs,
        max_retries: effective_retries,
        phase_timeout_secs: Some(p1_budget_secs),
        stream_log: p1_stream.clone(),
        stderr_log: p1_stderr.clone(),
        heartbeat_log: p1_hb_log.clone(),
        account_tokens: account_tokens.clone(),
        active_token_dest: active_token_dest.clone(),
    };
    let p1_hb = run_with_heartbeat_harness(&p1_spec, &opts.harness, |h, m| {
        let rem = p1_budget_secs
            .saturating_sub(p1_started.elapsed().as_secs())
            .max(1);
        build_harness_args(
            h,
            m,
            opts.effort.as_deref(),
            rem,
            &opts.workdir,
            &p1_prompt,
        )
    })?;
    if p1_hb.exit_code != 0 {
        overall_exit = p1_hb.exit_code;
    }
    phases.push(PhaseOutcome {
        phase: "phase1_worker".into(),
        model: worker_model_full.clone(),
        stream_log: p1_stream.display().to_string(),
        stderr_log: p1_stderr.display().to_string(),
        heartbeat_log: p1_hb_log.display().to_string(),
        heartbeat: p1_hb,
    });

    // Resolve the actual project repo directory for `insi` and `git diff` (never scan OS root `/`).
    let project_repo_dir = resolve_project_repo_dir(&opts.workdir, &opts.prompt);

    // ── Stage 1: Cheap Deterministic Tests & Build Gate ($0, zero AI) ───
    // If any cheap test/compiler/syntax check fails, bounce exact findings straight back to the
    // cheap primary coder before spending on Insi deep security or the AI auditor.
    let mut insi_tests: Option<InsiCheckResult> = None;
    let mut insi_pre: Option<InsiCheckResult> = None;

    if let (Some(bin), Some(scan_dir)) = (insi_bin.as_deref(), project_repo_dir.as_deref()) {
        let mut t_res = run_insi_check_stage(
            bin,
            scan_dir,
            Some("tests"),
            false,
            Some(&opts.log_dir.join("watchman-insi-tests.json")),
            Some(&opts.log_dir.join("watchman-insi-tests.stderr.log")),
        );
        if !t_res.passed && !t_res.findings.is_empty() && remaining_budget_secs() >= 90 {
            let p1b_prompt = build_remediation_prompt(&opts.prompt, &t_res.findings);
            let p1b_stream = opts.log_dir.join("watchman-phase1b-tests-fix.stream.jsonl");
            let p1b_stderr = opts.log_dir.join("watchman-phase1b-tests-fix.stderr.log");
            let p1b_hb_log = opts
                .log_dir
                .join("watchman-phase1b-tests-fix.heartbeat.json");
            let p1b_budget_secs = remaining_budget_secs().min(480);
            let p1b_started = Instant::now();
            let p1b_spec = HeartbeatSpec {
                program: harness_bin.clone(),
                workdir: opts.workdir.clone(),
                env: child_env.clone(),
                primary_model: worker_slug.clone(),
                fallback_model: worker_fallback_slug.clone(),
                fallback_program: fb_harness_bin.clone(),
                fallback_harness: fb_harness_name.clone(),
                fallback_harness_model: fb_harness_model_slug.clone(),
                idle_timeout_secs: effective_idle_secs,
                max_retries: effective_retries,
                phase_timeout_secs: Some(p1b_budget_secs),
                stream_log: p1b_stream.clone(),
                stderr_log: p1b_stderr.clone(),
                heartbeat_log: p1b_hb_log.clone(),
                account_tokens: account_tokens.clone(),
                active_token_dest: active_token_dest.clone(),
            };
            if let Ok(p1b_hb) = run_with_heartbeat_harness(&p1b_spec, &opts.harness, |h, m| {
                let rem = p1b_budget_secs
                    .saturating_sub(p1b_started.elapsed().as_secs())
                    .max(1);
                build_harness_args(
                    h,
                    m,
                    opts.effort.as_deref(),
                    rem,
                    &opts.workdir,
                    &p1b_prompt,
                )
            }) {
                phases.push(PhaseOutcome {
                    phase: "phase1b_tests_fix".into(),
                    model: worker_model_full.clone(),
                    stream_log: p1b_stream.display().to_string(),
                    stderr_log: p1b_stderr.display().to_string(),
                    heartbeat_log: p1b_hb_log.display().to_string(),
                    heartbeat: p1b_hb,
                });
            }
            t_res = run_insi_check_stage(
                bin,
                scan_dir,
                Some("tests"),
                false,
                Some(&opts.log_dir.join("watchman-insi-tests.json")),
                Some(&opts.log_dir.join("watchman-insi-tests.stderr.log")),
            );
        }
        let tests_passed = t_res.passed;
        insi_tests = Some(t_res);

        // ── Stage 2: Deep Insi Security & Integrity Gate ($0, zero AI) ───
        // Runs ONLY after Stage 1 tests pass. In normal (non-ephemeral) git repos, enforces
        // clean committed code so Insi inspects committed state; on failure, bounces back to
        // the cheap primary coder before calling the AI auditor.
        if tests_passed {
            let require_committed = !opts.ephemeral_inmem;
            let mut s_res = run_insi_check_stage(
                bin,
                scan_dir,
                Some("security"),
                require_committed,
                Some(&opts.log_dir.join("watchman-insi.json")),
                Some(&opts.log_dir.join("watchman-insi.stderr.log")),
            );
            if !s_res.passed && !s_res.findings.is_empty() && remaining_budget_secs() >= 90 {
                let p1c_prompt = build_remediation_prompt(&opts.prompt, &s_res.findings);
                let p1c_stream = opts
                    .log_dir
                    .join("watchman-phase1c-security-fix.stream.jsonl");
                let p1c_stderr = opts
                    .log_dir
                    .join("watchman-phase1c-security-fix.stderr.log");
                let p1c_hb_log = opts
                    .log_dir
                    .join("watchman-phase1c-security-fix.heartbeat.json");
                let p1c_budget_secs = remaining_budget_secs().min(420);
                let p1c_started = Instant::now();
                let p1c_spec = HeartbeatSpec {
                    program: harness_bin.clone(),
                    workdir: opts.workdir.clone(),
                    env: child_env.clone(),
                    primary_model: worker_slug.clone(),
                    fallback_model: worker_fallback_slug.clone(),
                    fallback_program: fb_harness_bin.clone(),
                    fallback_harness: fb_harness_name.clone(),
                    fallback_harness_model: fb_harness_model_slug.clone(),
                    idle_timeout_secs: effective_idle_secs,
                    max_retries: effective_retries,
                    phase_timeout_secs: Some(p1c_budget_secs),
                    stream_log: p1c_stream.clone(),
                    stderr_log: p1c_stderr.clone(),
                    heartbeat_log: p1c_hb_log.clone(),
                    account_tokens: account_tokens.clone(),
                    active_token_dest: active_token_dest.clone(),
                };
                if let Ok(p1c_hb) = run_with_heartbeat_harness(&p1c_spec, &opts.harness, |h, m| {
                    let rem = p1c_budget_secs
                        .saturating_sub(p1c_started.elapsed().as_secs())
                        .max(1);
                    build_harness_args(
                        h,
                        m,
                        opts.effort.as_deref(),
                        rem,
                        &opts.workdir,
                        &p1c_prompt,
                    )
                }) {
                    phases.push(PhaseOutcome {
                        phase: "phase1c_security_fix".into(),
                        model: worker_model_full.clone(),
                        stream_log: p1c_stream.display().to_string(),
                        stderr_log: p1c_stderr.display().to_string(),
                        heartbeat_log: p1c_hb_log.display().to_string(),
                        heartbeat: p1c_hb,
                    });
                }
                // Re-verify both Stage 1 tests and Stage 2 security after coder's security fix.
                insi_tests = Some(run_insi_check_stage(
                    bin,
                    scan_dir,
                    Some("tests"),
                    false,
                    Some(&opts.log_dir.join("watchman-insi-tests.json")),
                    Some(&opts.log_dir.join("watchman-insi-tests.stderr.log")),
                ));
                s_res = run_insi_check_stage(
                    bin,
                    scan_dir,
                    Some("security"),
                    require_committed,
                    Some(&opts.log_dir.join("watchman-insi.json")),
                    Some(&opts.log_dir.join("watchman-insi.stderr.log")),
                );
            }
            insi_pre = Some(s_res);
        } else {
            insi_pre = insi_tests.clone();
        }
    }

    let insi_summary_owned = match (&insi_tests, &insi_pre) {
        (Some(t), Some(s)) if !s.raw_json.is_empty() && t.raw_json != s.raw_json => {
            format!(
                "Stage 1 (tests): {}\nStage 2 (security): {}",
                t.raw_json, s.raw_json
            )
        }
        (_, Some(s)) => s.raw_json.clone(),
        (Some(t), None) => t.raw_json.clone(),
        (None, None) => String::new(),
    };
    let insi_summary = insi_summary_owned.as_str();

    // ── Stage 3 (Phase 2): Cold independent AI Auditor (final check) ─────
    let mut audit_verdict: Option<AuditVerdict> = None;
    let mut insi_post: Option<InsiCheckResult> = None;

    if opts.enable_auditor && remaining_budget_secs() >= 75 {
        let diff_summary = project_repo_dir
            .as_deref()
            .and_then(collect_git_diff_summary);
        let p2_prompt = build_auditor_prompt(
            &opts.prompt,
            insi_summary,
            &active_connectors,
            diff_summary.as_deref(),
        );
        // Bound Phase 2 auditor TOTAL wall-clock time across ALL attempts to 300s (5 min)
        // and strictly within the remaining global safety budget so Phase 3 is never starved.
        let auditor_timeout_secs = remaining_budget_secs().min(300);
        let p2_started = Instant::now();
        let p2_stream = opts.log_dir.join("watchman-phase2.stream.jsonl");
        let p2_stderr = opts.log_dir.join("watchman-phase2.stderr.log");
        let p2_hb_log = opts.log_dir.join("watchman-phase2.heartbeat.json");
        let p2_spec = HeartbeatSpec {
            program: p2_program.clone(),
            workdir: opts.workdir.clone(),
            env: child_env.clone(),
            primary_model: p2_primary_slug.clone(),
            fallback_model: p2_fallback_slug.clone(),
            fallback_program: p2_fb_program.clone(),
            fallback_harness: p2_fb_harness.clone(),
            fallback_harness_model: p2_fb_harness_model.clone(),
            idle_timeout_secs: effective_idle_secs.min(180),
            max_retries: effective_retries,
            phase_timeout_secs: Some(auditor_timeout_secs),
            stream_log: p2_stream.clone(),
            stderr_log: p2_stderr.clone(),
            heartbeat_log: p2_hb_log.clone(),
            account_tokens: if p2_harness_name == "agy" {
                account_tokens.clone()
            } else {
                Vec::new()
            },
            active_token_dest: if p2_harness_name == "agy" {
                active_token_dest.clone()
            } else {
                None
            },
        };
        let p2_hb = run_with_heartbeat_harness(&p2_spec, &p2_harness_name, |h, m| {
            let rem = auditor_timeout_secs
                .saturating_sub(p2_started.elapsed().as_secs())
                .max(1);
            build_harness_args(
                h,
                m,
                opts.effort.as_deref(),
                rem,
                &opts.workdir,
                &p2_prompt,
            )
        })?;
        phases.push(PhaseOutcome {
            phase: "phase2_auditor".into(),
            model: p2_model_full.clone(),
            stream_log: p2_stream.display().to_string(),
            stderr_log: p2_stderr.display().to_string(),
            heartbeat_log: p2_hb_log.display().to_string(),
            heartbeat: p2_hb,
        });

        let mut p2_raw = fs::read_to_string(&p2_stream).unwrap_or_default();
        let mut p2_text = extract_text_from_stream(&p2_raw);
        let mut verdict = extract_audit_verdict(&p2_text);

        // If BOTH auditor_model and cross-vendor fallback_model failed (e.g. false-positive
        // provider safety filter on safe biology/security code) while primary_model succeeded
        // in Phase 1, run one bounded secondary audit with primary_model so we still get a verdict.
        let p2_failed_completely = !verdict.parsed_cleanly
            && phases
                .last()
                .is_some_and(|p| p.phase == "phase2_auditor" && p.heartbeat.exit_code != 0);
        if p2_failed_completely
            && !primary_slug.is_empty()
            && primary_slug != p2_primary_slug
            && phases
                .last()
                .is_some_and(|p| p.heartbeat.model_used != primary_slug)
            && remaining_budget_secs() >= 90
        {
            let p2b_stream = opts.log_dir.join("watchman-phase2b-auditor-fallback.stream.jsonl");
            let p2b_stderr = opts.log_dir.join("watchman-phase2b-auditor-fallback.stderr.log");
            let p2b_hb_log = opts.log_dir.join("watchman-phase2b-auditor-fallback.heartbeat.json");
            let p2b_budget_secs = remaining_budget_secs().min(180);
            let p2b_started = Instant::now();
            let p2b_spec = HeartbeatSpec {
                program: harness_bin.clone(),
                workdir: opts.workdir.clone(),
                env: child_env.clone(),
                primary_model: primary_slug.clone(),
                fallback_model: None,
                fallback_program: None,
                fallback_harness: None,
                fallback_harness_model: None,
                idle_timeout_secs: effective_idle_secs.min(180),
                max_retries: 0,
                phase_timeout_secs: Some(p2b_budget_secs),
                stream_log: p2b_stream.clone(),
                stderr_log: p2b_stderr.clone(),
                heartbeat_log: p2b_hb_log.clone(),
                account_tokens: account_tokens.clone(),
                active_token_dest: active_token_dest.clone(),
            };
            if let Ok(p2b_hb) = run_with_heartbeat_harness(&p2b_spec, &opts.harness, |h, m| {
                let rem = p2b_budget_secs
                    .saturating_sub(p2b_started.elapsed().as_secs())
                    .max(1);
                build_harness_args(
                    h,
                    m,
                    opts.effort.as_deref(),
                    rem,
                    &opts.workdir,
                    &p2_prompt,
                )
            }) {
                phases.push(PhaseOutcome {
                    phase: "phase2b_auditor_primary_fallback".into(),
                    model: opts.model.clone(),
                    stream_log: p2b_stream.display().to_string(),
                    stderr_log: p2b_stderr.display().to_string(),
                    heartbeat_log: p2b_hb_log.display().to_string(),
                    heartbeat: p2b_hb,
                });
                p2_raw = fs::read_to_string(&p2b_stream).unwrap_or_default();
                p2_text = extract_text_from_stream(&p2_raw);
                verdict = extract_audit_verdict(&p2_text);
            }
        }

        // Deterministic `insi` failures (crashes, syntax errors, leaks, portability errors) are
        // ground-truth programmatic failures and MUST NOT be overridden by an LLM auditor `PASS`.
        if let Some(ref insi) = insi_pre {
            if !insi.passed && !insi.findings.is_empty() {
                if verdict.verdict == "FAIL" {
                    for finding in &insi.findings {
                        if !verdict.issues.contains(finding) {
                            verdict.issues.push(finding.clone());
                        }
                    }
                } else {
                    verdict = AuditVerdict {
                        verdict: "FAIL".into(),
                        issues: insi.findings.clone(),
                        source: "insi_deterministic_check".into(),
                        parsed_cleanly: true,
                    };
                }
            }
        }

        // ── Phase 3: Surgical Remediation + Post-Fix `insi` Guard ────────
        if verdict.verdict == "FAIL" && remaining_budget_secs() >= 75 {
            let p3_prompt = build_remediation_prompt(&opts.prompt, &verdict.issues);
            let p3_stream = opts.log_dir.join("watchman-phase3.stream.jsonl");
            let p3_stderr = opts.log_dir.join("watchman-phase3.stderr.log");
            let p3_hb_log = opts.log_dir.join("watchman-phase3.heartbeat.json");
            let p3_budget_secs = remaining_budget_secs();
            let p3_started = Instant::now();
            let p3_spec = HeartbeatSpec {
                program: harness_bin.clone(),
                workdir: opts.workdir.clone(),
                env: child_env.clone(),
                primary_model: worker_slug.clone(),
                fallback_model: worker_fallback_slug
                    .clone()
                    .or_else(|| Some(auditor_slug.clone())),
                fallback_program: fb_harness_bin.clone(),
                fallback_harness: fb_harness_name.clone(),
                fallback_harness_model: fb_harness_model_slug.clone(),
                idle_timeout_secs: effective_idle_secs,
                max_retries: effective_retries,
                phase_timeout_secs: Some(p3_budget_secs),
                stream_log: p3_stream.clone(),
                stderr_log: p3_stderr.clone(),
                heartbeat_log: p3_hb_log.clone(),
                account_tokens: account_tokens.clone(),
                active_token_dest: active_token_dest.clone(),
            };
            let p3_hb = run_with_heartbeat_harness(&p3_spec, &opts.harness, |h, m| {
                let rem = p3_budget_secs
                    .saturating_sub(p3_started.elapsed().as_secs())
                    .max(1);
                build_harness_args(
                    h,
                    m,
                    opts.effort.as_deref(),
                    rem,
                    &opts.workdir,
                    &p3_prompt,
                )
            })?;
            phases.push(PhaseOutcome {
                phase: "phase3_remediation".into(),
                model: worker_model_full.clone(),
                stream_log: p3_stream.display().to_string(),
                stderr_log: p3_stderr.display().to_string(),
                heartbeat_log: p3_hb_log.display().to_string(),
                heartbeat: p3_hb,
            });

            // Watchman automatically re-runs deterministic `insi check` after remediation
            // so Watchman catches any regression introduced by its own fix (at most 1 bounded repair).
            if let (Some(bin), Some(scan_dir)) = (insi_bin.as_deref(), project_repo_dir.as_deref()) {
                let post = run_insi_check(
                    bin,
                    scan_dir,
                    Some(&opts.log_dir.join("watchman-insi-post.json")),
                    Some(&opts.log_dir.join("watchman-insi-post.stderr.log")),
                );
                if !post.passed && !post.findings.is_empty() && remaining_budget_secs() >= 75 {
                    let p3b_prompt = build_remediation_prompt(&opts.prompt, &post.findings);
                    let p3b_stream = opts.log_dir.join("watchman-phase3b.stream.jsonl");
                    let p3b_stderr = opts.log_dir.join("watchman-phase3b.stderr.log");
                    let p3b_hb_log = opts.log_dir.join("watchman-phase3b.heartbeat.json");
                    let p3b_budget_secs = remaining_budget_secs().min(360);
                    let p3b_started = Instant::now();
                    let p3b_spec = HeartbeatSpec {
                        program: harness_bin.clone(),
                        workdir: opts.workdir.clone(),
                        env: child_env.clone(),
                        primary_model: worker_slug.clone(),
                        fallback_model: worker_fallback_slug
                            .clone()
                            .or_else(|| Some(auditor_slug.clone())),
                        fallback_program: fb_harness_bin.clone(),
                        fallback_harness: fb_harness_name.clone(),
                        fallback_harness_model: fb_harness_model_slug.clone(),
                        idle_timeout_secs: effective_idle_secs,
                        max_retries: 0,
                        phase_timeout_secs: Some(p3b_budget_secs),
                        stream_log: p3b_stream.clone(),
                        stderr_log: p3b_stderr.clone(),
                        heartbeat_log: p3b_hb_log.clone(),
                        account_tokens: account_tokens.clone(),
                        active_token_dest: active_token_dest.clone(),
                    };
                    if let Ok(p3b_hb) =
                        run_with_heartbeat_harness(&p3b_spec, &opts.harness, |h, m| {
                            let rem = p3b_budget_secs
                                .saturating_sub(p3b_started.elapsed().as_secs())
                                .max(1);
                            build_harness_args(
                                h,
                                m,
                                opts.effort.as_deref(),
                                rem,
                                &opts.workdir,
                                &p3b_prompt,
                            )
                        })
                    {
                        phases.push(PhaseOutcome {
                            phase: "phase3b_post_insi_fix".into(),
                            model: worker_model_full.clone(),
                            stream_log: p3b_stream.display().to_string(),
                            stderr_log: p3b_stderr.display().to_string(),
                            heartbeat_log: p3b_hb_log.display().to_string(),
                            heartbeat: p3b_hb,
                        });
                    }
                    insi_post = Some(run_insi_check(
                        bin,
                        scan_dir,
                        Some(&opts.log_dir.join("watchman-insi-post.json")),
                        Some(&opts.log_dir.join("watchman-insi-post.stderr.log")),
                    ));
                } else {
                    insi_post = Some(post);
                }
            }
        }
        audit_verdict = Some(verdict);
    }

    // Gap #2: in normal persistent mode, record a compact JSON handoff to `inmem`.
    if !opts.ephemeral_inmem {
        if let Some(ref url) = active_inmem_url {
            let handoff_text = serde_json::json!({
                "v": 1,
                "channel": "watchman_handoff",
                "workdir": opts.workdir.display().to_string(),
                "model": opts.model,
                "phases": phases.iter().map(|p| p.phase.as_str()).collect::<Vec<_>>(),
                "verdict": audit_verdict.as_ref().map(|v| v.verdict.as_str()),
                "exit_code": overall_exit,
            })
            .to_string();
            let body = serde_json::json!({
                "cwd": opts.workdir.display().to_string(),
                "session_id": format!("watchman-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]),
                "text": handoff_text
            });
            let _ = http_json_local(
                url,
                "POST",
                "/v1/memory/handoff",
                Some(&body),
                admin_tok_for_api.as_deref(),
            );
        }
    }

    // Explicitly drop ephemeral `inmem` and remove temporary trial state.
    drop(ephemeral_guard);
    let _ = fs::remove_dir_all(&run_tmp);

    let report = RunReport {
        watchman_version: env!("CARGO_PKG_VERSION").to_string(),
        harness: opts.harness.clone(),
        workdir: opts.workdir.display().to_string(),
        log_dir: opts.log_dir.display().to_string(),
        primary_model: opts.model.clone(),
        auditor_model: auditor_model_full,
        task_difficulty,
        worker_model_routed: worker_model_full,
        auditor_model_routed: p2_model_full,
        fallback_harness: fb_harness_name,
        fallback_harness_model: fb_harness_model_slug,
        inventory,
        inmem_ephemeral_started,
        phases,
        insi_pre_audit: insi_pre,
        audit_verdict,
        insi_post_remediation: insi_post,
        elapsed_ms: started.elapsed().as_millis() as u64,
        exit_code: overall_exit,
    };

    if let Ok(json) = serde_json::to_string_pretty(&report) {
        let _ = fs::write(opts.log_dir.join("watchman-run.json"), json);
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_project_repo_dir_skips_fs_root_and_finds_prompt_repo() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-repo-resolve-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(dir.join(".git")).expect("mkdir .git");
        let resolved = resolve_project_repo_dir(&dir, "Optimize runtime");
        assert_eq!(resolved.as_deref(), Some(dir.as_path()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn difficulty_router_classifies_standard_vs_hard_domains() {
        assert_eq!(
            classify_task_difficulty("Fix the Django admin list filter bug in models.py and add a regression test."),
            TaskDifficulty::Standard
        );
        assert_eq!(
            classify_task_difficulty("Write a SQL dbt model aggregating daily arrival delays by airport."),
            TaskDifficulty::Standard
        );
        assert_eq!(
            classify_task_difficulty("Implement a numerical solver for the 1D compressible Navier-Stokes partial differential equation minimizing nRMSE."),
            TaskDifficulty::Hard
        );
        assert_eq!(
            classify_task_difficulty("Design a 3-qubit quantum circuit with a unitary oracle gate."),
            TaskDifficulty::Hard
        );
        assert_eq!(
            classify_task_difficulty("Optimize the native Cython string hot loop using SIMD vectorization and rebuild with meson."),
            TaskDifficulty::Hard
        );
    }

    #[test]
    fn build_harness_args_for_codex_includes_skip_git_repo_check_and_workdir() {
        let args = build_harness_args(
            "codex",
            "gpt-6.3-astra",
            Some("high"),
            300,
            Path::new("/app"),
            "Solve task",
        );
        assert!(args.contains(&"exec".to_string()));
        assert!(args.contains(&"--skip-git-repo-check".to_string()));
        assert!(args.contains(&"--dangerously-bypass-approvals-and-sandbox".to_string()));
        assert!(args.contains(&"--json".to_string()));
        assert!(args.contains(&"features.code_mode_host=false".to_string()));
        assert!(args.contains(&"gpt-6.3-astra".to_string()));
        assert!(args.contains(&"model_reasoning_effort=high".to_string()));
        assert_eq!(args.last().map(String::as_str), Some("Solve task"));
    }

    #[test]
    fn build_harness_args_for_agy_skips_effort_when_model_already_has_effort_suffix() {
        let with_suffix = build_harness_args(
            "agy",
            "claude-sonnet-5-5-high",
            Some("high"),
            300,
            Path::new("/app"),
            "Solve task",
        );
        assert!(with_suffix.contains(&"claude-sonnet-5-5-high".to_string()));
        assert!(!with_suffix.contains(&"--effort".to_string()));

        let plain = build_harness_args(
            "agy",
            "claude-sonnet-5-5",
            Some("high"),
            300,
            Path::new("/app"),
            "Solve task",
        );
        assert!(plain.contains(&"--effort".to_string()));
        assert!(plain.contains(&"high".to_string()));
    }
}
