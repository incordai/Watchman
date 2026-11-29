// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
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
  type HarnessEvent,
} from "../../integrations/harness";
import { isHarnessAvailable } from "../../integrations/harness/core/availability";
import {
  HARNESSES,
  newSession,
  sessionDraftBlock,
  sessionWorkCwd,
  type Session,
} from "../../features/sessions/model/session";
import {
  flushSessionWrites,
  getSession,
  listSessionsByProject,
  setSessionArchived,
  shouldPersistSession,
  upsertSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { stopStreaming } from "../../integrations/harness/core/apply";
import { mergeModelSettings, modelsFor, resolveModel } from "../../features/sessions/model/models";
import { sessionChildHarnesses } from "../../features/sessions/model/handoff";
import { inheritedMemoryLink } from "../../features/sessions/model/sessionMemory";
import {
  applySessionCheckpoint,
  flushSessionCheckpoint,
  forgetSessionCheckpoint,
  notifyReviewChanged,
  sessionCheckpointCleanupSafe,
} from "../../features/sessions/model/checkpoint";
import {
  handleAgentApp,
  type AppSessionListing,
} from "../../features/agent-app/model/agentApp";
import {
  handleAgentTool,
  isAgentToolAction,
  type AdminRequest,
  type AdminResult,
  type AgentTerminal,
  type ShellState,
} from "../../features/agent-app/model/agentTools";
import type { BrowserRead, BrowserShot, BrowserTab, HiddenSecret, PointerAnswer, ProjectSecret, Watched } from "../../features/agent-app/model/agentTools";
import { emailHost } from "../../features/agent-app/model/agentEmail";
import { newProjectHost, type NewProjectAsk } from "../model/newProjectHost";
import { defaultResearchDeps, runResearch } from "../../features/chat/model/research/agentResearch";
import {
  chosenBrowserTab,
  openInBrowserTab,
  rustSpot,
  rustTarget,
  setBrowserTabView,
} from "../../features/browser/model/browserTabs";
import {
  orchestrationCheckoutCwd,
  orchestrationProjectCwd,
  workspaceIdentity,
  type OrchestrationHost,
} from "../../features/orchestration/model/orchestration";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { goRefusalReason, goRefusedPrompt } from "../../features/orchestration/model/goRefusal";
import { replyToQuestion } from "../model/questionReply";
import {
  TALK_MORE_PROMPT,
  replacedByResearch,
  validateOrchestrationSettings,
  withOrchestrationProposal,
  type OrchestrationProposal,
} from "../../features/orchestration/model/orchestrationPlan";
import {
  attachOrchestrationWorkers,
  consolidateOrchestrationTabs,
  prepareOrchestrationWorkerDetails,
} from "../../features/orchestration/model/orchestrationWorkspace";
import type { OrchestrationWorkerDetail } from "../../features/orchestration/ui/OrchestrationActions";
import {
  createOrchestrationWorktree,
  createWorktree,
  detachSessionWorktree,
  listWorktrees,
  orchestrationWorktreeBranchName,
  removeOrchestrationBranch,
  removeOrchestrationWorktree,
} from "../../features/source-control/model/worktrees";
import { setUpApprovedWorktree } from "../../features/source-control/model/worktreeSetup";
import {
  leafIds,
  newAgentTab,
  newTerminalFile,
  openEditorTab,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import {
  addTerminalToDock,
  createProjectTerminal,
  findProjectTerminal,
  mapProjectTerminal,
  type DockSide,
  type ProjectTerminalDock as ProjectTerminal,
} from "../../features/projects/model/projectTerminal";
import { sameProjectPath } from "../../features/projects/model/recents";
import { readTerminalOutput } from "../../features/terminal/model/terminalHistory";
import { NOTES_CHANGED_EVENT, upsertNote } from "../../features/notes";
import { onceEngineSettled } from "../../features/account/model/engineHost";
import { getPtyStatus, writePty } from "../../platform/tauri/pty";
import { IS_WIN } from "../../platform/tauri/platform";
import { unlessServing } from "../../platform/tauri/serving";
import { isWebClient } from "../../platform/web/mode";
import { pathKey } from "../../shared/lib/paths";
import { appLaunchOpensTab } from "../model/quickLaunchSession";
import { submitWithSettlement } from "../model/managedSubmission";
import type { SubmissionAcceptance } from "../model/submissionAcceptance";
import type { Submit } from "../workspaceSubmit";
import type { useSessionLaunch } from "./useSessionLaunch";

/*
 * THE ORCHESTRATION HOST (`App.tsx` Workspace): what the orchestrator
 * (`features/orchestration/model/orchestrator.ts`) runs through in this
 * window. It binds the host the orchestrator calls to create, integrate,
 * clean up, message, steer and stop worker sessions; keeps worker sessions
 * attached to their runs and their tabs consolidated; recovers a run left
 * mid-flight; answers the agents' app and admin requests (`agentApp.ts`,
 * `agentTools.ts`); and builds the worker list and actions the lead's pane
 * shows (`OrchestrationActions.tsx`). Sends turns through `useSubmitSession.ts`.
 */

export type OrchestrationHostInput = {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  tabs: WorkspaceTab[];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTabId: string;
  setActiveTabId: (id: string) => void;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
  projectCwdRef: MutableRefObject<string>;
  projectTerminalsRef: MutableRefObject<ProjectTerminal[]>;
  setProjectTerminals: Dispatch<SetStateAction<ProjectTerminal[]>>;
  lastDockSideRef: MutableRefObject<DockSide | null>;
  orchestrationRuns: ReturnType<typeof orchestrator.snapshot>;
  inspectedWorkerId: string | null;
  setInspectedWorkerId: Dispatch<SetStateAction<string | null>>;
  workerDetailRequest: WorkerDetailRequest | null;
  setWorkerDetailRequest: Dispatch<SetStateAction<WorkerDetailRequest | null>>;
  adminAskPending: MutableRefObject<boolean>;
  setAdminAsk: Dispatch<SetStateAction<AdminAsk | null>>;
  /** The new project the owner is asked about (`project.create`, `newProjectHost.ts`). */
  newProjectAskPending: MutableRefObject<boolean>;
  setNewProjectAsk: Dispatch<SetStateAction<NewProjectAsk | null>>;
  /** Moves the session into its new project folder (`App.tsx`). Must stay the same function: the request listener never re-binds. */
  onProjectCreated: (sessionId: string, path: string) => void;
  appReceipts: MutableRefObject<Map<string, { signature: string; promise: Promise<unknown> }>>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  checkOpenWorktreeFiles: (path: string) => void;
  focusOpenSession: (sessionId: string) => boolean;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  onSelectHistorySession: (sessionId: string) => Promise<void>;
  onOpenApprovalSession: (sessionId: string) => void;
  onStop: (sessionId: string, managed?: boolean) => void;
  submitSession: Submit;
  onSubmit: SessionLaunch["onSubmit"];
  submitSessionRef: SessionLaunch["submitSessionRef"];
  saveDraftRef: SessionLaunch["saveDraftRef"];
  ensureOpenSessionRef: SessionLaunch["ensureOpenSessionRef"];
  launchQuickSessionRef: SessionLaunch["launchQuickSessionRef"];
};

type SessionLaunch = ReturnType<typeof useSessionLaunch>;
type WorkerDetailRequest = { leadId: string; workers: OrchestrationWorkerDetail[] };
type AdminAsk = { request: AdminRequest; answer: (allowed: boolean) => void };

export function useOrchestrationHost(input: OrchestrationHostInput) {
  const {
    sessions,
    sessionsRef,
    setSessions,
    tabs,
    tabsRef,
    setTabs,
    activeTabId,
    setActiveTabId,
    setComposerFocused,
    setHistory,
    setStoredLinkedSessions,
    projectCwdRef,
    projectTerminalsRef,
    setProjectTerminals,
    lastDockSideRef,
    orchestrationRuns,
    inspectedWorkerId,
    setInspectedWorkerId,
    workerDetailRequest,
    setWorkerDetailRequest,
    adminAskPending,
    setAdminAsk,
    newProjectAskPending,
    setNewProjectAsk,
    onProjectCreated,
    appReceipts,
    enqueueHarnessEvent,
    flushHarnessEvents,
    checkOpenWorktreeFiles,
    focusOpenSession,
    ensureOpenSession,
    onSelectHistorySession,
    onOpenApprovalSession,
    onStop,
    submitSession,
    onSubmit,
    submitSessionRef,
    saveDraftRef,
    ensureOpenSessionRef,
    launchQuickSessionRef,
  } = input;

  useEffect(() => {
    setSessions((prev) => attachOrchestrationWorkers(prev, orchestrationRuns));
  }, [orchestrationRuns]);

  useEffect(() => {
    const next = consolidateOrchestrationTabs(
      tabs,
      activeTabId,
      orchestrationRuns,
    );
    if (next.tabs !== tabs) setTabs(next.tabs);
    if (next.activeTabId !== activeTabId) setActiveTabId(next.activeTabId);
  }, [tabs, activeTabId, orchestrationRuns]);

  useLayoutEffect(() => {
    const host: OrchestrationHost = {
      session: (id) => sessionsRef.current.find((session) => session.id === id),
      sessions: () => sessionsRef.current,
      choices: () =>
        HARNESSES.filter(isHarnessAvailable).map((harness) => ({
          harness,
          models: modelsFor(harness).map(({ id, name }) => ({ id, name })),
        })),
      createWorker: async (run, task) => {
        const projectCwd = orchestrationProjectCwd(run);
        const leadCheckoutCwd = orchestrationCheckoutCwd(run);
        const lead = sessionsRef.current.find(
          (session) => session.id === run.leadId,
        );
        if (!lead) throw new Error("Lead session is unavailable");
        const workspace =
          task.workspacePolicy === "shared"
            ? workspaceIdentity(projectCwd, leadCheckoutCwd)
            : task.workspace
              ? await listWorktrees(leadCheckoutCwd).then((listed) => {
                  const tree = listed.worktrees.find(
                    (entry) =>
                      pathKey(entry.path) ===
                      pathKey(task.workspace!.checkoutCwd),
                  );
                  if (!tree)
                    throw new Error(
                      "This worker's retained worktree is missing. Its saved changes cannot be retried automatically.",
                    );
                  // A retained worktree keeps the base recorded when it was made.
                  return workspaceIdentity(
                    projectCwd,
                    tree.path,
                    tree.branch ?? task.workspace!.branch,
                    task.workspace!.base,
                  );
                })
              : await createOrchestrationWorktree(
                  leadCheckoutCwd,
                  orchestrationWorktreeBranchName(task.id),
                ).then(async (tree) => {
                  // The repo's approved setup (dependencies, shared folders)
                  // before the worker starts; unapproved, the lead is told.
                  const skipped = await setUpApprovedWorktree(leadCheckoutCwd, tree.path);
                  if (skipped) {
                    enqueueHarnessEvent(run.leadId, { type: "status", text: skipped });
                    flushHarnessEvents();
                  }
                  // The commit it was made from, recorded in the run: the engine's review judges the worker's whole
                  // change from it (engine `cli/commit_check.rs` worktree_refusal).
                  return workspaceIdentity(
                    projectCwd,
                    tree.path,
                    tree.branch ?? undefined,
                    tree.head,
                  );
                });
        const checkoutCwd = workspace.checkoutCwd;
        const scratchDir = await invoke<string>("control_attach_worker", {
          leadId: run.leadId,
          sessionId: task.sessionId,
        });
        const existing = sessionsRef.current.find(
          (session) => session.id === task.sessionId,
        );
        if (existing) {
          const sameLead = existing.orchestrationLeadId === run.leadId;
          if (
            (!sameLead &&
              (existing.harness !== task.harness ||
                existing.model !== task.model)) ||
            !sameProjectPath(existing.cwd, projectCwd) ||
            (!existing.worktreeRemoved &&
              !sameProjectPath(sessionWorkCwd(existing), checkoutCwd))
          )
            throw new Error(
              "This worker's configuration changed. Restore its approved harness, model and project before retrying.",
            );
          // The lead's runtime mode governs its agents, including across a
          // change mid-run: auto stays auto, supervised asks the lead.
          const synced = {
            ...existing,
            harness: task.harness,
            model: task.model,
            cwd: projectCwd,
            worktreeCwd: sameProjectPath(projectCwd, checkoutCwd)
              ? undefined
              : checkoutCwd,
            branch: workspace.branch,
            worktreeRemoved: false,
            runtimeMode: lead.runtimeMode,
            orchestrationLeadId: run.leadId,
          };
          await upsertSession(synced);
          const next = sessionsRef.current.map((session) =>
            session.id === synced.id ? synced : session,
          );
          sessionsRef.current = next;
          setSessions(next);
          return { scratchDir, workspace };
        }
        const restored = await getSession(task.sessionId);
        if (
          restored &&
          restored.orchestrationLeadId !== run.leadId &&
          (restored.harness !== task.harness || restored.model !== task.model)
        )
          throw new Error(
            "The saved worker no longer matches its approved model. Create a new assignment.",
          );
        const fresh = {
          ...newSession(task.harness, projectCwd, task.model, lead.runtimeMode),
          ...(sameProjectPath(projectCwd, checkoutCwd)
            ? {}
            : { worktreeCwd: checkoutCwd, branch: workspace.branch }),
          ...(task.modelSettings
            ? {
                modelSettings: mergeModelSettings(
                  resolveModel(task.harness, task.model),
                  task.modelSettings,
                ),
              }
            : {}),
        };
        const base = restored
          ? {
              ...restored,
              busy: false,
              cwd: projectCwd,
              worktreeCwd: sameProjectPath(projectCwd, checkoutCwd)
                ? undefined
                : checkoutCwd,
              branch: sameProjectPath(projectCwd, checkoutCwd)
                ? undefined
                : workspace.branch,
              worktreeRemoved: false,
              runtimeMode: lead.runtimeMode,
            }
          : {
              ...fresh,
              id: task.sessionId,
              title: task.title,
            };
        // A worker carries its lead's topics, read when it starts
        // (sessionMemory.ts linkedTopicsMemory).
        const memoryLink = base.memoryLink ?? inheritedMemoryLink(lead);
        const worker = {
          ...base,
          ...(memoryLink ? { memoryLink } : {}),
          orchestrationLeadId: run.leadId,
        };
        if (worker.providerSessionId)
          bindHarnessSession(
            worker.harness,
            worker.id,
            worker.providerSessionId,
            sessionWorkCwd(worker),
            worker.providerAccountId,
            worker.blocks,
          );
        await upsertSession(worker);
        const next = [...sessionsRef.current, worker];
        sessionsRef.current = next;
        setSessions(next);
        // Workers belong to the lead's agent panel; no workspace tab is created.
        return { scratchDir, workspace };
      },
      integrateWorker: async (run, task) => {
        const fromCwd = task.workspace?.checkoutCwd;
        if (!fromCwd)
          throw new Error("This worker's isolated checkout is unavailable");
        const session = sessionsRef.current.find(
          (entry) => entry.id === task.sessionId,
        );
        if (session)
          await Promise.all(
            sessionChildHarnesses(session).map((harness) =>
              stopHarnessSession(harness, task.sessionId),
            ),
          );
        await invoke("harness_kill", { sessionId: task.sessionId });
        await invoke("control_turn_finished", { sessionId: task.sessionId });
        await flushSessionCheckpoint(task.sessionId);
        const listed = await listWorktrees(orchestrationCheckoutCwd(run));
        const workerTree = listed.worktrees.find((tree) =>
          sameProjectPath(tree.path, fromCwd),
        );
        const leadTree = listed.worktrees.find((tree) =>
          sameProjectPath(tree.path, orchestrationCheckoutCwd(run)),
        );
        if (!workerTree || !leadTree)
          throw new Error(
            "The worker or lead checkout is no longer registered. The worker worktree was kept.",
          );
        if (workerTree.head !== leadTree.head)
          throw new Error(
            "The worker or lead branch moved while this task was running. The worker worktree was kept for manual review.",
          );
        return applySessionCheckpoint(
          task.sessionId,
          fromCwd,
          orchestrationCheckoutCwd(run),
        );
      },
      cleanupWorker: async (run, task, onlyIfUnchanged) => {
        const workspace = task.workspace;
        if (!workspace || workspace.kind !== "worktree") return true;
        const path = workspace.checkoutCwd;
        await flushSessionCheckpoint(task.sessionId);
        const listed = await listWorktrees(orchestrationCheckoutCwd(run));
        const exists = listed.worktrees.some(
          (tree) => pathKey(tree.path) === pathKey(path),
        );
        if (!exists && onlyIfUnchanged) return false;
        const workerTree = listed.worktrees.find(
          (tree) => pathKey(tree.path) === pathKey(path),
        );
        const leadTree = listed.worktrees.find((tree) =>
          sameProjectPath(tree.path, orchestrationCheckoutCwd(run)),
        );
        if (
          exists &&
          (!workerTree || !leadTree || workerTree.head !== leadTree.head)
        ) {
          if (onlyIfUnchanged) return false;
          throw new Error(
            "The worker or lead branch moved before cleanup. The worker worktree was kept for manual review.",
          );
        }
        if (onlyIfUnchanged) {
          const safe = await sessionCheckpointCleanupSafe(task.sessionId, path);
          if (!safe) return false;
        } else if (exists) {
          // Re-verify immediately before destructive cleanup. The operation is
          // idempotent, so this also finishes a partially applied integration.
          await applySessionCheckpoint(
            task.sessionId,
            path,
            orchestrationCheckoutCwd(run),
          );
        }

        if (exists) {
          onStop(task.sessionId, true);
          const session = sessionsRef.current.find(
            (entry) => entry.id === task.sessionId,
          );
          if (session) {
            await Promise.all(
              sessionChildHarnesses(session).map((harness) =>
                stopHarnessSession(harness, task.sessionId),
              ),
            );
          }
          await invoke("harness_kill", { sessionId: task.sessionId });
          await invoke("control_turn_finished", {
            sessionId: task.sessionId,
          });
          await flushSessionWrites();
          checkOpenWorktreeFiles(path);
          const removed = await removeOrchestrationWorktree(
            orchestrationCheckoutCwd(run),
            path,
          );
          const affected = new Set([task.sessionId, ...removed.sessionIds]);
          sessionsRef.current = sessionsRef.current.map((session) =>
            affected.has(session.id)
              ? detachSessionWorktree(session, removed.projectCwd, path)
              : session,
          );
          setSessions(sessionsRef.current);
          const detachSummary = (entry: SessionSummary) =>
            affected.has(entry.id)
              ? detachSessionWorktree(entry, removed.projectCwd, path)
              : entry;
          setHistory((current) => current.map(detachSummary));
          setStoredLinkedSessions((current) => current.map(detachSummary));
          if (session)
            await Promise.allSettled(
              sessionChildHarnesses(session).map((harness) =>
                forgetHarnessSession(harness, task.sessionId),
              ),
            );
        } else {
          const detached = sessionsRef.current.find(
            (entry) => entry.id === task.sessionId,
          );
          if (detached && !detached.worktreeRemoved) {
            const next = detachSessionWorktree(
              detached,
              orchestrationProjectCwd(run),
              path,
            );
            sessionsRef.current = sessionsRef.current.map((entry) =>
              entry.id === task.sessionId ? next : entry,
            );
            setSessions(sessionsRef.current);
            if (shouldPersistSession(next)) await upsertSession(next);
          }
        }
        if (workspace.branch)
          await removeOrchestrationBranch(
            orchestrationCheckoutCwd(run),
            workspace.branch,
          );
        await forgetSessionCheckpoint(task.sessionId);
        notifyReviewChanged(task.sessionId);
        return true;
      },
      submit: (id, text, done) => {
        void submitWithSettlement({
          submit: (onSettled) => {
            let acceptance: SubmissionAcceptance = false;
            // Commit an immediate turn before another scheduler update. A
            // deferred submission flushes its own turn after synchronization.
            flushSync(() => {
              acceptance = submitSession(id, text, [], {
                managed: true,
                onSettled,
              });
            });
            return acceptance;
          },
          onSettled: done,
          rejectionMessage:
            "The selected agent session could not accept this turn.",
        }).catch(console.error);
      },
      steer: async (id, text) => {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        if (!session) throw new Error("This agent is no longer available");
        if (!session.busy)
          throw new Error(
            "This agent is not running a turn; send it a fresh one with message.",
          );
        if (
          !isLiveHarness(session.harness) ||
          !canSteerHarness(session.harness)
        )
          throw new Error(
            `${session.harness} cannot take guidance mid-turn. Wait for the turn to finish, then use message.`,
          );
        // Record it on the worker before dispatch, so its own transcript shows
        // why it changed course even if the harness call then fails.
        const next = sessionsRef.current.map((entry) =>
          entry.id === id ? appendSteerUser(entry, text) : entry,
        );
        sessionsRef.current = next;
        setSessions(next);
        await steerHarnessTurn({
          harness: session.harness,
          sessionId: id,
          cwd: sessionWorkCwd(session),
          model: session.model,
          modelSettings: session.modelSettings,
          text,
          // The scheduler's turn for a worker, not the owner's words.
          promptParts: [{ origin: "automated:orchestration" }],
        });
      },
      respondApproval: (id, requestId, decision) => {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        if (session)
          respondHarnessApproval(session.harness, id, requestId, decision);
      },
      answerQuestion: (id, requestId, reply) => {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        if (!session) return;
        // A card answered by message (Codex's async questions) is answered with the
        // worker's next turn, in the lead's words: a fresh turn once the worker's
        // has ended, a steer while it still runs. Any other card goes to the harness.
        replyToQuestion(session, requestId, reply, {
          setSessions,
          send: (text) => {
            if (session.busy) void host.steer(id, text).catch(console.error);
            else host.submit(id, text, () => undefined);
          },
          respond: () => respondHarnessQuestion(session.harness, id, requestId, reply),
        });
      },
      stop: async (id) => {
        const session = sessionsRef.current.find((entry) => entry.id === id);
        onStop(id, true);
        try {
          if (session)
            await Promise.all(
              sessionChildHarnesses(session).map((harness) =>
                stopHarnessSession(harness, id),
              ),
            );
        } finally {
          // Also reap processes left behind by a renderer reload, before the
          // corresponding session has been restored in this window.
          await invoke("harness_kill", { sessionId: id });
          await invoke("control_turn_finished", { sessionId: id });
        }
      },
      clearWorkers: async (run) => {
        // The owner's design, step 8: a finished run's sub-agents are cleared. Each worker's agent is stopped and its
        // session saved and archived (it stays in history and in memory), then it leaves the lead's panel.
        const workerIds = new Set(run.tasks.map((task) => task.sessionId));
        for (const id of workerIds) {
          const worker = sessionsRef.current.find((entry) => entry.id === id);
          if (!worker) continue;
          await host.stop(id);
          const stopped = stopStreaming(worker);
          if (shouldPersistSession(stopped)) await upsertSession(stopped);
          await setSessionArchived(id, true);
        }
        sessionsRef.current = sessionsRef.current.filter((entry) => !workerIds.has(entry.id));
        setSessions(sessionsRef.current);
      },
    };
    orchestrator.bind(host);
  }, [checkOpenWorktreeFiles, submitSession, onStop]);

  // A run left mid-flight (power cut, crash, reload) is paused now, with the
  // host bound above, not when its lead's pane is next opened. The desktop
  // owns runs, so a phone never does this, nor a server's hidden window
  // (`serving.ts`): no run starts there (a device only reads runs,
  // `runtime/engine.rs` engine_request), so none is left to recover.
  // Once the engine is up: recovering a run asks the engine for it, and a run
  // whose read fails then is not asked again this launch.
  useEffect(() => {
    if (isWebClient()) return;
    return unlessServing(() =>
      onceEngineSettled(() => void orchestrator.recoverUnfinished().catch(console.error)),
    );
  }, []);

  useEffect(() => {
    orchestrator.sync();
  }, [sessions]);

  useEffect(() => {
    const listening = listen<{
      id: string;
      namespace: string;
      sessionId: string;
      requestId: string;
      action: string;
      input: Record<string, unknown>;
    }>("watchman-control-request", ({ payload }) => {
      const handle = async () => {
        if (payload.namespace === "control") {
          return orchestrator.handle(
            payload.sessionId,
            payload.requestId,
            payload.action,
            payload.input,
          );
        }
        if (payload.namespace !== "app")
          throw new Error("Unknown CLI namespace");
        const source = sessionsRef.current.find(
          (session) => session.id === payload.sessionId,
        );
        if (
          !source ||
          source.inboxAsk ||
          source.orchestrationLeadId ||
          orchestrator.run(source.id)
        )
          throw new Error("This session cannot use the Watchman app CLI");
        const key = `${source.id}:${payload.requestId}`;
        const signature = JSON.stringify([payload.action, payload.input]);
        const previous = appReceipts.current.get(key);
        if (previous) {
          if (previous.signature !== signature)
            throw new Error("Request ID was already used with different input");
          return previous.promise;
        }
        // The terminal and browser (`agentTools.ts`): every agent's, guarded.
        // Terminals are found in the project docks and in workspace tabs; the
        // ones an agent opened go to its project's dock, beside the owner's.
        const projectTerminalFiles = (projectPath: string): AgentTerminal[] => {
          const files = [
            ...projectTerminalsRef.current.flatMap((dock) =>
              sameProjectPath(dock.projectPath, projectPath) ? dock.pane.files : [],
            ),
            ...tabsRef.current.flatMap((tab) =>
              [...tab.editorPanes, ...(tab.terminalPanes ?? [])].flatMap(
                (pane) => pane.files,
              ),
            ),
          ];
          const seen = new Set<string>();
          return files
            .filter(
              (file) =>
                file.terminal &&
                sameProjectPath(file.projectCwd ?? file.cwd, projectPath) &&
                !seen.has(file.id) &&
                !!seen.add(file.id),
            )
            .map((file) => ({
              id: file.id,
              title: file.path,
              cwd: file.cwd,
              // Saved with the tab (`workspaceSnapshot.ts`), so a restart
              // does not hand an agent's terminal to nobody, or the
              // owner's to an agent (security review, 2026-10-24).
              openedBy: file.openedBy,
              agent: !!file.terminalAgent,
            }));
        };
        const promise = isAgentToolAction(payload.action)
          ? handleAgentTool(source, payload.action, payload.input, {
              shell: IS_WIN ? "windows" : "posix",
              openTerminal: (projectPath, cwd, title, openedBy) => {
                const file = { ...newTerminalFile(cwd, title, projectPath), openedBy };
                setProjectTerminals((prev) =>
                  findProjectTerminal(prev, projectPath)
                    ? mapProjectTerminal(prev, projectPath, (dock) =>
                        addTerminalToDock(dock, file),
                      )
                    : [
                        ...prev,
                        createProjectTerminal(
                          projectPath,
                          file,
                          lastDockSideRef.current ?? "bottom",
                        ),
                      ],
                );
                return file.id;
              },
              terminals: projectTerminalFiles,
              running: (id) =>
                getPtyStatus(id).then(
                  () => true,
                  () => false,
                ),
              shellState: (id) =>
                invoke<ShellState>("pty_shell_state", { id }).then((state) => ({
                  busy: state.busy !== false,
                  cwd: state.cwd ?? null,
                })),
              write: (id, data) => writePty(id, data),
              read: (id) => readTerminalOutput(id),
              guard: (sessionId, cwd, command, cwdIsStart) =>
                invoke<void>("agent_guard", {
                  sessionId,
                  cwd,
                  command,
                  cwdIsStart: !!cwdIsStart,
                }),
              resolveCwd: (cwd, roots) =>
                invoke<string>("agent_resolve_cwd", { cwd, roots }),
              openBrowser: openInBrowserTab,
              browser: {
                read: (tab) => invoke<BrowserRead>("browser_agent_read", { id: chosenBrowserTab(tab) }),
                act: (tab, action, target) =>
                  invoke<string>("browser_agent_act", {
                    id: chosenBrowserTab(tab),
                    action,
                    // For a type `text` is what is typed, and the field's own visible text is `find`.
                    target: rustTarget(target, action === "type" ? target.find : target.text),
                    text: action === "type" ? (target.text ?? null) : null,
                  }),
                reload: (tab) => invoke<string>("browser_agent_reload", { id: chosenBrowserTab(tab) }),
                navigate: (tab, url) => invoke<void>("browser_agent_navigate", { id: tab, url }),
                pointer: (tab, request) =>
                  invoke<PointerAnswer>("browser_agent_pointer", {
                    id: chosenBrowserTab(tab),
                    request: {
                      action: request.action,
                      at: request.at ? rustSpot(request.at) : null,
                      from: request.from ? rustSpot(request.from) : null,
                      to: request.to ? rustSpot(request.to) : null,
                      shape: request.shape ?? {},
                      watch: request.watch ?? null,
                      devUrl: request.devUrl ?? null,
                    },
                  }),
                watch: (tab, request, devUrl) =>
                  invoke<Watched>("browser_agent_watch", {
                    id: chosenBrowserTab(tab),
                    spec: request,
                    devUrl: devUrl ?? null,
                  }),
                snapshot: (tab, views, full, moment, target) =>
                  invoke<BrowserShot[]>("browser_agent_snapshot", {
                    id: chosenBrowserTab(tab),
                    views,
                    full,
                    moment: moment ?? null,
                    target: target ? { ...rustTarget(target, target.text), rect: target.rect ?? null } : null,
                  }),
                pick: (tab, target) =>
                  invoke<unknown>("browser_agent_pick", {
                    id: chosenBrowserTab(tab),
                    target: rustTarget(target, target.text),
                  }),
                tabOf: chosenBrowserTab,
                tabs: () => invoke<BrowserTab[]>("browser_agent_tabs"),
                look: (tab, request) =>
                  invoke<unknown>("browser_agent_look", {
                    id: tab,
                    request: {
                      views: request.views,
                      select: request.select ? rustTarget(request.select, request.select.text) : null,
                      full: request.full,
                      waitFor: request.waitFor ?? null,
                      waitMs: request.waitMs ?? null,
                      read: request.read,
                      opened: request.opened,
                    },
                  }),
                wait: (tab, what, timeoutMs) =>
                  invoke<{ satisfied: boolean; waitedMs: number }>("browser_agent_wait", {
                    id: chosenBrowserTab(tab),
                    selector: what.selector ?? null,
                    text: what.text ?? null,
                    timeoutMs: timeoutMs ?? null,
                  }),
                console: (tab) => invoke<unknown>("browser_agent_console", { id: chosenBrowserTab(tab) }),
                // Only a local page runs a script (`page_tools.rs` local_page); the project's
                // own dev server counts as local too.
                eval: (tab, script, devUrl) =>
                  invoke<{ value: string }>("browser_agent_eval", {
                    id: chosenBrowserTab(tab),
                    script,
                    devUrl: devUrl ?? null,
                  }),
                view: (tab, view) => setBrowserTabView(chosenBrowserTab(tab), view),
              },
              digest: (command) =>
                invoke<string>("agent_command_digest", { command }),
              askOwner: (request, signal) => {
                // One card at a time: a second request is refused, not queued
                // behind a card the owner may not have seen yet.
                if (adminAskPending.current)
                  return Promise.reject(
                    new Error(
                      "The owner is already being asked about another administrator command; try again shortly.",
                    ),
                  );
                adminAskPending.current = true;
                return new Promise<boolean>((resolve) => {
                  let settled = false;
                  const answer = (allowed: boolean) => {
                    if (settled) return;
                    settled = true;
                    adminAskPending.current = false;
                    setAdminAsk(null);
                    resolve(allowed);
                  };
                  signal.addEventListener("abort", () => answer(false));
                  setAdminAsk({ request, answer });
                });
              },
              runAdmin: (command, cwd, approvedDigest) =>
                invoke<AdminResult>("agent_run_admin", { command, cwd, approvedDigest }),
              ...newProjectHost({
                pending: newProjectAskPending,
                setAsk: setNewProjectAsk,
                onProjectCreated,
              }),
              // The agent's request to the orchestrator (a milestone, or one task on another harness): the owner's
              // own Orchestrator request, queued in its session and sent when its turn ends (`useQueuedTurns.ts`).
              proposeOrchestration: (sessionId, request) => {
                const session = sessionsRef.current.find((s) => s.id === sessionId);
                if (!session) return { queued: false, reason: "This session is not open in Watchman." };
                if ((session.queuedMessages ?? []).some((m) => m.intent === "orchestrate"))
                  return { queued: false, reason: "An orchestration request is already queued in this session." };
                setSessions((prev) =>
                  prev.map((s) =>
                    s.id === sessionId ? { ...s, queuedMessages: [...(s.queuedMessages ?? []), request] } : s,
                  ),
                );
                return { queued: true };
              },
              // This machine's reader and the settings as they are now; keys stay in Rust.
              research: async (request) => runResearch(request, await defaultResearchDeps()),
              email: emailHost,
              // A project's secrets: values stay in Rust and the OS credential store (`project_secrets.rs`).
              secrets: {
                hide: (cwd, file, line) => invoke<HiddenSecret>("project_secret_hide", { cwd, file, line }),
                list: (cwd) => invoke<ProjectSecret[]>("project_secrets_list", { cwd }),
              },
              // Redacted in Rust, which alone holds the values: the answer goes there as text and comes back without them.
              redact: async (cwd, answer) =>
                answer === undefined
                  ? answer
                  : JSON.parse(await invoke<string>("project_secrets_redact", { cwd, text: JSON.stringify(answer) })),
              wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
            })
          : handleAgentApp(
          source,
          payload.requestId,
          payload.action,
          payload.input,
          {
            start: async (launch, id, placement) => {
              const open = sessionsRef.current.find(
                (session) => session.id === id,
              );
              const stored = open ? null : await getSession(id);
              const existing = open ?? stored;
              const previous = existing?.blocks.find(
                (block) => block.appRequestId === id,
              );
              if (previous) {
                if (
                  previous.text !== launch.prompt ||
                  (!launch.draft && !!previous.draft)
                )
                  throw new Error("Request ID was already used for another session launch");
                return;
              }
              if (
                existing?.blocks.some(
                  (block) => block.role === "user" && !block.draft,
                )
              )
                return;
              if (existing && sessionDraftBlock(existing))
                throw new Error("Session ID already has a different draft");
              // Started sessions wait in the sidebar until the user opens
              // one. Only an explicit split or a reveal opens a tab.
              // A session another agent starts: its prompt is that agent's, not the owner's.
              await launchQuickSessionRef.current(
                { ...launch, origin: "automated:agent_start" },
                id,
                placement,
                appLaunchOpensTab(launch, placement),
              );
            },
            sessions: async (cwd): Promise<AppSessionListing[]> => {
              const stored = await listSessionsByProject(cwd);
              const byId = new Map<string, AppSessionListing>();
              for (const session of stored) {
                if (session.orchestrationLeadId) continue;
                byId.set(session.id, {
                  id: session.id,
                  title: session.title,
                  harness: session.harness,
                  model: session.model,
                  busy: false,
                  hasDraft: !!session.draft,
                });
              }
              for (const session of sessionsRef.current) {
                if (
                  session.orchestrationLeadId ||
                  !sameProjectPath(session.cwd, cwd)
                )
                  continue;
                byId.set(session.id, {
                  id: session.id,
                  title: session.title,
                  harness: session.harness,
                  model: session.model,
                  busy: !!session.busy,
                  hasDraft: !!sessionDraftBlock(session),
                });
              }
              return [...byId.values()];
            },
            session: async (id) => {
              const target =
                sessionsRef.current.find((session) => session.id === id) ??
                (await getSession(id));
              return target &&
                !target.orchestrationLeadId &&
                sameProjectPath(target.cwd, source.cwd)
                ? target
                : null;
            },
            send: async (id, prompt, requestId) => {
              const target = await ensureOpenSessionRef.current(id);
              if (
                !target ||
                target.orchestrationLeadId ||
                !sameProjectPath(target.cwd, source.cwd) ||
                orchestrator.run(id)
              )
                throw new Error("Session is unavailable in this project");
              const previous = target.blocks.find(
                (block) => block.appRequestId === requestId,
              );
              if (previous) {
                if (previous.text !== prompt)
                  throw new Error(
                    "Request ID was already used with another prompt",
                  );
                if (previous.draft)
                  throw new Error("Request ID belongs to an unsent draft");
                return { alreadySubmitted: true };
              }
              if (target.busy)
                throw new Error("Session is busy; try again when it finishes");
              if (sessionDraftBlock(target))
                throw new Error(
                  "Session already has a draft; send or remove it first",
                );
              const accepted = await submitSessionRef.current(id, prompt, [], {
                appRequestId: requestId,
              });
              if (!accepted)
                throw new Error("Session could not accept the follow-up");
              return { alreadySubmitted: false };
            },
            draft: async (id, prompt, requestId) => {
              const target = await ensureOpenSessionRef.current(id);
              if (
                !target ||
                target.orchestrationLeadId ||
                !sameProjectPath(target.cwd, source.cwd) ||
                orchestrator.run(id)
              )
                throw new Error("Session is unavailable in this project");
              const previous = target.blocks.find(
                (block) => block.appRequestId === requestId,
              );
              if (previous) {
                if (previous.text !== prompt)
                  throw new Error(
                    "Request ID was already used with another prompt",
                  );
                return { alreadySaved: true, draft: !!previous.draft };
              }
              if (target.busy)
                throw new Error("Session is busy; try again when it finishes");
              if (sessionDraftBlock(target))
                throw new Error(
                  "Session already has a draft; send or remove it first",
                );
              const saved = flushSync(() =>
                saveDraftRef.current(id, prompt, [], requestId),
              );
              if (!saved) throw new Error("Session could not accept a draft");
              return { alreadySaved: false, draft: true };
            },
            worktrees: (cwd) => listWorktrees(cwd),
            createWorktree: (cwd, branch, base, existing) =>
              createWorktree(cwd, branch, base, existing),
            notes: () => invoke("notes_list"),
            note: (id) => invoke("notes_get", { id }),
            saveNote: async (note) => {
              const saved = await upsertNote(note);
              window.dispatchEvent(new Event(NOTES_CHANGED_EVENT));
              return saved;
            },
          },
        );
        appReceipts.current.set(key, { signature, promise });
        void promise.catch(() => {
          if (appReceipts.current.get(key)?.promise === promise)
            appReceipts.current.delete(key);
        });
        if (appReceipts.current.size > 256) {
          const first = appReceipts.current.keys().next().value;
          if (first) appReceipts.current.delete(first);
        }
        return promise;
      };
      void handle()
        .then(
          (result) =>
            invoke("control_reply", {
              id: payload.id,
              response: { ok: true, result },
            }),
          (error: unknown) =>
            invoke("control_reply", {
              id: payload.id,
              response: {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              },
            }),
        )
        .catch(console.error);
    });
    return () => {
      void listening.then((unlisten) => unlisten());
    };
  }, []);

  const confirmingOrchestration = useRef(new Set<string>());
  const queueWorkerPanes = useCallback(
    (workers: OrchestrationWorkerDetail[]) => {
      // Finished workers are not open; load stored transcripts before the
      // tabs appear so the pane does not flash the empty state.
      void prepareOrchestrationWorkerDetails(workers, {
        openLead: async (leadId) => {
          if (!focusOpenSession(leadId)) await onSelectHistorySession(leadId);
        },
        openWorker: ensureOpenSession,
        hasSession: (id) =>
          sessionsRef.current.some((session) => session.id === id),
      })
        .then((request) => {
          if (request?.workers.length) setWorkerDetailRequest(request);
        })
        .catch(console.error);
    },
    [ensureOpenSession, focusOpenSession, onSelectHistorySession],
  );
  const onOpenWorkerDetails = useCallback(
    (worker: OrchestrationWorkerDetail) => {
      setInspectedWorkerId(worker.sessionId);
      queueWorkerPanes([worker]);
    },
    [queueWorkerPanes],
  );
  useEffect(() => {
    if (!workerDetailRequest) return;
    const { leadId, workers } = workerDetailRequest;
    const tab = tabs.find((entry) => leafIds(entry.layout).includes(leadId));
    if (!tab) {
      // Still opening: this runs again on the commit that lands the lead. If
      // the lead never arrived at all, drop the request rather than let it
      // fire against some later tab change.
      if (!sessionsRef.current.some((entry) => entry.id === leadId)) {
        setWorkerDetailRequest(null);
      }
      return;
    }
    setWorkerDetailRequest(null);
    // Every agent of a run shares one pane, the way files do: `openEditorTab`
    // focuses an open tab, adds to the pane already beside the lead, or splits
    // one off when there is none.
    const cwd =
      sessionsRef.current.find((entry) => entry.id === leadId)?.cwd ??
      projectCwdRef.current;
    const files = workers.map((worker) =>
      newAgentTab(worker.title, cwd, {
        sessionId: worker.sessionId,
        leadId,
        harness: worker.harness,
      }),
    );
    setTabs((prev) =>
      prev.map((entry) => {
        if (entry.id !== tab.id) return entry;
        const opened = files.reduce(
          (next, file) => openEditorTab(next, file),
          entry,
        );
        // Leave the first worker focused so View agents lands on the start
        // of the run rather than the last tab added.
        return files[0] ? openEditorTab(opened, files[0]) : opened;
      }),
    );
    setActiveTabId(tab.id);
    setComposerFocused(false);
  }, [tabs, workerDetailRequest]);
  const orchestrationWorkers = useMemo(
    () => ({
      selectedId: inspectedWorkerId,
      inspect: setInspectedWorkerId,
      openDetails: onOpenWorkerDetails,
    }),
    [inspectedWorkerId, onOpenWorkerDetails],
  );
  const updateOrchestrationCard = useCallback(
    (leadId: string, blockId: string, proposal: OrchestrationProposal) => {
      const next = sessionsRef.current.map((session) =>
        session.id === leadId
          ? withOrchestrationProposal(session, blockId, proposal)
          : session,
      );
      sessionsRef.current = next;
      setSessions(next);
      return next.find((session) => session.id === leadId);
    },
    [],
  );
  const orchestrationActions = useMemo(
    () => ({
      open: onOpenApprovalSession,
      openAgents: queueWorkerPanes,
      update: (
        leadId: string,
        blockId: string,
        edited: OrchestrationProposal,
      ) => {
        const session = sessionsRef.current.find(
          (entry) => entry.id === leadId,
        );
        const proposal = session?.blocks.find(
          (block) => block.id === blockId,
        )?.orchestration;
        if (
          !session ||
          session.busy ||
          proposal?.status !== "ready" ||
          confirmingOrchestration.current.has(leadId)
        )
          return;
        // Keep the discovered catalog authoritative while allowing task and parallelism edits.
        const settings = validateOrchestrationSettings({
          ...proposal.settings,
          maxWorkers: edited.settings.maxWorkers,
        });
        updateOrchestrationCard(leadId, blockId, {
          ...proposal,
          settings,
          tasks: edited.tasks,
        });
      },
      confirm: async (leadId: string, blockId: string) => {
        if (confirmingOrchestration.current.has(leadId)) return;
        confirmingOrchestration.current.add(leadId);
        let proposal: OrchestrationProposal | undefined;
        try {
          await orchestrator.hydrate(leadId);
          const session = sessionsRef.current.find(
            (entry) => entry.id === leadId,
          );
          proposal = session?.blocks.find(
            (block) => block.id === blockId,
          )?.orchestration;
          if (!session || session.busy || proposal?.status !== "ready")
            throw new Error(
              "Wait for the proposal to finish before confirming.",
            );
          if (
            session.harness !== proposal.author.harness ||
            session.model !== proposal.author.model
          )
            throw new Error(
              "The lead model has changed. Switch back to the model shown on this card, or generate a new proposal.",
            );
          const starting = updateOrchestrationCard(leadId, blockId, {
            ...proposal,
            status: "starting",
          })!;
          // Save the edited card before anything can execute.
          await upsertSession(starting);
          await orchestrator.startApproved(leadId, proposal);
          updateOrchestrationCard(leadId, blockId, {
            ...proposal,
            status: "approved",
          });
        } catch (error) {
          if (proposal)
            updateOrchestrationCard(leadId, blockId, {
              ...proposal,
              status: "ready",
            });
          // A Go the engine refused with its reason goes to the lead, which fixes what it can or explains it, never an
          // error card (the owner, 2026-11-22; `goRefusal.ts`). The card stays ready for the next Go.
          const refused = goRefusalReason(error);
          if (refused !== null) {
            onSubmit(leadId, goRefusedPrompt(refused), [], { origin: "automated:orchestration" });
            return;
          }
          throw error;
        } finally {
          confirmingOrchestration.current.delete(leadId);
        }
      },
      retry: (leadId: string, blockId: string) => {
        const session = sessionsRef.current.find(
          (entry) => entry.id === leadId,
        );
        const proposal = session?.blocks.find(
          (block) => block.id === blockId,
        )?.orchestration;
        if (!session || session.busy || !proposal) return;
        onSubmit(leadId, proposal.request, [], {
          // The owner asked for the plan; the retry is Watchman's repair prompt.
          origin: "automated:orchestration",
          intent: "orchestrate",
          orchestrationRetry: proposal,
        });
      },
      // The card's Talk more (the owner, 2026-11-17): the lead talks the plan over; nothing starts, and
      // the card stays as it is for Go.
      talkMore: (leadId: string, blockId: string) => {
        const session = sessionsRef.current.find((entry) => entry.id === leadId);
        const proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
        if (!session || session.busy || proposal?.status !== "ready") return;
        onSubmit(leadId, TALK_MORE_PROMPT, [], { origin: "automated:orchestration" });
      },
      // The card's Research more: the lead researches what the plan is unsure of and plans again,
      // from the card the owner read, giving a new card. The old card closes at once ("replaced"), so
      // only the new one can be started; it opens again only if the turn is not taken.
      researchMore: (leadId: string, blockId: string) => {
        const session = sessionsRef.current.find((entry) => entry.id === leadId);
        const proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
        if (!session || session.busy || !proposal) return;
        const replaced = replacedByResearch(proposal);
        if (!replaced) return;
        const closed = updateOrchestrationCard(leadId, blockId, replaced);
        if (closed) void upsertSession(closed).catch(console.error);
        const reopen = () => updateOrchestrationCard(leadId, blockId, proposal);
        try {
          void Promise.resolve(
            onSubmit(leadId, proposal.request, [], {
              origin: "automated:orchestration",
              intent: "orchestrate",
              orchestrationResearch: proposal,
            }),
          ).then((taken) => {
            if (!taken) reopen();
          }, reopen);
        } catch (error) {
          reopen();
          throw error;
        }
      },
    }),
    [
      onOpenApprovalSession,
      queueWorkerPanes,
      onSubmit,
      updateOrchestrationCard,
    ],
  );

  return { orchestrationWorkers, orchestrationActions };
}
