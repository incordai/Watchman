// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessEvent } from "../../../integrations/harness/core/types";
import { EngineOrchestrator } from "../engine/engineOrchestrator";
import type { OrchestrationHost } from "./orchestration";
import type { OrchestrationProposal } from "./orchestrationPlan";
import type { OrchestrationRun } from "./orchestrationState";

/**
 * The app's one Orchestrator: the memory engine's (the owner, 2026-11-18: one orchestration, in Inmem). The engine
 * plans, schedules and decides; Watchman executes through `engine/engineOrchestrator.ts`. There is no client-side
 * orchestrator any more, so every call goes to the engine's.
 *
 * Imported as `orchestrator` by App.tsx, SessionPane, OrchestrationPreview,
 * OrchestrationSidebarAgents, sessionRemoval, and the heartbeat and idle watch
 * (`useHeartbeat.ts`, `useIdleWatch.ts`) for what waits on an idle lead.
 */
export class OrchestratorRouter {
  constructor(readonly engine: EngineOrchestrator) {}

  bind(host: OrchestrationHost) {
    this.engine.bind(host);
  }
  subscribe = (listener: () => void) => this.engine.subscribe(listener);
  snapshot = (): OrchestrationRun[] => this.engine.snapshot();
  run(id: string): OrchestrationRun | undefined {
    return this.engine.run(id);
  }
  activeRun(id: string): OrchestrationRun | undefined {
    return this.engine.activeRun(id);
  }
  pausedInCheckout(checkoutCwd: string): OrchestrationRun | undefined {
    return this.engine.pausedInCheckout(checkoutCwd);
  }
  forSession(id: string): OrchestrationRun | undefined {
    return this.engine.forSession(id);
  }
  resumeBlocker(leadId: string, checkoutCwd?: string) {
    return this.engine.resumeBlocker(leadId, checkoutCwd);
  }
  resumeLeadBusy(leadId: string) {
    return this.engine.resumeLeadBusy(leadId);
  }
  async hydrate(id: string) {
    await this.engine.hydrate(id);
  }
  async recoverUnfinished() {
    await this.engine.recoverUnfinished();
  }
  /** Resume a paused run (the sidebar's Resume, `orchestration.propose`, or lead handover). */
  resume(leadId: string, maxWorkers: number, options?: { allowCurrentTurn?: boolean }) {
    return this.engine.resume(leadId, maxWorkers, options);
  }
  /** Resume a paused run (the sidebar's Resume). */
  start(leadId: string, maxWorkers: number) {
    return this.resume(leadId, maxWorkers);
  }
  startApproved(leadId: string, proposal: OrchestrationProposal) {
    if (!proposal.engine)
      return Promise.reject(new Error("This card was not planned by the memory engine. Plan it again to start it."));
    return this.engine.startApproved(leadId, proposal);
  }
  submissionError(id: string, managed = false, requestedIntent?: string): string | null {
    return this.engine.submissionError(id, managed, requestedIntent);
  }
  prompt(id: string, prompt: string): string {
    return this.engine.prompt(id, prompt);
  }
  handle(leadId: string, requestId: string, action: string, input: Record<string, unknown>) {
    return this.engine.handle(leadId, requestId, action, input);
  }
  cancelTask(leadId: string, taskId: string) {
    return this.engine.cancelTask(leadId, taskId);
  }
  stopRun(leadId: string) {
    return this.engine.stopRun(leadId);
  }
  stopForSession(id: string): Promise<void> | null {
    return this.engine.stopForSession(id);
  }
  deleteSession(id: string, remove: () => Promise<void>): Promise<void> {
    return this.engine.deleteSession(id, remove);
  }
  sync() {
    this.engine.sync();
  }
  observe(id: string, event: HarnessEvent) {
    this.engine.observe(id, event);
  }
  /** What waits on the lead `leadId` now (`EngineOrchestrator.awaitingLead`): for the heartbeat and the idle watch. */
  awaitingLead(leadId: string) {
    return this.engine.awaitingLead(leadId);
  }
}

export const orchestrator = new OrchestratorRouter(new EngineOrchestrator());
