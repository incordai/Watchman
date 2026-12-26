//! 1:1 Orchestration Pre-Plan Helpers, Fact Reporters, and Estimate/Prompt Builders.
//!
//! Mirrors:
//! - `D:\Projects\watchman\src\app\hooks\submitSessionMemoryAndPlan.ts` (`openEnginePlanForTurn`, `buildGuidedRepoFixPrompt`)
//! - `D:\Projects\watchman\src\features\projects\model\projectRepository.ts` (`repositoryBlocker`)
//! - `D:\Projects\watchman\src\features\orchestration\model\orchestrationPlan.ts` (`TALK_MORE_PROMPT`, `researchMoreNote`, `formatEstimate`)
//! - `D:\Projects\watchman\src\features\orchestration\engine\engineOrchestrator.ts` (`observe` facts)

#![deny(unsafe_code)]

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::json;

use super::orchestrator::{OrchProposedTask, orch_report_fact};
use crate::projects::RepoEnsureOutcome;

/// Exact `orchestrationPlan.ts::TALK_MORE_PROMPT`.
pub const ORCH_TALK_MORE_PROMPT: &str =
    "Let's talk more about this plan before starting workers. Do not start building yet — let's refine the scope, architecture, or task breakdown first.";

/// Exact `orchestrationPlan.ts::researchMoreNote`.
pub fn orch_research_more_note(title: &str, summary: &str, tasks: &[OrchProposedTask]) -> String {
    let mut lines = vec![
        "The owner pressed **Research more** on the previous orchestration proposal.".to_string(),
        "Investigate the codebase, docs, and dependencies more deeply before proposing an improved plan:".to_string(),
    ];
    if !title.trim().is_empty() {
        lines.push(format!("- Previous plan title: {}", title.trim()));
    }
    if !summary.trim().is_empty() {
        lines.push(format!("- Previous summary: {}", summary.trim()));
    }
    if !tasks.is_empty() {
        let names = tasks
            .iter()
            .map(|t| t.title.as_str())
            .collect::<Vec<_>>()
            .join("; ");
        lines.push(format!("- Previous tasks: {names}"));
    }
    lines.join("\n")
}

/// Exact `submitSessionMemoryAndPlan.ts::buildGuidedRepoFixPrompt`.
pub fn build_guided_repo_fix_prompt(original_prompt: &str, repo_issue: &str) -> String {
    [
        "## Repository Setup Guidance (resolve first, then continue the owner's task)",
        "Watchman tried to create a baseline git commit before launching orchestration workers, and hit this issue:",
        repo_issue,
        "",
        "Do NOT stop or ask the owner to run git commands manually. Fix this directly first:",
        "1. Run `git status` and inspect the exact files or gate issue named above.",
        "2. Remove or exclude junk/unwanted files (such as `.DS_Store` or temp files), move misplaced files into an allowed layout folder (or update `.incord/layout.toml` via `inmem layout ask` if they belong at root), or fix any flagged secret/finding.",
        "3. Commit the clean baseline so `git status` is clean.",
        "4. STOP right after committing the clean baseline and call `orchestration.propose` (do NOT write application code yourself — Watchman will open the Orchestrator Go card to assign subagents).",
        "",
        "## Owner Request",
        original_prompt,
    ]
    .join("\n")
}

/// Exact `projectRepository.ts::repositoryBlocker`.
pub fn orch_repo_blocker(outcome: &RepoEnsureOutcome) -> Option<String> {
    match outcome {
        RepoEnsureOutcome::Refused { message, .. } => Some(message.clone()),
        RepoEnsureOutcome::Failed(message) => Some(message.clone()),
        RepoEnsureOutcome::Ready
        | RepoEnsureOutcome::LeftAlone(_)
        | RepoEnsureOutcome::Committed { .. } => None,
    }
}

/// Classifies a project folder as `"new"` (empty / only `.git`, `.incord`, `docs/`, hidden files, README)
/// vs `"existing"` (already has source/project files), matching `Inmem/src/cli/new_project.rs::is_blank`
/// so writing `docs/PRD.md` on Turn 1 does NOT prematurely exit new-project setup before `setupDone`!
pub fn orch_folder_kind(cwd: &str) -> &'static str {
    let path = Path::new(cwd.trim());
    let Ok(rd) = std::fs::read_dir(path) else {
        return "existing";
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name.starts_with('.')
            || matches!(
                name.as_str(),
                "docs" | "readme.md" | "readme" | "license" | "license.md" | "desktop.ini" | "thumbs.db"
            )
        {
            continue;
        }
        return "existing";
    }
    "new"
}

/// Exact `roadmapFlow.ts::engineContinues`: harnesses that already run Inmem's Stop hook for
/// `POST /v1/memory/project/roadmap` (`turn_end`), so Watchman-UI does not double-continue them.
pub fn orch_harness_has_engine_stop_hook(agent: &str) -> bool {
    matches!(
        super::orchestrator::normalize_orch_harness(agent).as_str(),
        "claude" | "codex" | "antigravity"
    )
}

/// Checks whether a project's roadmap setup is completed (`submitSessionMemoryAndPlan.ts` lines 118–125).
pub fn orch_roadmap_setup_done(cwd: &str) -> bool {
    let Ok(v) = crate::fetch_project_roadmap(cwd, "status", None) else {
        return false;
    };
    let setup_done = v
        .get("setupDone")
        .or_else(|| v.get("setup_done"))
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let has_milestones = v
        .get("milestones")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|m| !m.is_empty());
    setup_done && has_milestones
}

/// Resolves the exact current HEAD commit SHA for `cwd` (used as `base` in `start_worker` workspace detail).
pub fn orch_git_head_sha(cwd: &str) -> Option<String> {
    if cwd.trim().is_empty() {
        return None;
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args(["rev-parse", "HEAD"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if sha.is_empty() { None } else { Some(sha) }
}

/// Exact `orchestrationPlan.ts::formatEstimate`: `850`, `40k`, `1.2M`.
pub fn format_orch_estimate(units: u64) -> String {
    if units >= 1_000_000 {
        let m = (units as f64 / 1_000_000.0 * 10.0).round() / 10.0;
        if (m - m.trunc()).abs() < 1e-6 {
            format!("{}M", m as u64)
        } else {
            format!("{m:.1}M")
        }
    } else if units >= 1_000 {
        format!("{}k", (units as f64 / 1_000.0).round() as u64)
    } else {
        units.to_string()
    }
}

/// Reports a worker's file write to `inmem` (`engineOrchestrator.ts::observe` `write_observed`).
pub fn orch_report_write_observed(
    run_id: &str,
    cwd: &str,
    session_id: &str,
    dispatch_id: &str,
    path: &str,
    status: &str,
) -> Result<(), String> {
    let clean_path = path
        .trim()
        .strip_prefix(r"\\?\")
        .or_else(|| path.trim().strip_prefix("//?/"))
        .unwrap_or(path.trim());
    if clean_path.is_empty() || dispatch_id.trim().is_empty() {
        return Ok(());
    }
    orch_report_fact(
        run_id,
        cwd,
        json!({
            "fact": "write_observed",
            "session_id": session_id,
            "dispatch_id": dispatch_id,
            "path": clean_path,
            "status": status,
        }),
    )
}

/// Reports a passing verification command (`cargo check`, `npm test`, etc.) so `inmem`'s
/// unverified-file evidence gate clears modified files (`engineOrchestrator.ts::observe`).
pub fn orch_report_verification_observed(
    run_id: &str,
    cwd: &str,
    session_id: &str,
    command: &str,
    passed: bool,
    output_tail: Option<&str>,
) -> Result<(), String> {
    let cmd: String = command.trim().chars().take(240).collect();
    if cmd.is_empty() {
        return Ok(());
    }
    let mut fact = json!({
        "fact": "verification_observed",
        "session_id": session_id,
        "command": cmd,
        "passed": passed,
    });
    if let Some(tail) = output_tail.map(str::trim).filter(|s| !s.is_empty())
        && let Some(m) = fact.as_object_mut()
    {
        let clipped: String = tail
            .chars()
            .rev()
            .take(400)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        m.insert("output_tail".into(), json!(clipped));
    }
    orch_report_fact(run_id, cwd, fact)
}

/// Reports that a worker session was deleted (`engineOrchestrator.ts::deleteSession`).
pub fn orch_report_session_gone(run_id: &str, cwd: &str, session_id: &str) -> Result<(), String> {
    orch_report_fact(
        run_id,
        cwd,
        json!({
            "fact": "session_gone",
            "session_id": session_id,
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_token_estimates_and_guided_repo_fix_1to1() {
        assert_eq!(format_orch_estimate(850), "850");
        assert_eq!(format_orch_estimate(40_200), "40k");
        assert_eq!(format_orch_estimate(1_240_000), "1.2M");
        assert_eq!(format_orch_estimate(2_000_000), "2M");
        let p = build_guided_repo_fix_prompt("Build login", "Commit failed: no user.email");
        assert!(p.contains("Repository Setup Guidance"));
        assert!(p.contains("Commit failed: no user.email"));
        assert!(p.contains("Build login"));
    }
}
