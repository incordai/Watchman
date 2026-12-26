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

/// B2 (`orchestrationHostLifecycle.ts:386-411`): integrates a worker worktree into `main_cwd`
/// WITHOUT removing the worktree early, supporting BOTH uncommitted dirty worker edits AND
/// committed branch changes, returning `(applied_files, already_applied)`.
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

    let porcelain = run_git_out(worker_p, &["status", "--porcelain"]).unwrap_or_default();
    let mut applied_files: Vec<String> = Vec::new();

    // 1. Copy/apply any uncommitted dirty edits (modified, added, untracked, or deleted) directly
    //    into `main_cwd` so workers that edit without committing still integrate cleanly!
    for line in porcelain.lines() {
        if line.len() < 4 {
            continue;
        }
        let status = &line[..2];
        let raw_path = line[3..].trim();
        let rel = raw_path
            .rsplit(" -> ")
            .next()
            .unwrap_or(raw_path)
            .trim_matches('"');
        if rel.is_empty() || rel.contains("..") {
            continue;
        }
        let src = worker_p.join(rel);
        let dst = main_p.join(rel);
        if status.contains('D') && !src.exists() {
            if dst.is_file() {
                let _ = fs::remove_file(&dst);
            }
            applied_files.push(rel.to_string());
        } else if src.is_file() {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating dir for `{rel}`: {e}"))?;
            }
            fs::copy(&src, &dst)
                .map_err(|e| format!("Failed applying worker file `{rel}`: {e}"))?;
            applied_files.push(rel.to_string());
        }
    }

    // 2. If the worker also committed changes on `branch` ahead of `main_cwd`, merge cleanly
    //    WITHOUT removing the worktree (engine `cleanup` intent handles removal).
    if !branch.trim().is_empty() {
        let ahead = run_git_out(main_p, &["rev-list", "--count", &format!("HEAD..{branch}")])
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0);
        if ahead > 0 {
            let diff_names = run_git_out(main_p, &["diff", "--name-only", &format!("HEAD..{branch}")])
                .unwrap_or_default();
            run_git_out(main_p, &["merge", "--no-ff", "--no-edit", branch])
                .map_err(|e| format!("Merge conflict integrating `{branch}`: {e}"))?;
            for f in diff_names.lines().map(str::trim).filter(|s| !s.is_empty()) {
                if !applied_files.iter().any(|x| x == f) {
                    applied_files.push(f.to_string());
                }
            }
        }
    }

    let already_applied = applied_files.is_empty();
    Ok((applied_files, already_applied))
}

/// B3 (`orchestrationHostLifecycle.ts:441-493`): removes a worker worktree & deletes its
/// `mc/orch-*` git branch, honoring `only_if_unchanged` so unreviewed work is NEVER silently wiped.
/// Returns `Ok(true)` if cleaned, `Ok(false)` if preserved because unreviewed changes remain.
pub fn cleanup_worker_worktree(
    main_cwd: &str,
    worker_cwd: &str,
    branch: Option<&str>,
    only_if_unchanged: bool,
) -> Result<bool, String> {
    let main_p = Path::new(main_cwd);
    let worker_p = Path::new(worker_cwd);

    if only_if_unchanged && worker_p.is_dir() {
        let dirty = !run_git_out(worker_p, &["status", "--porcelain"])
            .unwrap_or_default()
            .trim()
            .is_empty();
        let ahead = branch
            .filter(|b| !b.trim().is_empty())
            .and_then(|b| {
                run_git_out(main_p, &["rev-list", "--count", &format!("HEAD..{b}")])
                    .ok()
                    .and_then(|s| s.trim().parse::<u64>().ok())
            })
            .unwrap_or(0);
        if dirty || ahead > 0 {
            return Ok(false);
        }
    }

    if worker_p.is_dir() {
        let _ = crate::projects::remove_git_worktree(main_cwd, worker_cwd, true);
    }
    if let Some(br) = branch.map(str::trim).filter(|s| !s.is_empty()) {
        // Only delete orchestrator-owned branches (`mc/orch-*`)
        if br.starts_with("mc/orch-") {
            let _ = run_git_out(main_p, &["branch", "-D", br]);
        }
    }
    Ok(true)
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
}
