// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef } from "react";
import type { Attachment } from "../../features/sessions/model/session";
import {
  ROADMAP_CONTINUE_EVENT,
  ROADMAP_ORIGIN,
} from "../../features/projects/model/roadmapFlow";
import type { SubmissionAcceptance } from "../model/submissionAcceptance";
import type { Submit, SubmitOptions } from "../workspaceSubmit";
import {
  handleEarlyOwnerAndStage,
  validateAndPrepareSubmitTurn,
} from "./submitSessionValidationAndFollowUp";
import {
  tryDeferForProjectLocationSync,
  tryHandleBusyFollowUp,
} from "./submitSessionFollowUpAndSync";
import { launchSubmittedTurn } from "./submitSessionTurnExecution";
import type { SubmitSessionInput } from "./submitSessionTypes";

export type { SubmitSessionInput } from "./submitSessionTypes";

/*
 * THE ONE SEND PATH (`App.tsx` Workspace `submitSession`): a turn for a
 * session, from the composer, a queue, a quick launch or the
 * engine. It checks the session can take it, queues or steers a follow-up
 * while a turn runs, prepares the working copy, the memory and the prompt,
 * and starts the agent's turn, settling the session when it ends. Wrapped by
 * `useSessionLaunch.ts` (onSubmit) for the owner's messages.
 */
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
      const deps: SubmitSessionInput = {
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
      };
      const early = handleEarlyOwnerAndStage(sessionId, text, options, deps);
      if (early !== null) return early;

      const validated = validateAndPrepareSubmitTurn(sessionId, text, attachments, options, deps);
      if (!validated) return false;

      const followUp = tryHandleBusyFollowUp(validated, deps);
      if (followUp !== null) return followUp;

      const deferred = tryDeferForProjectLocationSync(validated, deps);
      if (deferred !== null) return deferred;

      return launchSubmittedTurn(validated, deps);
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
      const { sessionId, prompt } = (
        event as CustomEvent<{ sessionId: string; prompt: string }>
      ).detail;
      const session = sessionsRef.current.find((entry) => entry.id === sessionId);
      // The owner may have typed meanwhile: their turn wins.
      if (!session || session.busy) return;
      const lastOwnerTurn = [...session.blocks]
        .reverse()
        .find((b) => b.role === "user" && !b.internal);
      const sessionUsesOrchestrator =
        lastOwnerTurn?.intent === "orchestrate" ||
        session.blocks.some((b) => b.orchestration != null);
      const isDirectSetupOrCommit =
        /^(Project setup not finished|The owner approved the layout|UNCOMMITTED WORK)/i.test(
          prompt.trim(),
        );
      submitRef.current(sessionId, prompt, [], {
        origin: ROADMAP_ORIGIN,
        ...(sessionUsesOrchestrator && !isDirectSetupOrCommit
          ? { intent: "orchestrate", modeDefault: true }
          : {}),
      });
    };
    window.addEventListener(ROADMAP_CONTINUE_EVENT, onContinue);
    return () => window.removeEventListener(ROADMAP_CONTINUE_EVENT, onContinue);
  }, [sessionsRef]);

  return submit;
}
