// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { flushSync } from "react-dom";
import {
  cancelHarnessTurn,
  canRewindHarnessLastTurn,
  forgetHarnessSession,
  sendHarnessTurn,
  type HarnessEvent,
} from "../../integrations/harness";
import { sessionWorkCwd, type Attachment } from "../../features/sessions/model/session";
import {
  completeHandoff,
  consumeHandoff,
  isPreparingHandoff,
} from "../../features/sessions/model/handoff";
import {
  promptParts,
  submitOrigin,
} from "../../features/sessions/model/promptOrigin";
import type { PromptPart } from "../../integrations/harness/core/types";
import { beginSessionTurn } from "../../features/sessions/model/checkpoint";
import {
  isProviderFailureText,
  planTurnKey,
} from "../../features/sessions/model/plan";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { proposalBlock } from "../../features/orchestration/model/orchestrationPlan";
import { completeEngineProposal } from "../../features/orchestration/engine/engineProposal";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { questionCardText } from "../../features/sessions/model/userQuestion";
import { beginTurnSpeech } from "../../features/voice/model/turnSpeech";
import {
  nudgeOpenEditors,
  trackSessionEdits,
} from "../workspaceToolEvents";
import {
  commitSubmittedTurnToSession,
  launchBackgroundTitleGeneration,
  prepareTurnDisplayAndProposal,
} from "./submitSessionCommitAndTitle";
import {
  discoverTurnProposalSettings,
  prepareTurnHandoffState,
  rewindTurnForEditedResend,
  verifyAndPrepareWorktree,
} from "./submitSessionPreTurnSetup";
import {
  preparePromptAndPlanMemory,
  primeTurnMemoryAndHandoff,
} from "./submitSessionMemoryAndPlan";
import {
  formatDirectAnswerMessage,
  formatIntakeEnvelope,
  requestHaruIntake,
} from "../../features/sessions/model/haruIntake";
import { emitCodingLiveEvent } from "../../features/chat/model/codingBridge";
import { assembleFinalSendText } from "./submitSessionPromptTails";
import {
  handleOuterTurnCatch,
  handleTurnRunCatch,
  settleTurnInFinally,
} from "./submitSessionSettlement";
import type {
  LiveTurnExecutionContext,
  SubmitSessionInput,
  TurnEventRouter,
  TurnRunState,
  ValidatedSubmitTurn,
} from "./submitSessionTypes";

function routePlanOrProposalEvent(
  event: HarnessEvent,
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): HarnessEvent | null {
  if (event.type === "session.error") state.providerFailureSeen = true;
  if (state.proposalDraft) {
    if (event.type === "message.delta") {
      state.proposalText = (state.proposalText + event.text).slice(-200_000);
      return null;
    }
    if (event.type === "message.completed") {
      state.proposalText += "\n";
      return null;
    }
    if (event.type === "plan") {
      state.nativeProposalText = event.append
        ? state.nativeProposalText + event.text
        : event.text;
      return null;
    }
  }
  if (ctx.v.intent !== "plan") return event;
  if (event.type === "plan") {
    state.nativePlanSeen = true;
    return { ...event, key: state.planEventKey };
  }
  return event;
}

function recordControlEventText(
  event: HarnessEvent,
  hasOnSettled: boolean,
  state: TurnRunState,
) {
  if (event.type === "session.error") {
    state.controlOutcome.error = event.message;
  }
  if (!hasOnSettled) return;
  if (event.type === "message.delta") {
    state.controlText = (state.controlText + event.text).slice(-20_000);
  } else if (event.type === "message.completed") {
    state.controlText += "\n";
  } else if (event.type === "question.asked" && event.answerAsMessage) {
    state.controlText = `${state.controlText}${questionCardText(event.questions)}\n`.slice(-20_000);
  }
}

function createTurnEventRouter(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
): TurnEventRouter {
  const { v, input, gen } = ctx;
  const pendingEditedEvents: HarnessEvent[] = [];
  const revealHandoff = () => {
    input.setSessions((prev) =>
      prev.map((s) =>
        s.id === v.sessionId && isPreparingHandoff(s)
          ? { ...completeHandoff(s), busy: true }
          : s,
      ),
    );
  };
  const applyTurnEvent = (event: HarnessEvent) => {
    orchestrator.observe(v.sessionId, event);
    recordControlEventText(event, Boolean(v.options?.onSettled), state);
    if (state.wrap && (event.type === "session.started" || event.type === "session.providerBound")) {
      revealHandoff();
    }
    nudgeOpenEditors(event, state.workCwd);
    if (!orchestrator.activeRun(v.sessionId)) {
      trackSessionEdits(v.sessionId, state.workCwd, event);
    }
    const routed = routePlanOrProposalEvent(event, ctx, state);
    if (routed) input.enqueueHarnessEvent(v.sessionId, routed);
  };
  const routeTurnEvent = (event: HarnessEvent) => {
    if (input.turnGen.current.get(v.sessionId) !== gen) return;
    if (v.editedResend && !v.editedResend.isAccepted()) {
      pendingEditedEvents.push(event);
      return;
    }
    applyTurnEvent(event);
  };
  const acceptEditedResend = () => {
    if (!v.editedResend || v.editedResend.isAccepted()) return;
    flushSync(ctx.commitSubmittedTurn);
    v.editedResend.markAccepted();
    for (const event of pendingEditedEvents) applyTurnEvent(event);
    pendingEditedEvents.length = 0;
  };
  const recoverEditedResend = () => {
    if (!v.editedResend || v.editedResend.isAccepted()) return;
    pendingEditedEvents.length = 0;
    const previous = input.sessionsRef.current.find((s) => s.id === v.sessionId);
    const recovered = previous ? v.editedResend.recoverAfterFailure(previous) : undefined;
    flushSync(() => {
      input.setSessions((prev) =>
        prev.map((s) => (s.id === v.sessionId && recovered ? recovered : s)),
      );
    });
  };
  return { routeTurnEvent, acceptEditedResend, recoverEditedResend, revealHandoff };
}

function sendSingleHarnessTurn(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  router: TurnEventRouter,
  text: string,
  turnAttachments: Attachment[],
  parts?: PromptPart[],
) {
  const { v } = ctx;
  const effectiveIntent =
    v.intent === "orchestrate" ? (state.proposalDraft ? "plan" : "default") : v.intent;
  return sendHarnessTurn({
    harness: v.current.harness,
    sessionId: v.sessionId,
    cwd: state.workCwd,
    model: v.current.model,
    modelSettings: v.current.modelSettings,
    providerAccountId: v.providerAccountId,
    runtimeMode: v.current.runtimeMode,
    intent: effectiveIntent,
    controlsAgents: v.operatorAccess || Boolean(orchestrator.activeRun(v.sessionId)),
    appAccess: v.operatorAccess,
    orchestrationWorker: Boolean(v.current.orchestrationLeadId),
    text,
    attachments: turnAttachments,
    ...(parts ? { promptParts: parts } : {}),
    ...(v.editedResend ? { onAccepted: router.acceptEditedResend } : {}),
    onEvent: router.routeTurnEvent,
  });
}

async function completeProposalIfNeeded(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  router: TurnEventRouter,
) {
  if (!state.proposalDraft || state.providerFailureSeen) return;
  const { v, input, gen } = ctx;
  state.completedProposal = await completeEngineProposal(
    state.proposalDraft,
    state.nativeProposalText || state.proposalText,
    async (repairPrompt) => {
      state.proposalText = "";
      state.nativeProposalText = "";
      await sendSingleHarnessTurn(
        ctx,
        state,
        router,
        repairPrompt,
        [],
        [{ origin: "automated:orchestration" }],
      );
      if (state.providerFailureSeen) {
        throw new Error(state.controlOutcome.error ?? "The lead could not repair the proposal.");
      }
      return state.nativeProposalText || state.proposalText;
    },
    () =>
      input.turnGen.current.get(v.sessionId) === gen &&
      !isProviderFailureText(state.nativeProposalText || state.proposalText),
  );
}

function settleConsumedHandoff(ctx: LiveTurnExecutionContext, state: TurnRunState) {
  if (!state.wrap) return;
  const { v, input } = ctx;
  input.sessionsRef.current = input.sessionsRef.current.map((s) => {
    if (s.id !== v.sessionId) return s;
    const ready = isPreparingHandoff(s) ? completeHandoff(s) : s;
    return v.rawCommand ? ready : consumeHandoff(ready);
  });
  input.setSessions(input.sessionsRef.current);
}

async function executeTurnCore(
  ctx: LiveTurnExecutionContext,
  state: TurnRunState,
  router: TurnEventRouter,
): Promise<void> {
  const prep = await preparePromptAndPlanMemory(ctx, state);
  if (!prep) return;
  const agentMemory = await primeTurnMemoryAndHandoff(ctx, state, prep.prompt, prep.planTurn);
  if (agentMemory === null) return;
  if (!(await rewindTurnForEditedResend(ctx, state, router))) return;
  const assembled = await assembleFinalSendText(ctx, state, prep.turnPrompt, agentMemory);
  if (!assembled) return;

  let finalSendText = assembled.sendText;
  const finalTails = [...assembled.tails];
  const eligibleForHaruIntake = Boolean(
    !ctx.v.rawCommand &&
      !state.proposalDraft &&
      !ctx.v.current.inboxAsk &&
      !ctx.v.current.orchestrationLeadId &&
      !orchestrator.activeRun(ctx.v.sessionId) &&
      !ctx.v.options?.skipHaruIntake &&
      !ctx.v.options?.agentPrompt,
  );
  if (eligibleForHaruIntake) {
    const intake = await requestHaruIntake({
      sessionId: ctx.v.sessionId,
      cwd: state.workCwd,
      prompt: ctx.v.harnessText,
      forceCoder: Boolean(ctx.v.options?.forceCoder),
    });
    if (ctx.input.turnGen.current.get(ctx.v.sessionId) !== ctx.gen) return;
    if (intake?.route === "answer_directly" && intake.direct_answer?.trim()) {
      const answerText = formatDirectAnswerMessage(intake.direct_answer, intake.model);
      router.routeTurnEvent({ type: "message.delta", text: answerText });
      router.routeTurnEvent({ type: "message.completed" });
      router.acceptEditedResend();
      settleConsumedHandoff(ctx, state);
      state.buildSucceeded = true;
      return;
    }
    if (intake?.packet && intake.route !== "passthrough") {
      const envelopeStart = finalSendText.length;
      finalSendText += formatIntakeEnvelope(intake.packet);
      finalTails.push({ start: envelopeStart, origin: "automated:memory_packet" });
    }
  }

  await sendSingleHarnessTurn(
    ctx,
    state,
    router,
    finalSendText,
    prep.prepared,
    promptParts({
      text: finalSendText,
      origin: submitOrigin(ctx.v.options),
      words: ctx.v.options?.ownerWords ?? prep.prompt,
      headLength: assembled.headLength,
      head: state.wrap ? "automated:handoff" : "automated:memory_packet",
      tails: finalTails,
    }),
  );
  router.acceptEditedResend();
  await completeProposalIfNeeded(ctx, state, router);
  if (ctx.input.turnGen.current.get(ctx.v.sessionId) !== ctx.gen) return;
  settleConsumedHandoff(ctx, state);
  state.buildSucceeded = true;
}

async function runLiveTurnAsync(ctx: LiveTurnExecutionContext, state: TurnRunState): Promise<void> {
  const { v, input, gen } = ctx;
  await verifyAndPrepareWorktree(ctx, state);
  launchBackgroundTitleGeneration({
    v,
    live: ctx.live,
    isFirstTurn: ctx.isFirstTurn,
    placeholderTitle: ctx.placeholderTitle,
    titleSeed: ctx.titleSeed,
    gen,
    workCwd: state.workCwd,
    input,
  });
  if (input.turnGen.current.get(v.sessionId) !== gen) return;
  if (!(await discoverTurnProposalSettings(ctx, state))) return;
  if (!(await prepareTurnHandoffState(ctx, state))) return;

  const router = createTurnEventRouter(ctx, state);
  if (!v.current.inboxAsk && !orchestrator.activeRun(v.sessionId)) {
    emitCodingLiveEvent(v.sessionId, state.workCwd, "prompt", v.text);
    await beginSessionTurn(v.sessionId, state.workCwd).catch(() => undefined);
  }
  if (input.turnGen.current.get(v.sessionId) !== gen) return;

  try {
    await executeTurnCore(ctx, state, router);
  } catch (error: unknown) {
    handleTurnRunCatch(ctx, state, router, error);
  } finally {
    await settleTurnInFinally(ctx, state);
  }
}

export function launchSubmittedTurn(v: ValidatedSubmitTurn, input: SubmitSessionInput): true {
  const gen = (input.turnGen.current.get(v.sessionId) ?? 0) + 1;
  input.turnGen.current.set(v.sessionId, gen);
  const turnClock = beginTurnSpeech(v.sessionId, {
    harness: v.current.harness,
    cwd: sessionWorkCwd(v.current),
  });
  const display = prepareTurnDisplayAndProposal(v);
  if (v.pendingSwitch && v.current.busy) {
    void cancelHarnessTurn(v.pendingSwitch.from, v.sessionId);
  }
  input.dismissNoticesForContinuedSession(v.sessionId);
  const commitSubmittedTurn = () => {
    input.setSessions((prev) =>
      prev.map((s) => commitSubmittedTurnToSession(s, v, display)),
    );
  };
  if (!v.options?.resendEdited) {
    flushSync(commitSubmittedTurn);
  }
  if (!display.live) {
    if (v.pendingSwitch) void forgetHarnessSession(v.pendingSwitch.from, v.sessionId);
    v.editedResend?.reject();
    v.options?.onSettled?.({
      status: "failed",
      text: "",
      error: "Harness is not connected",
    });
    return true;
  }
  if (v.editedResend && canRewindHarnessLastTurn(v.current.harness)) {
    input.editedResends.start(v.sessionId);
    const locked = input.sessionsRef.current.map((s) =>
      s.id === v.sessionId ? { ...s, busy: true } : s,
    );
    input.sessionsRef.current = locked;
    syncDockBadge(locked);
    input.setSessions(locked);
  }
  if (display.proposalId && display.proposalDraft) {
    const draft = display.proposalDraft;
    const pid = display.proposalId;
    input.setSessions((prev) =>
      prev.map((s) =>
        s.id === v.sessionId ? { ...s, blocks: [...s.blocks, proposalBlock(pid, draft)] } : s,
      ),
    );
  }
  const ctx: LiveTurnExecutionContext = {
    input,
    v,
    gen,
    turnClock,
    noProjectFolder: display.noProjectFolder,
    isFirstTurn: display.isFirstTurn,
    placeholderTitle: display.placeholderTitle,
    titleSeed: display.titleSeed,
    live: display.live,
    queuedHandoff: display.queuedHandoff,
    commitSubmittedTurn,
  };
  const state: TurnRunState = {
    workCwd: v.initialWorkCwd,
    proposalId: display.proposalId,
    proposalDraft: display.proposalDraft,
    controlOutcome: { status: "failed", text: "", error: "Turn did not complete" },
    controlText: "",
    proposalText: "",
    nativeProposalText: "",
    wrap: v.handoffCard ? { from: v.handoffCard.from } : display.queuedHandoff,
    planEventKey: planTurnKey(gen),
    nativePlanSeen: false,
    providerFailureSeen: false,
    buildSucceeded: false,
  };
  void runLiveTurnAsync(ctx, state)
    .catch((error: unknown) => handleOuterTurnCatch(ctx, state, error))
    .finally(() => {
      v.editedResend?.reject();
      if (v.editedResend) input.editedResends.finish(v.sessionId);
      v.options?.onSettled?.(
        input.turnGen.current.get(v.sessionId) !== gen
          ? { status: "cancelled", text: state.controlText }
          : state.controlOutcome,
      );
    });
  return true;
}
