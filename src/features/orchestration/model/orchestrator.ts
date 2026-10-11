import type { HarnessEvent } from "../../../integrations/harness/core/types";
import type { HarnessId } from "../../sessions/model/session";
import { EngineOrchestrator } from "../engine/engineOrchestrator";
import {
  Orchestrator,
  type OrchestrationHost,
} from "./orchestration";
import type { OrchestrationChoice, OrchestrationProposal } from "./orchestrationPlan";
import type { OrchestrationRun, OrchestrationTask } from "./orchestrationState";

/**
 * The app's one Orchestrator. A run is either local (`Orchestrator`,
 * `orchestration.ts`: Watchman plans, schedules and decides) or the engine's
 * (`EngineOrchestrator`, `engine/engineOrchestrator.ts`: the memory engine
 * decides and Watchman executes), and each call goes to the one that has the
 * run. A new run is the engine's when its card was planned there
 * (`OrchestrationProposal.engine`, set by `engine/engineProposal.ts`).
 *
 * Imported as `orchestrator` by App.tsx, SessionPane, OrchestrationPreview,
 * OrchestrationSidebarAgents and sessionRemoval.
 */
export class OrchestratorRouter {
  private merged: OrchestrationRun[] = [];
  private listeners = new Set<() => void>();

  constructor(
    readonly local: Orchestrator,
    readonly engine: EngineOrchestrator,
  ) {
    local.subscribe(this.changed);
    engine.subscribe(this.changed);
    this.merged = [...local.snapshot(), ...engine.snapshot()];
  }

  private changed = () => {
    this.merged = [...this.local.snapshot(), ...this.engine.snapshot()];
    for (const listener of this.listeners) listener();
  };

  /** The implementation holding `id`'s run (its lead or one of its workers). */
  private of(id: string): Orchestrator | EngineOrchestrator {
    return this.engine.forSession(id) ? this.engine : this.local;
  }

  bind(host: OrchestrationHost) {
    this.local.bind(host);
    this.engine.bind(host);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.merged;
  run(id: string): OrchestrationRun | undefined {
    return this.engine.run(id) ?? this.local.run(id);
  }
  forSession(id: string): OrchestrationRun | undefined {
    return this.engine.forSession(id) ?? this.local.forSession(id);
  }
  resumeBlocker(leadId: string, checkoutCwd?: string) {
    return this.of(leadId).resumeBlocker(leadId, checkoutCwd);
  }
  resumeLeadBusy(leadId: string) {
    return this.of(leadId).resumeLeadBusy(leadId);
  }
  /** Each implementation loads only its own kind of saved run. */
  async hydrate(id: string) {
    await Promise.all([this.local.hydrate(id), this.engine.hydrate(id)]);
  }
  async recoverUnfinished() {
    await Promise.all([this.local.recoverUnfinished(), this.engine.recoverUnfinished()]);
  }
  /** Start, or resume a paused run (the sidebar's Resume). */
  start(
    leadId: string,
    allowedHarnesses: HarnessId[],
    maxWorkers: number,
    approved?: { proposalId: string; allowedModels: OrchestrationChoice[]; tasks: OrchestrationTask[] },
  ) {
    return this.engine.run(leadId)
      ? this.engine.resume(leadId, maxWorkers)
      : this.local.start(leadId, allowedHarnesses, maxWorkers, approved);
  }
  startApproved(leadId: string, proposalId: string, proposal: OrchestrationProposal) {
    return proposal.engine
      ? this.engine.startApproved(leadId, proposal)
      : this.local.startApproved(leadId, proposalId, proposal);
  }
  /** Either kind of run can hold the checkout, so both are asked. */
  submissionError(id: string, managed = false): string | null {
    return this.local.submissionError(id, managed) ?? this.engine.submissionError(id, managed);
  }
  prompt(id: string, prompt: string): string {
    return this.of(id).prompt(id, prompt);
  }
  handle(leadId: string, requestId: string, action: string, input: Record<string, unknown>) {
    return this.of(leadId).handle(leadId, requestId, action, input);
  }
  cancelTask(leadId: string, taskId: string) {
    return this.of(leadId).cancelTask(leadId, taskId);
  }
  stopRun(leadId: string) {
    return this.of(leadId).stopRun(leadId);
  }
  stopForSession(id: string): Promise<void> | null {
    return this.of(id).stopForSession(id);
  }
  deleteSession(id: string, remove: () => Promise<void>): Promise<void> {
    return this.of(id).deleteSession(id, remove);
  }
  sync() {
    this.local.sync();
    this.engine.sync();
  }
  observe(id: string, event: HarnessEvent) {
    this.of(id).observe(id, event);
  }
}

export const orchestrator = new OrchestratorRouter(new Orchestrator(), new EngineOrchestrator());
