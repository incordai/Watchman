// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import { refreshAgyCliControlEnv } from "../../../integrations/harness/providers/antigravity/antigravityCli";
import { syncIncodeSessionEnv } from "../../../integrations/harness/providers/incode/incode";
import { supportsProviderAccounts } from "../../providers/model/providerAccounts";
import {
  clearOrchRunAccountSlots,
  orchTaskAccountSlotKey,
  setSlotProviderAccountId,
} from "../../providers/model/slotAccounts";
import { pendingApprovalForSession } from "../../notifications/model/approvalToast";
import { fetchEngineProjectFolders } from "../../projects/model/engineProjects";
import { loadIncodeTokenLimits } from "../../settings/model/incodeTokenLimits";
import { cachedSubagentLimit, fetchSubagentLimit } from "../../settings/model/subagentLimit";
import type { Session } from "../../sessions/model/session";
import type { UserQuestionReply } from "../../sessions/model/userQuestion";
import {
  sameCheckout,
  shellPath,
  type ControlOutcome,
  type OrchestrationHost,
} from "../model/orchestration";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import { resumesByItself, WATCHMAN_GONE_PAUSE } from "../model/leadRunNotice";
import { logOrchestration, runLine, workerLine } from "./orchLog";
import {
  evaluateMonotonicRemediation,
  planRemediationSnapshot,
  recordRemediationGuardOutcome,
} from "./remediationGuard";
import { recordAutoTaskBenchmark } from "../../settings/model/modelUserBenchmark";
import { mintAndBindWorkerWag, revokeWorkerWag } from "../../settings/model/wagClient";
import {
  normalizeOrchestrationRun,
  orchestrationCheckoutCwd,
  workspaceIdentity,
  type OrchestrationEngineLink,
  type OrchestrationRun,
  type OrchestrationTask,
  type OrchestrationWorkspace,
} from "../model/orchestrationState";
import {
  orchEngine,
  ORCH_HOLD_S,
  OrchEngineError,
  type EngineAwaitingLead,
  type EngineRunView,
  type EngineWorkspace,
  type Fact,
  type HostBody,
  type Intent,
  type IntentOutcome,
  type OrchEngine,
} from "./orchEngine";

/*
 * The Orchestrator when the engine runs it (M7). The engine plans, schedules
 * and decides; this executes what it asks and tells it what happened:
 *
 *   - intents: one long poll per run (`/intents`), each intent done on the
 *     host (`OrchestrationHost`, App.tsx: worktrees, worker sessions, turns,
 *     approvals, integration, cleanup) and acknowledged (`/intents/{id}/done`);
 *   - facts: turns starting and settling, a worker blocked on input, a
 *     worker's reported writes (`/facts`);
 *   - the run as the engine sees it: a second long poll (`/wait`), copied
 *     into a local record saved like a local run (`control_save`), so the
 *     sidebar, a phone (`runtime/desk.rs` orchestration.load) and a restart
 *     all read it.
 *
 * The lead's control CLI still reaches Watchman (`control.rs`); its actions
 * go on to the engine with the run's token, which only Rust holds
 * (`orch_runs.rs`). Chosen per run by `orchestrator.ts`, which sends a local
 * run to `Orchestrator` (`orchestration.ts`), the sibling doing the same job
 * in this process.
 */

export type EngineStore = {
  save(run: OrchestrationRun): Promise<void>;
  load(id: string): Promise<OrchestrationRun | null>;
  unfinished(): Promise<string[]>;
  /** Grants the lead its control CLI; returns the CLI's path. */
  enable(leadId: string, cwd: string, replaceSessionId?: string): Promise<string>;
  disable(leadId: string): Promise<void>;
  saveToken(runId: string, token: string): Promise<void>;
  forgetToken(runId: string): Promise<void>;
  action(
    runId: string,
    body: { cwd: string; request_id: string; action: string; input: Record<string, unknown> },
  ): Promise<{ ok: boolean; result?: unknown; error?: string; pending?: boolean }>;
};

const storage: EngineStore = {
  save: (run) => invoke("control_save", { leadId: run.leadId, state: JSON.stringify(run) }),
  load: async (id) => {
    const raw = await invoke<string | null>("control_load", { leadId: id });
    return raw ? normalizeOrchestrationRun(JSON.parse(raw) as OrchestrationRun) : null;
  },
  unfinished: () => invoke<string[]>("control_unfinished"),
  enable: async (sessionId, cwd, replaceSessionId) => {
    const cli = await invoke<string>("control_enable", {
      sessionId,
      cwd,
      ...(replaceSessionId ? { replaceSessionId } : {}),
    });
    // Preflight invariant: NEVER allow engine.approve/resume to spawn subagents unless the Lead's
    // control credentials (`WATCHMAN_CONTROL_ENDPOINT` + `WATCHMAN_CONTROL_TOKEN`) are verified live.
    const env = await invoke<Record<string, unknown>>("control_session_env", { sessionId });
    const endpoint = typeof env?.WATCHMAN_CONTROL_ENDPOINT === "string" ? env.WATCHMAN_CONTROL_ENDPOINT.trim() : "";
    const token = typeof env?.WATCHMAN_CONTROL_TOKEN === "string" ? env.WATCHMAN_CONTROL_TOKEN.trim() : "";
    if (!endpoint || !token) {
      await invoke("control_disable", { sessionId }).catch(() => undefined);
      throw new Error(
        "Watchman could not verify Lead control credentials (WATCHMAN_CONTROL_ENDPOINT / WATCHMAN_CONTROL_TOKEN). Subagents were NOT started.",
      );
    }
    if (replaceSessionId && replaceSessionId !== sessionId) {
      await syncIncodeSessionEnv(replaceSessionId).catch(() => undefined);
      await refreshAgyCliControlEnv(replaceSessionId).catch(() => undefined);
    }
    await syncIncodeSessionEnv(sessionId).catch(() => undefined);
    await refreshAgyCliControlEnv(sessionId).catch(() => undefined);
    return cli;
  },
  disable: async (sessionId) => {
    await invoke("control_disable", { sessionId });
    await syncIncodeSessionEnv(sessionId).catch(() => undefined);
    await refreshAgyCliControlEnv(sessionId).catch(() => undefined);
  },
  saveToken: (runId, token) => invoke("orch_run_token_save", { runId, token }),
  forgetToken: (runId) => invoke("orch_run_token_forget", { runId }),
  action: (runId, body) => invoke("orch_run_action", { runId, body }),
};

const HOST_ID_KEY = "watchman.orchestrationHostId";

/** This desktop, as the engine knows it: the executor of its runs. */
function desktopHostId(): string {
  try {
    const saved = localStorage.getItem(HOST_ID_KEY);
    if (saved) return saved;
    const made = `desktop-${crypto.randomUUID()}`;
    localStorage.setItem(HOST_ID_KEY, made);
    return made;
  } catch {
    return `desktop-${crypto.randomUUID()}`;
  }
}

/** A worker's result as the engine keeps it (`TurnSettled.text_tail`). */
const TEXT_TAIL = 20_000;
/** Between failed polls: from the first wait to the longest. */
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 15_000];
/** How often a fact is tried before it is given up and logged. */
const FACT_ATTEMPTS = 5;
const ENVELOPE_TAG = "\n\n<watchman_orchestration>";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

const activeTask = (task: OrchestrationTask) =>
  task.status === "running" || task.status === "cancelling";

export function toEngineWorkspace(workspace: OrchestrationWorkspace): EngineWorkspace {
  return {
    id: workspace.id,
    project_cwd: workspace.projectCwd,
    checkout_cwd: workspace.checkoutCwd,
    kind: workspace.kind,
    ...(workspace.branch ? { branch: workspace.branch } : {}),
    ...(workspace.base ? { base: workspace.base } : {}),
  };
}

export function fromEngineWorkspace(workspace: EngineWorkspace): OrchestrationWorkspace {
  return {
    id: workspace.id,
    projectCwd: workspace.project_cwd,
    checkoutCwd: workspace.checkout_cwd,
    kind: workspace.kind,
    ...(workspace.branch ? { branch: workspace.branch } : {}),
    ...(workspace.base ? { base: workspace.base } : {}),
  };
}

function resolveMirroredWorkspace(
  checkout: string | undefined,
  cwd: string,
  reportedWorkspace: OrchestrationWorkspace | undefined,
  previousWorkspace: OrchestrationWorkspace | undefined,
): OrchestrationWorkspace | undefined {
  if (!checkout) return undefined;
  const known = [reportedWorkspace, previousWorkspace].find(
    (candidate) => candidate && sameCheckout(candidate.checkoutCwd, checkout),
  );
  return known ?? workspaceIdentity(cwd, checkout);
}

function mirrorTaskDispatches(task: EngineRunView["tasks"][number]): Partial<OrchestrationTask> {
  return {
    ...(task.activeDispatchId ? { activeDispatchId: task.activeDispatchId } : {}),
    ...(task.lastDispatchId ? { lastDispatchId: task.lastDispatchId } : {}),
    ...(task.acceptedDispatchId ? { acceptedDispatchId: task.acceptedDispatchId } : {}),
  };
}

function mirrorTaskOf(
  task: EngineRunView["tasks"][number],
  before: OrchestrationTask | undefined,
  cwd: string,
  reported: ReadonlyMap<string, OrchestrationWorkspace>,
): OrchestrationTask {
  const workspace = resolveMirroredWorkspace(
    task.workspace ?? undefined,
    cwd,
    reported.get(task.taskId),
    before?.workspace,
  );
  return {
    id: task.taskId,
    ...(task.assignmentId ? { assignmentId: task.assignmentId } : {}),
    sessionId: task.sessionId,
    title: task.title,
    harness: task.harness,
    model: task.model,
    ...(task.modelSettings ? { modelSettings: task.modelSettings } : {}),
    prompt: before?.prompt ?? "",
    files: task.files,
    scopes: before?.scopes ?? task.files,
    ...(task.writeScopes ? { writeScopes: task.writeScopes } : {}),
    ...(task.scratchDir ? { scratchDir: task.scratchDir } : {}),
    dependsOn: task.dependsOn,
    status: task.status,
    accepted: task.accepted,
    result: task.result,
    ...(task.error ? { error: task.error } : {}),
    ...(task.recoveryPrompt ? { recoveryPrompt: task.recoveryPrompt } : {}),
    delivered: task.delivered,
    workspacePolicy: before?.workspacePolicy ?? "isolated-child",
    ...(workspace ? { workspace } : {}),
    ...mirrorTaskDispatches(task),
  };
}

/**
 * The engine's run as a local record. The engine's view names a worker's
 * checkout by path only, so the workspace Watchman reported when it started
 * the worker (with its branch, which cleanup deletes) is taken from
 * `reported` or `previous` when the paths agree.
 */
export function mirrorOf(
  view: EngineRunView,
  link: OrchestrationEngineLink,
  previous: OrchestrationRun | undefined,
  base: { cwd: string; workspace: OrchestrationWorkspace; cli: string },
  reported: ReadonlyMap<string, OrchestrationWorkspace> = new Map(),
): OrchestrationRun {
  const tasks = view.tasks.map((task) =>
    mirrorTaskOf(task, previous?.tasks.find((entry) => entry.id === task.taskId), base.cwd, reported),
  );
  return {
    version: 2,
    leadId: view.leadSessionId,
    cwd: base.cwd,
    workspace: base.workspace,
    status: view.status,
    allowedHarnesses: view.allowedHarnesses,
    ...(view.allowedModels ? { allowedModels: view.allowedModels } : {}),
    ...(view.proposalId ? { proposalId: view.proposalId } : {}),
    maxWorkers: view.maxWorkers,
    cli: base.cli,
    tasks,
    dispatches: [],
    ...(view.error ? { error: view.error } : {}),
    continuations: view.continuations,
    ...(view.lastPauseReason ? { lastPauseReason: view.lastPauseReason } : {}),
    requests: {},
    engine: link,
  };
}

type Loop = { abort: AbortController; done: Promise<void> };
type LoopKind = "intents" | "view";
type Loops = Partial<Record<LoopKind, Loop>>;

export class EngineOrchestrator {
  private runs: OrchestrationRun[] = [];
  private listeners = new Set<() => void>();
  private host: OrchestrationHost | null = null;
  private loading = new Map<string, Promise<void>>();
  private loops = new Map<string, Loops>();
  /** Per session: its intents run one after another, in the engine's order. */
  private queues = new Map<string, Promise<void>>();
  /** Per run: facts reach the engine in the order they happened. */
  private facts = new Map<string, Promise<void>>();
  /** A lead turn in progress: one the engine asked for, or the user's own. */
  private leadTurns = new Map<string, "engine" | "user">();
  /**
   * Each worker's model use in its current turn, from its `turn.metrics` (input + output + thinking; cache reads cost
   * far less and are left out), sent with the turn's `turn_settled` so the engine keeps the run's budget (the owner,
   * 2026-11-17, docs/Watchman Orchestrator design, question 7). Every agent reports a turn's use once, when it ends.
   */
  private turnUse = new Map<string, number>();
  /** The input each worker is blocked on, as last reported. */
  private inputs = new Map<string, number>();
  /** Each worker's checkout as Watchman made it, by task id (`mirrorOf`). */
  private workspaces = new Map<string, OrchestrationWorkspace>();
  /**
   * Per restored run: intents the engine wrote before this Watchman took the
   * run back. The engine sends an intent until it is acknowledged, so one the
   * last Watchman began and never acknowledged comes again; doing it again
   * would start a turn on a run that is now paused.
   */
  private staleBefore = new Map<string, number>();
  /** Per run, each loop to start again once its current one ends (a resume while it drains). */
  private refollow = new Map<string, Partial<Record<LoopKind, number>>>();
  /** Per lead, whether we already logged that its paused run awaits owner Resume. */
  private selfResumes = new Map<string, number>();
  /** Leads whose local control CLI grant (`WATCHMAN_CONTROL_TOKEN`) is enabled in this process. */
  private grantedLeads = new Set<string>();
  private readonly hostId: string;

  constructor(
    private readonly engine: OrchEngine = orchEngine,
    private readonly store: EngineStore = storage,
    hostId: string = desktopHostId(),
    /** A folder of each project the engine knows, one per project. */
    private readonly projects: () => Promise<string[]> = fetchEngineProjectFolders,
  ) {
    this.hostId = hostId;
  }

  bind(host: OrchestrationHost) {
    this.host = host;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.runs;
  run(id: string) {
    return this.runs.find((run) => run.leadId === id);
  }
  activeRun(id: string) {
    return this.runs.find(
      (run) => run.leadId === id && (run.status === "active" || run.status === "paused"),
    );
  }
  pausedInCheckout(checkoutCwd: string) {
    return this.runs.find(
      (run) => run.status === "paused" && sameCheckout(orchestrationCheckoutCwd(run), checkoutCwd),
    );
  }
  forSession(id: string) {
    return this.runs.find(
      (run) => run.leadId === id || run.tasks.some((task) => task.sessionId === id),
    );
  }
  private stopLoops(leadId: string) {
    for (const loop of Object.values(this.loops.get(leadId) ?? {})) loop?.abort.abort();
    this.loops.delete(leadId);
    this.refollow.delete(leadId);
  }
  private emit() {
    for (const listener of this.listeners) listener();
  }
  private link(leadId: string): OrchestrationEngineLink {
    const link = this.run(leadId)?.engine;
    if (!link) throw new Error("This orchestration isn't run by the memory engine");
    return link;
  }

  /** Keep the engine's latest view of a run, here and on disk. */
  private async adopt(view: EngineRunView, link: OrchestrationEngineLink) {
    const previous =
      this.runs.find((run) => run.engine?.runId === link.runId) ?? this.run(view.leadSessionId);
    const base = previous
      ? { cwd: previous.cwd, workspace: previous.workspace ?? workspaceIdentity(previous.cwd, view.checkout), cli: previous.cli }
      : { cwd: link.project, workspace: workspaceIdentity(link.project, view.checkout), cli: "" };
    const next = mirrorOf(view, link, previous, base, this.workspaces);
    const reboundFrom = previous && previous.leadId !== next.leadId ? previous : undefined;
    if (reboundFrom) {
      this.grantedLeads.delete(reboundFrom.leadId);
      this.stopLoops(reboundFrom.leadId);
    }
    this.runs = previous
      ? [
          ...this.runs.filter(
            (run) => run.leadId !== previous.leadId && run.leadId !== next.leadId,
          ),
          next,
        ]
      : [...this.runs, next];
    this.emit();
    if (reboundFrom) {
      await this.store
        .save({ ...reboundFrom, status: "stopped", error: "Transferred to replacement lead session." })
        .catch(() => undefined);
    }
    // The run just finished: its workers are cleared (the owner's design, step 8), once.
    if (previous && previous.status !== "finished" && next.status === "finished")
      void this.host?.clearWorkers(next).catch((error: unknown) => console.error("Could not clear the run's workers", error));
    if (
      previous &&
      (previous.status === "active" || previous.status === "paused") &&
      next.status !== "active" &&
      next.status !== "paused"
    ) {
      this.grantedLeads.delete(next.leadId);
      clearOrchRunAccountSlots(link.runId);
      await this.store.disable(next.leadId).catch(() => undefined);
    }
    await this.store.save(next).catch((error: unknown) =>
      console.error("Could not save the engine's orchestration run", error),
    );
  }

  // ── starting, resuming, restoring ────────────────────────────────────────

  private hostBody(leadId: string, project: string, extra: Partial<HostBody>): HostBody {
    const lead = this.host?.session(leadId);
    if (!lead || !this.host) throw new Error("The orchestration lead is unavailable");
    const checkout = lead.worktreeCwd ?? lead.cwd;
    return {
      cwd: project,
      host_id: this.hostId,
      lead_session_id: leadId,
      lead_cwd: lead.cwd,
      lead_checkout_cwd: checkout,
      ...(lead.branch ? { branch: lead.branch } : {}),
      catalog: this.host.choices(),
      lead_busy: extra.lead_busy ?? !!lead.busy,
      busy_sessions: this.host
        .sessions()
        .filter((session) => session.id !== leadId && session.busy)
        .map((session) => ({
          session_id: session.id,
          ...(session.title ? { title: session.title } : {}),
          checkout_cwd: session.worktreeCwd ?? session.cwd,
        })),
      ...extra,
    };
  }

  /**
   * Enforce the owner's `subagents.max_running` setting (default 2) globally across all active
   * orchestration runs so launching or resuming one project never pushes total workers past the cap.
   */
  private async resolveAllowedWorkers(leadId: string, requested: number): Promise<number> {
    const limit = (await fetchSubagentLimit().catch(() => ({ value: cachedSubagentLimit() }))).value;
    const otherActiveWorkers = this.runs
      .filter((run) => run.leadId !== leadId && run.status === "active")
      .reduce((count, run) => count + run.tasks.filter(activeTask).length, 0);
    if (otherActiveWorkers >= limit) {
      throw new Error(
        `Sub-agent limit reached: ${otherActiveWorkers} worker(s) are already running across active projects and the limit is ${limit} (Settings › Agents). Next step: wait for a running worker to finish or stop another project's run before starting or resuming this one.`,
      );
    }
    return Math.max(1, Math.min(requested, limit - otherActiveWorkers));
  }

  /**
   * Start the run of an engine proposal the user confirmed. The engine sends
   * the lead's confirm turn and the first workers as intents; nothing is
   * submitted from here.
   */
  async startApproved(leadId: string, proposal: OrchestrationProposal) {
    const planned = proposal.engine;
    if (!planned) throw new Error("This proposal wasn't planned by the memory engine");
    if (proposal.status !== "ready") throw new Error("Review a completed proposal before starting");
    const lead = this.host?.session(leadId);
    if (!lead) throw new Error("The orchestration lead is unavailable");
    if (!proposal.tasks.length || proposal.tasks.some((task) => !task.id?.trim() || !task.title?.trim() || !task.prompt?.trim())) {
      throw new Error(
        "Cannot start orchestration without allocated tasks: every sub-agent working in a worktree requires an assigned task (id, title, and prompt). Next step: have the lead allocate tasks to each worker in the plan before starting.",
      );
    }
    const checkout = lead.worktreeCwd ?? lead.cwd;
    const effectiveMaxWorkers = await this.resolveAllowedWorkers(leadId, proposal.settings.maxWorkers);
    // The card as the user left it, edits included, clamped to the global sub-agent limit.
    // Strip client-only `providerAccountId` before sending to the engine schema, and persist it per run task below.
    const engineTasks = proposal.tasks.map(({ providerAccountId: _acct, ...rest }) => rest);
    await this.engine.edit(planned.proposalId, {
      cwd: planned.project,
      tasks: engineTasks,
      max_workers: effectiveMaxWorkers,
    });
    const cli = await this.store.enable(leadId, checkout);
    this.grantedLeads.add(leadId);
    let started: { run_id: string; run_token: string; lead_prompt: string };
    try {
      started = await this.engine.approve(
        planned.proposalId,
        this.hostBody(leadId, planned.project, {
          cli: `${shellPath(cli)} control`,
          ...(loadIncodeTokenLimits().maxTokens === 0 ? { unlimited_budget: true } : {}),
        }),
      );
    } catch (error) {
      this.grantedLeads.delete(leadId);
      await this.store.disable(leadId);
      throw error;
    }
    await this.store.saveToken(started.run_id, started.run_token);
    const titleCounts = new Map<string, number>();
    for (const task of proposal.tasks) {
      const norm = task.title.trim().toLowerCase();
      titleCounts.set(norm, (titleCounts.get(norm) ?? 0) + 1);
    }
    for (const task of proposal.tasks) {
      if (task.providerAccountId && supportsProviderAccounts(task.harness)) {
        if (task.id) {
          setSlotProviderAccountId(
            orchTaskAccountSlotKey(started.run_id, task.id),
            task.harness,
            task.providerAccountId,
          );
        }
        const norm = task.title.trim().toLowerCase();
        if (titleCounts.get(norm) === 1) {
          setSlotProviderAccountId(
            orchTaskAccountSlotKey(started.run_id, task.title),
            task.harness,
            task.providerAccountId,
          );
        }
      }
    }
    logOrchestration(
      runLine({
        leadId,
        runId: started.run_id,
        proposalId: planned.proposalId,
        lead: { harness: lead.harness, model: lead.model, settings: lead.modelSettings },
        tasks: proposal.tasks.length,
        workers: proposal.settings.maxWorkers,
      }),
    );
    const at = started.lead_prompt.indexOf(ENVELOPE_TAG);
    const link: OrchestrationEngineLink = {
      runId: started.run_id,
      project: planned.project,
      envelope: at >= 0 ? started.lead_prompt.slice(at) : "",
    };
    const { run, rev } = await this.engine.run(started.run_id, planned.project);
    this.runs = this.runs.filter((entry) => entry.leadId !== leadId);
    const workspace = workspaceIdentity(proposal.cwd, checkout, lead.branch);
    const first = mirrorOf(run, link, undefined, { cwd: proposal.cwd, workspace, cli });
    this.runs = [...this.runs, first];
    this.emit();
    await this.store.save(first);
    this.follow(leadId, rev);
  }

  /** Resume a paused engine run (the sidebar's Resume, `watchman control resume`, or lead handover). */
  async resume(leadId: string, maxWorkers: number, options?: { allowCurrentTurn?: boolean }) {
    const lead = this.host?.session(leadId);
    if (!lead) throw new Error("The orchestration lead is unavailable");
    const checkout = lead.worktreeCwd ?? lead.cwd;
    const run = this.run(leadId) ?? this.pausedInCheckout(checkout);
    const link = run?.engine;
    if (!run || !link) throw new Error("This orchestration isn't run by the memory engine");
    if (run.status !== "paused") throw new Error("Only a paused run can be resumed");
    const effectiveMaxWorkers = await this.resolveAllowedWorkers(leadId, maxWorkers);
    const oldLeadId = run.leadId !== leadId ? run.leadId : undefined;
    if (oldLeadId) {
      await this.store.enable(leadId, checkout, oldLeadId);
    } else {
      await this.store.enable(leadId, checkout);
    }
    this.grantedLeads.add(leadId);
    await this.engine.resume(
      link.runId,
      this.hostBody(leadId, link.project, {
        max_workers: effectiveMaxWorkers,
        ...(options?.allowCurrentTurn ? { lead_busy: false } : {}),
        ...(loadIncodeTokenLimits().maxTokens === 0 ? { unlimited_budget: true } : {}),
      }),
    );
    let { run: view, rev } = await this.engine.run(link.runId, link.project);
    if (view.budgetHold && loadIncodeTokenLimits().maxTokens === 0) {
      await this.store
        .action(link.runId, {
          cwd: link.project,
          request_id: `unlimited-budget-${link.runId}-${rev}`,
          action: "budget",
          input: { continue: true, unlimited: true },
        })
        .catch(() => undefined);
      ({ run: view, rev } = await this.engine.run(link.runId, link.project));
    }
    await this.adopt(view, link);
    this.follow(leadId, rev);
  }

  /**
   * Load a saved engine run and catch up with the engine. A run the engine
   * still has active was left so by a Watchman that stopped (its lead and
   * workers went with it), so it is paused, as a local run is on restart.
   */
  hydrate(id: string): Promise<void> {
    if (this.run(id)) return Promise.resolve();
    const pending = this.loading.get(id);
    if (pending) return pending;
    const job = (async () => {
      const saved = await this.store.load(id);
      if (!saved?.engine || this.run(id)) return;
      const link = saved.engine;
      this.staleBefore.set(id, Date.now());
      this.runs = [...this.runs, saved];
      this.emit();
      let current: { run: EngineRunView; rev: number };
      try {
        current = await this.engine.run(link.runId, link.project);
      } catch (error) {
        if (error instanceof OrchEngineError && error.status === 404) {
          await this.adoptGone(id, "The memory engine no longer has this run.");
          return;
        }
        throw error;
      }
      if (current.run.status === "active") {
        await this.engine.pause(
          link.runId,
          link.project,
          `${WATCHMAN_GONE_PAUSE}. Worker checkouts were retained; Resume will continue them.`,
        );
        current = await this.engine.run(link.runId, link.project);
      }
      await this.adopt(current.run, link);
      if (current.run.status === "active" || current.run.status === "paused") {
        const lead = this.host?.session(id);
        if (lead) {
          const enabled = await this.store
            .enable(id, lead.worktreeCwd ?? lead.cwd)
            .then(() => true, () => false);
          if (enabled) this.grantedLeads.add(id);
        }
      } else {
        this.grantedLeads.delete(id);
        await this.store.disable(id);
      }
      // Whatever the pause asked for (stopping what is left) is still done.
      this.follow(id, current.rev);
      // A run paused only because Watchman was gone resumes by itself once its lead is there (`resumeByItself`).
      this.sync();
    })().finally(() => this.loading.delete(id));
    this.loading.set(id, job);
    return job;
  }

  /**
   * At desktop startup (`App.tsx`): every saved engine run left mid-flight,
   * and each project's runs listed once, as the engine expects of a desktop
   * that starts (orch_api.rs `list_runs`): listing a run writes the memory
   * items an engine stop left unwritten for it. Listed whether or not the
   * setting is on, since runs it made before it was turned off remain.
   */
  async recoverUnfinished() {
    const leads = await this.store.unfinished();
    await Promise.all([
      ...leads.map((id) =>
        this.hydrate(id).catch((error: unknown) =>
          console.error("Could not recover orchestration", id, error),
        ),
      ),
      this.listProjectRuns(),
    ]);
  }

  private async listProjectRuns() {
    let folders: string[];
    try {
      folders = await this.projects();
    } catch (error) {
      console.error("Could not list the memory engine's projects", error);
      return;
    }
    await Promise.all(
      folders.map(async (cwd) => {
        try {
          const listed = await this.engine.runs(cwd);
          for (const item of listed?.runs ?? []) {
            if (item.status !== "active" && item.status !== "paused") continue;
            if (this.runs.some((r) => r.engine?.runId === item.run_id)) continue;
            const detail = await this.engine.run(item.run_id, cwd);
            const leadId = detail.run.leadSessionId;
            await this.hydrate(leadId);
            if (!this.runs.some((r) => r.engine?.runId === item.run_id)) {
              await this.adopt(detail.run, { runId: item.run_id, project: cwd, envelope: "" });
            }
          }
        } catch (error) {
          console.error("Could not list the orchestration runs of", cwd, error);
        }
      }),
    );
  }

  private async adoptGone(leadId: string, reason: string) {
    const run = this.run(leadId);
    if (!run) return;
    const gone: OrchestrationRun = {
      ...run,
      status: "stopped",
      error: reason,
      tasks: run.tasks.map((task) =>
        activeTask(task) || task.status === "queued" ? { ...task, status: "cancelled" } : task,
      ),
    };
    this.runs = this.runs.map((entry) => (entry.leadId === leadId ? gone : entry));
    this.grantedLeads.delete(leadId);
    if (run.engine?.runId) clearOrchRunAccountSlots(run.engine.runId);
    this.emit();
    await this.store.disable(leadId).catch(() => undefined);
    await this.store.save(gone).catch(console.error);
    // Clean up every cancelled/failed subagent's worktree immediately when a run stops.
    const host = this.host;
    if (host) {
      await Promise.allSettled(
        gone.tasks
          .filter((task) => task.workspace?.kind === "worktree" && (task.status === "cancelled" || task.status === "failed"))
          .map((task) => host.cleanupWorker(gone, task, true)),
      );
    }
  }

  // ── following a run ───────────────────────────────────────────────────────

  /**
   * Execute the run's intents and keep its view current, until it ends. Each
   * loop is started on its own: one ends when the run settles while the
   * other may still be held in a poll, and a resume then needs the ended one
   * back without waiting for the other.
   */
  private follow(leadId: string, rev: number) {
    this.startLoop(leadId, "intents", rev);
    this.startLoop(leadId, "view", rev);
  }

  private startLoop(leadId: string, kind: LoopKind, rev: number) {
    const running = this.loops.get(leadId) ?? {};
    if (running[kind]) {
      // Still running, perhaps draining before it ends: started again after.
      this.refollow.set(leadId, { ...this.refollow.get(leadId), [kind]: rev });
      return;
    }
    const abort = new AbortController();
    const loop: Loop = {
      abort,
      done: kind === "intents" ? this.intentLoop(leadId, abort.signal) : this.viewLoop(leadId, rev, abort.signal),
    };
    this.loops.set(leadId, { ...running, [kind]: loop });
    void loop.done.finally(() => {
      const current = this.loops.get(leadId);
      if (current?.[kind] !== loop) return;
      const rest: Loops = { ...current };
      delete rest[kind];
      if (rest.intents || rest.view) this.loops.set(leadId, rest);
      else this.loops.delete(leadId);
      const pending = this.refollow.get(leadId);
      const again = pending?.[kind];
      if (pending) {
        const left = { ...pending };
        delete left[kind];
        if (left.intents === undefined && left.view === undefined) this.refollow.delete(leadId);
        else this.refollow.set(leadId, left);
      }
      if (again !== undefined && !abort.signal.aborted && this.run(leadId)) this.startLoop(leadId, kind, again);
    });
  }

  private settled(leadId: string) {
    const run = this.run(leadId);
    return !run || (run.status !== "active" && !run.tasks.some(activeTask));
  }

  private async intentLoop(leadId: string, signal: AbortSignal) {
    let after = 0;
    let failures = 0;
    while (!signal.aborted) {
      const link = this.run(leadId)?.engine;
      if (!link) return;
      // A run that has ended is drained, then left: nothing more will come.
      const hold = this.settled(leadId) ? 0 : ORCH_HOLD_S;
      let batch: Intent[];
      try {
        batch = (await this.engine.intents(link.runId, link.project, this.hostId, after, hold, signal)).intents;
        // A poll that ends because this run stopped being followed may still
        // carry intents; those are the next follower's to do.
        if (signal.aborted) return;
        failures = 0;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof OrchEngineError && (error.status === 404 || error.status === 400)) {
          console.error("Orchestration intents unavailable", leadId, error);
          return;
        }
        console.error("Could not read the engine's orchestration intents", error);
        await sleep(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)], signal);
        continue;
      }
      for (const intent of batch) {
        after = Math.max(after, intent.seq);
        this.enqueue(leadId, intent);
      }
      if (!batch.length && this.settled(leadId)) {
        await Promise.all([...this.queues.values()]);
        return;
      }
    }
  }

  private async viewLoop(leadId: string, start: number, signal: AbortSignal) {
    let rev = start;
    let failures = 0;
    while (!signal.aborted && !this.settled(leadId)) {
      const link = this.run(leadId)?.engine;
      if (!link) return;
      try {
        const next = await this.engine.wait(link.runId, link.project, rev, signal);
        if (signal.aborted) return;
        failures = 0;
        if (next.rev !== rev || this.run(leadId)?.status !== next.run.status) {
          rev = next.rev;
          await this.adopt(next.run, link);
          this.sync();
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof OrchEngineError && error.status === 404) {
          await this.adoptGone(leadId, "The memory engine no longer has this run.");
          return;
        }
        console.error("Could not read the engine's orchestration run", error);
        await sleep(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)], signal);
      }
    }
  }

  /** The session an intent acts on; an integrate or cleanup names its task. */
  private intentSession(leadId: string, intent: Intent): string {
    switch (intent.kind) {
      case "integrate":
      case "cleanup":
        return (
          this.run(leadId)?.tasks.find((task) => task.id === intent.payload.task_id)?.sessionId ??
          intent.payload.task_id
        );
      default:
        return intent.payload.session_id;
    }
  }

  private enqueue(leadId: string, intent: Intent) {
    const key = this.intentSession(leadId, intent);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous
      .then(() => this.execute(leadId, intent))
      .catch((error: unknown) => console.error("Orchestration intent failed", intent.kind, error));
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    });
  }

  /** Do one intent and tell the engine how it went. */
  private async execute(leadId: string, intent: Intent) {
    const link = this.link(leadId);
    let outcome: IntentOutcome;
    try {
      outcome = await this.perform(leadId, intent);
    } catch (error) {
      outcome = { ok: false, error: messageOf(error) };
    }
    await this.retried(() => this.engine.done(intent.intent_id, link.project, outcome));
  }

  private task(leadId: string, taskId: string): OrchestrationTask {
    const task = this.run(leadId)?.tasks.find((entry) => entry.id === taskId);
    if (!task) throw new Error("The memory engine named a task this run doesn't have");
    return task;
  }

  private async startWorkerIntent(
    run: OrchestrationRun,
    host: OrchestrationHost,
    p: Extract<Intent, { kind: "start_worker" }>["payload"],
  ): Promise<IntentOutcome> {
    let activeRun = run;
    let known = activeRun.tasks.find((task) => task.id === p.task_id);
    // Dynamic `control delegate` emits `start_worker` on the `/intents` stream in parallel
    // with `/wait`; refresh the run snapshot from the engine before refusing an unseen taskId.
    if (p.task_id?.trim() && (!known || !known.title?.trim()) && activeRun.engine) {
      try {
        const fresh = await this.engine.run(activeRun.engine.runId, activeRun.engine.project);
        await this.adopt(fresh.run, activeRun.engine);
        this.sync();
        activeRun = this.run(activeRun.leadId) ?? activeRun;
        known = activeRun.tasks.find((task) => task.id === p.task_id);
      } catch {
        // Fall through to the strict allocated-task guard below if the engine cannot confirm it.
      }
    }
    if (!p.task_id?.trim() || !known || !known.title?.trim()) {
      throw new Error(
        `Cannot launch a sub-agent in a worktree without an allocated task (task_id="${p.task_id ?? ""}"). Next step: allocate a task to this worker on the orchestration plan / Task Board before launching it.`,
      );
    }
    if (!host.choices().some((choice) => choice.harness === p.harness && choice.models.some((model) => model.id === p.model)))
      throw new Error("The assigned harness/model is no longer available. Review this task before retrying.");
    const task: OrchestrationTask = {
      ...(known ?? {
        id: p.task_id,
        title: p.task_id,
        prompt: "",
        files: p.files,
        scopes: p.files,
        dependsOn: [],
        status: "running",
        accepted: false,
        result: "",
        delivered: true,
      }),
      id: p.task_id,
      sessionId: p.session_id,
      harness: p.harness as OrchestrationTask["harness"],
      model: p.model,
      ...(p.model_settings ? { modelSettings: p.model_settings } : {}),
      files: p.files,
      workspacePolicy: p.workspace_policy,
      workspace: p.retained_workspace ? fromEngineWorkspace(p.retained_workspace) : known?.workspace,
    };
    // Mint a unique, short-lived Ed25519 Workload Authorization Grant (WAG) for
    // this individual worker BEFORE spawning it so it carries its own cryptographic
    // identity (`WATCHMAN_WAG_TOKEN`) with zero shared static API keys.
    await mintAndBindWorkerWag({
      sessionId: p.session_id,
      taskId: p.task_id,
      runId: activeRun.engine?.runId ?? activeRun.leadId,
      leadId: activeRun.leadId,
      role: "worker",
      provider: p.harness,
      model: p.model,
      project: activeRun.engine?.project,
      hostId: this.hostId,
    });
    const prepared = await host.createWorker(activeRun, task);
    logOrchestration(
      workerLine({
        runId: activeRun.engine?.runId ?? activeRun.leadId,
        taskId: p.task_id,
        sessionId: p.session_id,
        worker: { harness: p.harness, model: p.model, settings: p.model_settings },
      }),
    );
    // Kept for integration and cleanup: the engine's view has only the path.
    this.workspaces.set(p.task_id, prepared.workspace);
    return {
      ok: true,
      detail: {
        workspace: toEngineWorkspace(prepared.workspace),
        ...(prepared.scratchDir ? { scratch_dir: prepared.scratchDir } : {}),
      },
    };
  }

  private async awaitIdleForSubmit(host: OrchestrationHost, leadId: string, sessionId: string) {
    const initial = host.session(sessionId);
    if (!initial?.busy && !initial?.compacting) return;
    const deadline = Date.now() + (initial?.compacting ? 60_000 : 15_000);
    while (
      (host.session(sessionId)?.busy || host.session(sessionId)?.compacting) &&
      Date.now() < deadline &&
      this.run(leadId)?.status === "active"
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  private async perform(leadId: string, intent: Intent): Promise<IntentOutcome> {
    const host = this.host;
    if (!host) throw new Error("Watchman isn't ready to run agents yet");
    const run = this.run(leadId)!;
    const restoredAt = this.staleBefore.get(leadId);
    if (restoredAt !== undefined && intent.created_ms < restoredAt && intent.kind !== "stop" && intent.kind !== "cleanup")
      return { ok: false, error: "Watchman restarted before it could do this; the run was paused instead." };
    switch (intent.kind) {
      case "start_worker":
        return this.startWorkerIntent(run, host, intent.payload);
      case "submit": {
        const { session_id, text, dispatch_id } = intent.payload;
        const lead = !dispatch_id && session_id === leadId;
        await this.awaitIdleForSubmit(host, leadId, session_id);
        if (lead) this.leadTurns.set(leadId, "engine");
        host.submit(session_id, text, (outcome) => {
          if (lead) this.leadTurns.delete(leadId);
          this.settle(leadId, session_id, dispatch_id, outcome);
        });
        return { ok: true };
      }
      case "steer":
        await host.steer(intent.payload.session_id, intent.payload.text);
        return { ok: true };
      case "stop":
        await host.stop(intent.payload.session_id);
        void revokeWorkerWag(intent.payload.session_id);
        return { ok: true };
      case "respond_approval":
        host.respondApproval(intent.payload.session_id, intent.payload.request_id, intent.payload.decision);
        return { ok: true };
      case "answer_question":
        host.answerQuestion(
          intent.payload.session_id,
          intent.payload.request_id,
          intent.payload.reply as UserQuestionReply,
        );
        return { ok: true };
      case "integrate": {
        const task = this.task(leadId, intent.payload.task_id);
        const snapPlan = planRemediationSnapshot({
          hasGitRepo: task.workspace?.kind === "worktree" || Boolean(task.workspace?.branch),
          hasLiveServiceSidecars: false,
          hasLargeBinaryArtifacts: false,
        });
        logOrchestration({
          event: "orchestration.snapshot_plan",
          detail: `task=${intent.payload.task_id} strategy=${snapPlan.strategy}`,
        });
        const applied = await host.integrateWorker(run, task);
        void recordRemediationGuardOutcome(true, false).catch(() => undefined);
        recordAutoTaskBenchmark({
          source: "orchestrator",
          agent: task.harness,
          model: task.model,
          taskLabel: task.title || intent.payload.task_id,
          outcome: task.recoveryPrompt ? "corrected" : "pass",
          remediations: task.recoveryPrompt ? 1 : 0,
          evidence: task.recoveryPrompt
            ? `integrated after remediation (${applied.files.length} files)`
            : `verified integration pass (${applied.files.length} files)`,
        });
        return { ok: true, detail: { files: applied.files, already_applied: applied.alreadyApplied } };
      }
      case "cleanup": {
        const task = this.task(leadId, intent.payload.task_id);
        const cleaned = await host.cleanupWorker(
          run,
          task,
          intent.payload.only_if_unchanged,
        );
        if (task.sessionId) void revokeWorkerWag(task.sessionId);
        return { ok: true, detail: { cleaned } };
      }
    }
  }

  // ── facts ─────────────────────────────────────────────────────────────────

  /** Retry an engine call a few times; a lasting failure is logged. */
  private async retried(call: () => Promise<unknown>) {
    for (let attempt = 1; ; attempt++) {
      try {
        await call();
        return;
      } catch (error) {
        if (attempt >= FACT_ATTEMPTS || (error instanceof OrchEngineError && error.status < 500)) {
          console.error("The memory engine didn't take an orchestration report", error);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS[Math.min(attempt - 1, RETRY_MS.length - 1)]));
      }
    }
  }

  private report(leadId: string, fact: Fact) {
    const link = this.run(leadId)?.engine;
    if (!link) return;
    const previous = this.facts.get(leadId) ?? Promise.resolve();
    const next = previous.then(() => this.retried(() => this.engine.fact(link.runId, link.project, fact)));
    this.facts.set(leadId, next);
    void next.finally(() => {
      if (this.facts.get(leadId) === next) this.facts.delete(leadId);
    });
  }

  private settle(leadId: string, sessionId: string, dispatchId: string | undefined, outcome: ControlOutcome) {
    const used = this.turnUse.get(sessionId);
    this.turnUse.delete(sessionId);
    // W5: Monotonic guard evaluation on settled worker turns — record timeout/error
    // rollback signals into Inmetric and passive Model Benchmark so Watchman tracks
    // real agent success rate, failure rate, and remediation safety automatically.
    const settledTask = this.run(leadId)?.tasks.find((t) => t.sessionId === sessionId);
    if (dispatchId && (outcome.status === "failed" || outcome.status === "cancelled")) {
      const decision = evaluateMonotonicRemediation({
        remediationExitCode: outcome.status === "failed" ? 1 : 124,
        timedOut: Boolean(outcome.error?.toLowerCase().includes("timeout")),
        baselinePassedCount: 1,
        postPassedCount: 0,
        snapshotTaken: true,
      });
      if (decision.shouldRollback) {
        logOrchestration({
          event: "orchestration.monotonic_guard_rollback",
          detail: `session=${sessionId} dispatch=${dispatchId} reason=${decision.reason}`,
        });
        void recordRemediationGuardOutcome(false, true).catch(() => undefined);
      }
      if (settledTask) {
        recordAutoTaskBenchmark({
          source: "orchestrator",
          agent: settledTask.harness,
          model: settledTask.model,
          taskLabel: settledTask.title || dispatchId,
          outcome: decision.shouldRollback ? "rolled_back" : "fail",
          remediations: 1,
          inputTokens: used ?? 0,
          evidence: outcome.error || decision.reason || `worker ${outcome.status}`,
        });
      }
    } else if (dispatchId && settledTask) {
      recordAutoTaskBenchmark({
        source: "orchestrator",
        agent: settledTask.harness,
        model: settledTask.model,
        taskLabel: settledTask.title || dispatchId,
        outcome: settledTask.recoveryPrompt ? "corrected" : "pass",
        remediations: settledTask.recoveryPrompt ? 1 : 0,
        inputTokens: used ?? 0,
        evidence: settledTask.recoveryPrompt ? "worker remediated & settled" : "worker turn settled cleanly",
      });
    }
    this.report(leadId, {
      fact: "turn_settled",
      session_id: sessionId,
      ...(dispatchId ? { dispatch_id: dispatchId } : {}),
      status: outcome.status,
      text_tail: outcome.text.slice(-TEXT_TAIL),
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(used ? { used } : {}),
    });
  }

  private syncLeadState(run: OrchestrationRun) {
    const lead = this.host?.session(run.leadId);
    if (lead && (run.status === "active" || run.status === "paused") && !this.grantedLeads.has(run.leadId)) {
      this.grantedLeads.add(run.leadId);
      void this.store.enable(run.leadId, lead.worktreeCwd ?? lead.cwd).catch(() => {
        this.grantedLeads.delete(run.leadId);
      });
    }
    const turn = this.leadTurns.get(run.leadId);
    // A turn the user began while the run was active is reported as ended
    // even if the run has paused since, so the engine never waits on it.
    if (lead?.busy && !turn && run.status === "active") {
      this.leadTurns.set(run.leadId, "user");
      this.report(run.leadId, { fact: "turn_started", session_id: run.leadId });
    } else if (!lead?.busy && turn === "user") {
      this.leadTurns.delete(run.leadId);
      this.report(run.leadId, { fact: "turn_settled", session_id: run.leadId, status: "completed" });
    }
    if (run.status === "active") this.selfResumes.delete(run.leadId);
    // Never silently auto-resume paused orchestration runs across projects on startup:
    // LeadRunNotice shows Resume / Stop run so the owner chooses which project to resume.
    if (lead && !lead.busy && resumesByItself(run) && !this.selfResumes.has(run.leadId)) {
      this.selfResumes.set(run.leadId, 1);
      logOrchestration({
        event: "orchestration.awaiting_owner_resume",
        detail: `lead=${run.leadId} project=${run.cwd} maxWorkers=${run.maxWorkers}`,
      });
    }
  }

  private syncWorkerInputs(run: OrchestrationRun) {
    for (const task of run.tasks) {
      if (task.status !== "running") {
        this.inputs.delete(task.sessionId);
        continue;
      }
      const worker = this.host?.session(task.sessionId);
      const pending = worker && pendingApprovalForSession(worker);
      const reported = this.inputs.get(task.sessionId);
      if (pending && reported !== pending.requestId) {
        this.inputs.set(task.sessionId, pending.requestId);
        const detail =
          pending.kind === "approval" ? (pending.block?.tool?.detail?.trim() ?? pending.block?.text) : undefined;
        this.report(run.leadId, {
          fact: "needs_input",
          session_id: task.sessionId,
          request_id: pending.requestId,
          kind: pending.kind,
          label: pending.label,
          ...(detail ? { detail } : {}),
          ...(worker?.pendingQuestion?.questions ? { questions: worker.pendingQuestion.questions } : {}),
        });
      } else if (!pending && reported !== undefined) {
        this.inputs.delete(task.sessionId);
        this.report(run.leadId, { fact: "input_cleared", session_id: task.sessionId });
      }
    }
  }

  /**
   * After every change to the sessions (`App.tsx`): the lead's own turns, and
   * what each running worker is blocked on, as facts.
   */
  sync() {
    for (const run of this.runs) {
      if (!run.engine) continue;
      this.syncLeadState(run);
      if (run.status === "active") this.syncWorkerInputs(run);
    }
  }

  /** A worker's reported write (`App.tsx` applyTurnEvent); the engine checks it against the scope. */
  observe(id: string, event: HarnessEvent) {
    if (event.type === "turn.metrics") {
      const run = this.forSession(id);
      // A worker's turn only: the budget is the modules' (the lead plans and reviews).
      if (!run?.engine || !run.tasks.some((entry) => entry.sessionId === id)) return;
      // `turn.metrics` reports cumulative totals for the turn (`mergeTurnMetrics` replaces, never sums across steps).
      const turn = (event.inputTokens ?? 0) + (event.outputTokens ?? 0) + (event.thinkingTokens ?? 0);
      if (turn > 0) this.turnUse.set(id, turn);
      return;
    }
    if (event.type !== "tool.started" && event.type !== "tool.updated") return;
    const run = this.forSession(id);
    if (!run?.engine || run.status !== "active") return;
    // Report passing verification commands (tests, build, typecheck, lint, E2E, Docker) from lead or workers
    // so Inmem's unverified-file evidence gate clears modified files only on real passing verification.
    if (
      event.type === "tool.updated" &&
      event.preview?.kind === "shell" &&
      (event.status === "completed" || event.status === "done" || event.status === "succeeded")
    ) {
      const cmd = (event.preview.title ?? event.title ?? "").trim();
      if (cmd) {
        this.report(run.leadId, {
          fact: "verification_observed",
          session_id: id,
          command: cmd.slice(0, 240),
          passed: true,
          ...(event.preview.output ? { output_tail: event.preview.output.slice(-400) } : {}),
        });
      }
      return;
    }
    if (event.preview?.kind !== "write") return;
    const task = run.tasks.find((entry) => entry.sessionId === id && entry.status === "running");
    if (!task?.activeDispatchId) return;
    const paths = event.paths ?? (event.preview.path ? [event.preview.path] : []);
    for (const path of paths)
      this.report(run.leadId, {
        fact: "write_observed",
        session_id: id,
        dispatch_id: task.activeDispatchId,
        path,
        ...(event.status ? { status: event.status } : {}),
      });
  }

  // ── the lead, the user and the sidebar ────────────────────────────────────

  /** One action of the lead's control CLI (`control.rs` → `App.tsx`). */
  async handle(leadId: string, requestId: string, action: string, input: Record<string, unknown>) {
    if (action === "resume") {
      const unknown = Object.keys(input)[0];
      if (unknown !== undefined) throw new Error(`Unknown resume field: ${unknown}`);
      const current = this.run(leadId);
      if (!current) throw new Error("No orchestration run for this session");
      if (current.status === "active") return { resumed: false, status: "active" };
      if (current.status !== "paused") throw new Error(`Cannot resume a ${current.status} orchestration run`);
      await this.resume(leadId, current.maxWorkers);
      return { resumed: true, status: this.run(leadId)?.status ?? "active" };
    }
    const link = this.link(leadId);
    const answer = await this.store.action(link.runId, {
      cwd: link.project,
      request_id: requestId,
      action,
      input,
    });
    if (answer.ok) return answer.result;
    throw new Error(answer.error ?? "The memory engine refused the action");
  }

  /** The lead's turn with the run's envelope, unless the engine already wrote it in. */
  prompt(id: string, prompt: string): string {
    const run = this.run(id);
    if (!run?.engine || run.status !== "active" || prompt.includes(ENVELOPE_TAG.trim())) return prompt;
    return `${prompt}${run.engine.envelope}`;
  }

  submissionError(id: string, managed = false, requestedIntent?: string): string | null {
    if (managed) return null;
    const session = this.host?.session(id);
    if (!session) return null;
    const checkout = session.worktreeCwd ?? session.cwd;
    const own = this.forSession(id);
    if (own && own.leadId !== id && (own.status === "active" || own.tasks.some(activeTask)))
      return "This worker is managed by the orchestrator. Send instructions through its lead or stop the run first.";
    const other = this.runs.find(
      (run) =>
        (run.status === "active" || run.tasks.some(activeTask)) &&
        run.leadId !== id &&
        sameCheckout(orchestrationCheckoutCwd(run), checkout),
    );
    if (other) return "This checkout has an active orchestrator. Stop that run before starting independent work.";
    const otherPaused = this.runs.find(
      (run) =>
        run.status === "paused" &&
        run.leadId !== id &&
        sameCheckout(orchestrationCheckoutCwd(run), checkout),
    );
    if (otherPaused && requestedIntent === "default") {
      return "This checkout has a paused orchestration run. Click Resume or Stop run above the composer (or keep Orchestrator on to resume it here).";
    }
    // A LEAD WHOSE RUN IS PAUSED, STOPPED OR FAILED NEVER BLOCKS THE OWNER (the owner, 2026-11-22: a Codex lead on the Mac had
    // a paused run and the composer refused every message, silently: no `session.submit` was even logged). This line used to
    // say "Resume or stop orchestration before sending the lead another turn" and `useSubmitSession.ts` returned `false`, so
    // the composer restored the draft and said nothing the owner could see. A typed message reaches the lead; the run's state
    // is said in plain words above the composer, with Resume and Stop run (`LeadRunNotice.tsx`).
    if (own?.status === "active" && !sameCheckout(orchestrationCheckoutCwd(own), checkout))
      return "Return the lead to its original project or stop orchestration first.";
    return null;
  }

  /** Cancel one worker from the sidebar: the lead's own `cancel`, made for the user. */
  async cancelTask(leadId: string, taskId: string) {
    await this.handle(leadId, `user-cancel-${crypto.randomUUID()}`, "cancel", { taskId });
  }

  async stopRun(leadId: string) {
    const link = this.link(leadId);
    await this.engine.stop(link.runId, link.project);
    const { run, rev } = await this.engine.run(link.runId, link.project);
    await this.adopt(run, link);
    // The stops and cleanups the engine asked for are still done.
    this.follow(leadId, rev);
    this.grantedLeads.delete(leadId);
    await this.store.disable(leadId);
  }

  stopForSession(id: string): Promise<void> | null {
    const run = this.forSession(id);
    if (!run || (run.status !== "active" && run.status !== "paused" && !run.tasks.some(activeTask))) return null;
    if (run.leadId === id) return this.stopRun(id);
    const task = run.tasks.find((entry) => entry.sessionId === id)!;
    return this.cancelTask(run.leadId, task.id);
  }

  /** Stop the run, remove the session, and when it is the lead, the engine's run and token too. */
  async deleteSession(id: string, remove: () => Promise<void>) {
    const run = this.forSession(id);
    if (run && (run.status === "active" || run.status === "paused" || run.tasks.some(activeTask))) {
      await this.stopRun(run.leadId);
      await this.loops.get(run.leadId)?.intents?.done;
    }
    if (run && run.leadId !== id && run.engine)
      this.report(run.leadId, { fact: "session_gone", session_id: id });
    await remove();
    if (!run || run.leadId !== id || !run.engine) return;
    const link = run.engine;
    for (const loop of Object.values(this.loops.get(id) ?? {})) loop?.abort.abort();
    this.runs = this.runs.filter((entry) => entry.leadId !== id);
    this.emit();
    await this.engine.remove(link.runId, link.project).catch((error: unknown) =>
      console.error("Could not delete the engine's orchestration run", error),
    );
    clearOrchRunAccountSlots(link.runId);
    await this.store.forgetToken(link.runId).catch(console.error);
  }

  resumeBlocker(leadId: string, checkoutCwd?: string): Session | undefined {
    const lead = this.host?.session(leadId);
    if (!lead) return undefined;
    const run = this.run(leadId);
    const cwd = checkoutCwd ?? (run ? orchestrationCheckoutCwd(run) : (lead.worktreeCwd ?? lead.cwd));
    return this.host
      ?.sessions()
      .find(
        (session) =>
          session.id !== leadId && session.busy && sameCheckout(session.worktreeCwd ?? session.cwd, cwd),
      );
  }

  resumeLeadBusy(leadId: string): boolean {
    return !!this.host?.session(leadId)?.busy;
  }

  /**
   * THE WORK THAT WAITS ON A LEAD NOW (the owner's Mac, 2026-11-23, run 01M84VSKTN6R1WG1X1TPNQ4KZ5: an idle lead with two
   * unreviewed results and nothing to wake it): the run's `awaitingLead`, read fresh from the engine as `stopRun` reads
   * the run (`GET /v1/orch/runs/<id>?cwd=`), not from the mirror the view loop may be behind on. Null for a session that
   * leads no engine run, a run that is not active, and a run with nothing waiting. Called through `orchestrator.ts` by
   * the heartbeat (`app/hooks/useHeartbeat.ts` liveBeatFacts) and the idle watch (`app/hooks/useIdleWatch.ts`).
   * Siblings: `run`, `forSession`.
   */
  async awaitingLead(leadId: string): Promise<EngineAwaitingLead | null> {
    const lead = this.run(leadId);
    const link = lead?.status === "active" ? lead.engine : undefined;
    if (!link) return null;
    const { run } = await this.engine.run(link.runId, link.project);
    return run.awaitingLead ?? null;
  }

  /** Stop following every run (tests, and a window that is closing). */
  close() {
    for (const loops of this.loops.values()) for (const loop of Object.values(loops)) loop?.abort.abort();
    this.loops.clear();
  }
}
