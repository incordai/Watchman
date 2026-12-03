// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext, useMemo, useState, useSyncExternalStore } from "react";
import { ChevronRight } from "../../../shared/ui/icons";
import { Shimmer } from "../../../shared/ui/Shimmer";
import { withoutReplyTopic } from "../../memory/model/memoryTopic";
import { ProjectMascot } from "../../projects/ui/ProjectMascot";
import { findModel } from "../../sessions/model/models";
import { proseSummary, toolCallLabel } from "../../sessions/model/transcriptActivity";
import type { Block, Session } from "../../sessions/model/session";
import { orchestrator } from "../model/orchestrator";
import { laneOf } from "../model/workerLanes";
import { OrchestrationWorkers } from "./OrchestrationActions";

type ReadableStep = {
  id: string;
  label: string;
  running: boolean;
};

/**
 * Extract only clean, human-readable progress lines for an actively working sub-agent:
 * never dumps raw code blocks, raw thinking, task IDs, or background `Topic:` metadata.
 */
function readableWorkerSteps(worker: Session | undefined, limit = 5): ReadableStep[] {
  if (!worker) return [];
  const steps: ReadableStep[] = [];
  for (const block of worker.blocks as readonly Block[]) {
    if (block.role === "reasoning" || block.role === "user" || block.role === "system") continue;
    if (block.role === "tool" && block.tool) {
      const status = (block.tool.status ?? "").toLowerCase();
      const running = status === "" || status === "running" || status === "in_progress" || status === "pending";
      const label = toolCallLabel(block, worker.cwd).trim();
      if (!label || label.toLowerCase() === "working") continue;
      steps.push({ id: block.id, label, running });
    } else if (block.role === "assistant" && block.text.trim()) {
      const summary = proseSummary(withoutReplyTopic(block.text, block.streaming === true));
      if (summary) {
        steps.push({
          id: block.id,
          label: summary.length > 140 ? `${summary.slice(0, 139).trimEnd()}…` : summary,
          running: block.streaming === true,
        });
      }
    }
  }
  return steps.slice(-limit);
}

/**
 * Inline active sub-agents inside the session transcript itself (matching Claude's
 * inline `SubagentRow` + hopping `ProjectMascot` UI — no separate box, no slider,
 * and ONLY showing actively working agents, never stopped/cancelled/queued ones).
 */
export function LiveWorkersTerminalPanel({ leadId }: { leadId: string }) {
  const runs = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const workers = useContext(OrchestrationWorkers);
  const [expandedWorkers, setExpandedWorkers] = useState<Record<string, boolean>>({});

  const run = useMemo(
    () =>
      runs.find((entry) => entry.leadId === leadId && entry.status === "active") ??
      runs.find((entry) => entry.leadId === leadId),
    [runs, leadId],
  );

  const sessionMap = useMemo(() => {
    const map = new Map<string, Session>();
    for (const s of workers.sessions ?? []) {
      map.set(s.id, s);
    }
    return map;
  }, [workers.sessions]);

  if (!run || run.tasks.length === 0) return null;

  // Show ONLY actively working sub-agents — never stopped, cancelled, queued, or completed ones.
  const activeTasks = run.tasks.filter((t) => t.status === "running");
  if (activeTasks.length === 0) return null;

  return (
    <div
      data-live-workers-terminal={leadId}
      className="flex min-w-0 flex-col px-4 py-1"
    >
      {activeTasks.map((task) => {
        const workerSession = sessionMap.get(task.sessionId);
        const lane = laneOf({ status: task.status }, workerSession);
        const steps = readableWorkerSteps(workerSession);
        const latestStep = steps[steps.length - 1]?.label || lane.lastStep || "Working";
        const modelName = findModel(task.model)?.name ?? task.model;
        const open = Boolean(expandedWorkers[task.sessionId]);

        return (
          <div key={task.sessionId} className="flex min-w-0 flex-col">
            <div className="group -mx-1.5 flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 transition-colors duration-200 hover:bg-content/8">
              <button
                type="button"
                aria-expanded={open}
                aria-label={open ? `Hide ${task.title}'s work` : `Show ${task.title}'s work`}
                onClick={() =>
                  setExpandedWorkers((prev) => ({
                    ...prev,
                    [task.sessionId]: !open,
                  }))
                }
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                <ProjectMascot
                  project={task.title}
                  active
                  className="size-3.5 shrink-0 text-content/75"
                />
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <Shimmer className="min-w-0 flex-1 truncate font-sans text-sm" duration={1.6}>
                    {task.title}
                  </Shimmer>
                  <span className="hidden sm:flex min-w-0 max-w-[55%] shrink-0 items-baseline gap-2 font-sans text-[12px] text-content/40">
                    {modelName ? <span className="truncate">{modelName}</span> : null}
                    <span className="truncate">{latestStep}</span>
                  </span>
                </span>
                <ChevronRight
                  className={`size-3.5 shrink-0 text-content/35 transition-transform duration-200 group-hover:text-content/60 ${
                    open ? "rotate-90" : ""
                  }`}
                  strokeWidth={1.75}
                />
              </button>
              {workers.openDetails ? (
                <button
                  type="button"
                  onClick={() =>
                    workers.openDetails?.({
                      sessionId: task.sessionId,
                      leadId,
                      title: task.title,
                      harness: task.harness,
                    })
                  }
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-content/50 transition hover:bg-content/10 hover:text-content"
                >
                  Open
                </button>
              ) : null}
            </div>

            {open && steps.length > 0 ? (
              <div className="ml-5 flex min-w-0 flex-col gap-0.5 border-l border-content/10 pl-3 pb-1.5 pt-0.5">
                {steps.map((step) => (
                  <div
                    key={step.id}
                    className="truncate font-sans text-[12.5px] leading-snug text-content/60"
                  >
                    {step.label}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
