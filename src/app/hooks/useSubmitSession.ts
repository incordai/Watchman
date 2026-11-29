// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { WHITEBOARD_MODE_ORIGIN, whiteboardMode, whiteboardTurnBlock } from "../../features/whiteboard/model/whiteboardMode";
import {
  appendSteerUser,
  appendUser,
  backgroundTitleTarget,
  cancelHarnessTurn,
  canRewindHarnessLastTurn,
  canSteerHarness,
  forgetHarnessSession,
  generateHarnessBranchName,
  generateHarnessTitle,
  isLiveHarness,
  pickBackgroundText,
  promoteLastAssistantToPlan,
  rewindHarnessLastTurn,
  runTitleJob,
  sendHarnessTurn,
  steerHarnessTurn,
  stopHarnessSession,
  stopStreaming,
  titleFallbackTarget,
  type HarnessEvent,
} from "../../integrations/harness";
import {
  HARNESS_LABEL,
  HARNESS_TITLE,
  canReplaceSessionTitle,
  formatSessionTitle,
  sessionNeedsInput,
  sessionWorkCwd,
  titleFromPrompt,
  type Attachment,
  type HarnessId,
  type Session,
} from "../../features/sessions/model/session";
import { isAgentDeath, turnCompleted, type ResumeLog } from "../../features/sessions/model/agentWatch";
import type { MemoryPriming } from "../../features/sessions/model/memoryPriming";
import {
  freshThreadHandoff,
  writeMemoryHandoff,
  type MemoryHandoffWrite,
} from "../../features/sessions/model/memoryHandoff";
import { packetSessionId } from "../../features/sessions/model/sessionPacket";
import {
  appendPreparingHandoff,
  completeHandoff,
  consumeHandoff,
  handoffTurnCard,
  isPreparingHandoff,
  pendingComposerSwitch,
  pendingHandoff,
  shouldAskOutgoingAgent,
  userMessagesAfterHandoff,
} from "../../features/sessions/model/handoff";
import { requestOutgoingHandoff } from "../../features/sessions/model/handoffTurn";
import { noteSessionEvent } from "../../features/sessions/data/sessionEvents";
import {
  promptParts,
  submitOrigin,
  UNMARKED_ORIGIN,
} from "../../features/sessions/model/promptOrigin";
import type { PromptOrigin, PromptPart } from "../../integrations/harness/core/types";
import { appLog } from "../../shared/appLog";
import { pendingReplyQuestion } from "../../features/sessions/model/replyQuestion";
import { resolveSubmitMode, submitLogLine } from "../../features/sessions/model/submitMode";
import { runStageJob } from "./stageJobs";
import {
  createEditedResendAttempt,
  createEditedResendCoordinator,
} from "../../features/sessions/model/editLastTurn";
import {
  beginSessionTurn,
  flushSessionCheckpoint,
  notifyReviewChanged,
} from "../../features/sessions/model/checkpoint";
import { resolveModel, saveRecentModelChoice } from "../../features/sessions/model/models";
import {
  buildPlanPrompt,
  isProviderFailureText,
  planTurnKey,
  planTurnPrompt,
} from "../../features/sessions/model/plan";
import { savePlanDecision } from "../../features/sessions/model/planMemory";
import {
  linkedTopicsMemory,
  planMemoryLink,
  saveSessionTurn,
  sessionMemory,
  withSessionMemory,
} from "../../features/sessions/model/sessionMemory";
import { beginRun, closeRun } from "../../features/sessions/model/sessionRunLog";
import {
  BROWSER_SNAPSHOT_ORIGIN,
  runAutoSnapshot,
  takeBrowserNote,
} from "../../features/browser/model/autoSnapshot";
import { shouldGenerateSessionTitle } from "../../features/sessions/model/sessionTitle";
import { resolveLinkedWorkItem } from "../../features/sessions/model/sessionWorkItem";
import { dequeueQueuedMessage, queuedMessageForSubmit } from "../../features/sessions/model/messageQueue";
import { displayAttachments, prepareAttachments } from "../../features/sessions/model/attachments";
import { keepTurnAttachments } from "../../features/sessions/model/sessionFiles";
import { preparePrompt } from "../../features/sessions/model/promptPreparation";
import { consumeOperatorCommand, operatorEnabledInThread } from "../../features/sessions/model/operatorCommand";
import { SECOND_OPINION_TITLE } from "../../features/sessions/model/secondOpinion";
import { CONTINUE_PROMPT } from "../../features/sessions/model/inFlight";
import { isNativeCommandPrompt } from "../../features/skills/model/skills";
import { composeNoteMessage } from "../../features/notes";
import { inboxAskPrompt } from "../../features/inbox/model/inboxAsk";
import { proxyResearchForTurn } from "../../features/memory/model/proxyResearch";
import { watchmanToolsInstructions } from "../../features/agent-app/model/agentTools";
import { shellPath, type ControlOutcome } from "../../features/orchestration/model/orchestration";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import {
  failedProposal,
  proposalBlock,
  researchMoreNote,
  withOrchestrationProposal,
  type OrchestrationProposal,
} from "../../features/orchestration/model/orchestrationPlan";
import { discoverOrchestrationSettings, leadSwitchHere } from "../../features/orchestration/model/orchestrationCatalog";
import { projectMemoryForPlan } from "../../features/orchestration/model/orchestrationMemory";
import {
  completeEngineProposal,
  failEngineProposal,
  openEngineProposal,
  requireEnginePlanning,
} from "../../features/orchestration/engine/engineProposal";
import {
  createWorktree,
  detachSessionWorktree,
  namedWorktreeBranch,
  renameWorktreeBranch,
  temporaryWorktreeBranchName,
  worktreeGoneMessage,
  worktreePresent,
} from "../../features/source-control/model/worktrees";
import { synchronizeProjectLocation } from "../../features/projects/model/projectLocation";
import { looksLikeProject } from "../../features/projects/model/recents";
import { announceStart, folderKind } from "../../features/projects/model/startNotice";
import {
  providerAccountExists,
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import {
  followUpBehaviorFor,
  preferredFollowUp,
} from "../../features/sessions/model/followUpSend";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { announceSessionFinished } from "../../features/notifications/model/notifications";
import {
  ROADMAP_CONTINUE_EVENT,
  ROADMAP_ORIGIN,
  continueRoadmap,
  isStopMessage,
  roadmapOwnerMessage,
} from "../../features/projects/model/roadmapFlow";
import { noteOwnerSpoke, noteOwnerStop } from "../../features/sessions/model/heartbeat";
import { questionCardText } from "../../features/sessions/model/userQuestion";
import { readReplyAloud, speaksSessionReply } from "../../features/voice/model/readAloud";
import { beginTurnSpeech, finishTurnSpeech, sayWorkDone } from "../../features/voice/model/turnSpeech";
import { LIVE_NARRATION_ORIGIN, liveNarrationTurnBlock } from "../../features/voice/model/workNarration";
import { nudgeWatchedFiles } from "../../features/files/model/fileWatch";
import { notifyGitChanged } from "../../platform/tauri/fs";
import { isEqualOrInside, pathKey } from "../../shared/lib/paths";
import { submitAfterProjectSync, type SubmissionAcceptance } from "../model/submissionAcceptance";
import {
  currentWorkspace,
  lastAssistantTextInTurn,
  userTurnCards,
  withHarnessChoice,
  withPlanBuildTarget,
  withPlanStatus,
} from "../workspaceSessionModel";
import { nudgeOpenEditors, nudgeWorkspace, trackSessionEdits } from "../workspaceToolEvents";
import type { Submit, SubmitOptions } from "../workspaceSubmit";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

/*
 * THE ONE SEND PATH (`App.tsx` Workspace `submitSession`): a turn for a
 * session, from the composer, a queue, a quick launch or the
 * engine. It checks the session can take it, queues or steers a follow-up
 * while a turn runs, prepares the working copy, the memory and the prompt,
 * and starts the agent's turn, settling the session when it ends. Wrapped by
 * `useSessionLaunch.ts` (onSubmit) for the owner's messages.
 */

export type SubmitSessionInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  activeSessionIdRef: MutableRefObject<string | undefined>;
  agentResumes: MutableRefObject<ResumeLog>;
  deadAgentResume: MutableRefObject<(sessionId: string, reason: string) => void>;
  turnGen: MutableRefObject<Map<string, number>>;
  memoryPrimed: MutableRefObject<MemoryPriming>;
  toolsPrimed: MutableRefObject<MemoryPriming>;
  handoffWrites: MutableRefObject<Map<string, Promise<MemoryHandoffWrite>>>;
  editedResends: ReturnType<typeof createEditedResendCoordinator>;
  projectLocationSyncs: MutableRefObject<Map<string, ReturnType<typeof synchronizeProjectLocation>>>;
  removingSessionIds: MutableRefObject<Set<string>>;
  removingWorktreePaths: MutableRefObject<Set<string>>;
  switchingWorktrees: MutableRefObject<Map<string, string>>;
  workspacePins: MutableRefObject<Map<string, string>>;
  submitAfterProjectSyncRef: MutableRefObject<Submit>;
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  dismissNoticesForContinuedSession: (sessionId: string) => void;
  applyProjectLocationChange: (from: string, to: string) => Promise<void>;
};

export function useSubmitSession(input: SubmitSessionInput): Submit {
  const {
    sessionsRef,
    setSessions,
    activeSessionIdRef,
    agentResumes,
    deadAgentResume,
    turnGen,
    memoryPrimed,
    toolsPrimed,
    handoffWrites,
    editedResends,
    projectLocationSyncs,
    removingSessionIds,
    removingWorktreePaths,
    switchingWorktrees,
    workspacePins,
    submitAfterProjectSyncRef,
    workspaceNavigation,
    enqueueHarnessEvent,
    flushHarnessEvents,
    dismissNoticesForContinuedSession,
    applyProjectLocationChange,
  } = input;
  const submit = useCallback(
    (
      sessionId: string,
      text: string,
      attachments: Attachment[] = [],
      options?: SubmitOptions,
    ): SubmissionAcceptance => {
      if (editedResends.isActive(sessionId)) return false;
      // The owner's own message tells the project's roadmap to hold (a message that says stop) or to go on
      // (`roadmapFlow.ts`); what Watchman sends on its own never does. The heartbeat leaves a chat the owner
      // told to stop alone, and looks at it again once they write anything else (`heartbeat.ts`).
      if (options?.origin === "owner") {
        const owned = sessionsRef.current.find((entry) => entry.id === sessionId);
        if (owned && !owned.inboxAsk && !owned.orchestrationLeadId) void roadmapOwnerMessage(sessionWorkCwd(owned), text);
        if (isStopMessage(text)) noteOwnerStop(sessionId);
        else noteOwnerSpoke(sessionId);
      }
      // AN ORCHESTRATOR STAGE THAT RUNS NO AGENT TURN (`orchestrationStage.ts`): Planning (the PRD, with the proxy) and
      // Research (the proxy as the research agent) do exactly their job and stop. They return here, before anything
      // that would open an orchestration card, queue a turn or start a worker: a stage never starts the full loop.
      // Drafting, the orchestrator's own documents-only card, goes on below as an orchestrate turn.
      const stage = options?.orchestrationStage;
      if (stage === "planning" || stage === "research") {
        const target = sessionsRef.current.find((entry) => entry.id === sessionId);
        if (!target || target.worktreeRemoved || !text.trim()) return false;
        const line = submitLogLine(sessionId, { intent: "orchestrate", reason: "chosen" }, stage);
        appLog(line.event, line.detail);
        void runStageJob(stage, { sessionId, project: target.cwd, text }, { setSessions });
        return true;
      }
      const controlError = orchestrator.submissionError(
        sessionId,
        options?.managed,
      );
      if (controlError) {
        enqueueHarnessEvent(sessionId, { type: "status", text: controlError });
        flushHarnessEvents();
        return false;
      }
      if (options?.managed) {
        const target = sessionsRef.current.find((s) => s.id === sessionId);
        if (
          !target ||
          target.busy ||
          target.pendingSwitch ||
          isPreparingHandoff(target) ||
          removingSessionIds.current.has(sessionId)
        ) {
          options.onSettled?.({
            status: "failed",
            text: "",
            error: "Session is unavailable or already running",
          });
          return false;
        }
      }
      if (
        removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId) ||
        workspaceNavigation.isSwitching(sessionId)
      )
        return false;
      const storedCurrent = sessionsRef.current.find((s) => s.id === sessionId);
      if (options?.appRequestId && storedCurrent?.busy) return false;
      if (
        options?.ciRepair &&
        storedCurrent &&
        (storedCurrent.busy ||
          storedCurrent.pendingSwitch ||
          isPreparingHandoff(storedCurrent))
      )
        return false;
      if (
        !storedCurrent ||
        storedCurrent.worktreeRemoved ||
        [...removingWorktreePaths.current].some((path) =>
          isEqualOrInside(sessionWorkCwd(storedCurrent), path),
        )
      )
        return false;
      const draftBlock = options?.draftBlockId
        ? storedCurrent.blocks.find(
            (block) =>
              block.id === options.draftBlockId &&
              block.role === "user" &&
              block.draft,
          )
        : undefined;
      if (options?.draftBlockId && !draftBlock) return false;
      const draftCleared = draftBlock
        ? {
            ...storedCurrent,
            blocks: storedCurrent.blocks.filter(
              (block) => block.id !== draftBlock.id,
            ),
          }
        : storedCurrent;
      let current = options?.buildTarget
        ? withPlanBuildTarget(draftCleared, options.buildTarget)
        : draftCleared;
      const editedResend = options?.resendEdited
        ? createEditedResendAttempt(current, options.onResendRejected)
        : undefined;
      if (options?.resendEdited && !editedResend) return false;
      const editedProviderTurnId = editedResend?.providerTurnId;
      if (editedResend) {
        current = { ...current, blocks: editedResend.blocks };
      }
      // Orchestrator is every session's default mode (`submitMode.ts`): a message the composer sent with no
      // mode chosen arrives as `orchestrate` + `modeDefault`, and goes as a plain turn instead when the session
      // is inside an orchestration run (lead or worker), answers a pending question, proposal or plan, or is an
      // Inbox ask. One `session.submit` line says which way it went and why (the owner could not tell from
      // the log why a message did not use the orchestrator).
      const ownRun = orchestrator.forSession(sessionId);
      const submitMode = resolveSubmitMode({
        requested: options?.intent ?? "default",
        modeDefault: options?.modeDefault === true,
        fromOwner: options?.origin === "owner",
        session: current,
        inRun: ownRun?.status === "active" || ownRun?.status === "paused",
        replyAsked: pendingReplyQuestion(current) != null,
      });
      // Once per message: a message in a project whose folder is being checked goes through here twice, the second time
      // from `submitAfterProjectSyncRef` below with `projectLocationReady` (the owner's Mac log, 2026-11-21: every
      // `session.submit` line twice in the same millisecond).
      const firstPass = !options?.projectLocationReady;
      if (firstPass) {
        const submitLog = submitLogLine(sessionId, submitMode, stage);
        appLog(submitLog.event, submitLog.detail);
      }
      const intent = submitMode.intent;
      if (intent === "orchestrate") {
        try {
          const run = orchestrator.forSession(sessionId);
          if (run && ["active", "paused"].includes(run.status))
            throw new Error(
              "Stop the current orchestration run before preparing another proposal.",
            );
        } catch (error) {
          enqueueHarnessEvent(sessionId, {
            type: "status",
            text: error instanceof Error ? error.message : String(error),
          });
          flushHarnessEvents();
          return false;
        }
        // THE LEAD RUNS ON THE PLANNER ROLE'S MODEL (the owner, 2026-11-21: the orchestrator ran on Sonnet): the
        // composer's own model is not the lead's now that the Orchestrator is every session's default and is never
        // turned on. The planning turn, the card's author and the session's picker all carry the role's model.
        // "Default" is no model of its own here: in the Orchestrator it resolves to the planner role's (Opus, high, for Claude;
        // the owner's choice in Settings wins), and the tab shows that model by name.
        const lead = current.busy ? null : leadSwitchHere(current);
        const was = current.model;
        if (lead) {
          current = withHarnessChoice(current, current.harness, lead.model, lead.modelSettings);
          setSessions((prev) =>
            prev.map((s) => (s.id === sessionId ? withHarnessChoice(s, s.harness, lead.model, lead.modelSettings) : s)),
          );
        }
        // The model the lead's planning turn is spawned on, every time (the owner could not tell from the log).
        if (firstPass) {
          appLog("session.lead", `session=${sessionId} harness=${current.harness} model=${current.model} was=${was} effort=${current.modelSettings?.effort ?? "-"}`);
        }
      }
      const approvedPlan = options?.planBlockId
        ? current.blocks.find(
            (block) =>
              block.id === options.planBlockId && block.role === "plan",
          )
        : undefined;
      if (intent === "build" && !approvedPlan?.text.trim()) return false;
      if (options?.queuedMessageId) {
        const mode =
          options.followUpBehavior === "steer" ? "steer" : "dispatch";
        if (!queuedMessageForSubmit(current, options.queuedMessageId, mode)) {
          return false;
        }
      }
      const noteCard =
        options && "noteCard" in options ? options.noteCard : current.noteCard;
      const handoffCard =
        options && "handoffCard" in options
          ? options.handoffCard
          : current.handoffCard;
      if (
        !text.trim() &&
        attachments.length === 0 &&
        !noteCard &&
        !handoffCard
      ) {
        return false;
      }
      if (isPreparingHandoff(current)) return false;
      saveRecentModelChoice(current.harness, current.model);
      const initialWorkCwd = sessionWorkCwd(current);
      const createDraftWorktree =
        !current.worktreeCwd && current.workspaceMode === "worktree";
      const accountProvider = supportsProviderAccounts(current.harness)
        ? current.harness
        : undefined;
      const providerAccountId = accountProvider
        ? (current.providerAccountId ??
          selectedProviderAccountId(accountProvider, current.cwd))
        : undefined;
      if (
        accountProvider &&
        providerAccountId &&
        !providerAccountExists(accountProvider, providerAccountId)
      ) {
        enqueueHarnessEvent(sessionId, {
          type: "session.error",
          message:
            "This conversation uses a removed provider account. Switch accounts from the usage control to start a new conversation.",
        });
        flushHarnessEvents();
        return false;
      }
      const submittedText = intent === "build" ? "Build approved plan" : text;
      const operatorCommand = consumeOperatorCommand(submittedText);
      if (
        operatorCommand.matched &&
        (intent !== "default" ||
          current.orchestrationLeadId ||
          current.inboxAsk ||
          orchestrator.run(sessionId))
      ) {
        enqueueHarnessEvent(sessionId, {
          type: "status",
          text: "Use /operator from a regular session turn, outside an orchestration run.",
        });
        flushHarnessEvents();
        return false;
      }
      const operatorAccess =
        operatorCommand.matched || operatorEnabledInThread(current.blocks);
      const promptText = operatorCommand.matched
        ? operatorCommand.text.trim() ||
          "Explain what you can do in Watchman with the app CLI."
        : submittedText;
      const rawCommand =
        !operatorCommand.matched &&
        isNativeCommandPrompt(submittedText, current.harness);
      const ciContext = options?.ciRepair?.prompt ?? options?.ciContext;
      const harnessText =
        options?.ciRepair?.prompt ??
        options?.agentPrompt ??
        (rawCommand
          ? submittedText
          : composeNoteMessage(noteCard, promptText));

      const pendingSwitch = pendingComposerSwitch(current);

      // A compaction runs in the background without marking the session busy
      // (`useHandoffAndCompact.ts`); a message sent meanwhile takes this path and is queued.
      if ((current.busy || current.compacting) && !pendingSwitch) {
        if (
          operatorCommand.matched &&
          options?.queuedMessageId &&
          options.followUpBehavior === "steer"
        ) {
          enqueueHarnessEvent(sessionId, {
            type: "status",
            text: "/operator starts a new turn after the current turn finishes.",
          });
          flushHarnessEvents();
          return false;
        }
        const followUpBehavior = followUpBehaviorFor({
          requested:
            options?.followUpBehavior ??
            preferredFollowUp(options?.alternateFollowUp === true),
          modeTurn:
            intent === "plan" ||
            intent === "orchestrate" ||
            operatorCommand.matched,
          worktreePreparing: Boolean(current.worktreePreparing),
          backgroundWork: Boolean(current.backgroundTasks?.length),
          compacting: Boolean(current.compacting),
          // An agent that cannot take a message mid-turn (agy) gets it queued, sent as its turn ends.
          steerable: isLiveHarness(current.harness) && canSteerHarness(current.harness),
        });
        if (followUpBehavior === "queue") {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === sessionId
                ? {
                    ...s,
                    inboxCard: rawCommand ? s.inboxCard : undefined,
                    noteCard: rawCommand ? s.noteCard : undefined,
                    handoffCard: rawCommand ? s.handoffCard : undefined,
                    queuedMessages: [
                      ...(s.queuedMessages ?? []),
                      {
                        id: crypto.randomUUID(),
                        text,
                        attachments,
                        noteCard,
                        handoffCard,
                        intent,
                      },
                    ],
                    queueStatus:
                      s.queueStatus === "paused" ? "paused" : "active",
                  }
                : s,
            ),
          );
          dismissNoticesForContinuedSession(sessionId);
          return true;
        }
        if (
          !isLiveHarness(current.harness) ||
          !canSteerHarness(current.harness)
        ) {
          // Harnesses that cannot steer (fx) used to drop the message on the
          // floor here, so a follow-up sent mid-turn just vanished. Say so.
          enqueueHarnessEvent(sessionId, {
            type: "status",
            text: `${current.harness} cannot take a follow-up mid-turn — wait for this turn to finish, or stop it first.`,
          });
          flushHarnessEvents();
          return false;
        }
        dismissNoticesForContinuedSession(sessionId);
        const visible = displayAttachments(attachments);
        const cards = userTurnCards(noteCard);
        const nextSessions = sessionsRef.current.map((s) => {
          if (s.id !== sessionId) return s;
          let next: Session = {
            ...s,
            inboxCard: rawCommand ? s.inboxCard : undefined,
            noteCard: rawCommand ? s.noteCard : undefined,
            handoffCard: rawCommand ? s.handoffCard : undefined,
          };
          if (options?.queuedMessageId) {
            next = dequeueQueuedMessage(next, options.queuedMessageId);
          }
          return appendSteerUser(next, submittedText, visible, cards);
        });
        sessionsRef.current = nextSessions;
        setSessions(nextSessions);
        void (async () => {
          try {
            const prepared = await prepareAttachments(
              await keepTurnAttachments(sessionId, attachments, setSessions),
            );
            const prompt = await preparePrompt(harnessText, {
              harness: current.harness,
              sessionId,
              cwd: initialWorkCwd,
            });
            const steerText = inboxAskPrompt(
              rawCommand ? undefined : current.inboxAsk,
              prompt,
            );
            await steerHarnessTurn({
              harness: current.harness,
              sessionId,
              cwd: initialWorkCwd,
              model: current.model,
              modelSettings: current.modelSettings,
              text: steerText,
              attachments: prepared,
              promptParts: promptParts({
                text: steerText,
                origin: submitOrigin(options),
                words: options?.ownerWords ?? prompt,
                headLength: 0,
                head: UNMARKED_ORIGIN,
                tails: [],
              }),
            });
          } catch (error: unknown) {
            const message =
              error instanceof Error
                ? error.message
                : `${current.harness} could not steer the active turn`;
            enqueueHarnessEvent(sessionId, {
              type: "session.error",
              message,
            });
            flushHarnessEvents();
          }
        })();
        return true;
      }

      if (
        !options?.projectLocationReady &&
        looksLikeProject(current.cwd) &&
        !current.worktreeCwd
      ) {
        const key = pathKey(current.cwd);
        let sync = projectLocationSyncs.current.get(key);
        if (!sync) {
          sync = synchronizeProjectLocation(current.cwd);
          projectLocationSyncs.current.set(key, sync);
          void sync.then(
            () => projectLocationSyncs.current.delete(key),
            () => projectLocationSyncs.current.delete(key),
          );
        }
        return submitAfterProjectSync({
          cwd: current.cwd,
          sync,
          applyLocationChange: applyProjectLocationChange,
          submit: async () => {
            const accepted = await submitAfterProjectSyncRef.current(
              sessionId,
              text,
              attachments,
              { ...options, projectLocationReady: true },
            );
            if (!accepted) {
              editedResend?.reject();
              options?.onSettled?.({
                status: "failed",
                text: "",
                error:
                  "The chat became unavailable before the request could start. Try again when it is ready.",
              });
            }
            return accepted;
          },
          onError: (error: unknown) => {
            const message =
              error instanceof Error
                ? error.message
                : "The project folder could not be opened.";
            enqueueHarnessEvent(sessionId, {
              type: "session.error",
              message,
            });
            flushHarnessEvents();
            editedResend?.reject();
            options?.onSettled?.({
              status: "failed",
              text: "",
              error: message,
            });
          },
        });
      }

      const gen = (turnGen.current.get(sessionId) ?? 0) + 1;
      turnGen.current.set(sessionId, gen);
      const turnClock = beginTurnSpeech(sessionId, {
        harness: current.harness,
        cwd: sessionWorkCwd(current),
      });
      // No folder yet (a chat with no project: "" or the home placeholder "~"): the turn runs as a chat, with no card and
      // no call to the engine. The agent makes the project (project.create, the owner picks the folder in the popup), and
      // the orchestrator plans once the session is in that folder (the owner, 2026-11-27: the engine answered 400 for "").
      const noProjectFolder = !current.cwd.trim() || current.cwd.trim() === "~";
      const proposalId =
        intent === "orchestrate" && !noProjectFolder ? crypto.randomUUID() : undefined;
      let proposalDraft: OrchestrationProposal | undefined = proposalId
        ? {
            version: 1,
            leadId: sessionId,
            cwd: current.cwd,
            checkoutCwd: initialWorkCwd,
            request: harnessText,
            author: {
              harness: current.harness,
              model: current.model,
              name: resolveModel(current.harness, current.model).name,
            },
            settings: { choices: [], maxWorkers: 2 },
            status: "planning",
            title: "Orchestration plan",
            summary: "",
            tasks: [],
            // The Drafting stage (`orchestrationStage.ts`): the engine plans documents only and refuses a card with code.
            ...(stage === "drafting" ? { docsOnly: true } : {}),
          }
        : undefined;
      const isFirstTurn = current.blocks.length === 0;
      const placeholderTitle =
        canReplaceSessionTitle(
          current.title,
          current.harness,
          HARNESS_LABEL[current.harness],
        ) || !!draftBlock;
      const titleSeed =
        isFirstTurn &&
        !current.inboxCard &&
        !current.noteCard &&
        placeholderTitle
          ? titleFromPrompt(
              operatorCommand.matched ? promptText : submittedText,
              current.harness,
              attachments,
            )
          : current.title;
      const visible = displayAttachments(attachments);
      const card =
        options?.secondOpinion ??
        (handoffCard ? handoffTurnCard(handoffCard) : undefined);
      const visibleText =
        operatorCommand.matched
          ? promptText
          : card?.kind === "handoff"
            ? submittedText
            : card
              ? SECOND_OPINION_TITLE
              : submittedText;
      const cards = {
        ...(rawCommand ? undefined : userTurnCards(noteCard, card)),
        ...(ciContext ? { ciContext } : {}),
        ...(operatorCommand.matched ? { watchman: true } : {}),
        ...(intent === "plan" || intent === "orchestrate" ? { intent } : {}),
        ...(options?.appRequestId ? { appRequestId: options.appRequestId } : {}),
        // The orchestrator writes these turns, not the user; hide them.
        ...(options?.managed ? { internal: true } : {}),
      };
      const live = isLiveHarness(current.harness);
      const queuedHandoff =
        live && !pendingSwitch ? pendingHandoff(current) : null;

      if (pendingSwitch && current.busy) {
        void cancelHarnessTurn(pendingSwitch.from, sessionId);
      }

      dismissNoticesForContinuedSession(sessionId);
      const commitSubmittedTurn = () => {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.id !== sessionId) return s;
            const draftRemoved = draftBlock
              ? {
                  ...s,
                  blocks: s.blocks.filter((block) => block.id !== draftBlock.id),
                }
              : s;
            const selected = options?.buildTarget
              ? withPlanBuildTarget(draftRemoved, options.buildTarget)
              : draftRemoved;
            const titled = isFirstTurn ? titleSeed : selected.title;
            let next: Session = {
              ...selected,
              providerAccountId,
              usageLimit: undefined,
              worktreePreparing: createDraftWorktree
                ? true
                : selected.worktreePreparing,
              inboxCard:
                rawCommand || options?.ciRepair ? s.inboxCard : undefined,
              noteCard:
                rawCommand || options?.ciRepair ? s.noteCard : undefined,
              handoffCard:
                rawCommand || options?.ciRepair ? s.handoffCard : undefined,
            };
            if (editedResend) {
              next = editedResend.replace(next);
            }
            if (approvedPlan && intent === "build") {
              next = {
                ...next,
                blocks: next.blocks.map((block) =>
                  block.id === approvedPlan.id && block.role === "plan"
                    ? {
                        ...block,
                        plan: {
                          ...(block.plan ?? { status: "ready" as const }),
                          status: "building" as const,
                          approvedText: block.text,
                        },
                      }
                    : block,
                ),
              };
            }
            if (options?.queuedMessageId) {
              next = dequeueQueuedMessage(next, options.queuedMessageId);
            }
            if (!live) {
              return {
                ...next,
                title: titled,
                pendingSwitch: undefined,
                busy: false,
                blocks: [
                  ...next.blocks,
                  {
                    id: crypto.randomUUID(),
                    role: "user",
                    text: visibleText,
                    ...(visible.length > 0 ? { attachments: visible } : {}),
                    ...cards,
                  },
                  {
                    id: crypto.randomUUID(),
                    role: "system",
                    text: `${next.harness} is not connected yet — install and sign in to that provider, then retry.`,
                    notice: "error",
                  },
                ],
              };
            }
            if (pendingSwitch) {
              const sealed = stopStreaming({
                ...next,
                title: titled,
                pendingSwitch: undefined,
              });
              return appendUser(
                appendPreparingHandoff(
                  sealed,
                  pendingSwitch.from,
                  next.harness,
                ),
                visibleText,
                visible,
                cards,
              );
            }
            return appendUser(
              { ...next, title: titled },
              visibleText,
              visible,
              cards,
            );
          }),
        );
      };
      if (!options?.resendEdited) {
        flushSync(commitSubmittedTurn);
      }

      const launchTitleGeneration = (workCwd: string) => {
        if (!live) return;
        const generateTitle = shouldGenerateSessionTitle(
          isFirstTurn,
          placeholderTitle,
          options?.refreshTitle,
        );
        // A first message still links its GitHub issue or PR when the owner
        // named the session themselves: only the title is theirs to keep.
        if (!generateTitle && !isFirstTurn) return;
        const titleMessage =
          harnessText || attachments.map((file) => file.name).join(", ");
        // Written by the background model chosen in Settings, else the title
        // job's default (the local Mini LLM, while it is ready); where that
        // cannot write it, by the session's own agent, as before.
        const titleTarget = backgroundTitleTarget(
          current.harness,
          providerAccountId,
        );
        const generating = generateTitle
          ? runTitleJob(
              titleTarget,
              titleFallbackTarget(current.harness, providerAccountId),
              (target) =>
                generateHarnessTitle(target.harness, {
                  sessionId,
                  cwd: workCwd,
                  message: titleMessage,
                  providerAccountId: target.providerAccountId,
                  model: target.model,
                  modelSettings: target.modelSettings,
                }),
            )
          : Promise.resolve(null);
        void generating
          .then(async (generated) => {
            if (
              options?.refreshTitle &&
              !isFirstTurn &&
              turnGen.current.get(sessionId) !== gen
            ) {
              return;
            }
            const linkedWorkItem = await resolveLinkedWorkItem(
              titleMessage,
              workCwd,
              generated?.workItem ?? null,
            );
            if (!generated && !linkedWorkItem) return;
            setSessions((prev) =>
              prev.map((s) => {
                if (s.id !== sessionId) return s;
                let next = s;
                if (
                  generated &&
                  (options?.refreshTitle ||
                    canReplaceSessionTitle(s.title, s.harness, titleSeed))
                ) {
                  next = {
                    ...next,
                    title: formatSessionTitle(s.harness, generated.title),
                  };
                }
                if (linkedWorkItem && !next.linkedWorkItem) {
                  next = { ...next, linkedWorkItem };
                }
                return next;
              }),
            );
          })
          .catch(() => undefined);
      };

      if (!live) {
        if (pendingSwitch) {
          void forgetHarnessSession(pendingSwitch.from, sessionId);
        }
        editedResend?.reject();
        options?.onSettled?.({
          status: "failed",
          text: "",
          error: "Harness is not connected",
        });
        return true;
      }
      if (editedResend && canRewindHarnessLastTurn(current.harness)) {
        editedResends.start(sessionId);
        const locked = sessionsRef.current.map((session) =>
          session.id === sessionId ? { ...session, busy: true } : session,
        );
        sessionsRef.current = locked;
        syncDockBadge(locked);
        setSessions(locked);
      }

      if (proposalId && proposalDraft) {
        const draft = proposalDraft;
        setSessions((prev) =>
          prev.map((session) =>
            session.id === sessionId
              ? {
                  ...session,
                  blocks: [...session.blocks, proposalBlock(proposalId, draft)],
                }
              : session,
          ),
        );
      }

      let controlOutcome: ControlOutcome = {
        status: "failed",
        text: "",
        error: "Turn did not complete",
      };
      let controlText = "";
      let proposalText = "";
      let nativeProposalText = "";
      let completedProposal: OrchestrationProposal | undefined;
      void (async () => {
        let workCwd = initialWorkCwd;
        // A worktree removed outside Watchman (`git worktree remove` in a
        // terminal) otherwise fails every turn with a bare "No such file or
        // directory". Name it, and detach the session so the working-copy
        // picker can move this conversation somewhere that exists.
        const boundTree = current.worktreeCwd;
        if (boundTree && !(await worktreePresent(boundTree))) {
          setSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? detachSessionWorktree(session, session.cwd, boundTree)
                : session,
            ),
          );
          throw new Error(worktreeGoneMessage(boundTree));
        }
        if (createDraftWorktree) {
          const temporaryBranch = temporaryWorktreeBranchName();
          const tree = await createWorktree(
            current.cwd,
            temporaryBranch,
            current.worktreeBase || "HEAD",
            false,
          );
          workCwd = tree.path;
          workspacePins.current.set(
            sessionId,
            currentWorkspace(current.cwd),
          );
          if (proposalDraft)
            proposalDraft = { ...proposalDraft, checkoutCwd: tree.path };
          setSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? {
                    ...session,
                    worktreeCwd: tree.path,
                    branch: tree.branch ?? undefined,
                    workspaceMode: undefined,
                    worktreeBase: undefined,
                    worktreePreparing: undefined,
                  }
                : session,
            ),
          );
          notifyReviewChanged(sessionId);

          const branchMessage =
            harnessText || attachments.map((file) => file.name).join(", ");
          const branchText = pickBackgroundText(current.harness);
          // No agent that writes text: the worktree keeps its temporary branch.
          void (branchText
            ? generateHarnessBranchName(
                branchText.harness,
                workCwd,
                branchMessage,
                branchText.model,
                branchText.modelSettings,
              )
            : Promise.resolve(null)
          )
            .then(async (fragment) => {
              const branch = fragment ? namedWorktreeBranch(fragment) : null;
              if (!branch) return;
              // Only the temporary branch is replaced: a rename the owner
              // made while the name was being drawn up is kept.
              const renamed = await renameWorktreeBranch(
                current.cwd,
                tree.path,
                tree.branch ?? temporaryBranch,
                branch,
              );
              setSessions((prev) =>
                prev.map((session) =>
                  session.id === sessionId &&
                  pathKey(sessionWorkCwd(session)) === pathKey(tree.path)
                    ? { ...session, branch: renamed.branch ?? undefined }
                    : session,
                ),
              );
            })
            .catch(() => undefined);
        }
        launchTitleGeneration(workCwd);
        if (turnGen.current.get(sessionId) !== gen) return;
        if (proposalDraft && proposalId) {
          // The roles of the agent this lead runs on (each lead keeps its own setup, Settings › Agents › Orchestrator).
          // Workers only on providers that run a working turn in this session's mode (the owner, 2026-11-25).
          const settings = await discoverOrchestrationSettings(current.harness, current.runtimeMode, current.model);
          if (turnGen.current.get(sessionId) !== gen) return;
          proposalDraft = { ...proposalDraft, settings };
          const discovering = proposalDraft;
          setSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? withOrchestrationProposal(session, proposalId, discovering)
                : session,
            ),
          );
        }
        // THE ONE HANDOFF (the owner, 2026-10-24: "ONE system — where the
        // memory engine has an API, Watchman uses it"): this turn starts a
        // fresh thread that continues other work, so it carries the
        // project's handoff from memory (`memoryHandoff.ts`), once. `from` is
        // the agent the work comes from; `note` a plain fact, never a brief.
        let wrap: { from: HarnessId; note?: string } | null = handoffCard
          ? { from: handoffCard.from }
          : queuedHandoff;
        if (handoffCard) {
          // The source agent's write (`onHandoff`), so the read below gets it.
          const writing = handoffWrites.current.get(sessionId);
          if (writing) {
            handoffWrites.current.delete(sessionId);
            const written = await writing;
            if (turnGen.current.get(sessionId) !== gen) return;
            if (!written.saved) {
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: `The handoff from ${HARNESS_TITLE[handoffCard.from]} did not reach memory (${written.reason}); this agent starts from the project's memory without it.`,
              });
              flushHarnessEvents();
            }
          }
        }
        if (pendingSwitch) {
          // The outgoing agent writes its handoff into memory while its cache
          // is warm, before its thread is forgotten; the new agent reads it
          // from there with its first turn below.
          if (
            shouldAskOutgoingAgent(current) &&
            isLiveHarness(pendingSwitch.from)
          ) {
            const written = await writeMemoryHandoff({
              cwd: current.cwd,
              occasion: "switch",
              providerSessionId: pendingSwitch.fromProviderSessionId,
              ask: (prompt) =>
                requestOutgoingHandoff({
                  harness: pendingSwitch.from,
                  sessionId,
                  cwd: workCwd,
                  model: pendingSwitch.fromModel,
                  modelSettings: pendingSwitch.fromSettings,
                  providerAccountId: pendingSwitch.fromProviderAccountId,
                  prompt,
                }),
              current: () => turnGen.current.get(sessionId) === gen,
            });
            if (turnGen.current.get(sessionId) !== gen) return;
            if (!written.saved) {
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: `${HARNESS_TITLE[pendingSwitch.from]}'s handoff did not reach memory (${written.reason}); ${HARNESS_TITLE[current.harness]} starts from the project's memory without it.`,
              });
              flushHarnessEvents();
            }
          }
          // The full log of the chat shows where one agent's part ends and the next one's begins.
          void noteSessionEvent({
            sessionId,
            agent: pendingSwitch.from,
            providerSessionId: pendingSwitch.fromProviderSessionId,
            kind: "handoff",
            payload: {
              from: pendingSwitch.from,
              to: current.harness,
              fromModel: pendingSwitch.fromModel,
              toModel: current.model,
            },
          });
          await forgetHarnessSession(pendingSwitch.from, sessionId);
          if (turnGen.current.get(sessionId) !== gen) return;
          // A fresh thread, even on the same agent (an account switch): it is
          // given the project's memory again with its first turn.
          memoryPrimed.current.forget(sessionId);
          toolsPrimed.current.forget(sessionId);
          wrap = { from: pendingSwitch.from };
        }

        const revealHandoff = () => {
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId || !isPreparingHandoff(s)) return s;
              return { ...completeHandoff(s), busy: true };
            }),
          );
        };

        const planEventKey = planTurnKey(gen);
        let nativePlanSeen = false;
        let providerFailureSeen = false;
        const routePlanEvent = (event: HarnessEvent): HarnessEvent | null => {
          if (event.type === "session.error") providerFailureSeen = true;
          if (proposalDraft) {
            if (event.type === "message.delta") {
              proposalText = (proposalText + event.text).slice(-200_000);
              return null;
            }
            if (event.type === "message.completed") {
              proposalText += "\n";
              return null;
            }
            if (event.type === "plan") {
              nativeProposalText = event.append
                ? nativeProposalText + event.text
                : event.text;
              return null;
            }
          }
          if (intent !== "plan") return event;
          if (event.type === "plan") {
            nativePlanSeen = true;
            return {
              ...event,
              key: planEventKey,
            };
          }
          return event;
        };

        const pendingEditedEvents: HarnessEvent[] = [];
        const applyTurnEvent = (event: HarnessEvent) => {
          orchestrator.observe(sessionId, event);
          if (options?.onSettled && event.type === "message.delta")
            controlText = (controlText + event.text).slice(-20_000);
          if (options?.onSettled && event.type === "message.completed")
            controlText += "\n";
          // A card answered by message stands for the agent's text: the caller (an
          // orchestration lead) reads the question in the result, to answer it.
          if (options?.onSettled && event.type === "question.asked" && event.answerAsMessage)
            controlText = `${controlText}${questionCardText(event.questions)}\n`.slice(-20_000);
          if (event.type === "session.error")
            controlOutcome.error = event.message;
          if (
            wrap &&
            (event.type === "session.started" ||
              event.type === "session.providerBound")
          ) {
            revealHandoff();
          }
          nudgeOpenEditors(event, workCwd);
          // A lead's own turns are not checkpointed; its workers' are, since
          // accepting a worker applies exactly the edits its checkpoint holds.
          if (!orchestrator.run(sessionId))
            trackSessionEdits(sessionId, workCwd, event);
          const routed = routePlanEvent(event);
          if (routed) enqueueHarnessEvent(sessionId, routed);
        };
        const routeTurnEvent = (event: HarnessEvent) => {
          if (turnGen.current.get(sessionId) !== gen) return;
          if (editedResend && !editedResend.isAccepted()) {
            pendingEditedEvents.push(event);
            return;
          }
          applyTurnEvent(event);
        };
        const acceptEditedResend = () => {
          if (!editedResend || editedResend.isAccepted()) return;
          flushSync(commitSubmittedTurn);
          editedResend.markAccepted();
          for (const event of pendingEditedEvents) applyTurnEvent(event);
          pendingEditedEvents.length = 0;
        };
        const recoverEditedResend = () => {
          if (!editedResend || editedResend.isAccepted()) return;
          pendingEditedEvents.length = 0;
          const previous = sessionsRef.current.find(
            (session) => session.id === sessionId,
          );
          const recovered = previous
            ? editedResend.recoverAfterFailure(previous)
            : undefined;
          flushSync(() => {
            setSessions((prev) =>
              prev.map((session) =>
                session.id === sessionId && recovered ? recovered : session,
              ),
            );
          });
        };

        if (!current.inboxAsk && !orchestrator.run(sessionId)) {
          await beginSessionTurn(sessionId, workCwd).catch(() => undefined);
        }
        if (turnGen.current.get(sessionId) !== gen) return;
        let buildSucceeded = false;
        try {
          // Pasted files are kept in the conversation's own folder first, so
          // the agent is handed where they now live.
          const prepared = await prepareAttachments(
            await keepTurnAttachments(sessionId, attachments, setSessions),
          );
          const prompt =
            intent === "build" && approvedPlan
              ? buildPlanPrompt(approvedPlan.text)
              : await preparePrompt(harnessText, {
                  harness: current.harness,
                  sessionId,
                  cwd: workCwd,
                });
          // The user approved this plan: memory keeps it as the project's
          // decision. Not awaited, so a slow engine never holds up the build.
          if (intent === "build" && approvedPlan)
            void savePlanDecision(
              approvedPlan.text,
              current.cwd,
              sessionId,
              approvedPlan.id,
            ).catch((error: unknown) =>
              console.error("Could not save the approved plan to memory", error),
            );
          // A plan (an Orchestrator lead's, or a /plan turn's) is made from
          // the project's memory: its last saved session, what memory holds
          // on the request, the owner's brief, the auditor's open findings
          // and earlier runs. A part that can't be read is named. An
          // orchestration is always planned by the engine, the one
          // orchestrator (the owner, 2026-11-18): it reads that memory and
          // writes the planning prompt itself, and Try again plans afresh with
          // it. A folder in no project, or an engine that can't be reached,
          // fails the card with the reason (`requireEnginePlanning`).
          const planTurn = !proposalDraft && intent === "plan" && !rawCommand;
          let planMemory = "";
          let enginePlanPrompt: string | undefined;
          if (proposalDraft) {
            await requireEnginePlanning(current.cwd);
            if (turnGen.current.get(sessionId) !== gen) return;
            const opened = await openEngineProposal(proposalDraft, prompt);
            if (turnGen.current.get(sessionId) !== gen) return;
            proposalDraft = opened.proposal;
            enginePlanPrompt = opened.prompt;
            if (opened.problems.length) {
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: `Planning without part of the project's memory — couldn't read ${opened.problems.join("; ")}`,
              });
              flushHarnessEvents();
            }
          } else if (planTurn) {
            const found = await projectMemoryForPlan(prompt, current.cwd);
            if (turnGen.current.get(sessionId) !== gen) return;
            planMemory = found.text;
            // The plan's topics join the session's link, so the workers it
            // starts carry them (sessionMemory.ts linkedTopicsMemory).
            const planFound = found.found;
            if (planFound) {
              setSessions((prev) =>
                prev.map((session) =>
                  session.id === sessionId
                    ? { ...session, memoryLink: planMemoryLink(session.memoryLink, planFound) }
                    : session,
                ),
              );
            }
            if (found.notInProject) {
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: `Planning without memory — ${current.cwd} isn't an Incord project, so memory holds nothing for it. Register it with \`incord project add ${current.cwd}\`.`,
              });
              flushHarnessEvents();
            } else if (found.problems.length) {
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: `Planning without part of the project's memory — couldn't read ${found.problems.join("; ")}`,
              });
              flushHarnessEvents();
            }
          }
          const turnPrompt = proposalDraft
            ? // The engine's planning prompt; the owner's Research more rides on it.
              [enginePlanPrompt ?? "", options?.orchestrationResearch ? researchMoreNote(options.orchestrationResearch) : ""]
                .filter(Boolean)
                .join("\n\n")
            : planTurn
              ? planTurnPrompt(prompt, planMemory)
              : prompt;
          // A session's agent starts from the project's memory, linked by its
          // topics (sessionMemory.ts): once when it starts in this Watchman,
          // again after a switch to another agent and again after a
          // compaction (memoryPriming.ts). A planning turn already carries
          // that memory; a native command, an Inbox question, an /operator
          // turn and an orchestration's lead get none; an orchestration's
          // worker gets the topics its lead's session is linked to.
          // ONE NOTICE when a session starts, in the bottom-right notice stack
          // and never in the chat (the owner, 2026-11-12): whether this is a
          // new project, an existing one, or a start in a place the agent will
          // confirm the work folder from (`startNotice.ts`). Once, before the
          // agent has answered. The agent is told nothing here: the engine's
          // guard tells it.
          if (!rawCommand && !current.inboxAsk && !current.orchestrationLeadId && !orchestrator.run(sessionId)) {
            await announceStart(
              sessionId,
              current.cwd,
              current.blocks.some((block) => block.role === "assistant"),
              folderKind,
              () => turnGen.current.get(sessionId) === gen,
            );
            if (turnGen.current.get(sessionId) !== gen) return;
          }
          let agentMemory = "";
          if (proposalDraft || planTurn) {
            memoryPrimed.current.mark(sessionId, current.harness);
          } else if (
            !rawCommand &&
            current.orchestrationLeadId &&
            memoryPrimed.current.needs(sessionId, current.harness)
          ) {
            memoryPrimed.current.mark(sessionId, current.harness);
            const found = await linkedTopicsMemory(current.memoryLink, current.cwd, current);
            if (turnGen.current.get(sessionId) !== gen) {
              memoryPrimed.current.forget(sessionId);
              return;
            }
            agentMemory = found.text;
            if (found.problems.length)
              console.info("Worker started with part of its topics' memory", found.problems);
          } else if (
            !rawCommand &&
            !current.inboxAsk &&
            !operatorCommand.matched &&
            !current.orchestrationLeadId &&
            !orchestrator.run(sessionId) &&
            memoryPrimed.current.needs(sessionId, current.harness)
          ) {
            // Marked before the read so a second turn sent meanwhile doesn't
            // read it again; forgotten when the agent didn't get it.
            memoryPrimed.current.mark(sessionId, current.harness);
            // A fresh thread's packet (below) already carries its session's
            // record, so the memory block leaves that one out.
            const found = await sessionMemory(
              prompt,
              current,
              Date.now(),
              wrap && !rawCommand ? packetSessionId(current) : undefined,
            );
            if (turnGen.current.get(sessionId) !== gen) {
              memoryPrimed.current.forget(sessionId);
              return;
            }
            // Memory couldn't be read (no engine, or none answering): the
            // next turn tries again rather than the session running without
            // it for the rest of this run.
            if (!found.link && !found.notInProject && found.problems.length)
              memoryPrimed.current.forget(sessionId);
            agentMemory = found.text;
            const link = found.link;
            if (found.notice) {
              enqueueHarnessEvent(sessionId, { type: "status", text: found.notice });
              flushHarnessEvents();
            }
            if (link) {
              setSessions((prev) =>
                prev.map((session) =>
                  session.id === sessionId ? { ...session, memoryLink: link } : session,
                ),
              );
              if (found.problems.length) {
                enqueueHarnessEvent(sessionId, {
                  type: "status",
                  text: `Started with part of the project's memory — couldn't read ${found.problems.join("; ")}`,
                });
                flushHarnessEvents();
              }
            } else if (found.problems.length) {
              // No engine, or none answering: the session runs as it did without memory.
              console.info("Session started without memory", found.problems);
            }
          }
          const earlier = queuedHandoff
            ? userMessagesAfterHandoff(current)
            : [];
          // The fresh thread's start, FROM MEMORY (`memoryHandoff.ts`
          // freshThreadHandoff): THE SESSION'S packet — its record, its
          // handoff, their topics, as the engine renders them — joins the
          // `<incord_memory>` block ahead of the owner's message, with only
          // the owner's own unanswered messages beside it and never the chat
          // window's text (the owner, 2026-10-25: "engine packet only"). A
          // native command owns its arguments, so it waits for the next turn.
          if (wrap && !rawCommand) {
            const handed = await freshThreadHandoff({
              cwd: current.cwd,
              sessionId: packetSessionId(current),
              ...(wrap.from !== current.harness ? { from: HARNESS_TITLE[wrap.from] } : {}),
              ...(wrap.note ? { note: wrap.note } : {}),
              earlier,
            });
            if (turnGen.current.get(sessionId) !== gen) return;
            agentMemory = [handed.text, agentMemory].filter(Boolean).join("\n\n");
            if (handed.problem) {
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: `Couldn't read this session's memory (${handed.problem}); this agent continues without it.`,
              });
              flushHarnessEvents();
            }
          }
          if (
            editedResend &&
            canRewindHarnessLastTurn(current.harness)
          ) {
            try {
              await rewindHarnessLastTurn({
                harness: current.harness,
                sessionId,
                cwd: workCwd,
                model: current.model,
                modelSettings: current.modelSettings,
                runtimeMode: current.runtimeMode,
                ...(editedProviderTurnId
                  ? { providerTurnId: editedProviderTurnId }
                  : {}),
                onEvent: (event) => {
                  if (turnGen.current.get(sessionId) !== gen) return;
                  enqueueHarnessEvent(sessionId, event);
                },
              });
            } catch (error) {
              flushHarnessEvents();
              editedResend.reject();
              throw error;
            }
            editedResend.markProviderRewound();
            flushHarnessEvents();
            if (turnGen.current.get(sessionId) !== gen) {
              const latest = sessionsRef.current.find(
                (session) => session.id === sessionId,
              );
              if (
                !latest ||
                (!latest.busy &&
                  latest.providerSessionId === current.providerSessionId)
              ) {
                await forgetHarnessSession(current.harness, sessionId);
                if (latest) {
                  setSessions((prev) =>
                    prev.map((session) =>
                      session.id === sessionId &&
                      session.providerSessionId === current.providerSessionId
                        ? { ...session, providerSessionId: undefined }
                        : session,
                    ),
                  );
                }
              }
              recoverEditedResend();
              return;
            }
          }
          const sendTurn = (
            text: string,
            turnAttachments = prepared,
            parts?: PromptPart[],
          ) =>
            sendHarnessTurn({
              harness: current.harness,
              sessionId,
              cwd: workCwd,
              model: current.model,
              modelSettings: current.modelSettings,
              providerAccountId,
              runtimeMode: current.runtimeMode,
              // A lead plans read-only; with no project folder yet it is a chat turn that may make the project.
              intent: intent === "orchestrate" ? (noProjectFolder ? "default" : "plan") : intent,
              // A /operator user turn enables app access for this thread;
              // orchestration leads retain their separate control access.
              controlsAgents:
                operatorAccess ||
                orchestrator.run(sessionId)?.status === "active",
              appAccess: operatorAccess,
              // A worker works in its own worktree, where an agent that cannot ask before an edit may run sandboxed.
              orchestrationWorker: !!current.orchestrationLeadId,
              text,
              attachments: turnAttachments,
              // Who wrote each part of the text, for the session event log; left out, the
              // write is logged as Watchman's.
              ...(parts ? { promptParts: parts } : {}),
              ...(editedResend ? { onAccepted: acceptEditedResend } : {}),
              onEvent: routeTurnEvent,
            });
          let sendText = orchestrator.prompt(
            sessionId,
            inboxAskPrompt(
              rawCommand ? undefined : current.inboxAsk,
              wrap && !rawCommand
                ? turnPrompt.trim() || CONTINUE_PROMPT
                : turnPrompt,
            ),
          );
          // What Watchman put in front of the prompt (the memory block, after a switch the
          // hand-off too) and after it, kept apart from the prompt's own words so the log can
          // tell them from the owner's (`promptOrigin.ts`).
          const bodyLength = sendText.length;
          sendText = withSessionMemory(sendText, agentMemory);
          const headLength = sendText.length - bodyLength;
          const tails: Array<{ start: number; origin: PromptOrigin }> = [];
          // The project's state, before the agent can change it (sessionRunLog.ts).
          await beginRun(current, sessionWorkCwd(current));
          // Every agent Watchman runs is told it has Watchman's terminal and
          // browser (owner Ravi, 2026-10-24), on the memory's schedule. Not a
          // native command, an Inbox question or an orchestration's agents:
          // `control.rs` request_grant gives those no tools.
          if (
            !rawCommand &&
            !proposalDraft &&
            !current.inboxAsk &&
            !current.orchestrationLeadId &&
            !orchestrator.run(sessionId) &&
            toolsPrimed.current.needs(sessionId, current.harness)
          ) {
            const exe = await invoke<string>("app_cli_path").catch(() => null);
            if (turnGen.current.get(sessionId) !== gen) return;
            if (exe) {
              tails.push({ start: sendText.length, origin: "automated:watchman_instructions" });
              const cli = `${shellPath(exe)} app`;
              sendText += `\n\n${watchmanToolsInstructions(cli, { harness: current.harness })}`;
              toolsPrimed.current.mark(sessionId, current.harness);
            }
          }
          // What Watchman saw in the owner's dev server after the agent's last UI change
          // (browser/model/autoSnapshot.ts): paths, never pictures, for the same turns the
          // tools are told about; any other turn leaves it for the next one.
          if (
            !rawCommand &&
            !proposalDraft &&
            !current.inboxAsk &&
            !current.orchestrationLeadId &&
            !orchestrator.run(sessionId)
          ) {
            const browserNote = takeBrowserNote(sessionId);
            if (browserNote) {
              tails.push({ start: sendText.length, origin: BROWSER_SNAPSHOT_ORIGIN });
              sendText += `\n\n${browserNote}`;
            }
          }
          if (operatorCommand.matched) {
            const cli = `${shellPath(await invoke<string>("app_cli_path"))} app`;
            tails.push({ start: sendText.length, origin: "automated:watchman_instructions" });
            sendText +=`\n\n<watchman_app>\nThe user's Operator command enables app access in this thread, including later turns without the command. You can start sessions, list and create project worktrees, choose a new session's checkout, read and continue other project sessions, save unsent drafts, organize session folders, and read or write saved notes through its local CLI. Run \`${cli} --help\` for exact commands and JSON fields, then use it as needed for the user's request. When reading another session, start with its latest two or three user/assistant exchanges. Request older exchanges with nextBefore or a larger excerpt only if needed. The CLI uses a session credential already in your environment; never print it. New sessions inherit this session's permission mode unless runtimeMode is set explicitly. For a new session with a draft, call sessions.start with its prompt and draft:true; do not submit a seed prompt. Sessions you start appear in the user's sidebar without opening; the user opens them when they want. Only set placement right or down, or reveal:true, when the user asks to see a session open or side by side. The returned ID can be used as besideSessionId to split its pane again or moved into a folder immediately. A normal sessions.start submits its prompt but returns after acceptance, so do not wait for that agent to finish before organizing it.\n</watchman_app>`;
          }
          // Whiteboard mode (whiteboard/model/whiteboardMode.ts): this chat answers on the board, with a short
          // spoken summary; the same block for every agent, on every turn while the switch is on.
          const whiteboardBlock = whiteboardTurnBlock(whiteboardMode, sessionId, Boolean(rawCommand));
          if (whiteboardBlock) {
            tails.push({ start: sendText.length, origin: WHITEBOARD_MODE_ORIGIN });
            sendText += whiteboardBlock;
          }
          const narrationBlock = liveNarrationTurnBlock(sessionId, {
            rawCommand: Boolean(rawCommand),
            whiteboardActive:
              Boolean(whiteboardBlock) ||
              Boolean(proposalDraft) ||
              Boolean(current.inboxAsk) ||
              Boolean(current.orchestrationLeadId) ||
              Boolean(orchestrator.run(sessionId)),
          });
          if (narrationBlock) {
            tails.push({ start: sendText.length, origin: LIVE_NARRATION_ORIGIN });
            sendText += narrationBlock;
          }
          // Research mode: the PROXY researches first, as the project's one research agent (`proxyResearch.ts`: pages
          // read, sources ranked by quality, each kept with its quoted proof, filed in the project's memory); the
          // findings ride along with the prompt.
          if (options?.research && !rawCommand) {
            const researchStart = sendText.length;
            sendText += await proxyResearchForTurn({
              project: current.cwd,
              question: harnessText,
              onStatus: (text) => {
                if (turnGen.current.get(sessionId) !== gen) return;
                enqueueHarnessEvent(sessionId, { type: "status", text });
                flushHarnessEvents();
              },
            });
            tails.push({ start: researchStart, origin: "automated:research" });
            if (turnGen.current.get(sessionId) !== gen) return;
          }
          await sendTurn(
            sendText,
            undefined,
            promptParts({
              text: sendText,
              origin: submitOrigin(options),
              words: options?.ownerWords ?? prompt,
              headLength,
              head: wrap ? "automated:handoff" : "automated:memory_packet",
              tails,
            }),
          );
          acceptEditedResend();
          if (proposalDraft && !providerFailureSeen) {
            // The engine judges its own card's answer, with its one repair.
            completedProposal = await completeEngineProposal(
              proposalDraft,
              nativeProposalText || proposalText,
              async (repairPrompt) => {
                proposalText = "";
                nativeProposalText = "";
                await sendTurn(repairPrompt, [], [{ origin: "automated:orchestration" }]);
                if (providerFailureSeen)
                  throw new Error(
                    controlOutcome.error ??
                      "The lead could not repair the proposal.",
                  );
                return nativeProposalText || proposalText;
              },
              () =>
                turnGen.current.get(sessionId) === gen &&
                !isProviderFailureText(nativeProposalText || proposalText),
            );
          }
          if (turnGen.current.get(sessionId) !== gen) return;
          if (wrap) {
            // Settle the ref too: the flush in `finally` rebuilds sessions from
            // it, and a stale ref would drop the consumed flag and read the
            // memory handoff again with every later turn.
            sessionsRef.current = sessionsRef.current.map((s) => {
              if (s.id !== sessionId) return s;
              const ready = isPreparingHandoff(s) ? completeHandoff(s) : s;
              // A command owns its arguments; the next chat turn carries the handoff.
              return rawCommand ? ready : consumeHandoff(ready);
            });
            setSessions(sessionsRef.current);
          }
          buildSucceeded = true;
        } catch (error: unknown) {
          recoverEditedResend();
          if (turnGen.current.get(sessionId) !== gen) return;
          if (wrap) revealHandoff();
          const message =
            error instanceof Error
              ? error.message
              : String(error) || `${current.harness} adapter failed`;
          controlOutcome.error = message;
          if (!providerFailureSeen) {
            enqueueHarnessEvent(sessionId, {
              type: "session.error",
              message,
            });
          }
          providerFailureSeen = true;
          // The agent's process died mid-turn: resumed when the project's
          // brief has its idle watch on (`agentWatch.ts`).
          if (isAgentDeath(message)) deadAgentResume.current(sessionId, message);
        } finally {
          if (turnGen.current.get(sessionId) !== gen) return;
          flushHarnessEvents();
          controlOutcome = {
            status:
              providerFailureSeen ||
              isProviderFailureText(controlText) ||
              !buildSucceeded
                ? "failed"
                : "completed",
            text: controlText.trim(),
            ...(providerFailureSeen ? { error: controlOutcome.error } : {}),
          };
          if (controlOutcome.status === "completed") turnCompleted(agentResumes.current, sessionId);
          // A failed provider can leave its process alive with a dead event
          // stream or poisoned turn state. Park it now; the next prompt will
          // reconnect and resume through a fresh transport.
          if (providerFailureSeen) {
            await stopHarnessSession(current.harness, sessionId).catch(
              () => undefined,
            );
          }
          await flushSessionCheckpoint(sessionId);
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId) return s;
              const stopped = stopStreaming(s);
              const providerFailed =
                providerFailureSeen ||
                isProviderFailureText(lastAssistantTextInTurn(stopped));
              const finalized =
                proposalDraft && proposalId
                  ? withOrchestrationProposal(
                      stopped,
                      proposalId,
                      completedProposal && !providerFailed && buildSucceeded
                        ? completedProposal
                        : // The engine judged no answer: the turn failed, or the engine could not plan.
                          failedProposal(
                            proposalDraft,
                            controlOutcome.error ?? "The lead could not finish planning.",
                            nativeProposalText || proposalText,
                          ),
                    )
                  : intent === "plan" && !nativePlanSeen && !providerFailed
                    ? promoteLastAssistantToPlan(stopped, planEventKey)
                    : stopped;
              return approvedPlan && intent === "build"
                ? withPlanStatus(
                    finalized,
                    approvedPlan.id,
                    buildSucceeded && !providerFailed ? "built" : "ready",
                  )
                : finalized;
            }),
          );
          // The engine's card would otherwise wait for an answer that never comes.
          if (
            proposalDraft?.engine &&
            !(completedProposal && buildSucceeded && !providerFailureSeen)
          )
            void failEngineProposal(
              proposalDraft,
              controlOutcome.error ?? "The lead could not finish planning.",
            ).catch(console.error);
          // Next tick: the flush above has rendered by then, so the banner
          // quotes the reply's final text rather than the previous batch.
          window.setTimeout(() => {
            const finished = sessionsRef.current.find(
              (s) => s.id === sessionId,
            );
            const visible = sessionId === activeSessionIdRef.current;
            if (finished) void announceSessionFinished(finished, visible);
            // A question or approval card left open (Codex's async questions outlive the turn) waits on the
            // owner: the turn is neither done nor sent on.
            const waitsOnOwner = !!finished && sessionNeedsInput(finished);
            // The roadmap goes on (`roadmapFlow.ts`): an agent the engine's Stop hook does not continue is
            // asked about at every turn end of a project, and sent on when the engine says so. Not a plan,
            // a native command, an Inbox question, an orchestration's turn or a turn waiting on the owner.
            if (
              finished &&
              !waitsOnOwner &&
              buildSucceeded &&
              !providerFailureSeen &&
              !rawCommand &&
              !proposalDraft &&
              intent !== "plan" &&
              !finished.inboxAsk &&
              !finished.orchestrationLeadId &&
              !orchestrator.run(sessionId)
            )
              void continueRoadmap(finished, sessionWorkCwd(finished), lastAssistantTextInTurn(finished));
            // The finished turn joins the session's project memory, for the
            // next session on its topics (sessionMemory.ts saveSessionTurn).
            if (finished && buildSucceeded && !providerFailureSeen && !orchestrator.run(sessionId))
              void saveSessionTurn(finished).catch((error: unknown) =>
                console.error("Could not save the turn to memory", error),
              );
            // The one record of a run, for every agent (sessionRunLog.ts): shadow until compared.
            if (finished) void closeRun(finished);
            // An agent that changed the UI is handed a snapshot of the dev server on its
            // next turn; never for an orchestration worker or lead (autoSnapshot.ts).
            if (finished && buildSucceeded && !providerFailureSeen)
              void runAutoSnapshot(finished, !!finished.orchestrationLeadId || !!orchestrator.run(sessionId));
            // The conversation on screen speaks, and voice mode's own session
            // wherever the owner is (readAloud.ts `speaksSessionReply`): any
            // other background session talking over it would be noise.
            if (finished && speaksSessionReply(sessionId, visible)) {
              const reply = lastAssistantTextInTurn(finished);
              const workOk = buildSucceeded && !providerFailureSeen;
              // Voice mode's own session has said its sentences as they were
              // written: only what is left goes now (turnSpeech.ts). The closing
              // line after real work follows the reply, however it was said.
              if (finishTurnSpeech(sessionId, reply))
                sayWorkDone(sessionId, workOk, reply, Date.now(), turnClock, waitsOnOwner);
              else {
                void readReplyAloud({
                  from: visible ? "session-on-screen" : "voice-mode-session",
                  sessionId,
                  // Asked again just before it is said: the owner may have left the
                  // session, or its voice mode ended, while the reply was summarized.
                  stillWanted: () => speaksSessionReply(sessionId, sessionId === activeSessionIdRef.current),
                  reply,
                  harness: finished.harness,
                  cwd: sessionWorkCwd(finished),
                })
                  .catch(() => undefined)
                  .then(() => sayWorkDone(sessionId, workOk, reply, Date.now(), turnClock, waitsOnOwner));
              }
            }
          }, 0);
          notifyReviewChanged(sessionId);
          notifyGitChanged();
          nudgeWorkspace(workCwd);
          nudgeWatchedFiles();
          window.setTimeout(() => nudgeWatchedFiles(), 150);
        }
      })()
        .catch((error: unknown) => {
          controlOutcome = {
            status: "failed",
            text: controlText,
            error: error instanceof Error ? error.message : String(error),
          };
          if (turnGen.current.get(sessionId) === gen) {
            enqueueHarnessEvent(sessionId, {
              type: "session.error",
              message: controlOutcome.error!,
            });
            flushHarnessEvents();
            setSessions((prev) =>
              prev.map((session) => {
                if (session.id !== sessionId) return session;
                const stopped = {
                  ...stopStreaming(session),
                  worktreePreparing: undefined,
                };
                return proposalId && proposalDraft
                  ? withOrchestrationProposal(
                      stopped,
                      proposalId,
                      failedProposal(
                        proposalDraft,
                        controlOutcome.error ?? "The lead could not finish planning.",
                      ),
                    )
                  : stopped;
              }),
            );
          }
        })
        .finally(() => {
          editedResend?.reject();
          if (editedResend) editedResends.finish(sessionId);
          options?.onSettled?.(
            turnGen.current.get(sessionId) !== gen
              ? { status: "cancelled", text: controlText }
              : controlOutcome,
          );
        });
      return true;
    },
    [
      applyProjectLocationChange,
      dismissNoticesForContinuedSession,
      enqueueHarnessEvent,
      flushHarnessEvents,
    ],
  );
  // The engine's reason to go on, sent into the same session as Watchman's own words (`roadmapFlow.ts`).
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const onContinue = (event: Event) => {
      const { sessionId, prompt } = (event as CustomEvent<{ sessionId: string; prompt: string }>).detail;
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      // The owner may have typed meanwhile: their turn wins.
      if (!session || session.busy) return;
      submitRef.current(sessionId, prompt, [], { origin: ROADMAP_ORIGIN });
    };
    window.addEventListener(ROADMAP_CONTINUE_EVENT, onContinue);
    return () => window.removeEventListener(ROADMAP_CONTINUE_EVENT, onContinue);
  }, [sessionsRef]);
  return submit;
}
