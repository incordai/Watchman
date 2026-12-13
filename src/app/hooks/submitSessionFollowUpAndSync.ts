// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  appendSteerUser,
  canSteerHarness,
  isLiveHarness,
  steerHarnessTurn,
} from "../../integrations/harness";
import type { Session } from "../../features/sessions/model/session";
import {
  promptParts,
  submitOrigin,
  UNMARKED_ORIGIN,
} from "../../features/sessions/model/promptOrigin";
import { dequeueQueuedMessage } from "../../features/sessions/model/messageQueue";
import {
  displayAttachments,
  prepareAttachments,
} from "../../features/sessions/model/attachments";
import { keepTurnAttachments } from "../../features/sessions/model/sessionFiles";
import { preparePrompt } from "../../features/sessions/model/promptPreparation";
import { inboxAskPrompt } from "../../features/inbox/model/inboxAsk";
import { synchronizeProjectLocation } from "../../features/projects/model/projectLocation";
import { looksLikeProject } from "../../features/projects/model/recents";
import {
  followUpBehaviorFor,
  preferredFollowUp,
} from "../../features/sessions/model/followUpSend";
import {
  classifyBusyFollowUpLocal,
  extractRecentFilesFromSession,
  requestHaruBusyRoute,
} from "../../features/sessions/model/haruIntake";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { orchEngine } from "../../features/orchestration/engine/orchEngine";
import { pathKey } from "../../shared/lib/paths";
import {
  submitAfterProjectSync,
  type SubmissionAcceptance,
} from "../model/submissionAcceptance";
import { userTurnCards } from "../workspaceSessionModel";
import type {
  SubmitSessionInput,
  ValidatedSubmitTurn,
} from "./submitSessionTypes";

function wakeWaitingLead(v: ValidatedSubmitTurn): void {
  if (v.options?.origin !== "owner") return;
  const run = orchestrator.activeRun(v.sessionId);
  if (!run || run.leadId !== v.sessionId || !run.engine?.runId) return;
  void orchEngine.wake(run.engine.runId).catch(() => {
    // Fail soft if engine is offline or run already settled.
  });
}

function enqueueBusyFollowUp(
  v: ValidatedSubmitTurn,
  input: SubmitSessionInput,
  priority: "tail" | "front" = "tail",
): true {
  wakeWaitingLead(v);
  const nextItem = {
    id: crypto.randomUUID(),
    text: v.text,
    attachments: v.attachments,
    noteCard: v.noteCard,
    handoffCard: v.handoffCard,
    intent: v.intent,
  };
  input.setSessions((prev) =>
    prev.map((s) =>
      s.id === v.sessionId
        ? {
            ...s,
            inboxCard: v.rawCommand ? s.inboxCard : undefined,
            noteCard: v.rawCommand ? s.noteCard : undefined,
            handoffCard: v.rawCommand ? s.handoffCard : undefined,
            queuedMessages:
              priority === "front"
                ? [nextItem, ...(s.queuedMessages ?? [])]
                : [...(s.queuedMessages ?? []), nextItem],
            queueStatus: s.queueStatus === "paused" ? "paused" : "active",
          }
        : s,
    ),
  );
  input.dismissNoticesForContinuedSession(v.sessionId);
  return true;
}

function steerBusyFollowUp(v: ValidatedSubmitTurn, input: SubmitSessionInput): true {
  wakeWaitingLead(v);
  input.dismissNoticesForContinuedSession(v.sessionId);
  const visible = displayAttachments(v.attachments);
  const cards = userTurnCards(v.noteCard);
  const nextSessions = input.sessionsRef.current.map((s) => {
    if (s.id !== v.sessionId) return s;
    let next: Session = {
      ...s,
      inboxCard: v.rawCommand ? s.inboxCard : undefined,
      noteCard: v.rawCommand ? s.noteCard : undefined,
      handoffCard: v.rawCommand ? s.handoffCard : undefined,
    };
    if (v.options?.queuedMessageId) {
      next = dequeueQueuedMessage(next, v.options.queuedMessageId);
    }
    return appendSteerUser(next, v.submittedText, visible, cards);
  });
  input.sessionsRef.current = nextSessions;
  input.setSessions(nextSessions);
  void (async () => {
    try {
      const prepared = await prepareAttachments(
        await keepTurnAttachments(v.sessionId, v.attachments, input.setSessions),
      );
      const prompt = await preparePrompt(v.harnessText, {
        harness: v.current.harness,
        sessionId: v.sessionId,
        cwd: v.initialWorkCwd,
      });
      const steerText = inboxAskPrompt(v.rawCommand ? undefined : v.current.inboxAsk, prompt);
      await steerHarnessTurn({
        harness: v.current.harness,
        sessionId: v.sessionId,
        cwd: v.initialWorkCwd,
        model: v.current.model,
        modelSettings: v.current.modelSettings,
        text: steerText,
        attachments: prepared,
        promptParts: promptParts({
          text: steerText,
          origin: submitOrigin(v.options),
          words: v.options?.ownerWords ?? prompt,
          headLength: 0,
          head: UNMARKED_ORIGIN,
          tails: [],
        }),
      });
    } catch (error: unknown) {
      const message =
        error instanceof Error
          ? error.message
          : `${v.current.harness} could not steer the active turn`;
      input.enqueueHarnessEvent(v.sessionId, { type: "session.error", message });
      input.flushHarnessEvents();
    }
  })();
  return true;
}

export function tryHandleBusyFollowUp(
  v: ValidatedSubmitTurn,
  input: SubmitSessionInput,
): boolean | null {
  if (!(v.current.busy || v.current.compacting) || v.pendingSwitch) return null;
  // Managed orchestration turns carry `onSettled` and must never be downgraded into
  // the owner's `queuedMessages` queue (which drops `onSettled` and re-submits as
  // `origin: "owner"`, deadlocking engine `lead_busy`). Reject cleanly so the host
  // reports settlement instead of losing the callback.
  if (v.options?.managed) return false;
  if (v.operatorMatched && v.options?.queuedMessageId && v.options.followUpBehavior === "steer") {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: "/operator starts a new turn after the current turn finishes.",
    });
    input.flushHarnessEvents();
    return false;
  }
  const steerable = isLiveHarness(v.current.harness) && canSteerHarness(v.current.harness);
  const activeOrchestrator = Boolean(orchestrator.activeRun(v.sessionId));
  const requested =
    v.options?.followUpBehavior ?? preferredFollowUp(v.options?.alternateFollowUp === true);
  const modeTurn = v.intent === "plan" || v.intent === "orchestrate" || v.operatorMatched;
  const followUpBehavior = followUpBehaviorFor({
    requested,
    modeTurn,
    worktreePreparing: Boolean(v.current.worktreePreparing),
    backgroundWork: Boolean(v.current.backgroundTasks?.length),
    compacting: Boolean(v.current.compacting),
    steerable,
  });

  if (followUpBehavior === "auto") {
    const recentFiles = extractRecentFilesFromSession(v.current);
    const immediate = classifyBusyFollowUpLocal(v.harnessText, recentFiles);
    const applyDecision = (action: "steer" | "queue", reason: string) => {
      if (action === "steer") {
        if (steerable) {
          input.enqueueHarnessEvent(v.sessionId, {
            type: "status",
            text: activeOrchestrator
              ? `Steered into active Orchestrator Lead (Haru: ${reason})`
              : `Steered into active task (Haru: ${reason})`,
          });
          input.flushHarnessEvents();
          return steerBusyFollowUp(v, input);
        }
        input.enqueueHarnessEvent(v.sessionId, {
          type: "status",
          text: `Prioritized next in queue (Haru: ${reason})`,
        });
        input.flushHarnessEvents();
        return enqueueBusyFollowUp(v, input, "front");
      }
      return enqueueBusyFollowUp(v, input, "tail");
    };
    if (immediate) {
      return applyDecision(immediate.action, immediate.reason);
    }
    void requestHaruBusyRoute({
      sessionId: v.sessionId,
      cwd: v.initialWorkCwd,
      prompt: v.harnessText,
      recentFiles,
      activeOrchestrator,
    }).then((decision) => {
      const latest = input.sessionsRef.current.find((s) => s.id === v.sessionId);
      if (latest && (latest.busy || latest.compacting)) {
        applyDecision(decision.action, decision.reason);
      } else {
        enqueueBusyFollowUp(v, input, "tail");
      }
    });
    return true;
  }

  if (followUpBehavior === "queue") {
    // On non-steerable harnesses (e.g. agy) when Smart Auto was active, prioritize same-task constraints at front of queue!
    if (!steerable && requested === "auto") {
      const recentFiles = extractRecentFilesFromSession(v.current);
      const immediate = classifyBusyFollowUpLocal(v.harnessText, recentFiles);
      if (immediate?.action === "steer") {
        input.enqueueHarnessEvent(v.sessionId, {
          type: "status",
          text: `Prioritized next in queue (Haru: ${immediate.reason})`,
        });
        input.flushHarnessEvents();
        return enqueueBusyFollowUp(v, input, "front");
      }
    }
    return enqueueBusyFollowUp(v, input, "tail");
  }
  if (!steerable) {
    input.enqueueHarnessEvent(v.sessionId, {
      type: "status",
      text: `${v.current.harness} cannot take a follow-up mid-turn — wait for this turn to finish, or stop it first.`,
    });
    input.flushHarnessEvents();
    return false;
  }
  return steerBusyFollowUp(v, input);
}

export function tryDeferForProjectLocationSync(
  v: ValidatedSubmitTurn,
  input: SubmitSessionInput,
): SubmissionAcceptance | null {
  if (v.options?.projectLocationReady || !looksLikeProject(v.current.cwd) || v.current.worktreeCwd) {
    return null;
  }
  const key = pathKey(v.current.cwd);
  let sync = input.projectLocationSyncs.current.get(key);
  if (!sync) {
    sync = synchronizeProjectLocation(v.current.cwd);
    input.projectLocationSyncs.current.set(key, sync);
    void sync.then(
      () => input.projectLocationSyncs.current.delete(key),
      () => input.projectLocationSyncs.current.delete(key),
    );
  }
  return submitAfterProjectSync({
    cwd: v.current.cwd,
    sync,
    applyLocationChange: input.applyProjectLocationChange,
    submit: async () => {
      const accepted = await input.submitAfterProjectSyncRef.current(
        v.sessionId,
        v.text,
        v.attachments,
        { ...v.options, projectLocationReady: true },
      );
      if (!accepted) {
        v.editedResend?.reject();
        v.options?.onSettled?.({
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
        error instanceof Error ? error.message : "The project folder could not be opened.";
      input.enqueueHarnessEvent(v.sessionId, { type: "session.error", message });
      input.flushHarnessEvents();
      v.editedResend?.reject();
      v.options?.onSettled?.({ status: "failed", text: "", error: message });
    },
  });
}
