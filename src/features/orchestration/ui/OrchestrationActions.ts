// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext } from "react";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import type { HarnessId, Session } from "../../sessions/model/session";

export type OrchestrationWorkerDetail = {
  sessionId: string;
  leadId: string;
  title: string;
  harness: HarnessId;
};

/**
 * The lead's sidebar card and main terminal panel list workers.
 * `sessions` gives the main terminal live read-only access to every worker's streaming blocks.
 */
export const OrchestrationWorkers = createContext<{
  selectedId: string | null;
  inspect(sessionId: string | null): void;
  /** Live sessions currently loaded in the workspace (used to stream worker activity in the main terminal). */
  sessions?: readonly Session[];
  /**
   * Open this worker beside its lead, for when the inline live feed is not
   * enough. Absent wherever the card renders without a workspace behind it.
   */
  openDetails?(worker: OrchestrationWorkerDetail): void;
}>({ selectedId: null, inspect: () => {} });

// Shared by transcript cards in both ordinary and split session panes.
export const OrchestrationActions = createContext<{
  update(
    leadId: string,
    blockId: string,
    proposal: OrchestrationProposal,
  ): void;
  confirm(leadId: string, blockId: string): Promise<void>;
  retry(leadId: string, blockId: string): void;
  open(sessionId: string): void;
  /** Open every worker of a run as tabs beside the lead, not sidebar rows. */
  openAgents?(workers: OrchestrationWorkerDetail[]): void;
  /**
   * The card's Talk more and Research more (the owner, 2026-11-17): back to the lead, nothing starts.
   * Talk more asks it to talk the plan over; Research more asks it to research and give a new card.
   */
  talkMore?(leadId: string, blockId: string): void;
  researchMore?(leadId: string, blockId: string): void;
} | null>(null);
