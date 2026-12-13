// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  promoteLastAssistantToPlan,
  stopHarnessSession,
  stopStreaming,
} from "../../integrations/harness";
import {
  sessionNeedsInput,
  sessionWorkCwd,
  type Session,
} from "../../features/sessions/model/session";
import {
  isAgentDeath,
  turnCompleted,
} from "../../features/sessions/model/agentWatch";
import {
  flushSessionCheckpoint,
  notifyReviewChanged,
} from "../../features/sessions/model/checkpoint";
import { isProviderFailureText } from "../../features/sessions/model/plan";
import { saveSessionTurn } from "../../features/sessions/model/sessionMemory";
import {
  extractRecentFilesFromSession,
  updateHaruCompactState,
} from "../../features/sessions/model/haruIntake";
import { emitCodingLiveEvent } from "../../features/chat/model/codingBridge";
import { closeRun } from "../../features/sessions/model/sessionRunLog";
import { runAutoSnapshot } from "../../features/browser/model/autoSnapshot";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import {
  failedProposal,
  withOrchestrationProposal,
} from "../../features/orchestration/model/orchestrationPlan";
import { failEngineProposal } from "../../features/orchestration/engine/engineProposal";
import { announceSessionFinished } from "../../features/notifications/model/notifications";
import { continueRoadmap } from "../../features/projects/model/roadmapFlow";
import {
  readReplyAloud,
  speaksSessionReply,
} from "../../features/voice/model/readAloud";
import {
  finishTurnSpeech,
  hadVoiceTurn,
  sayWorkDone,
} from "../../features/voice/model/turnSpeech";
import { nudgeWatchedFiles } from "../../features/files/model/fileWatch";
import { notifyGitChanged } from "../../platform/tauri/fs";
import {
  lastAssistantTextInTurn,
  withPlanStatus,
} from "../workspaceSessionModel";
import { nudgeWorkspace } from "../workspaceToolEvents";
import type {
  LiveTurnExecutionContext,
  TurnEventRouter,
  TurnRunState,
} from "./submitSessionTypes";

export function handleTurnRunCatch(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  router: TurnEventRouter,
  error: unknown,
): void {
  router.recoverEditedResend();
  if (ctx.input.turnGen.current.get(ctx.v.sessionId) !== ctx.gen) return;
  if (state.wrap) router.revealHandoff();
  const message =
    error instanceof Error
      ? error.message
      : String(error) || `${ctx.v.current.harness} adapter failed`;
  state.controlOutcome.error = message;
  if (!state.providerFailureSeen) {
    ctx.input.enqueueHarnessEvent(ctx.v.sessionId, {
      type: "session.error",
      message,
    });
  }
  state.providerFailureSeen = true;
  if (isAgentDeath(message)) {
    ctx.input.deadAgentResume.current(ctx.v.sessionId, message);
  }
}

function finalizeProposalOrPlan(
  stopped: Session,
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  providerFailed: boolean,
): Session {
  if (state.proposalDraft && state.proposalId) {
    const rawText = (state.nativeProposalText || state.proposalText).trim();
    const resolvedProposal =
      state.completedProposal && !providerFailed && state.buildSucceeded
        ? state.completedProposal
        : failedProposal(
            state.proposalDraft,
            state.controlOutcome.error ?? "The lead could not finish planning.",
            rawText,
          );
    // If the planner asked a question (`AskUserQuestion` or prose ending in `?`) without emitting a plan card,
    // surface the assistant's reply directly in the thread so the owner can answer it naturally.
    const askedInsteadOfPlan =
      !providerFailed &&
      resolvedProposal.status === "invalid" &&
      !rawText.includes("<watchman_orchestration_plan>") &&
      (sessionNeedsInput(stopped) || /[?？]\s*$/.test(rawText));
    if (askedInsteadOfPlan && rawText) {
      return {
        ...stopped,
        blocks: stopped.blocks.map((b) =>
          b.id === state.proposalId ? { id: b.id, role: "assistant", text: rawText } : b,
        ),
      };
    }
    return withOrchestrationProposal(stopped, state.proposalId, resolvedProposal);
  }
  if (ctx.v.intent === "plan" && !state.nativePlanSeen && !providerFailed) {
    return promoteLastAssistantToPlan(stopped, state.planEventKey);
  }
  return stopped;
}

function finalizeSessionAfterTurn(
  s: Session,
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): Session {
  if (s.id !== ctx.v.sessionId) return s;
  const stopped = stopStreaming(s);
  const providerFailed =
    state.providerFailureSeen || isProviderFailureText(lastAssistantTextInTurn(stopped));
  const finalized = finalizeProposalOrPlan(stopped, ctx, state, providerFailed);
  if (ctx.v.approvedPlan && ctx.v.intent === "build") {
    return withPlanStatus(
      finalized,
      ctx.v.approvedPlan.id,
      state.buildSucceeded && !providerFailed ? "built" : "ready",
    );
  }
  return finalized;
}

function maybeContinueRoadmapAndSaveMemory(
  finished: Session,
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  waitsOnOwner: boolean,
  workOk: boolean,
) {
  const { v } = ctx;
  const inOrch = Boolean(finished.orchestrationLeadId || orchestrator.activeRun(v.sessionId));
  const canContinueRoadmap =
    !waitsOnOwner &&
    workOk &&
    !v.rawCommand &&
    !state.proposalDraft &&
    v.intent !== "plan" &&
    !finished.inboxAsk &&
    !inOrch;
  if (canContinueRoadmap) {
    void continueRoadmap(finished, sessionWorkCwd(finished), lastAssistantTextInTurn(finished));
  }
  if (workOk && !orchestrator.activeRun(v.sessionId)) {
    void saveSessionTurn(finished).catch((error: unknown) =>
      console.error("Could not save the turn to memory", error),
    );
  }
}

function speakFinishedTurnIfWanted(
  finished: Session,
  ctx: LiveTurnExecutionContext,
  visible: boolean,
  workOk: boolean,
  waitsOnOwner: boolean,
) {
  const { v, input, turnClock } = ctx;
  const startedInVoice = hadVoiceTurn(v.sessionId);
  if (!speaksSessionReply(v.sessionId, visible) && !startedInVoice) return;
  const reply = lastAssistantTextInTurn(finished);
  if (finishTurnSpeech(v.sessionId, reply)) {
    sayWorkDone(v.sessionId, workOk, reply, Date.now(), turnClock, waitsOnOwner);
    return;
  }
  void readReplyAloud({
    from: visible ? "session-on-screen" : "voice-mode-session",
    sessionId: v.sessionId,
    stillWanted: () =>
      speaksSessionReply(v.sessionId, v.sessionId === input.activeSessionIdRef.current) ||
      startedInVoice,
    reply,
    harness: finished.harness,
    cwd: sessionWorkCwd(finished),
  })
    .catch(() => undefined)
    .then(() => sayWorkDone(v.sessionId, workOk, reply, Date.now(), turnClock, waitsOnOwner));
}

function runPostTurnTickEffects(ctx: LiveTurnExecutionContext, state: TurnRunState) {
  const finished = ctx.input.sessionsRef.current.find((s) => s.id === ctx.v.sessionId);
  const visible = ctx.v.sessionId === ctx.input.activeSessionIdRef.current;
  if (!finished) return;
  void announceSessionFinished(finished, visible);
  const waitsOnOwner = sessionNeedsInput(finished);
  const workOk = state.buildSucceeded && !state.providerFailureSeen;
  maybeContinueRoadmapAndSaveMemory(finished, ctx, state, waitsOnOwner, workOk);
  void closeRun(finished);
  if (workOk) {
    void runAutoSnapshot(
      finished,
      Boolean(finished.orchestrationLeadId || orchestrator.run(ctx.v.sessionId)),
    );
  }
  speakFinishedTurnIfWanted(finished, ctx, visible, workOk, waitsOnOwner);
}

export async function settleTurnInFinally(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): Promise<void> {
  const { v, input, gen } = ctx;
  if (input.turnGen.current.get(v.sessionId) !== gen) return;
  input.flushHarnessEvents();
  const failed =
    state.providerFailureSeen ||
    isProviderFailureText(state.controlText) ||
    !state.buildSucceeded;
  state.controlOutcome = {
    status: failed ? "failed" : "completed",
    text: state.controlText.trim(),
    ...(state.providerFailureSeen ? { error: state.controlOutcome.error } : {}),
  };
  if (state.controlOutcome.status === "completed") {
    turnCompleted(input.agentResumes.current, v.sessionId);
  }
  if (state.providerFailureSeen) {
    await stopHarnessSession(v.current.harness, v.sessionId).catch(() => undefined);
  }
  await flushSessionCheckpoint(v.sessionId);
  if (!failed && !orchestrator.activeRun(v.sessionId)) {
    const settledSnap = input.sessionsRef.current.find((s) => s.id === v.sessionId);
    if (settledSnap) {
      const replySummary = lastAssistantTextInTurn(settledSnap).replace(/\s+/g, " ").trim().slice(0, 380);
      const touchedFiles = extractRecentFilesFromSession(settledSnap);
      if (replySummary) {
        emitCodingLiveEvent(v.sessionId, state.workCwd, "reply", replySummary);
      }
      if (replySummary || touchedFiles.length > 0) {
        await updateHaruCompactState({
          sessionId: v.sessionId,
          cwd: state.workCwd,
          compactState: replySummary || undefined,
          touchedFiles,
        });
      }
    }
  }
  input.setSessions((prev) => prev.map((s) => finalizeSessionAfterTurn(s, ctx, state)));
  if (
    state.proposalDraft?.engine &&
    !(state.completedProposal && state.buildSucceeded && !state.providerFailureSeen)
  ) {
    void failEngineProposal(
      state.proposalDraft,
      state.controlOutcome.error ?? "The lead could not finish planning.",
    ).catch(console.error);
  }
  window.setTimeout(() => runPostTurnTickEffects(ctx, state), 0);
  notifyReviewChanged(v.sessionId);
  notifyGitChanged();
  nudgeWorkspace(state.workCwd);
  nudgeWatchedFiles();
  window.setTimeout(() => nudgeWatchedFiles(), 150);
}

export function handleOuterTurnCatch(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  error: unknown,
): void {
  const errorMsg = error instanceof Error ? error.message : String(error);
  state.controlOutcome = {
    status: "failed",
    text: state.controlText,
    error: errorMsg,
  };
  if (ctx.input.turnGen.current.get(ctx.v.sessionId) !== ctx.gen) return;
  ctx.input.enqueueHarnessEvent(ctx.v.sessionId, {
    type: "session.error",
    message: errorMsg,
  });
  ctx.input.flushHarnessEvents();
  ctx.input.setSessions((prev) =>
    prev.map((session) => {
      if (session.id !== ctx.v.sessionId) return session;
      const stopped = { ...stopStreaming(session), worktreePreparing: undefined };
      return state.proposalId && state.proposalDraft
        ? withOrchestrationProposal(
            stopped,
            state.proposalId,
            failedProposal(
              state.proposalDraft,
              state.controlOutcome.error ?? "The lead could not finish planning.",
            ),
          )
        : stopped;
    }),
  );
}
