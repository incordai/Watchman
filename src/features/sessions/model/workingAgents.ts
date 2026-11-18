// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { OrchestrationRun } from "../../orchestration/model/orchestrationState";
import type { StopTaskResult } from "../../../integrations/harness/core/types";
import { liveAgentFromSession } from "./liveAgents";
import type { HarnessId, Session } from "./session";
import { isSubagentBlock, subagentName, toolCallState } from "./transcriptActivity";

/*
 * WHO IS WORKING IN A CHAT, FOR THE STOP BUTTON (the owner, 2026-11-13). Stop
 * used to stop every agent at once. With more than one working, it now asks
 * which (`StopAgentsDialog.tsx`); with one, it stops it as before.
 *
 * What "every agent" is, and how each can be stopped ON ITS OWN:
 *
 *   kind        what it is                              stopped alone by
 *   lead        the chat's own agent (its CLI process)  never: its stop IS Stop all,
 *                                                       it takes its subagents and workers
 *   worker      an orchestration worker, a session of   orchestrator.stopForSession(its
 *               its own and a process of its own        session) -> cancelTask
 *               (`orchestration.ts` cancelTask,
 *               `engineOrchestrator.ts`)
 *   subagent    an Agent / Task call inside the         the agent CLI's stop for one task,
 *               lead's one process                      only where it has one (`stopTask`:
 *                                                       Claude Code's stop_task, `claude.ts`
 *                                                       stopClaudeTask); every other CLI runs it
 *                                                       inside the lead and stops it with the lead
 *
 * A session another agent starts (`sessions.start`) is a chat of its own with a
 * Stop of its own, so it is not one of this chat's agents. An agent that cannot
 * be stopped alone is shown, never offered alone, and is never "stopped" by
 * stopping the lead behind the owner's back (`stopPicked` refuses it).
 *
 * Read by `Composer.tsx` ComposerAction (through `SessionPane.tsx`, which passes
 * `workingAgents`); stopped by `stopPicked` with `orchestrator.stopForSession`
 * and `stopHarnessTask` (`integrations/harness/core/registry.ts`).
 */

export type WorkingAgentKind = "lead" | "worker" | "subagent";

export type WorkingAgent = {
  /** Stable while it works: `lead`, `worker:<its session>`, `subagent:<its call>`. */
  id: string;
  kind: WorkingAgentKind;
  /** Its name or role. */
  name: string;
  /** The agent CLI it runs on. */
  harness: HarnessId;
  /** What it is doing. */
  doing: string;
  /** Epoch ms it began, for how long it has run. */
  startedAt?: number;
  /** True only when Watchman can stop this one and leave the others running. */
  alone: boolean;
  /** A worker's own session, or the chat's session for the lead and a subagent. */
  sessionId: string;
  /** A subagent's Agent tool call. */
  callId?: string;
};

const DOING_MAX = 90;

const oneLine = (text: string, max = DOING_MAX): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
};

/**
 * Every agent working in `session`'s chat right now: the lead first, then the
 * orchestration run's running workers, then the subagents inside the lead's
 * process. Empty when the chat is idle. `canStopTask` says whether a harness can
 * stop one subagent alone (`harnessCanStopTask`).
 */
export function workingAgents(
  session: Session,
  run: OrchestrationRun | undefined,
  canStopTask: (harness: HarnessId) => boolean,
): WorkingAgent[] {
  if (!session.busy) return [];
  const lead = liveAgentFromSession(session);
  const agents: WorkingAgent[] = [
    {
      id: "lead",
      kind: "lead",
      name: "Lead agent",
      harness: session.harness,
      doing: lead.activity,
      startedAt: lead.startedAt,
      alone: false,
      sessionId: session.id,
    },
  ];
  if (run && run.leadId === session.id) {
    for (const task of run.tasks) {
      if (task.status !== "running") continue;
      const dispatch = (run.dispatches ?? []).find((entry) => entry.id === task.activeDispatchId);
      agents.push({
        id: `worker:${task.sessionId}`,
        kind: "worker",
        name: task.title || "Worker",
        harness: task.harness,
        doing: oneLine(task.prompt.split("\n").find((line) => line.trim()) ?? "Working"),
        startedAt: dispatch?.startedAt,
        alone: true,
        sessionId: task.sessionId,
      });
    }
  }
  for (const block of session.blocks) {
    const callId = block.tool?.callId;
    if (!callId || !isSubagentBlock(block) || toolCallState(block) !== "pending") continue;
    const steps = block.agentRun?.steps ?? [];
    const last = [...steps].reverse().find((step) => step.text.trim());
    agents.push({
      id: `subagent:${callId}`,
      kind: "subagent",
      name: subagentName(block),
      harness: session.harness,
      doing: last ? oneLine(last.text) : "Working",
      startedAt: block.tool?.startedAt,
      alone: canStopTask(session.harness),
      sessionId: session.id,
      callId,
    });
  }
  return agents;
}

/** The Stop button asks which agents only when more than one is working. */
export const needsStopChoice = (agents: readonly WorkingAgent[]): boolean => agents.length > 1;

/** What stops one agent; the app's own calls, passed in so the choice is tested through them. */
export type StopDeps = {
  /** A worker's session: `orchestrator.stopForSession`, null when its run is not running any more. */
  stopWorker(sessionId: string): Promise<void> | null;
  /** One subagent of the chat's turn: `stopHarnessTask`. */
  stopSubagent(harness: HarnessId, sessionId: string, callId: string): Promise<StopTaskResult>;
};

export type StopOutcome = {
  /** Ids stopped (or already finished). */
  stopped: string[];
  /** Ids that could not be, and why, for the owner. */
  failed: { id: string; name: string; reason: string }[];
};

const NOT_ALONE = "It cannot be stopped on its own: it stops with its lead (Stop all).";

/**
 * Stops just the agents named by `ids` and leaves every other agent running.
 * Never calls a stop for the lead or for an agent that cannot be stopped alone:
 * those are refused with the reason, since the only stop they have is the
 * lead's, which would take the rest with it. An id that is no longer working
 * has finished by itself and counts as stopped.
 */
export async function stopPicked(
  agents: readonly WorkingAgent[],
  ids: readonly string[],
  deps: StopDeps,
): Promise<StopOutcome> {
  const outcome: StopOutcome = { stopped: [], failed: [] };
  const jobs: Promise<void>[] = [];
  for (const id of new Set(ids)) {
    const agent = agents.find((entry) => entry.id === id);
    if (!agent) {
      outcome.stopped.push(id);
      continue;
    }
    if (!agent.alone || agent.kind === "lead") {
      outcome.failed.push({ id, name: agent.name, reason: NOT_ALONE });
      continue;
    }
    const fail = (reason: string) => outcome.failed.push({ id, name: agent.name, reason });
    jobs.push(
      (async () => {
        try {
          if (agent.kind === "worker") {
            await deps.stopWorker(agent.sessionId);
            outcome.stopped.push(id);
            return;
          }
          const result: StopTaskResult = agent.callId
            ? await deps.stopSubagent(agent.harness, agent.sessionId, agent.callId)
            : { stopped: false, reason: "It has no call to stop." };
          // Stopped only when the CLI said so; otherwise its own words, never a guess.
          if (result.stopped) outcome.stopped.push(id);
          else fail(result.reason);
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
      })(),
    );
  }
  await Promise.all(jobs);
  return outcome;
}
