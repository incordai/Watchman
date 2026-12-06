// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  sessionWorkCwd,
  type Attachment,
  type Session,
  type TurnIntent,
} from "../../features/sessions/model/session";
import {
  isPreparingHandoff,
  pendingComposerSwitch,
  type HandoffComposerCard,
} from "../../features/sessions/model/handoff";
import { appLog } from "../../shared/appLog";
import { pendingReplyQuestion } from "../../features/sessions/model/replyQuestion";
import {
  resolveSubmitMode,
  submitLogLine,
} from "../../features/sessions/model/submitMode";
import { runStageJob } from "./stageJobs";
import { createEditedResendAttempt } from "../../features/sessions/model/editLastTurn";
import { saveRecentModelChoice } from "../../features/sessions/model/models";
import { queuedMessageForSubmit } from "../../features/sessions/model/messageQueue";
import {
  consumeOperatorCommand,
  operatorEnabledInThread,
} from "../../features/sessions/model/operatorCommand";
import { isNativeCommandPrompt } from "../../features/skills/model/skills";
import { composeNoteMessage, type NoteComposerCard } from "../../features/notes";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { leadSwitchHere } from "../../features/orchestration/model/orchestrationCatalog";
import {
  providerAccountExists,
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import {
  explicitSlotProviderAccountId,
  orchRoleAccountSlotKey,
} from "../../features/providers/model/slotAccounts";
import {
  headroomOf,
  isFallbackTargetReady,
  shouldTriggerFallback,
} from "../../features/providers/model/cliFallback";
import { bestAccountIdForHarness } from "./useCliFallback";
import {
  isStopMessage,
  roadmapOwnerMessage,
} from "../../features/projects/model/roadmapFlow";
import {
  noteOwnerSpoke,
  noteOwnerStop,
} from "../../features/sessions/model/heartbeat";
import { isEqualOrInside } from "../../shared/lib/paths";
import type { SubmissionAcceptance } from "../model/submissionAcceptance";
import {
  withHarnessChoice,
  withPlanBuildTarget,
} from "../workspaceSessionModel";
import type { SubmitOptions } from "../workspaceSubmit";
import type {
  SubmitSessionInput,
  ValidatedSubmitTurn,
} from "./submitSessionTypes";

export function handleEarlyOwnerAndStage(
  sessionId: string,
  text: string,
  options: SubmitOptions | undefined,
  input: SubmitSessionInput,
): SubmissionAcceptance | null {
  if (input.editedResends.isActive(sessionId)) return false;
  if (options?.origin === "owner") {
    const owned = input.sessionsRef.current.find((entry) => entry.id === sessionId);
    if (owned && !owned.inboxAsk && !owned.orchestrationLeadId) {
      void roadmapOwnerMessage(sessionWorkCwd(owned), text);
    }
    if (isStopMessage(text)) noteOwnerStop(sessionId);
    else noteOwnerSpoke(sessionId);
  }
  const stage = options?.orchestrationStage;
  if (stage === "planning" || stage === "research") {
    const target = input.sessionsRef.current.find((entry) => entry.id === sessionId);
    if (!target || target.worktreeRemoved || !text.trim()) return false;
    const line = submitLogLine(sessionId, { intent: "orchestrate", reason: "chosen" }, stage);
    appLog(line.event, line.detail);
    void runStageJob(stage, { sessionId, project: target.cwd, text }, { setSessions: input.setSessions });
    return true;
  }
  return null;
}

function isSessionBusyOrTransitioning(target: Session | undefined): boolean {
  return Boolean(
    !target || target.busy || target.pendingSwitch || isPreparingHandoff(target),
  );
}

function isManagedSessionUnavailable(target: Session | undefined): boolean {
  // An idle session carrying `pendingSwitch` (from a model/provider change or CLI fallback)
  // is ready for its next turn to consume the switch and run the handoff — never reject it
  // as "already running", or orchestrator Resume deadlocks permanently.
  return Boolean(!target || target.busy || isPreparingHandoff(target));
}

function findAvailableStoredSession(
  sessionId: string,
  options: SubmitOptions | undefined,
  input: SubmitSessionInput,
): Session | null {
  const requestedMode =
    options?.modeDefault === true ? "orchestrate" : (options?.intent ?? "default");
  const controlError = orchestrator.submissionError(sessionId, options?.managed, requestedMode);
  if (controlError) {
    input.enqueueHarnessEvent(sessionId, { type: "status", text: controlError });
    input.flushHarnessEvents();
    return null;
  }
  const target = input.sessionsRef.current.find((s) => s.id === sessionId);
  if (options?.managed) {
    if (isManagedSessionUnavailable(target) || input.removingSessionIds.current.has(sessionId)) {
      options.onSettled?.({
        status: "failed",
        text: "",
        error: "Session is unavailable or already running",
      });
      return null;
    }
  }
  const blocked =
    input.removingSessionIds.current.has(sessionId) ||
    input.switchingWorktrees.current.has(sessionId) ||
    input.workspaceNavigation.isSwitching(sessionId);
  if (blocked || !target || target.worktreeRemoved) return null;
  if (options?.appRequestId && target.busy) return null;
  if (options?.ciRepair && isSessionBusyOrTransitioning(target)) return null;
  const workCwd = sessionWorkCwd(target);
  if ([...input.removingWorktreePaths.current].some((p) => isEqualOrInside(workCwd, p))) {
    return null;
  }
  return target;
}

function applyDraftAndEditedResend(
  storedCurrent: Session,
  options: SubmitOptions | undefined,
): {
  current: Session;
  draftBlock?: Session["blocks"][number];
  editedResend?: NonNullable<ReturnType<typeof createEditedResendAttempt>>;
} | null {
  const draftBlock = options?.draftBlockId
    ? storedCurrent.blocks.find(
        (b) => b.id === options.draftBlockId && b.role === "user" && b.draft,
      )
    : undefined;
  if (options?.draftBlockId && !draftBlock) return null;
  const draftCleared = draftBlock
    ? { ...storedCurrent, blocks: storedCurrent.blocks.filter((b) => b.id !== draftBlock.id) }
    : storedCurrent;
  const targeted = options?.buildTarget
    ? withPlanBuildTarget(draftCleared, options.buildTarget)
    : draftCleared;
  const editedResend = options?.resendEdited
    ? (createEditedResendAttempt(targeted, options.onResendRejected) ?? undefined)
    : undefined;
  if (options?.resendEdited && !editedResend) return null;
  const current = editedResend ? { ...targeted, blocks: editedResend.blocks } : targeted;
  return { current, draftBlock, editedResend };
}

function resolveSubmitIntentAndLead(
  sessionId: string,
  text: string,
  current: Session,
  options: SubmitOptions | undefined,
  input: SubmitSessionInput,
): { current: Session; intent: TurnIntent } | null {
  const ownRun = orchestrator.forSession(sessionId);
  const inRun = ownRun?.status === "active" || ownRun?.status === "paused";
  const submitMode = resolveSubmitMode({
    requested: options?.intent ?? "default",
    modeDefault: options?.modeDefault === true,
    fromOwner: options?.origin === "owner",
    session: current,
    inRun,
    replyAsked: pendingReplyQuestion(current) != null,
    text,
    stage: options?.orchestrationStage,
  });
  const firstPass = !options?.projectLocationReady;
  if (firstPass) {
    const submitLog = submitLogLine(sessionId, submitMode, options?.orchestrationStage);
    appLog(submitLog.event, submitLog.detail);
  }
  const intent = submitMode.intent;
  if (intent !== "orchestrate") return { current, intent };

  if (inRun) {
    if (ownRun?.status === "paused" && ownRun.leadId === sessionId) {
      return { current, intent: "default" };
    }
    input.enqueueHarnessEvent(sessionId, {
      type: "status",
      text: "Stop the current orchestration run before preparing another proposal.",
    });
    input.flushHarnessEvents();
    return null;
  }
  const lead = current.busy ? null : leadSwitchHere(current);
  const was = current.model;
  let updated = current;
  if (lead) {
    updated = withHarnessChoice(current, current.harness, lead.model, lead.modelSettings);
    input.setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId ? withHarnessChoice(s, s.harness, lead.model, lead.modelSettings) : s,
      ),
    );
  }
  if (firstPass) {
    appLog(
      "session.lead",
      `session=${sessionId} harness=${updated.harness} model=${updated.model} was=${was} effort=${updated.modelSettings?.effort ?? "-"}`,
    );
  }
  return { current: updated, intent };
}

function validatePlanQueueAndCards(
  current: Session,
  intent: TurnIntent,
  text: string,
  attachments: Attachment[],
  options: SubmitOptions | undefined,
): {
  approvedPlan?: Session["blocks"][number];
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
} | null {
  const approvedPlan = options?.planBlockId
    ? current.blocks.find((b) => b.id === options.planBlockId && b.role === "plan")
    : undefined;
  if (intent === "build" && !approvedPlan?.text.trim()) return null;
  if (options?.queuedMessageId) {
    const mode = options.followUpBehavior === "steer" ? "steer" : "dispatch";
    if (!queuedMessageForSubmit(current, options.queuedMessageId, mode)) return null;
  }
  const noteCard = options && "noteCard" in options ? options.noteCard : current.noteCard;
  const handoffCard = options && "handoffCard" in options ? options.handoffCard : current.handoffCard;
  const hasContent = Boolean(text.trim() || attachments.length > 0 || noteCard || handoffCard);
  if (!hasContent || isPreparingHandoff(current)) return null;
  return { approvedPlan, noteCard, handoffCard };
}

function resolveProviderAccountForTurn(
  sessionId: string,
  current: Session,
  intent: TurnIntent,
  input: SubmitSessionInput,
): { ok: true; providerAccountId?: string } | { ok: false } {
  const accountProvider = supportsProviderAccounts(current.harness) ? current.harness : undefined;
  const plannerRoleAccount =
    accountProvider && intent === "orchestrate" && !current.providerSessionId && !current.providerAccountId
      ? explicitSlotProviderAccountId(
          orchRoleAccountSlotKey(accountProvider, "planner"),
          accountProvider,
        )
      : undefined;
  let providerAccountId = accountProvider
    ? (current.providerAccountId ??
        plannerRoleAccount ??
        selectedProviderAccountId(accountProvider, current.cwd))
    : undefined;
  // On a fresh turn (no bound providerSessionId yet), never launch onto an account that is
  // signed out, expired, unavailable, or at >= 97% (<= 3% left) — pick the healthiest sibling.
  if (accountProvider && !current.providerSessionId && providerAccountId) {
    const now = Date.now();
    const ready = isFallbackTargetReady(accountProvider, current.model, providerAccountId, now);
    const left = headroomOf(accountProvider, current.model, providerAccountId, now);
    if (!ready || shouldTriggerFallback(left)) {
      const better = bestAccountIdForHarness(accountProvider, now, current.model);
      if (better && better !== providerAccountId) {
        providerAccountId = better;
      }
    }
  }
  if (accountProvider && providerAccountId && !providerAccountExists(accountProvider, providerAccountId)) {
    input.enqueueHarnessEvent(sessionId, {
      type: "session.error",
      message:
        "This conversation uses a removed provider account. Switch accounts from the usage control to start a new conversation.",
    });
    input.flushHarnessEvents();
    return { ok: false };
  }
  return { ok: true, providerAccountId };
}

function buildOperatorAndPromptFields(
  sessionId: string,
  text: string,
  intent: TurnIntent,
  current: Session,
  noteCard: ValidatedSubmitTurn["noteCard"],
  options: SubmitOptions | undefined,
  input: SubmitSessionInput,
) {
  const submittedText = intent === "build" ? "Build approved plan" : text;
  const operatorCommand = consumeOperatorCommand(submittedText);
  const forbiddenOperator =
    intent !== "default" ||
    Boolean(current.orchestrationLeadId) ||
    Boolean(current.inboxAsk) ||
    Boolean(orchestrator.activeRun(sessionId));
  if (operatorCommand.matched && forbiddenOperator) {
    input.enqueueHarnessEvent(sessionId, {
      type: "status",
      text: "Use /operator from a regular session turn, outside an orchestration run.",
    });
    input.flushHarnessEvents();
    return null;
  }
  const operatorAccess = operatorCommand.matched || operatorEnabledInThread(current.blocks);
  const promptText = operatorCommand.matched
    ? operatorCommand.text.trim() || "Explain what you can do in Watchman with the app CLI."
    : submittedText;
  const rawCommand = !operatorCommand.matched && isNativeCommandPrompt(submittedText, current.harness);
  const ciContext = options?.ciRepair?.prompt ?? options?.ciContext;
  const harnessText =
    options?.ciRepair?.prompt ??
    options?.agentPrompt ??
    (rawCommand ? submittedText : composeNoteMessage(noteCard, promptText));
  return {
    submittedText,
    operatorMatched: operatorCommand.matched,
    operatorAccess,
    promptText,
    rawCommand,
    ciContext,
    harnessText,
  };
}

export function validateAndPrepareSubmitTurn(
  sessionId: string,
  text: string,
  attachments: Attachment[],
  options: SubmitOptions | undefined,
  input: SubmitSessionInput,
): ValidatedSubmitTurn | null {
  const storedCurrent = findAvailableStoredSession(sessionId, options, input);
  if (!storedCurrent) return null;
  const draftAndResend = applyDraftAndEditedResend(storedCurrent, options);
  if (!draftAndResend) return null;
  const modeResolved = resolveSubmitIntentAndLead(sessionId, text, draftAndResend.current, options, input);
  if (!modeResolved) return null;
  const { current, intent } = modeResolved;
  const cardsAndPlan = validatePlanQueueAndCards(current, intent, text, attachments, options);
  if (!cardsAndPlan) return null;

  saveRecentModelChoice(current.harness, current.model);
  const account = resolveProviderAccountForTurn(sessionId, current, intent, input);
  if (!account.ok) return null;
  const promptFields = buildOperatorAndPromptFields(
    sessionId, text, intent, current, cardsAndPlan.noteCard, options, input,
  );
  if (!promptFields) return null;

  return {
    sessionId,
    text,
    attachments,
    options,
    stage: options?.orchestrationStage,
    current,
    draftBlock: draftAndResend.draftBlock,
    editedResend: draftAndResend.editedResend,
    editedProviderTurnId: draftAndResend.editedResend?.providerTurnId,
    intent,
    ...cardsAndPlan,
    initialWorkCwd: sessionWorkCwd(current),
    createDraftWorktree: !current.worktreeCwd && current.workspaceMode === "worktree",
    providerAccountId: account.providerAccountId,
    ...promptFields,
    pendingSwitch: pendingComposerSwitch(current),
  };
}
