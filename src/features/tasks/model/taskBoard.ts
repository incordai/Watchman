// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { pathKey } from "../../../shared/lib/paths";
import {
  engineJson,
  list,
  record,
  type EngineError,
} from "../../memory/model/memoryEngine";

const ACTIVE_TASK_KEY = "watchman.activeTaskByProject.v1";
const ACTIVE_TASK_EVENT = "watchman-active-task-changed";

export type TaskStage =
  | "plan"
  | "implement"
  | "gate"
  | "review"
  | "approval"
  | "done"
  | "escalated"
  | (string & {});

export type TaskStatus =
  | "active"
  | "running"
  | "waiting_approval"
  | "paused"
  | "escalated"
  | "done"
  | "failed"
  | (string & {});

export type TaskScratchpadKind =
  | "fact"
  | "decision"
  | "command"
  | "blocker"
  | "note"
  | (string & {});

export type TaskNode = {
  id: string;
  title?: string;
  status?: string;
  owner_agent?: string | null;
  owner_account?: string | null;
  owner_session_id?: string | null;
  worktree_path?: string | null;
  orchestrator_run_id?: string | null;
  deps?: string[];
  created_at?: string | null;
  started_at?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
};

export type TaskState = {
  task_id: string;
  title: string;
  goal?: string;
  project_id?: string | null;
  project_root?: string | null;
  lead_agent?: string | null;
  lead_account?: string | null;
  lead_session_id?: string | null;
  orchestrator_run_id?: string | null;
  stage: TaskStage;
  status: TaskStatus;
  iteration: number;
  max_iterations: number;
  cost_usd: number;
  max_cost_usd: number;
  repeated_failures?: number;
  active_agent?: string | null;
  active_account?: string | null;
  implementer_agent?: string | null;
  implementer_account?: string | null;
  nodes?: TaskNode[];
  updated_at?: string | number | null;
  created_at?: string | number | null;
};

export type TaskSummary = {
  task_id: string;
  title: string;
  stage: TaskStage;
  status: TaskStatus;
  iteration?: number;
  max_iterations?: number;
  cost_usd?: number;
  max_cost_usd?: number;
  active_agent?: string | null;
  active_account?: string | null;
  updated_at?: string | number | null;
};

export type TaskScratchpadEntry = {
  id?: string;
  ts?: string | number;
  agent: string;
  account?: string | null;
  session_id?: string | null;
  project_id?: string | null;
  lead_agent?: string | null;
  lead_account?: string | null;
  orchestrator_run_id?: string | null;
  worktree_path?: string | null;
  kind: TaskScratchpadKind;
  body: string;
  refs?: string[];
};

export type TaskHandoff = {
  id?: string;
  ts?: string | number;
  project_id?: string | null;
  project_root?: string | null;
  worktree_path?: string | null;
  lead_agent?: string | null;
  lead_account?: string | null;
  lead_session_id?: string | null;
  orchestrator_run_id?: string | null;
  from_agent: string;
  from_account?: string | null;
  from_session_id?: string | null;
  to_agent: string;
  to_account?: string | null;
  to_session_id?: string | null;
  status?: string;
  facts: string[];
  evidence: string[];
  files_touched: string[];
  uncertainties: string[];
  requested_next_action: string;
};

export type TaskReview = {
  id?: string;
  ts?: string | number;
  project_id?: string | null;
  project_root?: string | null;
  worktree_path?: string | null;
  lead_agent?: string | null;
  lead_account?: string | null;
  lead_session_id?: string | null;
  orchestrator_run_id?: string | null;
  reviewer_agent: string;
  reviewer_account?: string | null;
  reviewer_session_id?: string | null;
  verdict: string;
  score: number;
  blocking_issues: string[];
  non_blocking_issues: string[];
  evidence_checked: string[];
  recommended_next_step?: string | null;
};

export type TaskGateResult = {
  id?: string;
  ts?: string | number;
  agent?: string | null;
  account?: string | null;
  passed: boolean;
  checks_passed?: boolean;
  observed_test_count?: number | null;
  violations: string[];
  summary?: string | null;
};

export type TaskTraceEvent = {
  ts?: string | number;
  run_id?: string | null;
  trace_id?: string | null;
  event: string;
  agent?: string | null;
  account?: string | null;
  model?: string | null;
  latency_ms?: number | null;
  tokens?: number | null;
  cost_usd?: number | null;
  detail?: unknown;
};

export type RealTestSpec = {
  id: string;
  title: string;
  target_component: string;
  command: string;
  expected_behavior: string;
  input_params?: Record<string, unknown>;
};

export type RealTestResult = {
  test_id: string;
  command: string;
  exit_code: number;
  passed: boolean;
  observed_output: string;
  tested_by_agent: string;
  tested_by_account?: string | null;
  ran_at: string | number;
};

export type TaskSnapshot = {
  state: TaskState;
  plan: string | null;
  scratchpad_tail: TaskScratchpadEntry[];
  handoffs: TaskHandoff[];
  latest_handoff: TaskHandoff | null;
  reviews: TaskReview[];
  latest_review: TaskReview | null;
  recent_trace: TaskTraceEvent[];
  gates: TaskGateResult[];
  real_tests: RealTestSpec[];
  test_results: RealTestResult[];
  repo_map_exists: boolean;
  next_step?: string;
};

export type TaskListResult = {
  tasks: TaskSummary[];
  count: number;
  root: string;
  next_step: string;
  error?: string;
};

export type OpenTaskInput = {
  cwd: string;
  task_id?: string;
  title: string;
  goal: string;
  acceptance?: string[];
  real_tests?: RealTestSpec[];
  max_iterations?: number;
  max_cost_usd?: number;
  nodes?: TaskNode[];
  active_agent?: string;
  active_account?: string;
};

export type RecordTaskTestResultInput = {
  cwd: string;
  test_id: string;
  command: string;
  exit_code: number;
  passed: boolean;
  observed_output: string;
  tested_by_agent: string;
  tested_by_account?: string;
};

export type AppendScratchpadInput = {
  cwd: string;
  agent: string;
  account?: string;
  kind: TaskScratchpadKind;
  body: string;
  refs?: string[];
  mark_implementer?: boolean;
};

export type WriteHandoffInput = {
  cwd: string;
  from_agent: string;
  from_account?: string;
  to_agent: string;
  to_account?: string;
  status?: string;
  facts?: string[];
  evidence?: string[];
  files_touched?: string[];
  uncertainties?: string[];
  requested_next_action: string;
};

export type SubmitReviewInput = {
  cwd: string;
  reviewer_agent: string;
  reviewer_account?: string;
  verdict: string;
  score: number;
  blocking_issues?: string[];
  non_blocking_issues?: string[];
  evidence_checked?: string[];
  recommended_next_step?: string;
  allow_same_agent?: boolean;
  auto_complete?: boolean;
};

export type RunGateInput = {
  cwd: string;
  agent?: string;
  account?: string;
  diff_text?: string;
  observed_test_count?: number;
  checks_passed: boolean;
  summary?: string;
};

export type LogTraceInput = {
  cwd: string;
  run_id?: string;
  trace_id?: string;
  event: string;
  agent?: string;
  account?: string;
  model?: string;
  latency_ms?: number;
  tokens?: number;
  cost_usd?: number;
  detail?: unknown;
};

export type UpdateTaskStateInput = {
  cwd: string;
  stage?: TaskStage;
  status?: TaskStatus;
  action?: "approve" | "resume" | "pause";
  cost_delta_usd?: number;
  active_agent?: string;
  active_account?: string;
  node_id?: string;
  node_status?: string;
};

const OFFLINE_GUIDE =
  "Verify the local Incord memory engine is running and click Refresh to retry.";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorGuide(error: unknown, fallback = OFFLINE_GUIDE): string {
  if (error && typeof error === "object" && "guide" in error) {
    const raw = (error as EngineError).guide;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  const msg = errorText(error);
  const marker = /next step:\s*(.+)$/i.exec(msg);
  if (marker?.[1]?.trim()) return marker[1].trim();
  if (/\b404\b/.test(msg)) {
    return "Select an existing task, create a new task blackboard, or update the local memory engine.";
  }
  return fallback;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asStringList(value: unknown): string[] {
  return list(value).filter((item): item is string => typeof item === "string");
}

function parseTaskState(raw: unknown): TaskState | null {
  const rec = record(raw);
  const taskId = asString(rec.task_id).trim();
  if (!taskId) return null;
  const implAgent =
    typeof rec.last_implementer_agent === "string"
      ? rec.last_implementer_agent
      : typeof rec.implementer_agent === "string"
        ? rec.implementer_agent
        : null;
  const implAccount =
    typeof rec.last_implementer_account === "string"
      ? rec.last_implementer_account
      : typeof rec.implementer_account === "string"
        ? rec.implementer_account
        : null;
  return {
    task_id: taskId,
    title: asString(rec.title, taskId),
    ...(typeof rec.goal === "string" ? { goal: rec.goal } : {}),
    project_id: typeof rec.project_id === "string" ? rec.project_id : null,
    project_root: typeof rec.project_root === "string" ? rec.project_root : null,
    lead_agent: typeof rec.lead_agent === "string" ? rec.lead_agent : null,
    lead_account: typeof rec.lead_account === "string" ? rec.lead_account : null,
    lead_session_id:
      typeof rec.lead_session_id === "string" ? rec.lead_session_id : null,
    orchestrator_run_id:
      typeof rec.orchestrator_run_id === "string"
        ? rec.orchestrator_run_id
        : null,
    stage: asString(rec.stage, "plan") as TaskStage,
    status: asString(rec.status, "active") as TaskStatus,
    iteration: asNumber(rec.iteration, 0),
    max_iterations: asNumber(rec.max_iterations, 0),
    cost_usd: asNumber(rec.cost_usd, 0),
    max_cost_usd: asNumber(rec.max_cost_usd, 0),
    ...(typeof rec.repeated_failures === "number"
      ? { repeated_failures: rec.repeated_failures }
      : {}),
    active_agent: typeof rec.active_agent === "string" ? rec.active_agent : null,
    active_account:
      typeof rec.active_account === "string" ? rec.active_account : null,
    implementer_agent: implAgent,
    implementer_account: implAccount,
    ...(Array.isArray(rec.nodes) ? { nodes: rec.nodes as TaskNode[] } : {}),
    updated_at:
      typeof rec.updated_at === "string" || typeof rec.updated_at === "number"
        ? rec.updated_at
        : null,
    created_at:
      typeof rec.created_at === "string" || typeof rec.created_at === "number"
        ? rec.created_at
        : null,
  };
}

function parseHandoff(raw: unknown): TaskHandoff | null {
  const rec = record(raw);
  const fromAgent = asString(rec.from_agent);
  const toAgent = asString(rec.to_agent);
  const nextAction = asString(rec.requested_next_action);
  if (!fromAgent && !toAgent && !nextAction) return null;
  const tsVal = rec.ts ?? rec.created_at;
  return {
    ...(typeof rec.id === "string" ? { id: rec.id } : {}),
    ...(typeof tsVal === "string" || typeof tsVal === "number"
      ? { ts: tsVal }
      : {}),
    project_id: typeof rec.project_id === "string" ? rec.project_id : null,
    project_root: typeof rec.project_root === "string" ? rec.project_root : null,
    worktree_path:
      typeof rec.worktree_path === "string" ? rec.worktree_path : null,
    lead_agent: typeof rec.lead_agent === "string" ? rec.lead_agent : null,
    lead_account: typeof rec.lead_account === "string" ? rec.lead_account : null,
    lead_session_id:
      typeof rec.lead_session_id === "string" ? rec.lead_session_id : null,
    orchestrator_run_id:
      typeof rec.orchestrator_run_id === "string"
        ? rec.orchestrator_run_id
        : null,
    from_agent: fromAgent || "unknown",
    from_account:
      typeof rec.from_account === "string" ? rec.from_account : null,
    from_session_id:
      typeof rec.from_session_id === "string" ? rec.from_session_id : null,
    to_agent: toAgent || "unknown",
    to_account: typeof rec.to_account === "string" ? rec.to_account : null,
    to_session_id:
      typeof rec.to_session_id === "string" ? rec.to_session_id : null,
    ...(typeof rec.status === "string" ? { status: rec.status } : {}),
    facts: asStringList(rec.facts),
    evidence: asStringList(rec.evidence),
    files_touched: asStringList(rec.files_touched),
    uncertainties: asStringList(rec.uncertainties),
    requested_next_action: nextAction,
  };
}

function parseReview(raw: unknown): TaskReview | null {
  const rec = record(raw);
  const reviewer = asString(rec.reviewer_agent);
  const verdict = asString(rec.verdict);
  if (!reviewer && !verdict) return null;
  const tsVal = rec.ts ?? rec.created_at;
  return {
    ...(typeof rec.id === "string" ? { id: rec.id } : {}),
    ...(typeof tsVal === "string" || typeof tsVal === "number"
      ? { ts: tsVal }
      : {}),
    project_id: typeof rec.project_id === "string" ? rec.project_id : null,
    project_root: typeof rec.project_root === "string" ? rec.project_root : null,
    worktree_path:
      typeof rec.worktree_path === "string" ? rec.worktree_path : null,
    lead_agent: typeof rec.lead_agent === "string" ? rec.lead_agent : null,
    lead_account: typeof rec.lead_account === "string" ? rec.lead_account : null,
    lead_session_id:
      typeof rec.lead_session_id === "string" ? rec.lead_session_id : null,
    orchestrator_run_id:
      typeof rec.orchestrator_run_id === "string"
        ? rec.orchestrator_run_id
        : null,
    reviewer_agent: reviewer || "reviewer",
    reviewer_account:
      typeof rec.reviewer_account === "string" ? rec.reviewer_account : null,
    reviewer_session_id:
      typeof rec.reviewer_session_id === "string"
        ? rec.reviewer_session_id
        : null,
    verdict: verdict || "unknown",
    score: asNumber(rec.score, 0),
    blocking_issues: asStringList(rec.blocking_issues),
    non_blocking_issues: asStringList(rec.non_blocking_issues),
    evidence_checked: asStringList(rec.evidence_checked),
    recommended_next_step:
      typeof rec.recommended_next_step === "string"
        ? rec.recommended_next_step
        : null,
  };
}

function parseGate(raw: unknown): TaskGateResult | null {
  const rec = record(raw);
  if (typeof rec.passed !== "boolean" && typeof rec.checks_passed !== "boolean") {
    return null;
  }
  return {
    ...(typeof rec.id === "string" ? { id: rec.id } : {}),
    ...(typeof rec.ts === "string" || typeof rec.ts === "number"
      ? { ts: rec.ts }
      : {}),
    agent: typeof rec.agent === "string" ? rec.agent : null,
    account: typeof rec.account === "string" ? rec.account : null,
    passed: Boolean(rec.passed),
    ...(typeof rec.checks_passed === "boolean"
      ? { checks_passed: rec.checks_passed }
      : {}),
    observed_test_count:
      typeof rec.observed_test_count === "number"
        ? rec.observed_test_count
        : null,
    violations: asStringList(rec.violations),
    summary: typeof rec.summary === "string" ? rec.summary : null,
  };
}

function parseScratchpad(raw: unknown): TaskScratchpadEntry | null {
  const rec = record(raw);
  const body = asString(rec.body);
  if (!body) return null;
  return {
    ...(typeof rec.id === "string" ? { id: rec.id } : {}),
    ...(typeof rec.ts === "string" || typeof rec.ts === "number"
      ? { ts: rec.ts }
      : {}),
    agent: asString(rec.agent, "agent"),
    account: typeof rec.account === "string" ? rec.account : null,
    kind: asString(rec.kind, "note") as TaskScratchpadKind,
    body,
    refs: asStringList(rec.refs),
  };
}

function parseTrace(raw: unknown): TaskTraceEvent | null {
  const rec = record(raw);
  const event = asString(rec.event);
  if (!event) return null;
  return {
    ...(typeof rec.ts === "string" || typeof rec.ts === "number"
      ? { ts: rec.ts }
      : {}),
    run_id: typeof rec.run_id === "string" ? rec.run_id : null,
    trace_id: typeof rec.trace_id === "string" ? rec.trace_id : null,
    event,
    agent: typeof rec.agent === "string" ? rec.agent : null,
    account: typeof rec.account === "string" ? rec.account : null,
    model: typeof rec.model === "string" ? rec.model : null,
    latency_ms: typeof rec.latency_ms === "number" ? rec.latency_ms : null,
    tokens: typeof rec.tokens === "number" ? rec.tokens : null,
    cost_usd: typeof rec.cost_usd === "number" ? rec.cost_usd : null,
    ...(rec.detail !== undefined ? { detail: rec.detail } : {}),
  };
}

function parseRealTestSpec(raw: unknown): RealTestSpec | null {
  const rec = record(raw);
  const id = asString(rec.id).trim();
  const command = asString(rec.command).trim();
  if (!id || !command) return null;
  const inputParams =
    rec.input_params &&
    typeof rec.input_params === "object" &&
    !Array.isArray(rec.input_params)
      ? (rec.input_params as Record<string, unknown>)
      : undefined;
  return {
    id,
    title: asString(rec.title, id),
    target_component: asString(rec.target_component),
    command,
    expected_behavior: asString(rec.expected_behavior),
    ...(inputParams ? { input_params: inputParams } : {}),
  };
}

function parseRealTestResult(raw: unknown): RealTestResult | null {
  const rec = record(raw);
  const testId = asString(rec.test_id).trim();
  if (!testId) return null;
  return {
    test_id: testId,
    command: asString(rec.command),
    exit_code: asNumber(rec.exit_code, 0),
    passed: Boolean(rec.passed),
    observed_output: asString(rec.observed_output),
    tested_by_agent: asString(rec.tested_by_agent, "agent"),
    tested_by_account:
      typeof rec.tested_by_account === "string" ? rec.tested_by_account : null,
    ran_at:
      typeof rec.ran_at === "string" || typeof rec.ran_at === "number"
        ? rec.ran_at
        : "",
  };
}

function parseSnapshot(raw: unknown): TaskSnapshot | null {
  const rec = record(raw);
  const state = parseTaskState(rec.state);
  if (!state) return null;
  const handoffs = list(rec.handoffs)
    .map(parseHandoff)
    .filter((item): item is TaskHandoff => item !== null);
  const reviews = list(rec.reviews)
    .map(parseReview)
    .filter((item): item is TaskReview => item !== null);
  const scratchpadTail = list(rec.scratchpad_tail)
    .map(parseScratchpad)
    .filter((item): item is TaskScratchpadEntry => item !== null);
  const recentTrace = list(rec.recent_trace)
    .map(parseTrace)
    .filter((item): item is TaskTraceEvent => item !== null);
  const gates = list(rec.gates)
    .map(parseGate)
    .filter((item): item is TaskGateResult => item !== null);
  const realTests = list(rec.real_tests)
    .map(parseRealTestSpec)
    .filter((item): item is RealTestSpec => item !== null);
  const testResults = list(rec.test_results)
    .map(parseRealTestResult)
    .filter((item): item is RealTestResult => item !== null);
  return {
    state,
    plan: typeof rec.plan === "string" ? rec.plan : null,
    scratchpad_tail: scratchpadTail,
    handoffs,
    latest_handoff:
      parseHandoff(rec.latest_handoff) ??
      (handoffs.length > 0 ? handoffs[handoffs.length - 1]! : null),
    reviews,
    latest_review:
      parseReview(rec.latest_review) ??
      (reviews.length > 0 ? reviews[reviews.length - 1]! : null),
    recent_trace: recentTrace,
    gates,
    real_tests: realTests,
    test_results: testResults,
    repo_map_exists: Boolean(rec.repo_map_exists),
    ...(typeof rec.next_step === "string" ? { next_step: rec.next_step } : {}),
  };
}

/** `GET /v1/memory/tasks?cwd=<path>`. Returns an empty list on 404/offline. */
export async function listTasks(cwd: string): Promise<TaskListResult> {
  if (!cwd.trim()) {
    return { tasks: [], count: 0, root: "", next_step: "" };
  }
  try {
    const body = record(await engineJson(ENGINE_API.memory.tasks(cwd)));
    const tasks = list(body.tasks)
      .map((entry): TaskSummary | null => {
        const rec = record(entry);
        const taskId = asString(rec.task_id).trim();
        if (!taskId) return null;
        return {
          task_id: taskId,
          title: asString(rec.title, taskId),
          stage: asString(rec.stage, "plan") as TaskStage,
          status: asString(rec.status, "active") as TaskStatus,
          ...(typeof rec.iteration === "number" ? { iteration: rec.iteration } : {}),
          ...(typeof rec.max_iterations === "number"
            ? { max_iterations: rec.max_iterations }
            : {}),
          ...(typeof rec.cost_usd === "number" ? { cost_usd: rec.cost_usd } : {}),
          ...(typeof rec.max_cost_usd === "number"
            ? { max_cost_usd: rec.max_cost_usd }
            : {}),
          active_agent:
            typeof rec.active_agent === "string" ? rec.active_agent : null,
          active_account:
            typeof rec.active_account === "string" ? rec.active_account : null,
          updated_at:
            typeof rec.updated_at === "string" || typeof rec.updated_at === "number"
              ? rec.updated_at
              : null,
        };
      })
      .filter((item): item is TaskSummary => item !== null);
    return {
      tasks,
      count: asNumber(body.count, tasks.length),
      root: asString(body.root),
      next_step: asString(body.next_step),
    };
  } catch (error) {
    return {
      tasks: [],
      count: 0,
      root: "",
      next_step: errorGuide(error),
      error: errorText(error),
    };
  }
}

/** `POST /v1/memory/tasks`. */
export async function openTask(input: OpenTaskInput): Promise<{
  ok: boolean;
  state?: TaskState;
  plan?: string | null;
  root?: string;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.tasks(), { json: input }),
    );
    const state = parseTaskState(body.state);
    if (!state) {
      return {
        ok: false,
        error: "Engine returned no task state",
        next_step: asString(body.next_step) || OFFLINE_GUIDE,
      };
    }
    return {
      ok: true,
      state,
      plan: typeof body.plan === "string" ? body.plan : null,
      root: asString(body.root),
      next_step: asString(body.next_step),
    };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `GET /v1/memory/tasks/{id}?cwd=<path>`. Returns `null` on 404/offline. */
export async function getTask(
  cwd: string,
  taskId: string,
): Promise<TaskSnapshot | null> {
  if (!cwd.trim() || !taskId.trim()) return null;
  try {
    const body = await engineJson(ENGINE_API.memory.task(taskId, cwd));
    return parseSnapshot(body);
  } catch {
    return null;
  }
}

/** `POST /v1/memory/tasks/{id}/scratchpad`. */
export async function appendTaskScratchpad(
  taskId: string,
  input: AppendScratchpadInput,
): Promise<{
  ok: boolean;
  entry?: TaskScratchpadEntry;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskScratchpad(taskId), {
        json: input,
      }),
    );
    const entry = parseScratchpad(body.entry) ?? undefined;
    return {
      ok: body.ok !== false,
      ...(entry ? { entry } : {}),
      ...(typeof body.next_step === "string"
        ? { next_step: body.next_step }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `POST /v1/memory/tasks/{id}/handoff`. */
export async function writeTaskHandoff(
  taskId: string,
  input: WriteHandoffInput,
): Promise<{
  ok: boolean;
  handoff?: TaskHandoff;
  state?: TaskState;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskHandoff(taskId), { json: input }),
    );
    const handoff = parseHandoff(body.handoff) ?? undefined;
    const state = parseTaskState(body.state) ?? undefined;
    return {
      ok: body.ok !== false,
      ...(handoff ? { handoff } : {}),
      ...(state ? { state } : {}),
      ...(typeof body.next_step === "string"
        ? { next_step: body.next_step }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `POST /v1/memory/tasks/{id}/review`. */
export async function submitTaskReview(
  taskId: string,
  input: SubmitReviewInput,
): Promise<{
  ok: boolean;
  review?: TaskReview;
  state?: TaskState;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskReview(taskId), { json: input }),
    );
    const review = parseReview(body.review) ?? undefined;
    const state = parseTaskState(body.state) ?? undefined;
    return {
      ok: body.ok !== false,
      ...(review ? { review } : {}),
      ...(state ? { state } : {}),
      ...(typeof body.next_step === "string"
        ? { next_step: body.next_step }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `POST /v1/memory/tasks/{id}/gate`. */
export async function runTaskGate(
  taskId: string,
  input: RunGateInput,
): Promise<{
  ok: boolean;
  passed: boolean;
  violations: string[];
  state?: TaskState;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskGate(taskId), { json: input }),
    );
    const state = parseTaskState(body.state) ?? undefined;
    return {
      ok: body.ok !== false,
      passed: Boolean(body.passed),
      violations: asStringList(body.violations),
      ...(state ? { state } : {}),
      ...(typeof body.next_step === "string"
        ? { next_step: body.next_step }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      passed: false,
      violations: [],
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `POST /v1/memory/tasks/{id}/tests`. */
export async function recordTaskTestResult(
  taskId: string,
  input: RecordTaskTestResultInput,
): Promise<{
  ok: boolean;
  result?: RealTestResult;
  pending_real_tests?: string[];
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskTests(taskId), { json: input }),
    );
    const result = parseRealTestResult(body.result) ?? undefined;
    return {
      ok: body.ok !== false,
      ...(result ? { result } : {}),
      ...(Array.isArray(body.pending_real_tests)
        ? { pending_real_tests: asStringList(body.pending_real_tests) }
        : {}),
      ...(typeof body.next_step === "string"
        ? { next_step: body.next_step }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `POST /v1/memory/tasks/{id}/trace`. */
export async function logTaskTrace(
  taskId: string,
  input: LogTraceInput,
): Promise<{
  ok: boolean;
  trace?: TaskTraceEvent;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskTrace(taskId), { json: input }),
    );
    const trace = parseTrace(body.trace) ?? undefined;
    return { ok: body.ok !== false, ...(trace ? { trace } : {}) };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `POST /v1/memory/tasks/{id}/state`. */
export async function updateTaskState(
  taskId: string,
  input: UpdateTaskStateInput,
): Promise<{
  ok: boolean;
  state?: TaskState;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskState(taskId), { json: input }),
    );
    const state = parseTaskState(body.state) ?? undefined;
    return {
      ok: body.ok !== false,
      ...(state ? { state } : {}),
      ...(typeof body.next_step === "string"
        ? { next_step: body.next_step }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

/** `POST /v1/memory/tasks/repo-map`. */
export async function refreshTaskRepoMap(cwd: string): Promise<{
  ok: boolean;
  path?: string;
  content?: string;
  lines?: number;
  next_step?: string;
  error?: string;
}> {
  try {
    const body = record(
      await engineJson(ENGINE_API.memory.taskRepoMap, { json: { cwd } }),
    );
    return {
      ok: true,
      path: asString(body.path),
      content: asString(body.content),
      lines: asNumber(body.lines, 0),
      next_step: asString(body.next_step),
    };
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      next_step: errorGuide(error),
    };
  }
}

// ---------------------------------------------------------------------------
// Active task per project (persisted in localStorage)
// ---------------------------------------------------------------------------

type StoredActiveTasks = Record<string, string>;
const activeTaskListeners = new Set<() => void>();

function readActiveTaskMap(): StoredActiveTasks {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(ACTIVE_TASK_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as StoredActiveTasks;
  } catch {
    return {};
  }
}

function writeActiveTaskMap(map: StoredActiveTasks): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(ACTIVE_TASK_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function announceActiveTaskChange(): void {
  for (const listener of activeTaskListeners) listener();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(ACTIVE_TASK_EVENT));
  }
}

/** The active blackboard task id pinned for `cwd`, or `null` when none is selected. */
export function activeTaskIdForProject(cwd: string | undefined): string | null {
  const clean = cwd?.trim();
  if (!clean) return null;
  const map = readActiveTaskMap();
  const id = map[pathKey(clean)];
  return typeof id === "string" && id.trim() !== "" ? id.trim() : null;
}

/** Pin or clear (`null`) the active blackboard task id for `cwd`. */
export function setActiveTaskIdForProject(
  cwd: string | undefined,
  taskId: string | null,
): void {
  const clean = cwd?.trim();
  if (!clean) return;
  const map = { ...readActiveTaskMap() };
  const key = pathKey(clean);
  const next = taskId?.trim() || "";
  if (!next) {
    if (!(key in map)) return;
    delete map[key];
  } else {
    if (map[key] === next) return;
    map[key] = next;
  }
  writeActiveTaskMap(map);
  announceActiveTaskChange();
}

export function subscribeActiveTask(listener: () => void): () => void {
  activeTaskListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === ACTIVE_TASK_KEY) listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    activeTaskListeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

// ---------------------------------------------------------------------------
// Structured <task_blackboard> prompt handoff summary
// ---------------------------------------------------------------------------

function formatAgentTag(agent: string, account?: string | null): string {
  return account ? `${agent} (${account})` : agent;
}

function formatBulletGroup(heading: string, items: readonly string[]): string[] {
  if (items.length === 0) return [];
  return [`${heading}:`, ...items.map((item) => `  - ${item}`)];
}

function latestRealTestResult(
  results: readonly RealTestResult[],
  testId: string,
): RealTestResult | null {
  for (let i = results.length - 1; i >= 0; i -= 1) {
    if (results[i]?.test_id === testId) return results[i]!;
  }
  return null;
}

function truncateSnippet(text: string, maxLen = 180): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

/**
 * Compact `<task_blackboard task_id="...">` summary injected into fresh-thread
 * handoff context so every CLI receives exact structured state, latest handoff,
 * lead-authored real functional tests, review blockers, and recent scratchpad entries.
 */
export function formatTaskBlackboardBlock(snapshot: TaskSnapshot): string {
  const {
    state,
    latest_handoff,
    latest_review,
    scratchpad_tail,
    real_tests,
    test_results,
  } = snapshot;
  const lines: string[] = [
    `<task_blackboard task_id="${state.task_id}">`,
    `title: ${state.title}`,
    `path: .incord/tasks/${state.task_id}/`,
    `stage: ${state.stage} | status: ${state.status} | iteration: ${state.iteration}/${state.max_iterations}`,
  ];
  if (state.project_id || state.project_root) {
    lines.push(
      `project: ${state.project_id ?? "unknown"}${state.project_root ? ` (${state.project_root})` : ""}`,
    );
  }
  if (state.lead_agent || state.orchestrator_run_id) {
    const leadPart = state.lead_agent
      ? `lead: ${formatAgentTag(state.lead_agent, state.lead_account)}${state.lead_session_id ? ` [session=${state.lead_session_id}]` : ""}`
      : "";
    const runPart = state.orchestrator_run_id
      ? `orchestrator_run: ${state.orchestrator_run_id}`
      : "";
    lines.push([leadPart, runPart].filter(Boolean).join(" | "));
  }
  if (state.created_at || state.updated_at) {
    lines.push(
      `timestamps: created=${state.created_at ?? "?"} | updated=${state.updated_at ?? "?"}`,
    );
  }
  if (state.active_agent) {
    lines.push(
      `active: ${formatAgentTag(state.active_agent, state.active_account)}`,
    );
  }
  if (latest_handoff) {
    const hoTs = latest_handoff.ts ? ` @ ${latest_handoff.ts}` : "";
    const hoWt = latest_handoff.worktree_path
      ? ` [cwd=${latest_handoff.worktree_path}]`
      : "";
    lines.push(
      `latest_handoff: ${formatAgentTag(latest_handoff.from_agent, latest_handoff.from_account)} -> ${formatAgentTag(latest_handoff.to_agent, latest_handoff.to_account)}${hoTs}${hoWt}`,
    );
    if (latest_handoff.requested_next_action) {
      lines.push(`requested_next_action: ${latest_handoff.requested_next_action}`);
    }
    lines.push(...formatBulletGroup("facts", latest_handoff.facts));
    lines.push(...formatBulletGroup("evidence", latest_handoff.evidence));
    lines.push(
      ...formatBulletGroup("files_touched", latest_handoff.files_touched),
    );
    lines.push(
      ...formatBulletGroup("uncertainties", latest_handoff.uncertainties),
    );
  }
  if (real_tests.length > 0) {
    lines.push(
      "REAL FUNCTIONAL TESTS (lead-authored — do NOT substitute cargo check/clippy):",
    );
    for (const spec of real_tests) {
      const latest = latestRealTestResult(test_results, spec.id);
      const badge = latest ? (latest.passed ? "PASS" : "FAIL") : "PENDING";
      const target = spec.target_component ? ` (${spec.target_component})` : "";
      lines.push(`  - [${badge}] ${spec.id}${target}: ${spec.title}`);
      lines.push(`    command: ${spec.command}`);
      if (spec.expected_behavior) {
        lines.push(`    expected: ${spec.expected_behavior}`);
      }
      if (spec.input_params && Object.keys(spec.input_params).length > 0) {
        lines.push(`    params: ${JSON.stringify(spec.input_params)}`);
      }
      if (latest?.observed_output) {
        lines.push(`    observed: ${truncateSnippet(latest.observed_output)}`);
      }
    }
  }
  if (latest_review && latest_review.blocking_issues.length > 0) {
    lines.push(
      `latest_review: ${latest_review.verdict} (score ${latest_review.score}) by ${formatAgentTag(latest_review.reviewer_agent, latest_review.reviewer_account)}`,
    );
    lines.push(
      ...formatBulletGroup("blocking_issues", latest_review.blocking_issues),
    );
  }
  const recentScratchpad = scratchpad_tail.slice(-5);
  if (recentScratchpad.length > 0) {
    lines.push("recent_scratchpad:");
    for (const entry of recentScratchpad) {
      const refs =
        entry.refs && entry.refs.length > 0
          ? ` [${entry.refs.join(", ")}]`
          : "";
      const tsTag = entry.ts ? `[${entry.ts}] ` : "";
      lines.push(
        `  - ${tsTag}[${entry.kind}] ${formatAgentTag(entry.agent, entry.account)}: ${entry.body}${refs}`,
      );
    }
  }
  lines.push("</task_blackboard>");
  return lines.join("\n");
}
