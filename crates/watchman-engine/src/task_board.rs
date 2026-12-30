//! 1:1 Pure-Rust port of `D:\Projects\watchman\src\features\tasks\model\taskBoard.ts`:
//! Live HTTP Task Blackboard client over `engine_api::memory::task*` (`inmem :9180`),
//! full typed snapshot parser (State, Scratchpad, Handoffs, Real Functional Tests, Gates,
//! Reviews, Trace), Repo Map refresh, and `<task_blackboard>` structured handoff formatter.

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

pub const SCRATCHPAD_KINDS: [&str; 5] = ["note", "fact", "decision", "command", "blocker"];

/// Summary row for a Task Blackboard or orchestration run displayed in the Task Board picker.
/// Topic: task board
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskBoardSummary {
    pub task_id: String,
    pub title: String,
    pub stage: String,
    pub status: String,
    pub iteration: u32,
    pub max_iterations: u32,
    pub cost_usd: f64,
    pub max_cost_usd: f64,
    pub active_agent: Option<String>,
    pub active_account: Option<String>,
    pub updated_at: Option<String>,
    // True when this entry came from `/v1/orch/runs` without a separate `/v1/memory/tasks` record
    // so the drawer fetches `/v1/orch/runs/{id}` directly without triggering a noisy HTTP 404.
    #[serde(default)]
    pub is_orch_only: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskBoardState {
    pub task_id: String,
    pub title: String,
    pub goal: Option<String>,
    pub project_id: Option<String>,
    pub project_root: Option<String>,
    pub lead_agent: Option<String>,
    pub lead_account: Option<String>,
    pub lead_session_id: Option<String>,
    pub orchestrator_run_id: Option<String>,
    pub stage: String,
    pub status: String,
    pub iteration: u32,
    pub max_iterations: u32,
    pub cost_usd: f64,
    pub max_cost_usd: f64,
    pub repeated_failures: u32,
    pub active_agent: Option<String>,
    pub active_account: Option<String>,
    pub implementer_agent: Option<String>,
    pub implementer_account: Option<String>,
    pub updated_at: Option<String>,
    pub created_at: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskScratchpadEntry {
    pub id: Option<String>,
    pub ts: Option<String>,
    pub agent: String,
    pub account: Option<String>,
    pub kind: String,
    pub body: String,
    pub refs: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskHandoff {
    pub id: Option<String>,
    pub ts: Option<String>,
    pub from_agent: String,
    pub from_account: Option<String>,
    pub to_agent: String,
    pub to_account: Option<String>,
    pub worktree_path: Option<String>,
    pub status: Option<String>,
    pub facts: Vec<String>,
    pub evidence: Vec<String>,
    pub files_touched: Vec<String>,
    pub uncertainties: Vec<String>,
    pub requested_next_action: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskReview {
    pub id: Option<String>,
    pub ts: Option<String>,
    pub reviewer_agent: String,
    pub reviewer_account: Option<String>,
    pub verdict: String,
    pub score: f64,
    pub blocking_issues: Vec<String>,
    pub non_blocking_issues: Vec<String>,
    pub evidence_checked: Vec<String>,
    pub recommended_next_step: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskGateResult {
    pub id: Option<String>,
    pub ts: Option<String>,
    pub agent: Option<String>,
    pub account: Option<String>,
    pub passed: bool,
    pub observed_test_count: Option<u32>,
    pub violations: Vec<String>,
    pub summary: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskTraceEvent {
    pub ts: Option<String>,
    pub event: String,
    pub agent: Option<String>,
    pub account: Option<String>,
    pub model: Option<String>,
    pub latency_ms: Option<u64>,
    pub tokens: Option<u64>,
    pub cost_usd: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RealTestSpec {
    pub id: String,
    pub title: String,
    pub target_component: String,
    pub command: String,
    pub expected_behavior: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RealTestResult {
    pub test_id: String,
    pub command: String,
    pub exit_code: i32,
    pub passed: bool,
    pub observed_output: String,
    pub tested_by_agent: String,
    pub tested_by_account: Option<String>,
    pub ran_at: Option<String>,
}

/// Rich per-worker subtask view displayed directly on the Task Board Overview & Workers panels
/// (title, live status, assigned harness/model, scoped files, required test command, acceptance
/// checklist, and latest output/error).
/// Topic: task board
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskBoardWorkerItem {
    pub task_id: String,
    pub title: String,
    pub status: String,
    pub accepted: bool,
    pub harness: String,
    pub model: String,
    pub prompt: String,
    pub test: Option<String>,
    pub acceptance: Vec<String>,
    pub files: Vec<String>,
    pub result: String,
    pub error: Option<String>,
    pub updated_at: Option<String>,
}

/// Complete typed Task Blackboard snapshot combining task state, plan, acceptance criteria,
/// live worker subtasks, scratchpad, handoffs, real tests, gates, reviews, and trace events.
/// Topic: task board
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct TaskBoardSnapshot {
    pub state: TaskBoardState,
    pub plan: Option<String>,
    // Acceptance criteria defined on the task blackboard or aggregated from orchestration workers.
    #[serde(default)]
    pub acceptance: Vec<String>,
    // Live orchestration worker subtasks (populated from `/v1/orch/runs/{id}` when linked).
    #[serde(default)]
    pub worker_tasks: Vec<TaskBoardWorkerItem>,
    pub scratchpad_tail: Vec<TaskScratchpadEntry>,
    pub handoffs: Vec<TaskHandoff>,
    pub reviews: Vec<TaskReview>,
    pub recent_trace: Vec<TaskTraceEvent>,
    pub gates: Vec<TaskGateResult>,
    pub real_tests: Vec<RealTestSpec>,
    pub test_results: Vec<RealTestResult>,
    pub repo_map_exists: bool,
    pub next_step: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct TaskBoardListResult {
    pub tasks: Vec<TaskBoardSummary>,
    pub next_step: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub struct RepoMapResult {
    pub ok: bool,
    pub path: Option<String>,
    pub lines: u32,
    pub next_step: Option<String>,
    pub error: Option<String>,
}

fn opt_str(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| match x {
            Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        })
}

fn str_or(v: &Value, key: &str, fallback: &str) -> String {
    opt_str(v, key).unwrap_or_else(|| fallback.to_string())
}

fn str_list(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_task_state(v: &Value) -> Option<TaskBoardState> {
    let task_id = opt_str(v, "task_id").or_else(|| opt_str(v, "id"))?;
    Some(TaskBoardState {
        title: str_or(v, "title", &task_id),
        task_id,
        goal: opt_str(v, "goal"),
        project_id: opt_str(v, "project_id"),
        project_root: opt_str(v, "project_root"),
        lead_agent: opt_str(v, "lead_agent"),
        lead_account: opt_str(v, "lead_account"),
        lead_session_id: opt_str(v, "lead_session_id"),
        orchestrator_run_id: opt_str(v, "orchestrator_run_id"),
        stage: str_or(v, "stage", "plan"),
        status: str_or(v, "status", "active"),
        iteration: v.get("iteration").and_then(Value::as_u64).unwrap_or(0) as u32,
        max_iterations: v.get("max_iterations").and_then(Value::as_u64).unwrap_or(0) as u32,
        cost_usd: v.get("cost_usd").and_then(Value::as_f64).unwrap_or(0.0),
        max_cost_usd: v.get("max_cost_usd").and_then(Value::as_f64).unwrap_or(0.0),
        repeated_failures: v
            .get("repeated_failures")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        active_agent: opt_str(v, "active_agent"),
        active_account: opt_str(v, "active_account"),
        implementer_agent: opt_str(v, "last_implementer_agent")
            .or_else(|| opt_str(v, "implementer_agent")),
        implementer_account: opt_str(v, "last_implementer_account")
            .or_else(|| opt_str(v, "implementer_account")),
        updated_at: opt_str(v, "updated_at"),
        created_at: opt_str(v, "created_at"),
    })
}

/// Parses an `inmem` Task Blackboard JSON payload into a typed [`TaskBoardSnapshot`].
/// Topic: task board
pub fn parse_task_snapshot(v: &Value) -> Option<TaskBoardSnapshot> {
    let state = parse_task_state(v.get("state").unwrap_or(v))?;

    let scratchpad_tail = v
        .get("scratchpad_tail")
        .or_else(|| v.get("scratchpad"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let body = opt_str(item, "body")?;
                    Some(TaskScratchpadEntry {
                        id: opt_str(item, "id"),
                        ts: opt_str(item, "ts"),
                        agent: str_or(item, "agent", "agent"),
                        account: opt_str(item, "account"),
                        kind: str_or(item, "kind", "note"),
                        body,
                        refs: str_list(item, "refs"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let handoffs = v
        .get("handoffs")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|item| TaskHandoff {
                    id: opt_str(item, "id"),
                    ts: opt_str(item, "ts").or_else(|| opt_str(item, "created_at")),
                    from_agent: str_or(item, "from_agent", "agent"),
                    from_account: opt_str(item, "from_account"),
                    to_agent: str_or(item, "to_agent", "agent"),
                    to_account: opt_str(item, "to_account"),
                    worktree_path: opt_str(item, "worktree_path"),
                    status: opt_str(item, "status"),
                    facts: str_list(item, "facts"),
                    evidence: str_list(item, "evidence"),
                    files_touched: str_list(item, "files_touched"),
                    uncertainties: str_list(item, "uncertainties"),
                    requested_next_action: str_or(item, "requested_next_action", ""),
                })
                .collect()
        })
        .unwrap_or_default();

    let reviews = v
        .get("reviews")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|item| TaskReview {
                    id: opt_str(item, "id"),
                    ts: opt_str(item, "ts").or_else(|| opt_str(item, "created_at")),
                    reviewer_agent: str_or(item, "reviewer_agent", "reviewer"),
                    reviewer_account: opt_str(item, "reviewer_account"),
                    verdict: str_or(item, "verdict", "pending"),
                    score: item.get("score").and_then(Value::as_f64).unwrap_or(0.0),
                    blocking_issues: str_list(item, "blocking_issues"),
                    non_blocking_issues: str_list(item, "non_blocking_issues"),
                    evidence_checked: str_list(item, "evidence_checked"),
                    recommended_next_step: opt_str(item, "recommended_next_step"),
                })
                .collect()
        })
        .unwrap_or_default();

    let gates = v
        .get("gates")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|item| TaskGateResult {
                    id: opt_str(item, "id"),
                    ts: opt_str(item, "ts"),
                    agent: opt_str(item, "agent"),
                    account: opt_str(item, "account"),
                    passed: item.get("passed").and_then(Value::as_bool).unwrap_or(false),
                    observed_test_count: item
                        .get("observed_test_count")
                        .and_then(Value::as_u64)
                        .map(|n| n as u32),
                    violations: str_list(item, "violations"),
                    summary: opt_str(item, "summary"),
                })
                .collect()
        })
        .unwrap_or_default();

    let recent_trace = v
        .get("recent_trace")
        .or_else(|| v.get("trace"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|item| TaskTraceEvent {
                    ts: opt_str(item, "ts"),
                    event: str_or(item, "event", "event"),
                    agent: opt_str(item, "agent"),
                    account: opt_str(item, "account"),
                    model: opt_str(item, "model"),
                    latency_ms: item.get("latency_ms").and_then(Value::as_u64),
                    tokens: item.get("tokens").and_then(Value::as_u64),
                    cost_usd: item.get("cost_usd").and_then(Value::as_f64),
                })
                .collect()
        })
        .unwrap_or_default();

    let real_tests = v
        .get("real_tests")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = opt_str(item, "id")?;
                    Some(RealTestSpec {
                        title: str_or(item, "title", &id),
                        id,
                        target_component: str_or(item, "target_component", ""),
                        command: str_or(item, "command", ""),
                        expected_behavior: str_or(item, "expected_behavior", ""),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let test_results = v
        .get("test_results")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let test_id = opt_str(item, "test_id")?;
                    Some(RealTestResult {
                        test_id,
                        command: str_or(item, "command", ""),
                        exit_code: item.get("exit_code").and_then(Value::as_i64).unwrap_or(0) as i32,
                        passed: item.get("passed").and_then(Value::as_bool).unwrap_or(false),
                        observed_output: str_or(item, "observed_output", ""),
                        tested_by_agent: str_or(item, "tested_by_agent", "agent"),
                        tested_by_account: opt_str(item, "tested_by_account"),
                        ran_at: opt_str(item, "ran_at"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    // Parse acceptance criteria from either top-level `acceptance` or `state.acceptance`.
    let acceptance = {
        let top = str_list(v, "acceptance");
        if !top.is_empty() {
            top
        } else {
            v.get("state")
                .map(|st| str_list(st, "acceptance"))
                .unwrap_or_default()
        }
    };
    Some(TaskBoardSnapshot {
        state,
        plan: opt_str(v, "plan"),
        acceptance,
        worker_tasks: Vec::new(),
        scratchpad_tail,
        handoffs,
        reviews,
        recent_trace,
        gates,
        real_tests,
        test_results,
        repo_map_exists: v
            .get("repo_map_exists")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        next_step: opt_str(v, "next_step"),
    })
}

/// `GET /memory/tasks?cwd=<path>`.
pub fn list_task_boards(cwd: &str) -> TaskBoardListResult {
    if cwd.trim().is_empty() {
        return TaskBoardListResult {
            tasks: Vec::new(),
            next_step: Some("Open or select a project workspace to view its task blackboard.".into()),
            error: None,
        };
    }
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    match get_json(&client, &engine_api::memory::tasks(cwd), tok.as_deref()) {
        Ok(v) => {
            let arr = v
                .get("tasks")
                .and_then(Value::as_array)
                .or_else(|| v.as_array());
            let mut tasks = Vec::new();
            if let Some(items) = arr {
                for item in items {
                    let Some(task_id) = opt_str(item, "task_id").or_else(|| opt_str(item, "id"))
                    else {
                        continue;
                    };
                    tasks.push(TaskBoardSummary {
                        title: str_or(item, "title", &task_id),
                        task_id,
                        stage: str_or(item, "stage", "plan"),
                        status: str_or(item, "status", "active"),
                        iteration: item.get("iteration").and_then(Value::as_u64).unwrap_or(0)
                            as u32,
                        max_iterations: item
                            .get("max_iterations")
                            .and_then(Value::as_u64)
                            .unwrap_or(0) as u32,
                        cost_usd: item.get("cost_usd").and_then(Value::as_f64).unwrap_or(0.0),
                        max_cost_usd: item
                            .get("max_cost_usd")
                            .and_then(Value::as_f64)
                            .unwrap_or(0.0),
                        active_agent: opt_str(item, "active_agent"),
                        active_account: opt_str(item, "active_account"),
                        updated_at: opt_str(item, "updated_at"),
                        is_orch_only: false,
                    });
                }
            }
            // Also merge live/recent Orchestration Runs (`/v1/orch/runs?cwd=...`) that do not yet
            // have an explicit `/v1/memory/tasks` blackboard entry so the Task Board dropdown
            // never shows "No tasks yet" and never duplicates an already-mirrored run.
            if let Ok(runs_v) = get_json(&client, &engine_api::orch::runs(cwd), tok.as_deref()) {
                let runs_arr = runs_v
                    .get("runs")
                    .and_then(Value::as_array)
                    .or_else(|| runs_v.as_array());
                if let Some(runs) = runs_arr {
                    for run in runs {
                        let Some(rid) = opt_str(run, "run_id").or_else(|| opt_str(run, "id")) else {
                            continue;
                        };
                        let rtitle = str_or(run, "title", &rid);
                        let st = str_or(run, "status", "active");
                        let terminal = matches!(
                            st.as_str(),
                            "finished" | "completed" | "done" | "stopped" | "cancelled" | "failed"
                        );
                        // Reconcile mirrored `/v1/memory/tasks` rows whose orch run already finished
                        // or stopped so old runs never stay stuck as `active` on the Task Board.
                        if let Some(existing) = tasks.iter_mut().find(|t| t.task_id == rid) {
                            if terminal && existing.status == "active" {
                                existing.status = if matches!(st.as_str(), "finished" | "completed" | "done") {
                                    "done".to_string()
                                } else {
                                    st.clone()
                                };
                                existing.stage = "done".to_string();
                                let heal_id = rid.clone();
                                let heal_cwd = cwd.to_string();
                                std::thread::spawn(move || {
                                    let c = client_with_timeout(4_000);
                                    let t = read_owner_token();
                                    let _ = post_json(
                                        &c,
                                        &engine_api::memory::task_state(&heal_id),
                                        json!({ "cwd": heal_cwd, "status": "done", "stage": "done" }),
                                        t.as_deref(),
                                    );
                                });
                            }
                            continue;
                        }
                        if tasks
                            .iter()
                            .any(|t| t.title.eq_ignore_ascii_case(&rtitle) && t.status == st)
                        {
                            continue;
                        }
                        // Never mark stopped/cancelled/failed orch runs as `escalated`: that
                        // stage is reserved for real memory-task approval gates.
                        let stage = match st.as_str() {
                            "completed" | "done" => "done",
                            "stopped" | "cancelled" => "stopped",
                            "failed" => "failed",
                            _ => "implement",
                        };
                        tasks.push(TaskBoardSummary {
                            title: rtitle,
                            task_id: rid,
                            stage: stage.to_string(),
                            status: st,
                            iteration: run
                                .get("tasks")
                                .and_then(Value::as_array)
                                .map(|a| a.len() as u32)
                                .unwrap_or(0),
                            max_iterations: 0,
                            cost_usd: 0.0,
                            max_cost_usd: 0.0,
                            active_agent: opt_str(run, "lead_harness"),
                            active_account: None,
                            updated_at: opt_str(run, "updated_at").or_else(|| opt_str(run, "created_at")),
                            is_orch_only: true,
                        });
                    }
                }
            }
            // Prioritize active/waiting tasks ahead of stopped/completed historical runs so
            // opening the Task Drawer selects live work first.
            tasks.sort_by_key(|t| match t.status.as_str() {
                "active" | "running" | "waiting_approval" => 0u8,
                "paused" | "escalated" => 1u8,
                _ => 2u8,
            });
            TaskBoardListResult {
                tasks,
                next_step: opt_str(&v, "next_step"),
                error: None,
            }
        }
        Err(e) => TaskBoardListResult {
            tasks: Vec::new(),
            next_step: Some(
                "Verify the local Incord memory engine is running and click Refresh to retry."
                    .into(),
            ),
            error: Some(e),
        },
    }
}

/// Parses worker tasks, required tests, and acceptance criteria from an `/v1/orch/runs/{id}` JSON object.
/// Topic: task board
fn extract_orch_run_workers_and_tests(
    run: &Value,
) -> (
    Vec<TaskBoardWorkerItem>,
    Vec<RealTestSpec>,
    Vec<RealTestResult>,
    Vec<String>,
) {
    let mut workers = Vec::new();
    let mut specs = Vec::new();
    let mut results = Vec::new();
    let mut acceptance = Vec::new();
    if let Some(arr) = run.get("tasks").and_then(Value::as_array) {
        for item in arr {
            let tid = str_or(item, "task_id", "task");
            let ttitle = str_or(item, "title", &tid);
            let tst = str_or(item, "status", "queued");
            let accepted = item.get("accepted").and_then(Value::as_bool).unwrap_or(false);
            let harness = str_or(item, "harness", "worker");
            let model = str_or(item, "model", "");
            let prompt = str_or(item, "prompt", "");
            let test_cmd = opt_str(item, "test");
            let acc = str_list(item, "acceptance");
            let files = str_list(item, "files");
            let result = str_or(item, "result", "");
            let err_txt = opt_str(item, "error");
            let updated_at = opt_str(item, "updated_at");

            for a in &acc {
                if !acceptance.contains(a) {
                    acceptance.push(a.clone());
                }
            }
            if let Some(ref cmd) = test_cmd {
                let spec_id = format!("worker-test-{tid}");
                specs.push(RealTestSpec {
                    id: spec_id.clone(),
                    title: format!("{ttitle} — required test"),
                    target_component: files.first().cloned().unwrap_or_default(),
                    command: cmd.clone(),
                    expected_behavior: acc.first().cloned().unwrap_or_else(|| "Exit 0 with real proof".into()),
                });
                if matches!(tst.as_str(), "completed" | "done" | "accepted" | "merged" | "failed") {
                    let passed = accepted || matches!(tst.as_str(), "completed" | "done" | "accepted" | "merged");
                    results.push(RealTestResult {
                        test_id: spec_id,
                        command: cmd.clone(),
                        exit_code: if passed { 0 } else { 1 },
                        passed,
                        observed_output: if !result.is_empty() {
                            result.chars().take(280).collect()
                        } else {
                            err_txt.clone().unwrap_or_default()
                        },
                        tested_by_agent: harness.clone(),
                        tested_by_account: (!model.is_empty()).then_some(model.clone()),
                        ran_at: updated_at.clone(),
                    });
                }
            }
            workers.push(TaskBoardWorkerItem {
                task_id: tid,
                title: ttitle,
                status: tst,
                accepted,
                harness,
                model,
                prompt,
                test: test_cmd,
                acceptance: acc,
                files,
                result,
                error: err_txt,
                updated_at,
            });
        }
    }
    (workers, specs, results, acceptance)
}

/// Synthesizes a full, rich [`TaskBoardSnapshot`] (Goal, Workers, Tests, Acceptance, Scratchpad, Trace)
/// directly from an `/v1/orch/runs/{id}` JSON payload.
/// Topic: task board
fn synthesize_snapshot_from_orch_run(cwd: &str, task_id: &str, rv: &Value) -> TaskBoardSnapshot {
    let run = rv.get("run").unwrap_or(rv);
    let rid = opt_str(run, "run_id")
        .or_else(|| opt_str(run, "id"))
        .unwrap_or_else(|| task_id.to_string());
    let status = str_or(run, "status", "active");
    let stage = match status.as_str() {
        "completed" | "done" => "done",
        "stopped" | "cancelled" => "stopped",
        "failed" => "failed",
        _ => "implement",
    };
    let (worker_tasks, real_tests, test_results, acceptance) =
        extract_orch_run_workers_and_tests(run);
    let mut scratchpad_tail = Vec::new();
    let mut recent_trace = Vec::new();
    let mut done_count = 0u32;
    let total_count = worker_tasks.len() as u32;
    for w in &worker_tasks {
        if w.accepted || matches!(w.status.as_str(), "completed" | "done" | "accepted" | "merged") {
            done_count = done_count.saturating_add(1);
        }
        let body = if let Some(ref e) = w.error {
            format!("[{}] {} — {e}", w.status, w.title)
        } else if !w.result.is_empty() {
            let short: String = w.result.trim().chars().take(240).collect();
            format!("[{}] {} — {short}", w.status, w.title)
        } else {
            format!("[{}] {} ({} · {})", w.status, w.title, w.harness, w.model)
        };
        scratchpad_tail.push(TaskScratchpadEntry {
            id: Some(w.task_id.clone()),
            ts: w.updated_at.clone(),
            agent: w.harness.clone(),
            account: (!w.model.is_empty()).then_some(w.model.clone()),
            kind: if w.status == "failed" { "blocker".into() } else { "fact".into() },
            body,
            refs: w.files.clone(),
        });
        recent_trace.push(TaskTraceEvent {
            ts: w.updated_at.clone(),
            event: format!("{}: {}", w.status, w.title),
            agent: Some(w.harness.clone()),
            account: None,
            model: (!w.model.is_empty()).then_some(w.model.clone()),
            latency_ms: None,
            tokens: None,
            cost_usd: None,
        });
    }
    let state = TaskBoardState {
        task_id: rid.clone(),
        title: str_or(run, "title", &rid),
        goal: opt_str(run, "goal")
            .or_else(|| opt_str(run, "request"))
            .or_else(|| opt_str(run, "summary")),
        project_id: None,
        project_root: Some(cwd.to_string()),
        lead_agent: opt_str(run, "lead_harness"),
        lead_account: opt_str(run, "lead_model"),
        lead_session_id: opt_str(run, "lead_session_id"),
        orchestrator_run_id: Some(rid),
        stage: stage.to_string(),
        status,
        iteration: done_count,
        max_iterations: total_count,
        cost_usd: 0.0,
        max_cost_usd: 0.0,
        repeated_failures: worker_tasks.iter().filter(|w| w.status == "failed").count() as u32,
        active_agent: opt_str(run, "lead_harness"),
        active_account: opt_str(run, "lead_model"),
        implementer_agent: None,
        implementer_account: None,
        updated_at: opt_str(run, "updated_at"),
        created_at: opt_str(run, "created_at"),
    };
    TaskBoardSnapshot {
        state,
        plan: opt_str(run, "summary").or_else(|| opt_str(run, "plan")),
        acceptance,
        worker_tasks,
        scratchpad_tail,
        handoffs: Vec::new(),
        reviews: Vec::new(),
        recent_trace,
        gates: Vec::new(),
        real_tests,
        test_results,
        repo_map_exists: false,
        next_step: Some("Live orchestration run mirrored onto the Task Board.".into()),
    }
}

/// Fetches a full [`TaskBoardSnapshot`] while respecting `is_orch_only` so orchestration-only runs
/// query `/v1/orch/runs/{id}` directly without generating a spurious HTTP 404 on `/v1/memory/tasks/{id}`,
/// and enriches linked memory tasks with live orchestration worker subtasks, tests, and acceptance checks.
/// Topic: task board
pub fn get_task_board_with_hint(
    cwd: &str,
    task_id: &str,
    is_orch_only: bool,
) -> Option<TaskBoardSnapshot> {
    if cwd.trim().is_empty() || task_id.trim().is_empty() {
        return None;
    }
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    if is_orch_only
        && let Ok(rv) = get_json(&client, &engine_api::orch::run(task_id, cwd), tok.as_deref())
    {
        return Some(synthesize_snapshot_from_orch_run(cwd, task_id, &rv));
    }
    if let Ok(v) = get_json(&client, &engine_api::memory::task(task_id, cwd), tok.as_deref())
        && let Some(mut snap) = parse_task_snapshot(&v)
    {
        // Enrich memory tasks linked to an orchestration run with live worker subtasks & required tests.
        let linked_run_id = snap
            .state
            .orchestrator_run_id
            .clone()
            .unwrap_or_else(|| snap.state.task_id.clone());
        if let Ok(rv) = get_json(
            &client,
            &engine_api::orch::run(&linked_run_id, cwd),
            tok.as_deref(),
        ) {
            let run = rv.get("run").unwrap_or(&rv);
            let (workers, specs, results, acc) = extract_orch_run_workers_and_tests(run);
            if !workers.is_empty() {
                snap.worker_tasks = workers;
            }
            if snap.real_tests.is_empty() {
                snap.real_tests = specs;
                snap.test_results = results;
            }
            if snap.acceptance.is_empty() {
                snap.acceptance = acc;
            }
        }
        return Some(snap);
    }
    let rv = get_json(&client, &engine_api::orch::run(task_id, cwd), tok.as_deref()).ok()?;
    Some(synthesize_snapshot_from_orch_run(cwd, task_id, &rv))
}

/// `GET /memory/tasks/{id}?cwd=<path>`, falling back to `GET /v1/orch/runs/{id}?cwd=<path>`
/// so orchestration runs without a legacy blackboard directory still open cleanly in the drawer.
/// Topic: task board
pub fn get_task_board(cwd: &str, task_id: &str) -> Option<TaskBoardSnapshot> {
    get_task_board_with_hint(cwd, task_id, false)
}

/// `POST /memory/tasks`.
pub fn open_task_board(
    cwd: &str,
    title: &str,
    goal: &str,
    acceptance: &[String],
) -> Result<TaskBoardState, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let mut payload = json!({
        "cwd": cwd,
        "title": title,
        "goal": goal,
    });
    if !acceptance.is_empty() {
        payload["acceptance"] = json!(acceptance);
    }
    let v = post_json(&client, &engine_api::memory::tasks(""), payload, tok.as_deref())?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not create task blackboard"));
    }
    parse_task_state(v.get("state").unwrap_or(&v))
        .ok_or_else(|| "Engine returned an invalid task state.".to_string())
}

/// `POST /memory/tasks/{id}/scratchpad`.
pub fn append_task_board_scratchpad(
    task_id: &str,
    cwd: &str,
    agent: &str,
    kind: &str,
    body: &str,
) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let payload = json!({
        "cwd": cwd,
        "agent": agent,
        "kind": kind,
        "body": body,
    });
    let v = post_json(
        &client,
        &engine_api::memory::task_scratchpad(task_id),
        payload,
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not append to scratchpad"));
    }
    Ok(())
}

/// `POST /memory/tasks/{id}/state` (`action`: `"approve"` | `"resume"` | `"pause"`).
pub fn update_task_board_state(task_id: &str, cwd: &str, action: &str) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let payload = json!({
        "cwd": cwd,
        "action": action,
    });
    let v = post_json(
        &client,
        &engine_api::memory::task_state(task_id),
        payload,
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not update task state"));
    }
    Ok(())
}

/// `POST /memory/tasks/repo-map`.
pub fn refresh_task_board_repo_map(cwd: &str) -> RepoMapResult {
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    match post_json(
        &client,
        &engine_api::memory::task_repo_map(),
        json!({ "cwd": cwd }),
        tok.as_deref(),
    ) {
        Ok(v) => RepoMapResult {
            ok: v.get("ok").and_then(Value::as_bool).unwrap_or(true),
            path: opt_str(&v, "path"),
            lines: v.get("lines").and_then(Value::as_u64).unwrap_or(0) as u32,
            next_step: opt_str(&v, "next_step"),
            error: opt_str(&v, "error"),
        },
        Err(e) => RepoMapResult {
            ok: false,
            path: None,
            lines: 0,
            next_step: Some("Verify the local memory engine is running and try again.".into()),
            error: Some(e),
        },
    }
}

/// `POST /memory/tasks/{id}/handoff`.
#[allow(clippy::too_many_arguments)]
pub fn write_task_board_handoff(
    task_id: &str,
    cwd: &str,
    from_agent: &str,
    to_agent: &str,
    requested_next_action: &str,
    facts: &[String],
    evidence: &[String],
    files_touched: &[String],
    uncertainties: &[String],
) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let payload = json!({
        "cwd": cwd,
        "from_agent": from_agent,
        "to_agent": to_agent,
        "requested_next_action": requested_next_action,
        "facts": facts,
        "evidence": evidence,
        "files_touched": files_touched,
        "uncertainties": uncertainties,
    });
    let v = post_json(
        &client,
        &engine_api::memory::task_handoff(task_id),
        payload,
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not write task handoff"));
    }
    Ok(v)
}

/// `POST /memory/tasks/{id}/review`.
#[allow(clippy::too_many_arguments)]
pub fn submit_task_board_review(
    task_id: &str,
    cwd: &str,
    reviewer_agent: &str,
    verdict: &str,
    score: f64,
    blocking_issues: &[String],
    evidence_checked: &[String],
    recommended_next_step: Option<&str>,
) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let mut payload = json!({
        "cwd": cwd,
        "reviewer_agent": reviewer_agent,
        "verdict": verdict,
        "score": score,
        "blocking_issues": blocking_issues,
        "evidence_checked": evidence_checked,
    });
    if let Some(step) = recommended_next_step {
        payload["recommended_next_step"] = json!(step);
    }
    let v = post_json(
        &client,
        &engine_api::memory::task_review(task_id),
        payload,
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not submit task review"));
    }
    Ok(v)
}

/// `POST /memory/tasks/{id}/gate`.
pub fn run_task_board_gate(
    task_id: &str,
    cwd: &str,
    agent: Option<&str>,
    checks_passed: bool,
    observed_test_count: Option<u32>,
    summary: Option<&str>,
) -> Result<(bool, Vec<String>), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let mut payload = json!({
        "cwd": cwd,
        "checks_passed": checks_passed,
    });
    if let Some(a) = agent {
        payload["agent"] = json!(a);
    }
    if let Some(n) = observed_test_count {
        payload["observed_test_count"] = json!(n);
    }
    if let Some(s) = summary {
        payload["summary"] = json!(s);
    }
    let v = post_json(
        &client,
        &engine_api::memory::task_gate(task_id),
        payload,
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not run task gate"));
    }
    let passed = v.get("passed").and_then(Value::as_bool).unwrap_or(false);
    Ok((passed, str_list(&v, "violations")))
}

/// `POST /memory/tasks/{id}/tests`.
pub fn record_task_board_test_result(
    task_id: &str,
    cwd: &str,
    result: &RealTestResult,
) -> Result<Vec<String>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let payload = json!({
        "cwd": cwd,
        "test_id": result.test_id,
        "command": result.command,
        "exit_code": result.exit_code,
        "passed": result.passed,
        "observed_output": result.observed_output,
        "tested_by_agent": result.tested_by_agent,
        "tested_by_account": result.tested_by_account,
    });
    let v = post_json(
        &client,
        &engine_api::memory::task_tests(task_id),
        payload,
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not record task test result"));
    }
    Ok(str_list(&v, "pending_real_tests"))
}

/// `POST /memory/tasks/{id}/trace`.
pub fn log_task_board_trace(
    task_id: &str,
    cwd: &str,
    event: &TaskTraceEvent,
) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let payload = json!({
        "cwd": cwd,
        "event": event.event,
        "agent": event.agent,
        "account": event.account,
        "model": event.model,
        "latency_ms": event.latency_ms,
        "tokens": event.tokens,
        "cost_usd": event.cost_usd,
    });
    let v = post_json(
        &client,
        &engine_api::memory::task_trace(task_id),
        payload,
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(str_or(&v, "error", "Could not log task trace event"));
    }
    Ok(())
}

/* ── Per-Project Active Task Persistence (`activeTaskIdForProject` 1:1) ── */

fn active_tasks_path() -> std::path::PathBuf {
    crate::providers::watchman_data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("active_tasks.json")
}

fn norm_project_key(cwd: &str) -> String {
    cwd.trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

pub fn active_task_id_for_project(cwd: &str) -> Option<String> {
    let key = norm_project_key(cwd);
    if key.is_empty() {
        return None;
    }
    let raw = std::fs::read_to_string(active_tasks_path()).ok()?;
    let map: std::collections::BTreeMap<String, String> = serde_json::from_str(&raw).ok()?;
    map.get(&key)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn set_active_task_id_for_project(cwd: &str, task_id: Option<&str>) {
    let key = norm_project_key(cwd);
    if key.is_empty() {
        return;
    }
    let path = active_tasks_path();
    let mut map: std::collections::BTreeMap<String, String> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    match task_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tid) => {
            if map.get(&key).map(String::as_str) == Some(tid) {
                return;
            }
            map.insert(key, tid.to_string());
        }
        None => {
            if map.remove(&key).is_none() {
                return;
            }
        }
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json_str) = serde_json::to_string_pretty(&map) {
        let _ = std::fs::write(&path, json_str);
    }
}

/// Deterministic collision-proof per-project Board ID (`board:<16-hex SHA-256>` of canonicalized
/// absolute project path), matching `Inmem::proxy::project_board_id` 1:1.
/// Empty string when `cwd` is empty — callers MUST refuse empty IDs to prevent cross-project leaks.
pub fn project_board_id(cwd: &str) -> String {
    let key = norm_project_key(cwd);
    if key.is_empty() {
        return String::new();
    }
    let digest = ring::digest::digest(&ring::digest::SHA256, key.as_bytes());
    let mut out = String::with_capacity(22);
    out.push_str("board:");
    for b in &digest.as_ref()[..8] {
        use std::fmt::Write as _;
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// Concise `<project_board>` guide automatically handed to EVERY Coder, Orchestrator Lead, and
/// Subagent working inside `cwd` so all agents share the ONE visual isolated Project Board,
/// respond to `[Project Board <board_id> PENDING #<id>]` pings, and mark completed items done.
pub fn format_project_board_agent_guide(cwd: &str) -> Option<String> {
    let board_id = project_board_id(cwd);
    if board_id.is_empty() {
        return None;
    }
    let post_url = engine_api::owner::post();
    Some(format!(
        "<project_board board_id=\"{board_id}\" project=\"{}\">\n\
         All project communication (Proxy, Auditor, Insi, Orchestrator, Subagents, Coder) uses this ONE isolated Project Board (`{board_id}`). Never duplicate status into separate channels and never cross-post into any other project's board.\n\
         - When you receive a `[Project Board {board_id} PENDING #<id>]` ping, act on it or reply on this board, then mark it Completed (`POST {post_url}` with `kind: \"completed\"`, `reply_to: \"<id>\"`, `project: \"{}\"`).\n\
         - Pending items keep pinging on heartbeat until marked Completed; once Completed, heartbeat stops.\n\
         </project_board>",
        cwd.trim(),
        cwd.trim()
    ))
}

/// Exact `memoryHandoff.ts:270-274`: looks up the active pinned task for `cwd`, fetches its
/// live blackboard from `inmem`, formats `<task_blackboard>...</task_blackboard>`, and attaches
/// the isolated `<project_board board_id="...">` guide for every coder/lead/subagent.
pub fn build_active_task_blackboard_prompt(cwd: &str) -> Option<String> {
    let tb = active_task_id_for_project(cwd)
        .and_then(|tid| get_task_board(cwd, &tid))
        .map(|snap| format_task_blackboard_block(&snap));
    let board = format_project_board_agent_guide(cwd);
    match (tb, board) {
        (Some(t), Some(b)) => Some(format!("{t}\n\n{b}")),
        (Some(t), None) => Some(t),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

/* ── Session Checklist Parser (`taskList.ts` 1:1) ──────────────────────── */

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskChecklistItem {
    pub text: String,
    pub status: &'static str, // "completed" | "in_progress" | "cancelled" | "pending"
}

pub fn is_task_list_tool_name(name: &str) -> bool {
    let clean: String = name
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| !matches!(c, ' ' | '_' | '-'))
        .collect();
    ["todowrite", "writetodos", "updatetodos"]
        .iter()
        .any(|cand| clean == *cand || clean.ends_with(cand))
}

pub fn parse_legacy_task_list_from_text(text: &str) -> Option<Vec<TaskChecklistItem>> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let bytes = line.as_bytes();
        if bytes.len() < 5 || bytes[0] != b'[' {
            return None;
        }
        let close = line.find(']')?;
        let mark = &line[1..close];
        let rest = line[close + 1..].trim();
        if rest.is_empty() {
            return None;
        }
        let status = match mark {
            "x" | "X" => "completed",
            "~" | "…" => "in_progress",
            "-" => "cancelled",
            " " => "pending",
            _ => return None,
        };
        out.push(TaskChecklistItem {
            text: rest.to_string(),
            status,
        });
    }
    if out.is_empty() { None } else { Some(out) }
}

pub fn task_list_progress_label(items: &[TaskChecklistItem]) -> String {
    let done = items.iter().filter(|i| i.status == "completed").count();
    let actionable = items.iter().filter(|i| i.status != "cancelled").count();
    if actionable > 0 && done == actionable {
        "Complete".into()
    } else {
        format!("{done} of {}", if actionable > 0 { actionable } else { items.len() })
    }
}

/// Formats `<task_blackboard task_id="...">` prompt context block (`taskBoard.ts` 1:1).
pub fn format_task_blackboard_block(snap: &TaskBoardSnapshot) -> String {
    let st = &snap.state;
    let mut lines = vec![
        format!("<task_blackboard task_id=\"{}\">", st.task_id),
        format!("title: {}", st.title),
        format!("path: .incord/tasks/{}/", st.task_id),
        format!(
            "stage: {} | status: {} | iteration: {}/{}",
            st.stage, st.status, st.iteration, st.max_iterations
        ),
    ];
    if st.project_id.is_some() || st.project_root.is_some() {
        let pid = st.project_id.as_deref().unwrap_or("unknown");
        let root = st
            .project_root
            .as_deref()
            .map(|r| format!(" ({r})"))
            .unwrap_or_default();
        lines.push(format!("project: {pid}{root}"));
    }
    if st.lead_agent.is_some() || st.orchestrator_run_id.is_some() {
        let mut parts = Vec::new();
        if let Some(ref la) = st.lead_agent {
            parts.push(format!("lead: {la}"));
        }
        if let Some(ref rid) = st.orchestrator_run_id {
            parts.push(format!("orchestrator_run: {rid}"));
        }
        lines.push(parts.join(" | "));
    }
    if let Some(ref ag) = st.active_agent {
        lines.push(format!("active: {ag}"));
    }
    if let Some(ho) = snap.handoffs.last() {
        lines.push(format!("latest_handoff: {} -> {}", ho.from_agent, ho.to_agent));
        if !ho.requested_next_action.is_empty() {
            lines.push(format!("requested_next_action: {}", ho.requested_next_action));
        }
        for (heading, items) in [
            ("facts", &ho.facts),
            ("evidence", &ho.evidence),
            ("files_touched", &ho.files_touched),
            ("uncertainties", &ho.uncertainties),
        ] {
            if !items.is_empty() {
                lines.push(format!("{heading}:"));
                for it in items {
                    lines.push(format!("  - {it}"));
                }
            }
        }
    }
    if !snap.real_tests.is_empty() {
        lines.push("REAL FUNCTIONAL TESTS (lead-authored — do NOT substitute cargo check/clippy):".into());
        for spec in &snap.real_tests {
            let latest = snap
                .test_results
                .iter()
                .rev()
                .find(|r| r.test_id == spec.id);
            let badge = match latest {
                Some(r) if r.passed => "PASS",
                Some(_) => "FAIL",
                None => "PENDING",
            };
            lines.push(format!("  - [{badge}] {}: {}", spec.id, spec.title));
            if !spec.command.is_empty() {
                lines.push(format!("    command: {}", spec.command));
            }
            if !spec.expected_behavior.is_empty() {
                lines.push(format!("    expected: {}", spec.expected_behavior));
            }
        }
    }
    if let Some(rev) = snap.reviews.last()
        && !rev.blocking_issues.is_empty()
    {
        lines.push(format!(
            "latest_review: {} (score {:.1}) by {}",
            rev.verdict, rev.score, rev.reviewer_agent
        ));
        lines.push("blocking_issues:".into());
        for iss in &rev.blocking_issues {
            lines.push(format!("  - {iss}"));
        }
    }
    let tail_start = snap.scratchpad_tail.len().saturating_sub(5);
    if tail_start < snap.scratchpad_tail.len() {
        lines.push("recent_scratchpad:".into());
        for entry in &snap.scratchpad_tail[tail_start..] {
            lines.push(format!(
                "  - [{}] {}: {}",
                entry.kind, entry.agent, entry.body
            ));
        }
    }
    lines.push("</task_blackboard>".into());
    lines.join("\n")
}

/// Sends a live Project Board ping to all active coding agents working in `cwd`
/// (`POST /v1/agents/message`), delivered into each agent's next hook step.
/// Strictly refuses empty `cwd` so pings can NEVER leak across projects.
/// Returns the number of live sessions notified.
pub fn send_agent_board_message_live(
    cwd: &str,
    from: &str,
    text: &str,
) -> Result<usize, String> {
    let board_id = project_board_id(cwd);
    if board_id.is_empty() {
        return Err("Refused cross-project broadcast: project path is empty".into());
    }
    let clean: String = text
        .chars()
        .map(|c| if c == '\0' || (c.is_control() && c != ' ') { ' ' } else { c })
        .take(500)
        .collect();
    let tagged = if clean.contains(&board_id) {
        clean
    } else {
        format!("[Project Board {board_id}] {clean}")
    };
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::agents::message(),
        json!({
            "to": "all",
            "cwd": cwd.trim(),
            "from": from,
            "text": tagged,
        }),
        tok.as_deref(),
    )?;
    Ok(v.get("sent_to").and_then(Value::as_u64).unwrap_or(0) as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_full_task_board_snapshot_and_formats_handoff_block() {
        let sample = json!({
            "state": {
                "task_id": "task-42",
                "title": "Port TaskBoardDrawer",
                "stage": "review",
                "status": "waiting_approval",
                "iteration": 2,
                "max_iterations": 8,
                "cost_usd": 0.145,
                "max_cost_usd": 2.0,
                "repeated_failures": 1,
                "active_agent": "claude",
                "active_account": "work"
            },
            "scratchpad_tail": [
                {"id": "sp-1", "agent": "owner", "kind": "decision", "body": "Keep 1:1 tabs", "refs": ["TaskBoardDrawer.tsx"]}
            ],
            "handoffs": [
                {"id": "ho-1", "created_at": "19:39:00", "from_agent": "claude", "to_agent": "codex", "facts": ["Engine endpoints live"], "files_touched": ["task_board.rs"], "requested_next_action": "Run full GUI test"}
            ],
            "real_tests": [
                {"id": "rt-1", "title": "Drawer opens", "target_component": "TaskBoardDrawer", "command": "cargo test phase23", "expected_behavior": "All 4 tabs render"}
            ],
            "test_results": [
                {"test_id": "rt-1", "command": "cargo test phase23", "exit_code": 0, "passed": true, "observed_output": "ok", "tested_by_agent": "codex"}
            ],
            "gates": [
                {"id": "g-1", "passed": true, "observed_test_count": 39, "violations": [], "summary": "All checks passed"}
            ],
            "reviews": [
                {"id": "rev-1", "reviewer_agent": "codex", "verdict": "approve", "score": 9.5, "blocking_issues": [], "evidence_checked": ["cargo test"]}
            ],
            "recent_trace": [
                {"event": "gate_passed", "agent": "claude", "model": "claude-sonnet", "latency_ms": 420, "cost_usd": 0.02}
            ]
        });
        let snap = parse_task_snapshot(&sample).expect("parse snapshot");
        assert_eq!(snap.state.task_id, "task-42");
        assert_eq!(snap.scratchpad_tail.len(), 1);
        assert_eq!(snap.handoffs.len(), 1);
        assert_eq!(snap.real_tests.len(), 1);
        assert_eq!(snap.test_results.len(), 1);
        assert_eq!(snap.gates.len(), 1);
        assert_eq!(snap.reviews.len(), 1);
        assert_eq!(snap.recent_trace.len(), 1);
        let blk = format_task_blackboard_block(&snap);
        assert!(blk.contains("<task_blackboard task_id=\"task-42\">"));
        assert!(blk.contains("[PASS] rt-1: Drawer opens"));
        assert!(blk.contains("recent_scratchpad:"));
        assert_eq!(snap.handoffs[0].ts.as_deref(), Some("19:39:00"));

        // Verify checklist parser (`taskList.ts` 1:1)
        assert!(is_task_list_tool_name("TodoWrite"));
        assert!(is_task_list_tool_name("update_todos"));
        let parsed = parse_legacy_task_list_from_text("[x] Done\n[~] Active\n[ ] Pending\n")
            .expect("parse checklist");
        assert_eq!(parsed.len(), 3);
        assert_eq!(task_list_progress_label(&parsed), "1 of 3");

        // Verify isolated cryptographic `project_board_id`, agent/subagent guide, and empty-cwd refusal
        let bid_a = project_board_id(r"D:\ClientA\app");
        let bid_b = project_board_id(r"D:\ClientB\app");
        assert!(bid_a.starts_with("board:") && bid_a.len() == 22);
        assert_ne!(bid_a, bid_b);
        assert_eq!(bid_a, project_board_id("d:/clienta/app/"));
        assert!(project_board_id("   ").is_empty());
        assert!(send_agent_board_message_live("", "owner", "hi").is_err());
        let guide = format_project_board_agent_guide(r"D:\ClientA\app").expect("guide");
        assert!(guide.contains(&bid_a) && guide.contains("kind: \"completed\""));
    }

    /// Verifies that synthesizing a TaskBoardSnapshot from an orchestration run populates
    /// worker subtasks, required tests, acceptance criteria, and accurate done/total worker counts.
    /// Topic: tests
    #[test]
    fn synthesize_snapshot_from_orch_run_populates_workers_tests_and_acceptance() {
        let rv = json!({
            "run": {
                "run_id": "run-123",
                "title": "Complete Niyam M1",
                "goal": "Prove all Lean theorems cleanly",
                "status": "active",
                "lead_harness": "agy",
                "lead_model": "gemini-4-carbon",
                "tasks": [
                    {
                        "task_id": "t1",
                        "title": "Fix proof runner",
                        "status": "completed",
                        "accepted": true,
                        "harness": "agy",
                        "model": "gemini-4-neon",
                        "test": "cargo test -p niyam-proof --locked",
                        "acceptance": ["All 18 Lean tests pass"],
                        "files": ["crates/niyam-proof/src/lib.rs"],
                        "result": "18 passed, 0 failed"
                    },
                    {
                        "task_id": "t2",
                        "title": "Optimize runtime",
                        "status": "running",
                        "accepted": false,
                        "harness": "codex",
                        "model": "gpt-6.2-sol",
                        "test": "cargo test --workspace",
                        "acceptance": ["Zero clippy warnings"],
                        "files": ["crates/niyam-runtime/src/lib.rs"],
                        "result": ""
                    }
                ]
            }
        });
        let snap = synthesize_snapshot_from_orch_run("D:/Projects/niyam", "run-123", &rv);
        assert_eq!(snap.worker_tasks.len(), 2);
        assert_eq!(snap.real_tests.len(), 2);
        assert_eq!(snap.test_results.len(), 1);
        assert!(snap.test_results[0].passed);
        assert_eq!(snap.acceptance.len(), 2);
        assert_eq!(snap.state.iteration, 1);
        assert_eq!(snap.state.max_iterations, 2);
        assert_eq!(snap.state.goal.as_deref(), Some("Prove all Lean theorems cleanly"));
    }
}
