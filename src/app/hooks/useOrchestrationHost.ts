// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useLayoutEffect } from "react";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import {
  attachOrchestrationWorkers,
  consolidateOrchestrationTabs,
} from "../../features/orchestration/model/orchestrationWorkspace";
import { onceEngineSettled } from "../../features/account/model/engineHost";
import { unlessServing } from "../../platform/tauri/serving";
import { isWebClient } from "../../platform/web/mode";
import { buildOrchestrationHost } from "./orchestrationHostLifecycle";
import { useWatchmanControlListener } from "./orchestrationControlBridge";
import { useOrchestrationWorkerAndProposalActions } from "./orchestrationProposalActions";
import type { OrchestrationHostInput } from "./orchestrationHostTypes";

export type { OrchestrationHostInput } from "./orchestrationHostTypes";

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

export function useOrchestrationHost(input: OrchestrationHostInput) {
  const {
    sessions,
    setSessions,
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    orchestrationRuns,
    checkOpenWorktreeFiles,
    submitSession,
    onStop,
  } = input;

  useEffect(() => {
    setSessions((prev) => attachOrchestrationWorkers(prev, orchestrationRuns));
  }, [orchestrationRuns]);

  useEffect(() => {
    const next = consolidateOrchestrationTabs(tabs, activeTabId, orchestrationRuns);
    if (next.tabs !== tabs) setTabs(next.tabs);
    if (next.activeTabId !== activeTabId) setActiveTabId(next.activeTabId);
  }, [tabs, activeTabId, orchestrationRuns]);

  useLayoutEffect(() => {
    orchestrator.bind(buildOrchestrationHost(input));
  }, [checkOpenWorktreeFiles, submitSession, onStop]);

  useEffect(() => {
    if (isWebClient()) return;
    return unlessServing(() =>
      onceEngineSettled(() => void orchestrator.recoverUnfinished().catch(console.error)),
    );
  }, []);

  useEffect(() => {
    orchestrator.sync();
  }, [sessions]);

  useWatchmanControlListener(input);

  return useOrchestrationWorkerAndProposalActions(input);
}
