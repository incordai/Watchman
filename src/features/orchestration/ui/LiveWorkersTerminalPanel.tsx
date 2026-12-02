// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext, useMemo, useState, useSyncExternalStore } from "react";
import { Check, ChevronDown, ChevronRight, CircleAlert } from "../../../shared/ui/icons";
import { findModel } from "../../sessions/model/models";
import type { Block, Session } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { TerminalSpinner } from "../../sessions/ui/TerminalSpinner";
import { orchestrator } from "../model/orchestrator";
import { laneOf, LANE_LABEL } from "../model/workerLanes";
import { OrchestrationWorkers } from "./OrchestrationActions";

type FeedLine = {
  id: string;
  kind: "tool" | "assistant" | "status";
  label: string;
  detail?: string;
  running?: boolean;
};

function recentWorkerLines(worker: Session | undefined, limit = 8): FeedLine[] {
  if (!worker) return [];
  const lines: FeedLine[] = [];
  for (const block of worker.blocks as readonly Block[]) {
    if (block.role === "tool" && block.tool) {
      const title = block.tool.title?.trim() || block.tool.kind || "tool";
      const status = (block.tool.status ?? "").toLowerCase();
      const running = status === "" || status === "running" || status === "in_progress" || status === "pending";
      const detail = block.tool.detail?.trim() || block.text?.trim() || undefined;
      lines.push({
        id: block.id,
        kind: "tool",
        label: title,
        detail: detail ? detail.split("\n")[0]?.slice(0, 140) : undefined,
        running,
      });
    } else if (block.role === "assistant" && block.text.trim()) {
      const firstLine = block.text
        .trim()
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(-2)
        .join(" · ")
        .slice(0, 180);
      if (firstLine) {
        lines.push({
          id: block.id,
          kind: "assistant",
          label: firstLine,
          running: block.streaming === true,
        });
      }
    }
  }
  return lines.slice(-limit);
}

/**
 * Live inline sub-agent activity feed inside the lead's main terminal (`SessionPane.tsx`).
 * Streams every active worker's live tool calls and output directly in the main pane so
 * running sub-agents are never hidden in the sidebar while the lead terminal looks idle.
 */
export function LiveWorkersTerminalPanel({ leadId }: { leadId: string }) {
  const runs = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const workers = useContext(OrchestrationWorkers);
  const [collapsedPanel, setCollapsedPanel] = useState(false);
  const [toggledWorkers, setToggledWorkers] = useState<Record<string, boolean>>({});

  const run = useMemo(
    () => runs.find((entry) => entry.leadId === leadId),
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

  const runningCount = run.tasks.filter(
    (t) => t.status === "running" || t.status === "cancelling",
  ).length;
  const doneCount = run.tasks.filter((t) => t.status === "completed").length;

  // Hide automatically once every task settled and the run is finished, unless the user left one expanded.
  const runActive =
    run.status === "active" ||
    run.status === "paused" ||
    runningCount > 0;
  if (!runActive && Object.values(toggledWorkers).every((v) => !v)) {
    return null;
  }

  return (
    <div
      data-live-workers-terminal={leadId}
      className="liquid-glass mb-2 rounded-md border border-content/12 text-[12px] text-content"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-content/10">
        <button
          type="button"
          onClick={() => setCollapsedPanel((v) => !v)}
          className="flex min-w-0 items-center gap-1.5 text-left text-[11px] font-medium text-content/85 hover:text-content"
        >
          {collapsedPanel ? (
            <ChevronRight className="size-3.5 text-content/50" />
          ) : (
            <ChevronDown className="size-3.5 text-content/50" />
          )}
          {runningCount > 0 ? (
            <TerminalSpinner className="inline-block w-3 text-center text-[11px] text-accent" />
          ) : null}
          <span>
            Sub-agents live in terminal ({runningCount} working · {doneCount}/{run.tasks.length} done)
          </span>
        </button>
        <span className="text-[10px] text-content/45">Recorded to memory</span>
      </div>

      {!collapsedPanel && (
        <div className="divide-y divide-content/10 max-h-64 overflow-y-auto">
          {run.tasks.map((task) => {
            const workerSession = sessionMap.get(task.sessionId);
            const lane = laneOf({ status: task.status }, workerSession);
            const isWorking = task.status === "running" || task.status === "cancelling";
            const isOpen = toggledWorkers[task.sessionId] ?? isWorking;
            const lines = recentWorkerLines(workerSession);
            const modelName = findModel(task.model)?.name ?? task.model;
            const statusTone =
              task.status === "failed" || task.status === "blocked" || task.status === "interrupted"
                ? "text-amber-400"
                : isWorking
                  ? "text-accent"
                  : task.status === "completed"
                    ? "text-emerald-400"
                    : "text-content/45";

            return (
              <div key={task.sessionId} className="px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setToggledWorkers((prev) => ({
                        ...prev,
                        [task.sessionId]: !isOpen,
                      }))
                    }
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <HarnessIcon harness={task.harness} className="size-3.5 shrink-0 opacity-80" />
                    <span className="truncate text-[12px] font-medium text-content">
                      {task.title}
                    </span>
                    <span className="hidden sm:inline truncate text-[10px] text-content/45">
                      · {modelName}
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    <span className={`inline-flex items-center gap-1 text-[10px] font-medium ${statusTone}`}>
                      {task.status === "failed" || task.status === "blocked" || task.status === "interrupted" ? (
                        <CircleAlert className="size-3" />
                      ) : isWorking ? (
                        <TerminalSpinner className="inline-block w-3 text-center text-[10px] text-accent" />
                      ) : task.status === "completed" ? (
                        <Check className="size-3" />
                      ) : null}
                      <span>{LANE_LABEL[lane.state]}</span>
                    </span>
                    {workers.openDetails && (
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
                        className="btn btn-xs"
                      >
                        Open tab
                      </button>
                    )}
                  </div>
                </div>

                {isOpen && (
                  <div className="mt-1.5 rounded-sm border border-content/10 bg-surface/70 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed">
                    {task.error ? (
                      <div className="text-red-400">{task.error}</div>
                    ) : lines.length > 0 ? (
                      <div className="space-y-1">
                        {lines.map((line) => (
                          <div key={line.id} className="flex items-start gap-1.5 text-content/80">
                            <span className={`shrink-0 ${line.kind === "tool" ? "text-accent" : "text-content/45"}`}>
                              {line.kind === "tool" ? (line.running ? "▸" : "✓") : "·"}
                            </span>
                            <div className="min-w-0 flex-1 break-words">
                              <span>{line.label}</span>
                              {line.detail ? (
                                <span className="ml-1.5 text-content/45">{line.detail}</span>
                              ) : null}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-content/45">
                        {lane.lastStep || (isWorking ? "Worker running — waiting for next tool output…" : "Queued to start.")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
