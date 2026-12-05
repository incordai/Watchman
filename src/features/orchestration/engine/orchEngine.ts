// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { ENGINE_TIMEOUT_HEADER, ENGINE_TIMEOUT_MS, fetchEngine } from "../../memory/model/memoryEngine";
import { ownerAppHeaders } from "../../memory/model/ownerAppKey";
import type { HarnessId } from "../../sessions/model/session";
import type { OrchestrationChoice } from "../model/orchestrationPlan";
import type { TaskStatus, WorkspacePolicy } from "../model/orchestrationState";

/*
 * The engine's Orchestrator routes (`ENGINE_API.orch`), typed as the engine
 * serializes them (Inmem `src/api/orch_api.rs`,
 * `src/agents/orchestration/model.rs`, `machine.rs` `Fact`, `actions.rs` `view`).
 * Called by `engineOrchestrator.ts` and `engineProposal.ts`, and for the
 * planner's memory by `orchestrationMemory.ts`. Field names are the
 * engine's own: snake_case bodies, a camelCase run view.
 */

/** How long the engine holds a long poll (`MAX_HOLD_S`, orch_api.rs). */
export const ORCH_HOLD_S = 25;
/** A long poll may take the hold plus this much before Watchman gives up on it. */
const HOLD_MARGIN_MS = 10_000;

export type EngineWorkspace = {
  id: string;
  project_cwd: string;
  checkout_cwd: string;
  kind: "main" | "worktree";
  branch?: string;
  /** A worker's worktree: the commit it was made from, which the lead's review judges its whole change from. */
  base?: string;
};

export type IntentBody =
  | {
      kind: "start_worker";
      payload: {
        task_id: string;
        dispatch_id: string;
        session_id: string;
        harness: string;
        model: string;
        model_settings?: Record<string, string>;
        files: string[];
        workspace_policy: WorkspacePolicy;
        retained_workspace?: EngineWorkspace;
      };
    }
  | { kind: "submit"; payload: { session_id: string; text: string; dispatch_id?: string } }
  | { kind: "steer"; payload: { session_id: string; text: string } }
  | { kind: "stop"; payload: { session_id: string } }
  | {
      kind: "respond_approval";
      payload: { session_id: string; request_id: number; decision: "allow" | "deny" };
    }
  | {
      kind: "answer_question";
      payload: { session_id: string; request_id: number; reply: unknown };
    }
  | { kind: "integrate"; payload: { task_id: string; dispatch_id: string } }
  | {
      kind: "cleanup";
      payload: { task_id: string; dispatch_id?: string; only_if_unchanged: boolean };
    };

export type Intent = IntentBody & { intent_id: string; seq: number; created_ms: number };

export type IntentOutcome = { ok: boolean; detail?: unknown; error?: string };

export type Fact =
  | { fact: "turn_started"; session_id: string }
  | {
      fact: "turn_settled";
      session_id: string;
      dispatch_id?: string;
      status: "completed" | "failed" | "cancelled";
      text_tail?: string;
      error?: string;
      /** The turn's model use (input + output + thinking), for the run's budget. */
      used?: number;
    }
  | {
      fact: "needs_input";
      session_id: string;
      request_id: number;
      kind: "approval" | "question";
      label: string;
      detail?: string;
      questions?: unknown;
    }
  | { fact: "input_cleared"; session_id: string }
  | {
      fact: "write_observed";
      session_id: string;
      dispatch_id: string;
      path: string;
      status?: string;
    }
  | {
      fact: "verification_observed";
      session_id: string;
      command: string;
      passed: boolean;
      output_tail?: string;
    }
  | { fact: "session_gone"; session_id: string };

export type EngineNeedsInput = {
  kind: "approval" | "question";
  requestId: number;
  label: string;
  detail?: string | null;
  questions?: unknown;
};

export type EngineTaskView = {
  taskId: string;
  assignmentId?: string | null;
  sessionId: string;
  title: string;
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string> | null;
  files: string[];
  writeScopes?: string[] | null;
  scratchDir?: string | null;
  dependsOn: string[];
  status: TaskStatus;
  accepted: boolean;
  result: string;
  error?: string | null;
  recoveryPrompt?: string | null;
  delivered: boolean;
  /** The worker's checkout path. */
  workspace?: string | null;
  activeDispatchId?: string | null;
  lastDispatchId?: string | null;
  acceptedDispatchId?: string | null;
  waitingFor?: string | null;
  needsInput?: EngineNeedsInput | null;
};

/**
 * The work that waits on a run's lead (engine `actions.rs` awaiting_lead_view): the key of that state, the engine's own
 * prompt that tells the lead, and the tasks. Read by `EngineOrchestrator.awaitingLead` for the heartbeat and the idle
 * watch (`sessions/model/agentWatch.ts` leadsToWake), which wake an idle lead with it once per key.
 */
export type EngineAwaitingLead = {
  key: string;
  prompt: string;
  tasks: { taskId: string; title: string; status: TaskStatus }[];
};

export type EngineRunView = {
  runId: string;
  status: "active" | "paused" | "stopped" | "finished";
  leadSessionId: string;
  proposalId?: string | null;
  checkout: string;
  maxWorkers: number;
  allowedHarnesses: HarnessId[];
  allowedModels?: OrchestrationChoice[] | null;
  continuations: number;
  error?: string | null;
  lastPauseReason?: string | null;
  recovery?: string | null;
  tasks: EngineTaskView[];
  /** Present when the run paused new task dispatches for a token budget hold. */
  budgetHold?: unknown | null;
  /** What waits on the lead now; null when nothing does, absent from an engine from before. */
  awaitingLead?: EngineAwaitingLead | null;
};

/** One run in a project's list (`service.rs` `summary`). */
export type EngineRunSummary = {
  run_id: string;
  title: string;
  status: EngineRunView["status"];
  tasks: { task_id: string; title: string; harness: string; model: string; status: TaskStatus }[];
  updated_ms: number;
};

/** The engine's proposal card (`model.rs` Proposal), as much as Watchman reads. */
export type EngineProposal = {
  proposal_id: string;
  status: "planning" | "ready" | "invalid" | "approved" | "abandoned";
  title?: string;
  summary?: string;
  /** The plan in plain words for the owner. */
  explanation?: string | null;
  /** The engine's own task shape: read with `engineProposal.ts` `taskFromEngine`. */
  tasks?: unknown[];
  error?: string | null;
  response_tail?: string | null;
  /** The settings the card was planned with: the catalog the engine rated, and the bars (`engineProposal.ts`). */
  settings?: EngineRatedSettings;
  /** The scores and prices that changed since the last plan, one line each. */
  rating_changes?: string[];
};

/** The rated catalog and bars the engine gives a card (`model.rs` Settings): read by `engineProposal.ts` `ratedSettings`. */
export type EngineRatedSettings = {
  choices?: unknown[];
  roles?: { builder?: unknown; reader?: unknown };
  bars?: { simple?: number; standard?: number; hard?: number } | null;
};

/** One row of the engine's live model table (`model_table.rs` Row), as Settings › Orchestrator shows it. */
export type EngineModelRow = {
  agent: string;
  spec: string;
  model: string;
  tier: string;
  slug: string;
  /** The best measured index, and its effort. */
  index: number | null;
  effort: string | null;
  /** Every effort the benchmark measured, lowest index first. */
  efforts: { effort: string; index: number }[];
  /** The benchmark marks it deprecated (kept while its agent lists it). */
  deprecated: boolean;
  index_source: string;
  /** The day the index was last confirmed by its source. */
  index_date: string;
  price_in: number | null;
  price_out: number | null;
  price_source: string;
  /** The day the price was last confirmed by its source. */
  price_date: string;
  origin: "seed" | "benchmark" | "listed";
  owner: boolean;
};

/** One free public source's status at the last reading (`model_table.rs` SourceStatus). */
export type EngineSourceStatus = { name: string; url: string; ok: boolean; read: number; at_ms: number; error: string | null };

/** The engine's live model table (`GET /v1/orch/models`, `model_table_job.rs` view). */
export type EngineModelTable = {
  bars: { simple: number; standard: number; hard: number } | null;
  benchmark: string;
  price_list: string;
  refresh_days: number;
  refreshed_ms: number | null;
  sources: EngineSourceStatus[];
  rows: EngineModelRow[];
  changes: { at_ms: number; line: string }[];
  problems: string[];
};

/** The owner's correction of one row (`model_table.rs` Correction): `null` clears a value, absent leaves it. */
export type ModelCorrection = {
  agent: string;
  model: string;
  index?: number | null;
  effort?: string;
  price_in?: number | null;
  price_out?: number | null;
  tier?: string;
  clear?: boolean;
};

/** What the desktop tells the engine about itself when a run starts or resumes. */
export type HostBody = {
  cwd: string;
  host_id: string;
  lead_session_id: string;
  lead_cwd: string;
  lead_checkout_cwd: string;
  branch?: string;
  catalog: { harness: HarnessId; models: { id: string; name: string }[] }[];
  cli?: string;
  unlimited_budget?: boolean;
  lead_busy?: boolean;
  busy_sessions?: { session_id: string; title?: string; checkout_cwd: string }[];
  max_workers?: number;
};

/** A refusal or failure from the engine, carrying its HTTP status and its own reason. */
export class OrchEngineError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The engine's own words, without the status prefix (`goRefusal.ts` hands them to the lead). */
    readonly reason: string = message,
  ) {
    super(message);
    this.name = "OrchEngineError";
  }
}

async function call<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    token?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Headers of its own: the owner app's key on what only Watchman may report (`ownerAppKey.ts`). */
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const response = await fetchEngine(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    timeoutMs: init.timeoutMs,
    signal: init.signal,
  });
  const text = await response.text();
  let parsed: unknown = undefined;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!response.ok) {
    const reason =
      parsed && typeof parsed === "object" && typeof (parsed as { error?: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : text.trim() || response.statusText;
    throw new OrchEngineError(response.status, `The memory engine answered ${response.status}: ${reason}`, reason);
  }
  return parsed as T;
}

const longPoll = (timeoutS: number) => timeoutS * 1000 + HOLD_MARGIN_MS;

/** Extra socket margin so the engine can return cleanly right at `ENGINE_TIMEOUT_MS`. */
const PLAN_CONTEXT_HTTP_MARGIN_MS = 2_000;

export const orchEngine = {
  /**
   * The project's memory as the planner reads it, one block of sections.
   * Each part the engine could not read in time is named in `problems`; a
   * folder in no project is refused 404 `not_in_project`.
   */
  planContext: (body: { cwd: string; request: string }) =>
    call<{
      project: string;
      text: string;
      problems: string[];
      /**
       * What the text was made from. `milestone` (the roadmap's next milestone's id, null when none is
       * open) and `first_commit_needed` come from an engine that reads the roadmap and the repository
       * itself (Inmem `orchestration/roadmap_seed.rs`); an older engine sends neither.
       */
      sources?: { topics?: string[]; milestone?: string | null; first_commit_needed?: boolean };
    }>(ENGINE_API.orch.planContext, {
      body,
      headers: { [ENGINE_TIMEOUT_HEADER]: String(ENGINE_TIMEOUT_MS) },
      timeoutMs: ENGINE_TIMEOUT_MS + PLAN_CONTEXT_HTTP_MARGIN_MS,
    }),

  propose: (body: {
    cwd: string;
    lead_session_id: string;
    request: string;
    author: OrchestrationChoice;
    settings: {
      max_workers: number;
      choices: OrchestrationChoice[];
      roles?: Partial<Record<"builder" | "reader", OrchestrationChoice>>;
    };
    checkout_cwd?: string;
    /** The Drafting stage: a documents-only card (engine `plan.rs` DOCS_ONLY_RULE). */
    docs_only?: boolean;
  }) =>
    call<{ proposal_id: string; prompt: string; problems: string[]; settings?: EngineRatedSettings; rating_changes?: string[] }>(
      ENGINE_API.orch.proposals,
      {
        body,
        headers: { [ENGINE_TIMEOUT_HEADER]: String(ENGINE_TIMEOUT_MS) },
        timeoutMs: ENGINE_TIMEOUT_MS + PLAN_CONTEXT_HTTP_MARGIN_MS,
      },
    ),

  /** The live model table the planner prices tasks from (Settings › Orchestrator). */
  modelTable: () => call<EngineModelTable>(ENGINE_API.orch.models),

  /** The owner's correction of one row; the row after it. */
  correctModel: (body: ModelCorrection) => call<{ row: EngineModelRow }>(ENGINE_API.orch.models, { body }),

  /** Read the free public sources now; what came of it and the table after. */
  refreshModels: () =>
    call<{ outcome: { refreshed: boolean; why?: string; rated?: number; priced?: number }; table: EngineModelTable }>(
      ENGINE_API.orch.modelsRefresh,
      { method: "POST", timeoutMs: 120_000 },
    ),

  respond: (
    proposalId: string,
    body: { cwd: string; can_repair: boolean; text?: string; error?: string },
  ) =>
    call<{ proposal: EngineProposal; repair_prompt?: string }>(ENGINE_API.orch.response(proposalId), { body }),

  edit: (proposalId: string, body: { cwd: string; tasks: unknown[]; max_workers: number }) =>
    call<{ proposal: EngineProposal }>(ENGINE_API.orch.proposal(proposalId), { method: "PATCH", body }),

  // The owner's Go: only the owner's app approves a plan, so it carries the owner app's key (engine `api/orch_api.rs`
  // post_approve).
  approve: async (proposalId: string, body: HostBody) =>
    call<{ run_id: string; run_token: string; lead_prompt: string }>(ENGINE_API.orch.approve(proposalId), { body, headers: await ownerAppHeaders() }),

  /**
   * The project's newest runs (the engine's default, 20). Listing a run also
   * writes any memory items an engine stop left unwritten for it, which is
   * why the desktop lists each project's runs when it starts.
   */
  runs: (cwd: string) => call<{ runs: EngineRunSummary[] }>(ENGINE_API.orch.runs(cwd)),

  run: (runId: string, cwd: string) =>
    call<{ run: EngineRunView; rev: number }>(ENGINE_API.orch.run(runId, cwd)),

  wait: (runId: string, cwd: string, rev: number, signal?: AbortSignal) =>
    call<{ run: EngineRunView; rev: number }>(ENGINE_API.orch.wait(runId, cwd, rev, ORCH_HOLD_S), {
      timeoutMs: longPoll(ORCH_HOLD_S),
      signal,
    }),

  wake: (runId: string) =>
    call<{ ok: boolean; run_id: string; wake_seq: number }>(ENGINE_API.orch.wake(runId), {
      method: "POST",
    }),

  remove: (runId: string, cwd: string) =>
    call<{ ok: boolean }>(ENGINE_API.orch.run(runId, cwd), { method: "DELETE" }),

  /**
   * One lead CLI action, with the run's token. A refusal is HTTP 200 with
   * `ok: false`; still running after the hold is `pending: true`.
   */
  action: (runId: string, token: string, body: { cwd: string; request_id: string; action: string; input: Record<string, unknown> }) =>
    call<{ ok: boolean; result?: unknown; error?: string; pending?: boolean }>(ENGINE_API.orch.actions(runId), {
      body,
      token,
      timeoutMs: longPoll(ORCH_HOLD_S),
    }),

  pause: (runId: string, cwd: string, reason: string) =>
    call<{ ok: boolean }>(ENGINE_API.orch.pause(runId), { body: { cwd, reason } }),

  resume: (runId: string, body: HostBody) =>
    call<{ ok: boolean }>(ENGINE_API.orch.resume(runId), { body }),

  stop: (runId: string, cwd: string) => call<{ ok: boolean }>(ENGINE_API.orch.stop(runId), { body: { cwd } }),

  intents: (runId: string, cwd: string, hostId: string, after: number, timeoutS: number, signal?: AbortSignal) =>
    call<{ intents: Intent[] }>(ENGINE_API.orch.intents(runId, cwd, hostId, after, timeoutS), {
      timeoutMs: longPoll(timeoutS),
      signal,
    }),

  // Only Watchman reports what it did for a run, so the report carries the owner app's key (engine `api/orch_api.rs`
  // post_intent_done): an agent's own report of a worker's start, with a base of its choosing, is refused.
  done: async (intentId: string, cwd: string, outcome: IntentOutcome) =>
    call<{ ok: boolean }>(ENGINE_API.orch.done(intentId), { body: { cwd, ...outcome }, headers: await ownerAppHeaders() }),

  fact: (runId: string, cwd: string, fact: Fact) =>
    call<{ ok: boolean }>(ENGINE_API.orch.facts(runId), { body: { cwd, fact } }),
};

export type OrchEngine = typeof orchEngine;
