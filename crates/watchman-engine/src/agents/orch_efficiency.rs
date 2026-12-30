//! Orchestrator Efficiency, Token Diet, Capability Manifest, Pre-Review Gate & Adaptive Escalation.
//!
//! Directly addresses the real forensic bottlenecks measured on multi-hour orchestration runs:
//! - **T1.2 Output Auto-Trimming**: compresses noisy `cargo test` / `clippy` / `git diff` / proof
//!   outputs before they re-enter worker or lead context (`trim_worker_shell_output`).
//! - **T1.3 Mid-Task Context Checkpointing**: detects quadratic context growth (`>= 120K` tokens or
//!   `>= max(90K, 3× estimate)`) and builds a compact `<2K` fresh-thread handoff with live `git diff --stat`.
//! - **T2.4 Host & Sandbox Capability Manifest**: injects a 5-line OS/WSL/Docker/toolchain capability
//!   block into orchestration planning & review, and classifies platform-impossible failures
//!   (`E_TARGET`, blocked `wsl` / Docker pipe in `insbx`) as non-defect host skips.
//! - **T2.5 Zero-LLM Pre-Review Gate**: screens worker completions before waking the expensive Lead.
//! - **T3.7 Adaptive Model & Effort Escalation**: starts routine hygiene/docs/handover tasks on fast
//!   tier (`medium` effort) and escalates automatically to heavy tier (`high` effort) on retry.
//!
//! Topic: orchestrator efficiency

#![deny(unsafe_code)]

use std::path::Path;
use std::process::{Command, Stdio};

/// Token ceiling at which a single worker session checkpoints into a compact fresh-context handoff.
pub const WORKER_CHECKPOINT_HARD_TOKENS: u64 = 120_000;
/// Minimum floor for the `3× estimate` worker checkpoint threshold so small estimates don't thrash.
pub const WORKER_CHECKPOINT_MIN_FLOOR: u64 = 90_000;
/// Maximum character budget for compact worker checkpoint handoff prompts.
pub const WORKER_CHECKPOINT_MAX_CHARS: usize = 2_000;

/// Environment variable injected into sandboxed workers so CLI tools and hooks enable auto-trimming.
pub const INMEM_TRIM_AUTO_ENV: &str = "INMEM_TRIM_AUTO";

/// Short worker guidance line encouraging `inmem trim` for verbose build/test output.
pub const WORKER_AUTO_TRIM_GUIDANCE: &str =
    "Keep shell output compact: pipe noisy cargo/npm/test runs through `inmem trim -- <cmd>` (or target a single package/test) so context stays lean.";

/// Compact host and sandbox capability snapshot injected into orchestration planner & review contexts.
/// Topic: orchestrator efficiency
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostCapabilityManifest {
    pub os: String,
    pub arch: String,
    pub wsl_in_sandbox: bool,
    pub docker_in_sandbox: bool,
    pub shared_tools_dir: Option<String>,
    pub detected_toolchains: Vec<String>,
}

/// Detects local host OS/arch, sandbox virtualization boundaries, and cached toolchains
/// (`WATCHMAN_TOOLS_DIR`, `NIYAM_LEAN`) for planner & reviewer awareness.
/// Topic: orchestrator efficiency
pub fn detect_host_capabilities_manifest(project_cwd: &str) -> HostCapabilityManifest {
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    // On Windows AppContainer (`insbx`), `wsl.exe` and Docker named pipes are blocked by kernel ACLs.
    let wsl_in_sandbox = os == "linux";
    let docker_in_sandbox = os != "windows";

    let mut toolchains = Vec::new();
    if let Ok(lean) = std::env::var("NIYAM_LEAN")
        && !lean.trim().is_empty()
    {
        toolchains.push(format!("lean={}", lean.trim()));
    }
    let shared_tools = if !project_cwd.trim().is_empty() {
        let p = Path::new(project_cwd)
            .join(".incord")
            .join("temp")
            .join("tools");
        if p.is_dir() {
            Some(p.to_string_lossy().into_owned())
        } else {
            None
        }
    } else {
        None
    };
    if let Some(ref td) = shared_tools {
        toolchains.push(format!("WATCHMAN_TOOLS_DIR={td}"));
    }

    HostCapabilityManifest {
        os,
        arch,
        wsl_in_sandbox,
        docker_in_sandbox,
        shared_tools_dir: shared_tools,
        detected_toolchains: toolchains,
    }
}

/// Formats a concise 5-line capability header for orchestration planning and review contexts
/// so the Lead never assigns Linux-only tests to a Windows sandbox worker.
/// Topic: orchestrator efficiency
pub fn format_host_capabilities_block(m: &HostCapabilityManifest) -> String {
    let mut lines = vec![
        "## Host & Sandbox Capabilities".to_string(),
        format!("- host: {}-{}", m.os, m.arch),
        format!(
            "- sandbox_linux_targets: wsl_in_sandbox={}, docker_in_sandbox={}",
            m.wsl_in_sandbox, m.docker_in_sandbox
        ),
    ];
    if !m.detected_toolchains.is_empty() {
        lines.push(format!(
            "- cached_toolchains: {}",
            m.detected_toolchains.join(", ")
        ));
    }
    if m.os == "windows" {
        lines.push(
            "- rule: do NOT require Linux x86-64 native ELF execution or `wsl`/Docker inside Windows worker sandboxes; mark host-only Linux tests as `SKIP_HOST_CAPABILITY` instead of rejecting the task."
                .to_string(),
        );
    }
    lines.join("\n")
}

/// Returns true when a remaining-issue / error text describes an external host-platform or
/// sandbox-ACL limitation (e.g., Linux-only ELF target on Windows or blocked `wsl`/Docker pipe)
/// rather than a code defect in the worker's edits.
/// Topic: orchestrator efficiency
pub fn is_host_capability_mismatch_issue(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    let has_linux_target = low.contains("requires linux x86-64")
        || low.contains("only linux x86-64 is supported")
        || low.contains("e_target:")
        || low.contains("linux-only")
        || low.contains("skip_host_capability");
    let has_sandbox_virt = (low.contains("wsl") && low.contains("e_accessdenied"))
        || low.contains("//./pipe/docker_engine")
        || low.contains("cannot reach the docker daemon")
        || (low.contains("windows sandbox") && (low.contains("wsl") || low.contains("docker")));
    has_linux_target || has_sandbox_virt
}

/// Compresses verbose worker shell/test output down to high-signal lines (errors, failures,
/// panics, warnings, summary totals) so raw multi-KB build logs never snowball worker context.
/// Topic: orchestrator efficiency
pub fn trim_worker_shell_output(raw: &str, max_lines: usize) -> String {
    let lines: Vec<&str> = raw.lines().collect();
    let cap = max_lines.max(12);
    if lines.len() <= cap {
        return raw.to_string();
    }

    let mut kept: Vec<String> = Vec::with_capacity(cap + 2);
    let head_keep = (cap / 4).max(3);
    for l in lines.iter().take(head_keep) {
        kept.push((*l).to_string());
    }

    let mut signal_lines: Vec<&str> = Vec::new();
    for l in lines.iter().skip(head_keep) {
        let low = l.to_ascii_lowercase();
        let is_signal = low.contains("error")
            || low.contains("failed")
            || low.contains("panic")
            || low.contains("warning:")
            || low.contains("test result:")
            || low.contains("remaining issues")
            || low.contains("real test:")
            || low.contains("pass:")
            || low.contains("exit=")
            || low.contains("e_target");
        if is_signal {
            signal_lines.push(*l);
        }
    }

    let middle_budget = cap.saturating_sub(head_keep + 6);
    if signal_lines.len() > middle_budget {
        kept.push(format!(
            "... [trimmed {} lines; showing last {} high-signal lines] ...",
            lines.len().saturating_sub(cap),
            middle_budget
        ));
        for l in signal_lines.iter().rev().take(middle_budget).rev() {
            kept.push((*l).to_string());
        }
    } else {
        if !signal_lines.is_empty() {
            kept.push(format!(
                "... [trimmed {} noisy lines from {} total] ...",
                lines.len().saturating_sub(head_keep + signal_lines.len() + 6),
                lines.len()
            ));
            for l in signal_lines {
                kept.push(l.to_string());
            }
        }
        let tail_start = lines.len().saturating_sub(6);
        for l in &lines[tail_start..] {
            if !kept.iter().any(|k| k == l) {
                kept.push((*l).to_string());
            }
        }
    }

    kept.join("\n")
}

/// Returns true when a worker's cumulative token usage warrants a mid-task context checkpoint
/// onto a fresh lightweight thread to prevent quadratic prompt snowballing (T1.3).
/// Topic: orchestrator efficiency
pub fn should_checkpoint_worker_context(used_tokens: u64, estimate_tokens: u64) -> bool {
    if used_tokens >= WORKER_CHECKPOINT_HARD_TOKENS {
        return true;
    }
    if estimate_tokens > 0 {
        let dynamic_cap = estimate_tokens
            .saturating_mul(3)
            .max(WORKER_CHECKPOINT_MIN_FLOOR);
        return used_tokens >= dynamic_cap;
    }
    false
}

/// Builds a compact (<2K char) mid-task fresh-context handoff prompt for a worker whose
/// conversation grew too large, capturing live `git diff --stat` in its worktree.
/// Topic: orchestrator efficiency
pub fn build_worker_checkpoint_handoff_prompt(
    task_title: &str,
    worktree_cwd: &str,
    required_test: &str,
    recent_summary: &str,
) -> String {
    let diff_stat = read_worktree_diff_stat(worktree_cwd);
    let summary_trim = trim_worker_shell_output(recent_summary, 14);
    let mut out = format!(
        "## Fresh-Context Worker Checkpoint (Context Diet)\n\
         Your previous thread exceeded the token-efficiency budget, so Watchman rotated to a fresh thread with your worktree intact.\n\
         - Task: {task_title}\n\
         - Worktree: {worktree_cwd}\n\
         - Required verification: {required_test}\n\
         - {WORKER_AUTO_TRIM_GUIDANCE}\n"
    );
    if !diff_stat.is_empty() {
        out.push_str("\n### Current Worktree Diff Stat\n");
        out.push_str(&diff_stat);
        out.push('\n');
    }
    if !summary_trim.trim().is_empty() {
        out.push_str("\n### Latest Progress / Remaining Work\n");
        out.push_str(summary_trim.trim());
        out.push('\n');
    }
    out.push_str(
        "\nFinish any remaining verification cleanly without re-reading unchanged files, and end with `Real test:` + `Remaining issues: none`.",
    );
    if out.chars().count() > WORKER_CHECKPOINT_MAX_CHARS {
        let truncated: String = out.chars().take(WORKER_CHECKPOINT_MAX_CHARS - 24).collect();
        format!("{truncated}\n...[checkpoint trimmed]")
    } else {
        out
    }
}

/// Reads a bounded `git diff --stat` snapshot from a worker worktree.
/// Topic: orchestrator efficiency
fn read_worktree_diff_stat(worktree_cwd: &str) -> String {
    let p = Path::new(worktree_cwd);
    if !p.is_dir() {
        return String::new();
    }
    let out = Command::new("git")
        .args(["diff", "--stat", "--compact-summary"])
        .current_dir(p)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();
    match out {
        Ok(o) if o.status.success() => {
            let txt = String::from_utf8_lossy(&o.stdout);
            txt.lines().take(12).collect::<Vec<_>>().join("\n")
        }
        _ => String::new(),
    }
}

/// Zero-LLM pre-review verdict evaluated before waking the expensive Lead orchestrator model.
/// Topic: orchestrator efficiency
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PreReviewVerdict {
    /// Worker delivered verified evidence with no real defects (or only host-capability skips).
    ReadyForLeadAccept { host_capability_only: bool },
    /// Deterministic missing gate (e.g. forgot `Real test:` or left unverified files on attempt 1) —
    /// auto-nudge the worker directly for 1 turn without waking the Lead.
    AutoNudgeWorker(String),
    /// Real failure, repeated miss, or architectural blocker — wake the Lead immediately.
    EscalateToLead(String),
}

/// Evaluates a settled worker result deterministically (0 LLM tokens) before waking the Lead (T2.5).
/// Topic: orchestrator efficiency
pub fn classify_worker_pre_review(
    result_text: &str,
    unverified_files: usize,
    consecutive_failures: u32,
) -> PreReviewVerdict {
    let trimmed = result_text.trim();
    if trimmed.is_empty() {
        return PreReviewVerdict::EscalateToLead("Worker finished with empty output.".into());
    }
    let low = trimmed.to_ascii_lowercase();
    let has_real_test = low.contains("real test:");

    let remaining_section = low
        .rfind("remaining issues:")
        .map(|idx| trimmed[idx + "remaining issues:".len()..].trim())
        .unwrap_or("");
    let remaining_low = remaining_section.to_ascii_lowercase();
    let clean_none = !remaining_low.is_empty()
        && (remaining_low.starts_with("none")
            || remaining_low == "none."
            || remaining_low.starts_with("none ("));

    if unverified_files > 0 {
        if consecutive_failures == 0 {
            return PreReviewVerdict::AutoNudgeWorker(format!(
                "You left {unverified_files} unverified edited file(s). Run the required build/test verification now and report exact `Real test:` output."
            ));
        }
        return PreReviewVerdict::EscalateToLead(format!(
            "Worker still has {unverified_files} unverified file(s) after retry."
        ));
    }

    if !has_real_test {
        if consecutive_failures == 0 {
            return PreReviewVerdict::AutoNudgeWorker(
                "Your completion report is missing a `Real test:` block with actual command output. Run the required verification and reply with `Real test:` and `Remaining issues: none`.".into(),
            );
        }
        return PreReviewVerdict::EscalateToLead(
            "Worker omitted `Real test:` verification evidence repeatedly.".into(),
        );
    }

    if clean_none {
        return PreReviewVerdict::ReadyForLeadAccept {
            host_capability_only: false,
        };
    }

    if !remaining_section.is_empty() && is_host_capability_mismatch_issue(remaining_section) {
        return PreReviewVerdict::ReadyForLeadAccept {
            host_capability_only: true,
        };
    }

    if !remaining_section.is_empty() {
        return PreReviewVerdict::EscalateToLead(format!(
            "Worker reported open remaining issues: {}",
            remaining_section.lines().next().unwrap_or("see result")
        ));
    }

    PreReviewVerdict::ReadyForLeadAccept {
        host_capability_only: false,
    }
}

/// Adaptive model/effort selection output for a worker task (T3.7).
/// Topic: orchestrator efficiency
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdaptiveTierChoice {
    pub model: String,
    pub effort: String,
    pub escalated: bool,
    pub reason: String,
}

/// Selects a cost-aware worker model & effort tier: routine docs/hygiene/handover/verification
/// tasks start on a fast tier (`medium` effort) on attempt 1, and auto-escalate to the full
/// requested heavy model + `high` effort on retry (`attempt >= 2`) (T3.7).
/// Topic: orchestrator efficiency
pub fn select_adaptive_worker_tier(
    task_title: &str,
    files: &[String],
    attempt: u32,
    requested_model: &str,
    requested_effort: &str,
) -> AdaptiveTierChoice {
    let req_model = requested_model.trim();
    let req_effort = if requested_effort.trim().is_empty() {
        "high"
    } else {
        requested_effort.trim()
    };

    if attempt >= 2 {
        return AdaptiveTierChoice {
            model: req_model.to_string(),
            effort: "high".to_string(),
            escalated: true,
            reason: format!(
                "Escalated to full model `{req_model}` (high effort) on attempt #{attempt}."
            ),
        };
    }

    let low = task_title.to_ascii_lowercase();
    let all_docs = !files.is_empty()
        && files.iter().all(|f| {
            let fl = f.to_ascii_lowercase();
            fl.ends_with(".md") || fl.starts_with("docs/") || fl.starts_with("docs\\")
        });
    let routine_title = low.contains("handover")
        || low.contains("hygiene")
        || low.contains("documentation")
        || low.contains("changelog")
        || low.contains("readme")
        || low.contains("format")
        || low.contains("lint");

    if all_docs || routine_title {
        let fast_model = match req_model {
            "gemini-4-neon" | "gemini-4-carbon-high" => "gemini-helium",
            "gpt-6.2-astra" => "gpt-6.2-sol",
            "claude-opus-4-6" => "claude-sonnet-4-6",
            other => other,
        };
        return AdaptiveTierChoice {
            model: fast_model.to_string(),
            effort: "medium".to_string(),
            escalated: false,
            reason: format!(
                "Routine/docs task started on cost-efficient `{fast_model}` (medium effort); auto-escalates on retry."
            ),
        };
    }

    AdaptiveTierChoice {
        model: req_model.to_string(),
        effort: req_effort.to_string(),
        escalated: false,
        reason: format!("Core implementation task running on `{req_model}` ({req_effort} effort)."),
    }
}

/// `GET /v1/orch/runs/{id}?cwd=...&summary=1` — lightweight run status poll (drops heavy result essays, T2.6a).
/// Topic: orchestrator summary polling
pub fn orch_fetch_run_summary(
    run_id: &str,
    cwd: &str,
) -> Result<super::orchestrator::OrchRunSnapshot, String> {
    let id = super::live::validate_orch_run_id(run_id)?;
    let client = crate::client_with_timeout(6_000);
    let tok = crate::read_owner_token();
    let v = crate::get_json(
        &client,
        &crate::engine_api::orch::run_summary(id, cwd),
        tok.as_deref(),
    )?;
    Ok(super::orchestrator::parse_orch_run_snapshot(&v))
}

/// Builds a compact, zero-re-read `<orchestration_resume_state>` checkpoint block from the live
/// run snapshot so a resumed or woken Lead knows exact accepted vs failed/pending tasks and
/// retained worktree paths immediately without wasting turns re-reading the whole repository.
/// Topic: orchestrator efficiency
pub fn build_orch_resume_context_block(snap: &super::orchestrator::OrchRunSnapshot) -> String {
    let accepted = snap.tasks.iter().filter(|t| t.accepted).count();
    let total = snap.tasks.len();
    let mut lines = vec![
        "<orchestration_resume_state>".to_string(),
        format!(
            "Run {} · status={} · accepted={accepted}/{total} · rev={}",
            snap.run_id, snap.status, snap.rev
        ),
        "Resume immediately from this live state — do NOT re-read already-accepted files from scratch:"
            .to_string(),
    ];
    for t in &snap.tasks {
        let state = if t.accepted {
            "accepted"
        } else {
            t.status.as_str()
        };
        let err_suffix = t
            .error
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|e| {
                let compact: String = e.replace(['\r', '\n'], " ").chars().take(120).collect();
                format!(" | err: {compact}")
            })
            .unwrap_or_default();
        lines.push(format!(
            "- [{}] {} — {}{}",
            state, t.task_id, t.title, err_suffix
        ));
    }
    if let Some(ref prompt) = snap.awaiting_lead_prompt
        && !prompt.trim().is_empty()
    {
        let first_line = prompt.lines().next().unwrap_or("").trim();
        if !first_line.is_empty() {
            lines.push(format!("Next action: {first_line}"));
        }
    }
    lines.push("</orchestration_resume_state>".to_string());
    lines.join("\n")
}
