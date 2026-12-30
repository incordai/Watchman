//! Orchestration 1:1 parity module (`engineOrchestrator.ts`, `orchestrationHostLifecycle.ts`,
//! `orchestrationPlan.ts`, `goRefusal.ts`, `remediationGuard.ts`, `projectRepository.ts`).
//!
//! Keeps `orchestrator.rs` strictly below 2,000 lines while providing:
//! - B1: exact `orch_cancel_task_full` (`{ cwd, request_id, action: "cancel", input: { taskId } }`)
//! - B2: dirty-aware `integrate_worker_worktree` returning `{ files, already_applied }`
//! - B3: safe `cleanup_worker_worktree` honoring `only_if_unchanged`, deleting branch, returning `{ cleaned }`
//! - B6: `format_orch_control_cli` (`"<cli_path>" control`)
//! - B10: retry wrappers `orch_ack_intent_retry` & `orch_report_fact_retry` (5x backoff)
//! - B12: exact `build_orch_roles_settings_v2` (`builder` / `reader` with `name`, `effort`, `modelSettings`)
//! - M8: live `/v1/orch/models` ratings, difficulty bars, and USD cost calculation (`format_usd`, `estimate_task_usd_cost`)
//! - M10: `go_refused_prompt` (hands 400/409/422 Go refusal back to lead for self-fix)
//! - M13: `should_rollback_remediation` monotonic regression check

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::agents::live::validate_orch_run_id;
use crate::agents::orchestrator::{normalize_orch_harness, orch_ack_intent, orch_report_fact};
use crate::memory_engine::OrchRoleChoice;
use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

fn hide_win(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn run_git_out(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_win(&mut cmd);
    let out = cmd.output().map_err(|e| format!("git failed: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            format!("git {} failed", args.first().copied().unwrap_or(""))
        } else {
            err
        })
    }
}

/// B6 (`engineOrchestrator.ts:107-118`): shell-quotes the Watchman CLI path if needed and appends
/// the `" control"` subcommand so the lead executes `<watchman-cli> control <action> <json>`.
pub fn format_orch_control_cli(cli_path: &str) -> String {
    let clean = cli_path.trim();
    if clean.is_empty() {
        return crate::agents::orchestrator::default_orch_control_cli();
    }
    if clean.ends_with(" control") || clean.ends_with(" orch") {
        return clean.to_string();
    }
    let quoted = if clean.contains(' ') && !clean.starts_with('"') {
        format!("\"{clean}\"")
    } else {
        clean.to_string()
    };
    format!("{quoted} control")
}

/// B1 (`engineOrchestrator.ts:1322-1324,1350-1352` + `Inmem/src/api/orch_api.rs:1480-1518`):
/// exact `{ cwd, request_id, action: "cancel", input: { taskId } }` authenticated with `run_token`.
pub fn orch_cancel_task_with_token(
    run_id: &str,
    run_token: &str,
    cwd: &str,
    task_id: &str,
) -> Result<(), String> {
    let id = validate_orch_run_id(run_id)?;
    let tid = task_id.trim();
    if tid.is_empty() {
        return Err("task_id is required to cancel an orchestration task.".into());
    }
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let req_id = format!("cancel-{tid}-{now_ms}");
    let client = client_with_timeout(8_000);
    let trimmed_rt = run_token.trim();
    let owner_tok = if trimmed_rt.is_empty() {
        read_owner_token()
    } else {
        None
    };
    let auth = if !trimmed_rt.is_empty() {
        Some(trimmed_rt)
    } else {
        owner_tok.as_deref()
    };
    post_json(
        &client,
        &engine_api::orch::run_actions(id),
        json!({
            "cwd": cwd,
            "request_id": req_id,
            "action": "cancel",
            "input": { "taskId": tid },
        }),
        auth,
    )
    .map(|_| ())
}

pub fn orch_cancel_task_full(run_id: &str, cwd: &str, task_id: &str) -> Result<(), String> {
    orch_cancel_task_with_token(run_id, "", cwd, task_id)
}

/// B10 (`engineOrchestrator.ts:885,1109-1122`): retries `/intents/{id}/done` up to 5x with backoff
/// `[1s, 2s, 4s, 8s, 10s]` so transient engine hiccups never stall a run.
pub fn orch_ack_intent_retry(
    intent_id: &str,
    cwd: &str,
    ok: bool,
    detail: Option<Value>,
    error: Option<&str>,
) -> Result<(), String> {
    const BACKOFFS_MS: [u64; 5] = [1_000, 2_000, 4_000, 8_000, 10_000];
    let mut last_err = String::new();
    for (attempt, delay) in std::iter::once(0u64).chain(BACKOFFS_MS).enumerate() {
        if delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
        match orch_ack_intent(intent_id, cwd, ok, detail.clone(), error) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = e;
                if attempt >= BACKOFFS_MS.len() {
                    break;
                }
            }
        }
    }
    crate::app::app_log_line(
        "orch.intent_ack.retry_exhausted",
        &format!("intent={intent_id} err={last_err}"),
    );
    Err(last_err)
}

/// B10: retries `POST /v1/orch/runs/{id}/facts` up to 5x with backoff `[1s, 2s, 4s, 8s, 10s]`.
pub fn orch_report_fact_retry(run_id: &str, cwd: &str, fact: Value) -> Result<(), String> {
    const BACKOFFS_MS: [u64; 5] = [1_000, 2_000, 4_000, 8_000, 10_000];
    let mut last_err = String::new();
    for (attempt, delay) in std::iter::once(0u64).chain(BACKOFFS_MS).enumerate() {
        if delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
        match orch_report_fact(run_id, cwd, fact.clone()) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = e;
                if attempt >= BACKOFFS_MS.len() {
                    break;
                }
            }
        }
    }
    crate::app::app_log_line(
        "orch.fact.retry_exhausted",
        &format!("run={run_id} err={last_err}"),
    );
    Err(last_err)
}

/// B12 (`engineProposal.ts:154-166` + `orchestrationPlan.ts:273-290`): emits `settings.roles`
/// with ONLY `builder` and `reader`, each having `{ harness, model, name, effort?, modelSettings? }`.
pub fn build_orch_roles_settings_v2(
    orch_roles: &BTreeMap<String, OrchRoleChoice>,
    lead: &str,
) -> Option<Value> {
    let lead_norm = normalize_orch_harness(lead);
    let mut roles = serde_json::Map::new();
    for role in ["builder", "reader"] {
        let alt_lead = if lead_norm == "antigravity" { "agy" } else { lead_norm.as_str() };
        let choice = orch_roles
            .get(&format!("{lead_norm}:{role}"))
            .or_else(|| orch_roles.get(&format!("{alt_lead}:{role}")))
            .or_else(|| orch_roles.get(&format!("{lead}:{role}")));
        if let Some(c) = choice
            && !c.harness.trim().is_empty()
        {
            let h = normalize_orch_harness(&c.harness);
            let model = c.model.trim();
            let mut obj = serde_json::Map::new();
            obj.insert("harness".into(), json!(h));
            if !model.is_empty() {
                obj.insert("model".into(), json!(model));
                obj.insert("name".into(), json!(model));
            } else {
                obj.insert("name".into(), json!(h));
            }
            if !c.effort.trim().is_empty() {
                let eff = c.effort.trim();
                let setting_key = if h == "codex" { "reasoningEffort" } else { "effort" };
                obj.insert("effort".into(), json!(eff));
                obj.insert("modelSettings".into(), json!({ setting_key: eff }));
            }
            roles.insert(role.into(), Value::Object(obj));
        }
    }
    if roles.is_empty() {
        None
    } else {
        Some(Value::Object(roles))
    }
}

/// Single uncommitted worker filesystem operation parsed from `git status --porcelain -z -uall`.
/// Topic: orchestration worktree
#[derive(Clone, Debug, PartialEq, Eq)]
struct WorkerStatusOp {
    rel: String,
    old_rel: Option<String>,
    is_del: bool,
}

/// Validates that a git-reported relative path stays strictly inside the worktree root.
/// Topic: orchestration worktree
fn is_safe_rel_path(rel: &str) -> bool {
    let mut has_component = false;
    for comp in Path::new(rel).components() {
        match comp {
            std::path::Component::Normal(_) => has_component = true,
            _ => return false,
        }
    }
    has_component
}

/// Parses NUL-delimited `git status --porcelain -z -uall` output into safe relative operations.
/// Topic: orchestration worktree
fn parse_porcelain_z_ops(raw: &str, root: &Path) -> Result<Vec<WorkerStatusOp>, String> {
    let mut parts = raw.split('\0').peekable();
    let mut ops = Vec::new();
    while let Some(entry) = parts.next() {
        if entry.is_empty() {
            continue;
        }
        if entry.len() < 4 {
            return Err(format!("Malformed git status entry `{entry}`"));
        }
        let xy = &entry[..2];
        let rel = entry[3..].to_string();
        if !is_safe_rel_path(&rel) {
            return Err(format!("Refused unsafe relative path `{rel}`"));
        }
        let old_rel = if xy.contains('R') || xy.contains('C') {
            let orig = parts
                .next()
                .ok_or_else(|| format!("Missing rename/copy source for `{rel}`"))?
                .to_string();
            if !is_safe_rel_path(&orig) {
                return Err(format!("Refused unsafe relative source path `{orig}`"));
            }
            Some(orig)
        } else {
            None
        };
        let is_del = xy.contains('D') && fs::symlink_metadata(root.join(&rel)).is_err();
        ops.push(WorkerStatusOp {
            rel,
            old_rel,
            is_del,
        });
    }
    Ok(ops)
}

/// Collects every dirty path reported by `git status --porcelain -z -uall`, failing closed on errors.
/// Topic: orchestration worktree
fn collect_dirty_paths(dir: &Path) -> Result<std::collections::HashSet<String>, String> {
    let raw = run_git_out(dir, &["status", "--porcelain", "-z", "-uall"])?;
    let mut dirty = std::collections::HashSet::new();
    for op in parse_porcelain_z_ops(&raw, dir)? {
        if let Some(old) = op.old_rel {
            dirty.insert(old);
        }
        dirty.insert(op.rel);
    }
    Ok(dirty)
}

/// Ensures neither `rel` nor any of its ancestor directories under `root` is a symlink.
/// Topic: orchestration worktree
fn reject_symlink_path(root: &Path, rel: &str) -> Result<(), String> {
    let mut cur = root.to_path_buf();
    for comp in Path::new(rel).components() {
        cur.push(comp);
        if let Ok(meta) = fs::symlink_metadata(&cur)
            && meta.file_type().is_symlink()
        {
            return Err(format!(
                "Refused symlink traversal while integrating `{rel}`"
            ));
        }
    }
    Ok(())
}

/// Returns true when both `a` and `b` are regular non-symlink files with identical contents.
/// Topic: orchestration worktree
fn regular_files_identical(a: &Path, b: &Path) -> bool {
    let (Ok(ma), Ok(mb)) = (fs::symlink_metadata(a), fs::symlink_metadata(b)) else {
        return false;
    };
    if !ma.file_type().is_file() || !mb.file_type().is_file() || ma.len() != mb.len() {
        return false;
    }
    match (fs::read(a), fs::read(b)) {
        (Ok(ba), Ok(bb)) => ba == bb,
        _ => false,
    }
}

/// Applies uncommitted worker edits into `main_p` idempotently while rejecting symlinks and dirty collisions.
/// Topic: orchestration worktree
fn apply_uncommitted_worker_edits(
    main_p: &Path,
    worker_p: &Path,
) -> Result<Vec<String>, String> {
    let main_dirty = collect_dirty_paths(main_p)?;
    let raw = run_git_out(worker_p, &["status", "--porcelain", "-z", "-uall"])?;
    let ops = parse_porcelain_z_ops(&raw, worker_p)?;

    // Expand renames into (delete old_rel) + (upsert rel) and validate every path up front.
    let mut plan: Vec<(String, bool)> = Vec::new();
    for op in ops {
        if let Some(old) = op.old_rel
            && old != op.rel
        {
            plan.push((old, true));
        }
        plan.push((op.rel, op.is_del));
    }

    let mut pending: Vec<(String, bool)> = Vec::new();
    for (rel, is_del) in plan {
        reject_symlink_path(main_p, &rel)?;
        let src = worker_p.join(&rel);
        let dst = main_p.join(&rel);
        if is_del {
            if fs::symlink_metadata(&dst).is_err() {
                continue;
            }
        } else {
            reject_symlink_path(worker_p, &rel)?;
            let src_meta = fs::symlink_metadata(&src)
                .map_err(|e| format!("Could not stat worker file `{rel}`: {e}"))?;
            if !src_meta.file_type().is_file() {
                continue;
            }
            if regular_files_identical(&src, &dst) {
                continue;
            }
        }
        if main_dirty.contains(&rel) {
            return Err(format!(
                "Refused integrating `{rel}`: main checkout has uncommitted local changes at that path"
            ));
        }
        pending.push((rel, is_del));
    }

    let mut applied_files = Vec::new();
    for (rel, is_del) in pending {
        let src = worker_p.join(&rel);
        let dst = main_p.join(&rel);
        if is_del {
            if let Ok(meta) = fs::symlink_metadata(&dst)
                && meta.file_type().is_file()
            {
                fs::remove_file(&dst)
                    .map_err(|e| format!("Failed removing deleted worker file `{rel}`: {e}"))?;
                applied_files.push(rel);
            }
        } else {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating dir for `{rel}`: {e}"))?;
            }
            reject_symlink_path(main_p, &rel)?;
            fs::copy(&src, &dst)
                .map_err(|e| format!("Failed applying worker file `{rel}`: {e}"))?;
            applied_files.push(rel);
        }
    }
    Ok(applied_files)
}

/// Merges `branch` commits into `main_p` before applying uncommitted edits, aborting cleanly on conflict.
/// Topic: orchestration worktree
fn merge_worker_branch_if_ahead(main_p: &Path, branch: &str) -> Result<Vec<String>, String> {
    let br = branch.trim();
    if br.is_empty() {
        return Ok(Vec::new());
    }
    let ahead_str = run_git_out(main_p, &["rev-list", "--count", &format!("HEAD..{br}")])?;
    let ahead = ahead_str
        .trim()
        .parse::<u64>()
        .map_err(|e| format!("Invalid rev-list count for `{br}`: {e}"))?;
    if ahead == 0 {
        return Ok(Vec::new());
    }

    let main_dirty = collect_dirty_paths(main_p)?;
    let prev_head = run_git_out(main_p, &["rev-parse", "HEAD"])?.trim().to_string();
    let branch_files_raw = run_git_out(main_p, &["diff", "--name-only", &format!("HEAD...{br}")])?;
    for path in branch_files_raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        if main_dirty.contains(path) {
            return Err(format!(
                "Refused merging `{br}`: main checkout has uncommitted local changes at `{path}`"
            ));
        }
    }

    let had_merge_head =
        run_git_out(main_p, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok();
    if let Err(err) = run_git_out(main_p, &["merge", "--no-ff", "--no-edit", br]) {
        let created_merge_head = !had_merge_head
            && run_git_out(main_p, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_ok();
        if created_merge_head {
            let _ = run_git_out(main_p, &["merge", "--abort"]);
        }
        return Err(format!("Merge conflict integrating `{br}`: {err}"));
    }

    let merged_raw = run_git_out(
        main_p,
        &["diff", "--name-only", &format!("{prev_head}...{br}")],
    )?;
    Ok(merged_raw
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect())
}

/// B2 (`orchestrationHostLifecycle.ts:386-411`): integrates a worker worktree into `main_cwd`
/// WITHOUT removing the worktree early, merging committed branch history first and then applying
/// uncommitted worker edits idempotently while refusing symlinks and dirty-path collisions.
/// Topic: orchestration worktree
pub fn integrate_worker_worktree(
    main_cwd: &str,
    worker_cwd: &str,
    branch: &str,
) -> Result<(Vec<String>, bool), String> {
    let main_p = Path::new(main_cwd);
    let worker_p = Path::new(worker_cwd);
    if !worker_p.is_dir() {
        return Ok((Vec::new(), true));
    }

    // Serialize git merges into `main_p` so parallel workers cannot collide on `.git/index.lock`.
    crate::projects::with_repo_merge_lock(main_p, || {
        let mut applied_files = merge_worker_branch_if_ahead(main_p, branch)?;
        for f in apply_uncommitted_worker_edits(main_p, worker_p)? {
            if !applied_files.iter().any(|x| x == &f) {
                applied_files.push(f);
            }
        }

        let already_applied = applied_files.is_empty();
        Ok((applied_files, already_applied))
    })
}

/// B3 (`orchestrationHostLifecycle.ts:441-493`): removes a worker worktree & deletes its
/// `mc/orch-*` git branch, honoring `only_if_unchanged` (including detached-HEAD commits and
/// surviving branches when the worktree folder is already gone) and failing closed on git errors.
/// Topic: orchestration worktree
pub fn cleanup_worker_worktree(
    main_cwd: &str,
    worker_cwd: &str,
    branch: Option<&str>,
    only_if_unchanged: bool,
) -> Result<bool, String> {
    let main_p = Path::new(main_cwd);
    let worker_p = Path::new(worker_cwd);
    let clean_branch = branch.map(str::trim).filter(|b| !b.is_empty());

    if only_if_unchanged {
        // Only run git cleanliness/ancestry checks when `worker_p` is an actual linked worktree
        // (contains a `.git` file/dir); unreferenced orphan directories have no git history to lose.
        if worker_p.is_dir() && worker_p.join(".git").exists() {
            let status_out = run_git_out(worker_p, &["status", "--porcelain", "-z", "-uall"])
                .map_err(|e| format!("Could not inspect worker worktree cleanliness: {e}"))?;
            if !status_out.is_empty() {
                return Ok(false);
            }
            let worker_head = run_git_out(worker_p, &["rev-parse", "HEAD"])
                .map_err(|e| format!("Could not inspect worker HEAD: {e}"))?;
            let worker_head = worker_head.trim();
            let head_ahead = run_git_out(
                main_p,
                &["rev-list", "--count", &format!("HEAD..{worker_head}")],
            )
            .map_err(|e| format!("Could not inspect worker HEAD ancestry: {e}"))?
            .trim()
            .parse::<u64>()
            .map_err(|e| format!("Invalid rev-list count for worker HEAD: {e}"))?;
            if head_ahead > 0 {
                return Ok(false);
            }
        }
        if let Some(b) = clean_branch {
            let exists = run_git_out(
                main_p,
                &["show-ref", "--verify", "--quiet", &format!("refs/heads/{b}")],
            )
            .is_ok();
            if exists {
                let branch_ahead =
                    run_git_out(main_p, &["rev-list", "--count", &format!("HEAD..{b}")])
                        .map_err(|e| format!("Could not inspect worker branch `{b}` ancestry: {e}"))?
                        .trim()
                        .parse::<u64>()
                        .map_err(|e| format!("Invalid rev-list count for `{b}`: {e}"))?;
                if branch_ahead > 0 {
                    return Ok(false);
                }
            }
        }
    }

    if worker_p.is_dir() {
        // Remove via git first; if git no longer tracks an orphaned `.incord/worktrees/mc-orch-*`
        // directory, fall back to direct removal + `git worktree prune` so stale dirs never linger.
        if crate::projects::remove_git_worktree(main_cwd, worker_cwd, true).is_err() {
            let norm = worker_cwd.replace('\\', "/").to_ascii_lowercase();
            if norm.contains("/.incord/worktrees/mc-orch-") {
                let _ = fs::remove_dir_all(worker_p);
            }
        }
        let _ = run_git_out(main_p, &["worktree", "prune"]);
    }
    if let Some(br) = clean_branch {
        // Only delete orchestrator-owned branches (`mc/orch-*`) and propagate failures.
        if br.starts_with("mc/orch-") {
            let exists = run_git_out(
                main_p,
                &["show-ref", "--verify", "--quiet", &format!("refs/heads/{br}")],
            )
            .is_ok();
            if exists {
                run_git_out(main_p, &["branch", "-D", br])?;
            }
        }
    }
    Ok(true)
}

/// Sweeps stale/merged `.incord/worktrees/mc-orch-*` folders under `main_cwd` that are not in
/// `active_work_cwds`, removing only worktrees with zero unmerged commits (or orphan dirs) and
/// running `git worktree prune`.
/// Topic: orchestration worktree
pub fn prune_stale_orch_worktrees(main_cwd: &str, active_work_cwds: &[String]) -> usize {
    let main_p = Path::new(main_cwd);
    let wt_root = main_p.join(".incord").join("worktrees");
    let Ok(entries) = fs::read_dir(&wt_root) else {
        return 0;
    };
    let active_norm: Vec<String> = active_work_cwds
        .iter()
        .map(|p| p.replace('\\', "/").trim_end_matches('/').to_ascii_lowercase())
        .collect();
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !path.is_dir() || !name.starts_with("mc-orch-") {
            continue;
        }
        let path_str = path.to_string_lossy().to_string();
        let norm = path_str.replace('\\', "/").trim_end_matches('/').to_ascii_lowercase();
        if active_norm.iter().any(|a| a == &norm) {
            continue;
        }
        let branch = format!("mc/{}", name.replacen("mc-orch-", "orch-", 1));
        if cleanup_worker_worktree(main_cwd, &path_str, Some(&branch), true).unwrap_or(false) {
            removed += 1;
        }
    }
    let _ = run_git_out(main_p, &["worktree", "prune"]);
    removed
}

/// M8 (`orchestrationPlan.ts` + `engineProposal.ts`): live `/v1/orch/models` ratings,
/// difficulty bars, and USD cost estimator.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct OrchModelRatingRow {
    pub agent: String,
    pub model: String,
    pub index: Option<f64>,
    pub price_in: Option<f64>,
    pub price_out: Option<f64>,
    pub efforts: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct OrchModelRatingsSnapshot {
    pub bar_simple: f64,
    pub bar_standard: f64,
    pub bar_hard: f64,
    pub rows: Vec<OrchModelRatingRow>,
}

pub fn fetch_orch_model_ratings() -> OrchModelRatingsSnapshot {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let Ok(v) = get_json(&client, &engine_api::orch::models(), tok.as_deref()) else {
        return OrchModelRatingsSnapshot::default();
    };
    let bar_simple = v.pointer("/bars/simple").and_then(Value::as_f64).unwrap_or(25.0);
    let bar_standard = v.pointer("/bars/standard").and_then(Value::as_f64).unwrap_or(50.0);
    let bar_hard = v.pointer("/bars/hard").and_then(Value::as_f64).unwrap_or(58.0);
    let rows = v
        .get("rows")
        .or_else(|| v.get("models"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|r| {
                    let agent = r.get("agent")?.as_str()?.trim().to_string();
                    let model = r.get("model")?.as_str()?.trim().to_string();
                    if agent.is_empty() || model.is_empty() {
                        return None;
                    }
                    let efforts = r
                        .get("efforts")
                        .and_then(Value::as_array)
                        .map(|ea| {
                            ea.iter()
                                .filter_map(|e| {
                                    e.as_str()
                                        .or_else(|| e.get("effort").and_then(Value::as_str))
                                        .map(String::from)
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(OrchModelRatingRow {
                        agent,
                        model,
                        index: r.get("index").and_then(Value::as_f64),
                        price_in: r.get("price_in").and_then(Value::as_f64),
                        price_out: r.get("price_out").and_then(Value::as_f64),
                        efforts,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    OrchModelRatingsSnapshot {
        bar_simple,
        bar_standard,
        bar_hard,
        rows,
    }
}

/// Blended USD cost estimate matching `orchestrationPlan.ts` (75% input / 25% output per 1M tokens).
pub fn estimate_task_usd_cost(tokens: u64, price_in: f64, price_out: f64) -> f64 {
    if tokens == 0 || (price_in <= 0.0 && price_out <= 0.0) {
        return 0.0;
    }
    let blended = price_in * 0.75 + price_out * 0.25;
    (tokens as f64 / 1_000_000.0) * blended
}

pub fn format_usd(usd: f64) -> String {
    if usd <= 0.0 {
        return "$0.00".into();
    }
    if usd < 0.01 {
        return "<$0.01".into();
    }
    if usd < 1.0 {
        return format!("${usd:.2}");
    }
    format!("${usd:.2}")
}

/// M10 (`goRefusal.ts:18-37`): formats a 400/409/422 Go refusal prompt handed back to the lead
/// so it repairs the proposal automatically instead of stalling on an error banner.
pub fn go_refused_prompt(error_message: &str) -> String {
    format!(
        "Watchman could not start this orchestration plan when the owner clicked Go:\n\
         > {}\n\n\
         Inspect the refusal reason above, fix the proposal (check task files, dependencies, worker models, or git state), and present an updated `<watchman_orchestration_plan>`.",
        error_message.trim()
    )
}

/// M13 (`remediationGuard.ts`): returns true when a remediation pass regressed verification
/// counts (more failures than before) so Watchman flags/rolls back instead of compounding harm.
pub fn should_rollback_remediation(before_failures: u32, after_failures: u32) -> bool {
    after_failures > before_failures
}

/// B8 (`engineOrchestrator.ts:525-530`): extracts the `<watchman_orchestration>...</watchman_orchestration>`
/// envelope from `approved.lead_prompt` so it can be appended to every subsequent owner turn on the active lead.
pub fn extract_lead_orchestration_envelope(lead_prompt: &str) -> Option<String> {
    let start = lead_prompt.find("<watchman_orchestration>")?;
    let end = lead_prompt[start..].find("</watchman_orchestration>")?;
    Some(lead_prompt[start..start + end + "</watchman_orchestration>".len()].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_orch_control_cli_quotes_spaces_and_appends_control() {
        assert_eq!(
            format_orch_control_cli(r"C:\Program Files\Watchman\watchman-cli.exe"),
            r#""C:\Program Files\Watchman\watchman-cli.exe" control"#
        );
        assert_eq!(
            format_orch_control_cli(r"D:\bin\watchman-cli.exe"),
            r"D:\bin\watchman-cli.exe control"
        );
        assert_eq!(
            format_orch_control_cli(r"D:\bin\watchman-cli.exe control"),
            r"D:\bin\watchman-cli.exe control"
        );
    }

    #[test]
    fn roles_v2_emits_only_builder_and_reader_with_name_and_model_settings() {
        let mut map = BTreeMap::new();
        map.insert(
            "agy:planner".into(),
            OrchRoleChoice {
                harness: "agy".into(),
                model: "gemini-4-neon".into(),
                effort: "high".into(),
                account_id: "acct-1".into(),
            },
        );
        map.insert(
            "agy:builder".into(),
            OrchRoleChoice {
                harness: "codex".into(),
                model: "gpt-5.6-terra".into(),
                effort: "medium".into(),
                account_id: "acct-2".into(),
            },
        );
        let roles = build_orch_roles_settings_v2(&map, "antigravity").unwrap();
        assert!(roles.get("planner").is_none());
        assert_eq!(roles["builder"]["harness"], "codex");
        assert_eq!(roles["builder"]["name"], "gpt-5.6-terra");
        assert_eq!(roles["builder"]["modelSettings"]["reasoningEffort"], "medium");
        assert!(roles["builder"].get("account_id").is_none());
    }

    #[test]
    fn proposed_task_preserves_camel_case_depends_on_and_model_settings() {
        let raw = json!({
            "id": "t1",
            "title": "Build UI",
            "prompt": "Build dashboard",
            "harness": "codex",
            "model": "gpt-5.6",
            "files": ["src/ui.rs"],
            "dependsOn": ["t0"],
            "modelSettings": { "reasoningEffort": "high" },
            "acceptance": ["renders cleanly"],
            "rules": ["no unsafe"]
        });
        let parsed = super::super::orchestrator::parse_orch_proposed_task(&raw);
        let wire = serde_json::to_value(&parsed).unwrap();
        assert_eq!(wire["dependsOn"], json!(["t0"]));
        assert!(wire.get("depends_on").is_none());
        assert_eq!(wire["modelSettings"]["reasoningEffort"], "high");
        assert_eq!(wire["acceptance"], json!(["renders cleanly"]));
        assert_eq!(wire["rules"], json!(["no unsafe"]));
        let choice = super::super::orchestrator::OrchChoice {
            harness: "codex".into(),
            model: "gpt-5.6".into(),
            name: Some("GPT-5.6".into()),
            near_limit: true,
        };
        assert_eq!(choice.to_wire_json()["nearLimit"], json!(true));
    }

    #[test]
    fn cost_envelope_and_remediation_helpers_work() {
        let usd = estimate_task_usd_cost(100_000, 2.0, 12.0);
        assert_eq!(format_usd(usd), "$0.45");
        assert_eq!(format_usd(0.002), "<$0.01");
        assert!(should_rollback_remediation(2, 4));
        assert!(!should_rollback_remediation(2, 1));
        let env = extract_lead_orchestration_envelope(
            "Lead intro\n<watchman_orchestration>run=r1</watchman_orchestration>\nGo!",
        );
        assert_eq!(
            env.as_deref(),
            Some("<watchman_orchestration>run=r1</watchman_orchestration>")
        );
    }

    /// Separate workers must each get their own isolated Git worktree inside `<project>/.incord/worktrees/`,
    /// keep the main checkout clean, integrate uncommitted worker edits cleanly, and tear down cleanly.
    /// Topic: tests
    #[test]
    fn separate_workers_create_isolated_worktrees_under_dot_incord_worktrees() {
        let base = std::env::temp_dir().join(format!(
            "watchman-orch-wt-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&base).unwrap();
        let base_str = base.to_string_lossy().to_string();
        run_git_out(&base, &["init", "-q"]).unwrap();
        run_git_out(&base, &["config", "user.name", "Watchman Test"]).unwrap();
        run_git_out(&base, &["config", "user.email", "test@watchman.local"]).unwrap();
        fs::write(base.join("README.md"), "# Demo\n").unwrap();
        run_git_out(&base, &["add", "-A"]).unwrap();
        run_git_out(&base, &["commit", "-q", "-m", "initial"]).unwrap();

        let wt1 = crate::projects::create_git_worktree(&base_str, "mc/orch-t1-1", "HEAD", false)
            .expect("worker 1 worktree");
        let wt2 = crate::projects::create_git_worktree(&base_str, "mc/orch-t2-2", "HEAD", false)
            .expect("worker 2 worktree");

        let norm1 = wt1.path.replace('\\', "/");
        let norm2 = wt2.path.replace('\\', "/");
        assert!(
            norm1.contains("/.incord/worktrees/"),
            "worker 1 worktree must live under .incord/worktrees/: {norm1}"
        );
        assert!(
            norm2.contains("/.incord/worktrees/"),
            "worker 2 worktree must live under .incord/worktrees/: {norm2}"
        );
        assert_ne!(norm1, norm2, "separate workers must have distinct worktrees");

        // Write independent uncommitted files into each worker's isolated worktree.
        fs::write(Path::new(&wt1.path).join("worker1.rs"), "pub fn w1() -> i32 { 1 }\n").unwrap();
        fs::write(Path::new(&wt2.path).join("worker2.rs"), "pub fn w2() -> i32 { 2 }\n").unwrap();
        assert!(!Path::new(&wt1.path).join("worker2.rs").exists());
        assert!(!Path::new(&wt2.path).join("worker1.rs").exists());
        assert!(
            run_git_out(&base, &["status", "--porcelain"])
                .unwrap()
                .trim()
                .is_empty(),
            "main checkout must remain clean while workers edit inside .incord/worktrees/"
        );

        // Integrate both uncommitted worker worktrees into main and clean both up.
        let (f1, already1) = integrate_worker_worktree(&base_str, &wt1.path, &wt1.branch).unwrap();
        let (f2, already2) = integrate_worker_worktree(&base_str, &wt2.path, &wt2.branch).unwrap();
        assert!(!already1 && f1.iter().any(|f| f == "worker1.rs"));
        assert!(!already2 && f2.iter().any(|f| f == "worker2.rs"));
        assert!(base.join("worker1.rs").is_file());
        assert!(base.join("worker2.rs").is_file());

        // Integrating the same uncommitted worker worktree a second time must be idempotent.
        let (f1_again, already1_again) =
            integrate_worker_worktree(&base_str, &wt1.path, &wt1.branch).unwrap();
        assert!(already1_again && f1_again.is_empty());

        assert!(cleanup_worker_worktree(&base_str, &wt1.path, Some(&wt1.branch), false).unwrap());
        assert!(cleanup_worker_worktree(&base_str, &wt2.path, Some(&wt2.branch), false).unwrap());
        assert!(!Path::new(&wt1.path).exists());
        assert!(!Path::new(&wt2.path).exists());
        let _ = fs::remove_dir_all(&base);
    }

    /// Verifies NUL-delimited porcelain parsing handles renames and `..` inside filenames safely.
    /// Topic: tests
    #[test]
    fn porcelain_z_handles_renames_and_dotted_route_names() {
        assert!(is_safe_rel_path("app/[...slug]/page.tsx"));
        assert!(is_safe_rel_path("foo..bar.json"));
        assert!(!is_safe_rel_path("../escape.txt"));
        assert!(!is_safe_rel_path("a/../b.txt"));
        let raw = "R  src/new_name.rs\0src/old_name.rs\0?? app/[...slug]/page.tsx\0";
        let ops = parse_porcelain_z_ops(raw, Path::new(".")).expect("parse porcelain -z");
        assert_eq!(ops.len(), 2);
        assert_eq!(ops[0].rel, "src/new_name.rs");
        assert_eq!(ops[0].old_rel.as_deref(), Some("src/old_name.rs"));
        assert_eq!(ops[1].rel, "app/[...slug]/page.tsx");
        assert!(ops[1].old_rel.is_none());
    }

    /// Verifies `prune_stale_orch_worktrees` removes orphan/merged `mc-orch-*` directories
    /// while preserving explicitly active worker worktrees.
    /// Topic: tests
    #[test]
    fn prune_stale_orch_worktrees_removes_orphans_and_keeps_active() {
        let base = std::env::temp_dir().join(format!(
            "watchman-orch-prune-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let wt_root = base.join(".incord").join("worktrees");
        fs::create_dir_all(&wt_root).unwrap();
        run_git_out(&base, &["init", "-q"]).unwrap();
        run_git_out(&base, &["config", "user.name", "Watchman Test"]).unwrap();
        run_git_out(&base, &["config", "user.email", "test@watchman.local"]).unwrap();
        fs::write(base.join("README.md"), "# Demo\n").unwrap();
        run_git_out(&base, &["add", "-A"]).unwrap();
        run_git_out(&base, &["commit", "-q", "-m", "initial"]).unwrap();

        let orphan = wt_root.join("mc-orch-old-orphan-1");
        let active = wt_root.join("mc-orch-live-active-2");
        fs::create_dir_all(&orphan).unwrap();
        fs::create_dir_all(&active).unwrap();
        fs::write(orphan.join("stale.txt"), "old").unwrap();
        fs::write(active.join("live.txt"), "live").unwrap();

        let removed = prune_stale_orch_worktrees(
            &base.to_string_lossy(),
            &[active.to_string_lossy().to_string()],
        );
        assert_eq!(removed, 1);
        assert!(!orphan.exists(), "orphan mc-orch-* dir must be pruned");
        assert!(active.exists(), "active mc-orch-* dir must be preserved");
        let _ = fs::remove_dir_all(&base);
    }
}
