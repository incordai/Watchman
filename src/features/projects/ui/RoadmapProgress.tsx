// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { roadmapStatus, roadmapSummary, type RoadmapView } from "../model/roadmapFlow";

/**
 * Where the project's roadmap is, as one small line above the chat's message box (the owner, 2026-11-13: the
 * agent goes on until the roadmap is done, and the owner should see where it stands). Nothing shows for a
 * folder with no roadmap. Read again whenever the agent starts or ends a turn, and every half minute;
 * the milestones, with their states, are on its hover. Rendered by `SessionPane.tsx`.
 */
export function RoadmapProgress({ cwd, busy }: { cwd: string; busy: boolean }) {
  const [view, setView] = useState<RoadmapView | null>(null);
  useEffect(() => {
    let current = true;
    const load = () => {
      void roadmapStatus(cwd).then((next) => {
        if (current) setView(next);
      });
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [cwd, busy]);
  const summary = roadmapSummary(view);
  if (!summary) return null;
  return (
    <div
      data-roadmap-progress
      title={summary.detail}
      className="flex w-full items-center gap-2 px-4 pb-1 text-[11.5px] text-content/55"
    >
      <span className="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-content/10" aria-hidden>
        <span
          className={`block h-full rounded-full ${summary.held ? "bg-content/40" : "bg-accent"}`}
          style={{ width: `${Math.round((summary.done / summary.total) * 100)}%` }}
        />
      </span>
      <span className="min-w-0 truncate">{summary.line}</span>
    </div>
  );
}
