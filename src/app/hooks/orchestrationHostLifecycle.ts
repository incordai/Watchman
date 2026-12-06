// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  appendSteerUser,
  bindHarnessSession,
  canSteerHarness,
  forgetHarnessSession,
  isLiveHarness,
  respondHarnessApproval,
  respondHarnessQuestion,
  steerHarnessTurn,
  stopHarnessSession,
} from "../../integrations/harness";
import { isHarnessAvailable } from "../../integrations/harness/core/availability";
import {
  HARNESSES,
  newSession,
  sessionWorkCwd,
  type Session,
} from "../../features/sessions/model/session";
import {
  flushSessionWrites,
  getSession,
  setSessionArchived,
  shouldPersistSession,
  upsertSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { stopStreaming } from "../../integrations/harness/core/apply";
import {
  mergeModelSettings,
  modelsFor,
  resolveModel,
} from "../../features/sessions/model/models";
import { sessionChildHarnesses } from "../../features/sessions/model/handoff";
import { inheritedMemoryLink } from "../../features/sessions/model/sessionMemory";
import {
  providerAccountExists,
  sameProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import {
  explicitSlotProviderAccountId,
  orchRoleAccountSlotKey,
  orchTaskAccountSlotKey,
} from "../../features/providers/model/slotAccounts";
import { roleChoice } from "../../features/orchestration/model/orchestratorRoles";
import { withUsageLimitAccount } from "../../features/sessions/model/usageLimit";
import {
  headroomOf,
  isFallbackTargetReady,
  shouldTriggerFallback,
} from "../../features/providers/model/cliFallback";
import { bestAccountIdForHarness } from "./useCliFallback";
import {
  applySessionCheckpoint,
  flushSessionCheckpoint,
  forgetSessionCheckpoint,
  notifyReviewChanged,
  sessionCheckpointCleanupSafe,
} from "../../features/sessions/model/checkpoint";
import {
  orchestrationCheckoutCwd,
  orchestrationProjectCwd,
  workspaceIdentity,
  type OrchestrationHost,
  type OrchestrationRun,
  type OrchestrationTask,
} from "../../features/orchestration/model/orchestration";
import { replyToQuestion } from "../model/questionReply";
import {
  createOrchestrationWorktree,
  detachSessionWorktree,
  listWorktrees,
  orchestrationWorktreeBranchName,
  removeOrchestrationBranch,
  removeOrchestrationWorktree,
} from "../../features/source-control/model/worktrees";
import { setUpApprovedWorktree } from "../../features/source-control/model/worktreeSetup";
import { sameProjectPath } from "../../features/projects/model/recents";
import { pathKey } from "../../shared/lib/paths";
import { submitWithSettlement } from "../model/managedSubmission";
import type { SubmissionAcceptance } from "../model/submissionAcceptance";
import type { OrchestrationHostInput } from "./orchestrationHostTypes";

async function resolveWorkerWorkspace(
  run: OrchestrationRun,
  task: OrchestrationTask,
  projectCwd: string,
  leadCheckoutCwd: string,
  input: OrchestrationHostInput,
) {
  if (task.workspacePolicy === "shared") {
    return workspaceIdentity(projectCwd, leadCheckoutCwd);
  }
  if (task.workspace) {
    const listed = await listWorktrees(leadCheckoutCwd);
    const tree = listed.worktrees.find(
      (entry) => pathKey(entry.path) === pathKey(task.workspace!.checkoutCwd),
    );
    if (!tree) {
      throw new Error(
        "This worker's retained worktree is missing. Its saved changes cannot be retried automatically.",
      );
    }
    return workspaceIdentity(
      projectCwd,
      tree.path,
      tree.branch ?? task.workspace.branch,
      task.workspace.base,
    );
  }
  const tree = await createOrchestrationWorktree(
    leadCheckoutCwd,
    orchestrationWorktreeBranchName(task.id),
  );
  const skipped = await setUpApprovedWorktree(leadCheckoutCwd, tree.path);
  if (skipped) {
    input.enqueueHarnessEvent(run.leadId, { type: "status", text: skipped });
    input.flushHarnessEvents();
  }
  return workspaceIdentity(projectCwd, tree.path, tree.branch ?? undefined, tree.head);
}

function hasIncompatibleExistingWorker(
  existing: Session,
  run: OrchestrationRun,
  task: OrchestrationTask,
  projectCwd: string,
  checkoutCwd: string,
): boolean {
  const sameLead = existing.orchestrationLeadId === run.leadId;
  const modelChanged = !sameLead && (existing.harness !== task.harness || existing.model !== task.model);
  const wrongProject = !sameProjectPath(existing.cwd, projectCwd);
  const wrongCheckout = !existing.worktreeRemoved && !sameProjectPath(sessionWorkCwd(existing), checkoutCwd);
  return modelChanged || wrongProject || wrongCheckout;
}

function workerRoleFor(
  leadHarness: Session["harness"],
  task: Pick<OrchestrationTask, "harness" | "model" | "files" | "scopes">,
): "builder" | "reader" {
  if (task.files.length === 0 && task.scopes.length === 0) return "reader";
  const installed = HARNESSES.filter(isHarnessAvailable);
  const reader = roleChoice("reader", installed, leadHarness);
  const builder = roleChoice("builder", installed, leadHarness);
  const matches = (choice: ReturnType<typeof roleChoice>) =>
    Boolean(
      choice &&
        choice.harness === task.harness &&
        choice.model &&
        (task.model === choice.model || task.model.endsWith(`:${choice.model}`)),
    );
  if (matches(reader) && !matches(builder)) return "reader";
  return "builder";
}

function explicitTaskAccountFor(
  runId: string | undefined,
  task: Pick<OrchestrationTask, "id" | "assignmentId" | "title" | "harness">,
): string | undefined {
  if (!runId || !supportsProviderAccounts(task.harness)) return undefined;
  if (task.assignmentId) {
    const byAssignment = explicitSlotProviderAccountId(
      orchTaskAccountSlotKey(runId, task.assignmentId),
      task.harness,
    );
    if (byAssignment) return byAssignment;
  }
  if (task.id) {
    const byId = explicitSlotProviderAccountId(
      orchTaskAccountSlotKey(runId, task.id),
      task.harness,
    );
    if (byId) return byId;
  }
  return explicitSlotProviderAccountId(orchTaskAccountSlotKey(runId, task.title), task.harness);
}

function resolveWorkerAccountId(
  run: OrchestrationRun,
  task: OrchestrationTask,
  lead: Session,
  prior: Pick<Session, "harness" | "providerAccountId"> | null,
  preferPriorOverExplicitTask: boolean,
): string | undefined {
  if (!supportsProviderAccounts(task.harness)) return undefined;
  const now = Date.now();
  const validPrior =
    prior && prior.harness === task.harness && prior.providerAccountId && providerAccountExists(task.harness, prior.providerAccountId)
      ? prior.providerAccountId
      : undefined;
  const explicitTaskAcct = explicitTaskAccountFor(run.engine?.runId, task);
  const role = workerRoleFor(lead.harness, task);
  const explicitRoleAcct = explicitSlotProviderAccountId(
    orchRoleAccountSlotKey(lead.harness, role),
    task.harness,
  );
  const candidates = preferPriorOverExplicitTask
    ? [validPrior, explicitTaskAcct, explicitRoleAcct]
    : [explicitTaskAcct, validPrior, explicitRoleAcct];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const ready = isFallbackTargetReady(task.harness, task.model, candidate, now);
    const left = headroomOf(task.harness, task.model, candidate, now);
    if (ready && !shouldTriggerFallback(left)) return candidate;
  }
  return bestAccountIdForHarness(task.harness, now, task.model);
}

async function syncExistingWorkerSession(
  existing: Session,
  run: OrchestrationRun,
  task: OrchestrationTask,
  lead: Session,
  projectCwd: string,
  checkoutCwd: string,
  branch: string | undefined,
  input: OrchestrationHostInput,
) {
  if (hasIncompatibleExistingWorker(existing, run, task, projectCwd, checkoutCwd)) {
    throw new Error(
      "This worker's configuration changed. Restore its approved harness, model and project before retrying.",
    );
  }
  // Prefer a valid in-memory `existing.providerAccountId` ahead of the original
  // proposal's `explicitTaskAcct` so runtime CLI failover onto a healthy sibling
  // account is never reverted back to a failing primary on retry.
  const resolvedAccountId = resolveWorkerAccountId(run, task, lead, existing, true);
  const accountChanged =
    supportsProviderAccounts(task.harness) &&
    resolvedAccountId !== undefined &&
    (existing.harness !== task.harness ||
      !sameProviderAccountId(existing.providerAccountId, resolvedAccountId));
  let synced: Session = {
    ...existing,
    harness: task.harness,
    model: task.model,
    providerAccountId: supportsProviderAccounts(task.harness) ? resolvedAccountId : undefined,
    cwd: projectCwd,
    worktreeCwd: sameProjectPath(projectCwd, checkoutCwd) ? undefined : checkoutCwd,
    branch,
    worktreeRemoved: false,
    runtimeMode: lead.runtimeMode,
    orchestrationLeadId: run.leadId,
  };
  if (accountChanged && resolvedAccountId) {
    synced = withUsageLimitAccount(
      { ...synced, providerAccountId: existing.providerAccountId },
      resolvedAccountId,
      false,
    );
  }
  await upsertSession(synced);
  const next = input.sessionsRef.current.map((s) => (s.id === synced.id ? synced : s));
  input.sessionsRef.current = next;
  input.setSessions(next);
}

function buildFreshOrRestoredWorkerBase(
  restored: Session | null,
  run: OrchestrationRun,
  task: OrchestrationTask,
  lead: Session,
  projectCwd: string,
  checkoutCwd: string,
  branch: string | undefined,
): Session {
  const inMainCheckout = sameProjectPath(projectCwd, checkoutCwd);
  // Never spawn a worker onto an account that is signed out, expired, unavailable,
  // or at >= 97% (<= 3% left): automatically pick the healthiest sibling account.
  const taskAccountId = resolveWorkerAccountId(run, task, lead, restored, Boolean(restored));
  if (restored) {
    const accountChanged =
      supportsProviderAccounts(task.harness) &&
      taskAccountId !== undefined &&
      (restored.harness !== task.harness ||
        !sameProviderAccountId(restored.providerAccountId, taskAccountId));
    const baseRestored: Session = {
      ...restored,
      harness: task.harness,
      model: task.model,
      busy: false,
      cwd: projectCwd,
      worktreeCwd: inMainCheckout ? undefined : checkoutCwd,
      branch: inMainCheckout ? undefined : branch,
      worktreeRemoved: false,
      runtimeMode: lead.runtimeMode,
      providerAccountId: supportsProviderAccounts(task.harness) ? taskAccountId : undefined,
    };
    if (accountChanged && taskAccountId) {
      return withUsageLimitAccount(
        { ...baseRestored, providerAccountId: restored.providerAccountId },
        taskAccountId,
        false,
      );
    }
    return baseRestored;
  }
  const fresh: Session = {
    ...newSession(task.harness, projectCwd, task.model, lead.runtimeMode),
    ...(inMainCheckout ? {} : { worktreeCwd: checkoutCwd, branch }),
    ...(taskAccountId ? { providerAccountId: taskAccountId } : {}),
    ...(task.modelSettings
      ? {
          modelSettings: mergeModelSettings(
            resolveModel(task.harness, task.model),
            task.modelSettings,
          ),
        }
      : {}),
  };
  return { ...fresh, id: task.sessionId, title: task.title };
}

async function createWorkerForHost(
  run: OrchestrationRun,
  task: OrchestrationTask,
  input: OrchestrationHostInput,
) {
  const projectCwd = orchestrationProjectCwd(run);
  const leadCheckoutCwd = orchestrationCheckoutCwd(run);
  const lead = input.sessionsRef.current.find((session) => session.id === run.leadId);
  if (!lead) throw new Error("Lead session is unavailable");
  const workspace = await resolveWorkerWorkspace(run, task, projectCwd, leadCheckoutCwd, input);
  const checkoutCwd = workspace.checkoutCwd;
  const scratchDir = await invoke<string>("control_attach_worker", {
    leadId: run.leadId,
    sessionId: task.sessionId,
  });
  const existing = input.sessionsRef.current.find((s) => s.id === task.sessionId);
  if (existing) {
    await syncExistingWorkerSession(
      existing, run, task, lead, projectCwd, checkoutCwd, workspace.branch, input,
    );
    return { scratchDir, workspace };
  }
  const restored = await getSession(task.sessionId);
  if (
    restored &&
    restored.orchestrationLeadId !== run.leadId &&
    (restored.harness !== task.harness || restored.model !== task.model)
  ) {
    throw new Error(
      "The saved worker no longer matches its approved model. Create a new assignment.",
    );
  }
  const base = buildFreshOrRestoredWorkerBase(
    restored, run, task, lead, projectCwd, checkoutCwd, workspace.branch,
  );
  const memoryLink = base.memoryLink ?? inheritedMemoryLink(lead);
  const worker: Session = {
    ...base,
    ...(memoryLink ? { memoryLink } : {}),
    orchestrationLeadId: run.leadId,
  };
  if (worker.providerSessionId) {
    bindHarnessSession(
      worker.harness,
      worker.id,
      worker.providerSessionId,
      sessionWorkCwd(worker),
      worker.providerAccountId,
      worker.blocks,
    );
  }
  await upsertSession(worker);
  const next = [...input.sessionsRef.current, worker];
  input.sessionsRef.current = next;
  input.setSessions(next);
  return { scratchDir, workspace };
}

async function integrateWorkerForHost(
  run: OrchestrationRun,
  task: OrchestrationTask,
  input: OrchestrationHostInput,
) {
  const fromCwd = task.workspace?.checkoutCwd;
  if (!fromCwd) throw new Error("This worker's isolated checkout is unavailable");
  const session = input.sessionsRef.current.find((entry) => entry.id === task.sessionId);
  if (session) {
    await Promise.all(
      sessionChildHarnesses(session).map((h) => stopHarnessSession(h, task.sessionId)),
    );
  }
  await invoke("harness_kill", { sessionId: task.sessionId });
  await invoke("control_turn_finished", { sessionId: task.sessionId });
  await flushSessionCheckpoint(task.sessionId);
  const leadCheckout = orchestrationCheckoutCwd(run);
  const listed = await listWorktrees(leadCheckout);
  const workerTree = listed.worktrees.find((tree) => sameProjectPath(tree.path, fromCwd));
  const leadTree = listed.worktrees.find((tree) => sameProjectPath(tree.path, leadCheckout));
  if (!workerTree || !leadTree) {
    throw new Error(
      "The worker or lead checkout is no longer registered. The worker worktree was kept.",
    );
  }
  if (workerTree.head !== leadTree.head) {
    throw new Error(
      "The worker or lead branch moved while this task was running. The worker worktree was kept for manual review.",
    );
  }
  return applySessionCheckpoint(task.sessionId, fromCwd, leadCheckout);
}

async function removeLiveWorkerWorktree(
  run: OrchestrationRun,
  task: OrchestrationTask,
  path: string,
  input: OrchestrationHostInput,
) {
  input.onStop(task.sessionId, true);
  const session = input.sessionsRef.current.find((entry) => entry.id === task.sessionId);
  if (session) {
    await Promise.all(
      sessionChildHarnesses(session).map((h) => stopHarnessSession(h, task.sessionId)),
    );
  }
  await invoke("harness_kill", { sessionId: task.sessionId });
  await invoke("control_turn_finished", { sessionId: task.sessionId });
  await flushSessionWrites();
  input.checkOpenWorktreeFiles(path);
  const removed = await removeOrchestrationWorktree(orchestrationCheckoutCwd(run), path);
  const affected = new Set([task.sessionId, ...removed.sessionIds]);
  input.sessionsRef.current = input.sessionsRef.current.map((s) =>
    affected.has(s.id) ? detachSessionWorktree(s, removed.projectCwd, path) : s,
  );
  input.setSessions(input.sessionsRef.current);
  const detachSummary = (entry: SessionSummary) =>
    affected.has(entry.id) ? detachSessionWorktree(entry, removed.projectCwd, path) : entry;
  input.setHistory((current) => current.map(detachSummary));
  input.setStoredLinkedSessions((current) => current.map(detachSummary));
  if (session) {
    await Promise.allSettled(
      sessionChildHarnesses(session).map((h) => forgetHarnessSession(h, task.sessionId)),
    );
  }
}

async function cleanupWorkerForHost(
  run: OrchestrationRun,
  task: OrchestrationTask,
  onlyIfUnchanged: boolean | undefined,
  input: OrchestrationHostInput,
): Promise<boolean> {
  const workspace = task.workspace;
  if (!workspace || workspace.kind !== "worktree") return true;
  const path = workspace.checkoutCwd;
  await flushSessionCheckpoint(task.sessionId);
  const leadCheckout = orchestrationCheckoutCwd(run);
  const listed = await listWorktrees(leadCheckout);
  const workerTree = listed.worktrees.find((tree) => pathKey(tree.path) === pathKey(path));
  const exists = Boolean(workerTree);
  const failedOrCancelled = task.status === "failed" || task.status === "cancelled";
  if (!exists && onlyIfUnchanged && !failedOrCancelled) return false;
  const leadTree = listed.worktrees.find((tree) => sameProjectPath(tree.path, leadCheckout));
  if (!failedOrCancelled && exists && (!workerTree || !leadTree || workerTree.head !== leadTree.head)) {
    if (onlyIfUnchanged) return false;
    throw new Error(
      "The worker or lead branch moved before cleanup. The worker worktree was kept for manual review.",
    );
  }
  if (failedOrCancelled) {
    // Subagent failure/cancellation cleanup responsibility: always remove the failed worktree & temp branch
    // so failed subagents never leave orphaned worktrees behind on any project.
  } else if (onlyIfUnchanged) {
    if (!(await sessionCheckpointCleanupSafe(task.sessionId, path))) return false;
  } else if (exists) {
    await applySessionCheckpoint(task.sessionId, path, leadCheckout);
  }
  if (exists) {
    await removeLiveWorkerWorktree(run, task, path, input);
  } else {
    const detached = input.sessionsRef.current.find((entry) => entry.id === task.sessionId);
    if (detached && !detached.worktreeRemoved) {
      const next = detachSessionWorktree(detached, orchestrationProjectCwd(run), path);
      input.sessionsRef.current = input.sessionsRef.current.map((entry) =>
        entry.id === task.sessionId ? next : entry,
      );
      input.setSessions(input.sessionsRef.current);
      if (shouldPersistSession(next)) await upsertSession(next);
    }
  }
  if (workspace.branch) await removeOrchestrationBranch(leadCheckout, workspace.branch);
  await forgetSessionCheckpoint(task.sessionId);
  notifyReviewChanged(task.sessionId);
  return true;
}

async function steerSessionForHost(id: string, text: string, input: OrchestrationHostInput) {
  const session = input.sessionsRef.current.find((entry) => entry.id === id);
  if (!session) throw new Error("This agent is no longer available");
  if (!session.busy) {
    throw new Error("This agent is not running a turn; send it a fresh one with message.");
  }
  if (!isLiveHarness(session.harness) || !canSteerHarness(session.harness)) {
    throw new Error(
      `${session.harness} cannot take guidance mid-turn. Wait for the turn to finish, then use message.`,
    );
  }
  const next = input.sessionsRef.current.map((entry) =>
    entry.id === id ? appendSteerUser(entry, text) : entry,
  );
  input.sessionsRef.current = next;
  input.setSessions(next);
  await steerHarnessTurn({
    harness: session.harness,
    sessionId: id,
    cwd: sessionWorkCwd(session),
    model: session.model,
    modelSettings: session.modelSettings,
    text,
    promptParts: [{ origin: "automated:orchestration" }],
  });
}

export function buildOrchestrationHost(input: OrchestrationHostInput): OrchestrationHost {
  const host: OrchestrationHost = {
    session: (id) => input.sessionsRef.current.find((session) => session.id === id),
    sessions: () => input.sessionsRef.current,
    choices: () =>
      HARNESSES.filter(isHarnessAvailable).map((harness) => ({
        harness,
        models: modelsFor(harness).map(({ id, name }) => ({ id, name })),
      })),
    createWorker: (run, task) => createWorkerForHost(run, task, input),
    integrateWorker: (run, task) => integrateWorkerForHost(run, task, input),
    cleanupWorker: (run, task, onlyIfUnchanged) =>
      cleanupWorkerForHost(run, task, onlyIfUnchanged, input),
    submit: (id, text, done) => {
      void submitWithSettlement({
        submit: (onSettled) => {
          let acceptance: SubmissionAcceptance = false;
          flushSync(() => {
            acceptance = input.submitSession(id, text, [], { managed: true, onSettled });
          });
          return acceptance;
        },
        onSettled: done,
        rejectionMessage: "The selected agent session could not accept this turn.",
      }).catch(console.error);
    },
    steer: (id, text) => steerSessionForHost(id, text, input),
    respondApproval: (id, requestId, decision) => {
      const session = input.sessionsRef.current.find((entry) => entry.id === id);
      if (session) respondHarnessApproval(session.harness, id, requestId, decision);
    },
    answerQuestion: (id, requestId, reply) => {
      const session = input.sessionsRef.current.find((entry) => entry.id === id);
      if (!session) return;
      replyToQuestion(session, requestId, reply, {
        setSessions: input.setSessions,
        send: (text) => {
          if (session.busy) void host.steer(id, text).catch(console.error);
          else host.submit(id, text, () => undefined);
        },
        respond: () => respondHarnessQuestion(session.harness, id, requestId, reply),
      });
    },
    stop: async (id) => {
      const session = input.sessionsRef.current.find((entry) => entry.id === id);
      input.onStop(id, true);
      try {
        if (session) {
          await Promise.all(
            sessionChildHarnesses(session).map((h) => stopHarnessSession(h, id)),
          );
        }
      } finally {
        await invoke("harness_kill", { sessionId: id });
        await invoke("control_turn_finished", { sessionId: id });
      }
    },
    clearWorkers: async (run) => {
      const workerIds = new Set(run.tasks.map((task) => task.sessionId));
      for (const id of workerIds) {
        const worker = input.sessionsRef.current.find((entry) => entry.id === id);
        if (!worker) continue;
        await host.stop(id);
        const stopped = stopStreaming(worker);
        if (shouldPersistSession(stopped)) await upsertSession(stopped);
        await setSessionArchived(id, true);
      }
      input.sessionsRef.current = input.sessionsRef.current.filter((e) => !workerIds.has(e.id));
      input.setSessions(input.sessionsRef.current);
    },
  };
  return host;
}
