// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { pathKey } from "../../../shared/lib/paths";
import { sameProjectPath } from "../../projects/model/recents";
import type { WorktreeActivity, WorktreeAgent } from "../model/worktreeActivity";
import { WorktreeCard } from "./WorktreesSection";

/** The agents at work, for the project rail: each project row shows its own. */
export const RailWorktreeContext = createContext<WorktreeActivity | null>(null);

type Group = { path: string; branch: string; agents: WorktreeAgent[] };

/**
 * Under a project in the rail: a card for each working copy where an agent is
 * working or waiting on you, with every agent there and the files it is
 * editing. Nothing while the project's agents are all idle.
 */
export function RailProjectWorktrees({
  projectPath,
  enabled,
}: {
  projectPath: string;
  enabled: boolean;
}) {
  const activity = useContext(RailWorktreeContext);
  const groups = useMemo(() => {
    const byPath = new Map<string, Group>();
    for (const agent of activity?.agents ?? []) {
      if (!sameProjectPath(agent.projectCwd, projectPath)) continue;
      const key = pathKey(agent.workCwd);
      const group = byPath.get(key) ?? { path: agent.workCwd, branch: agent.branch ?? "", agents: [] };
      group.agents.push(agent);
      if (!group.branch && agent.branch) group.branch = agent.branch;
      byPath.set(key, group);
    }
    return [...byPath.values()].filter((group) => group.agents.some((agent) => agent.state !== "idle"));
  }, [activity, projectPath]);
  const ticking = groups.some((group) =>
    group.agents.some((agent) => agent.state !== "idle" && agent.startedAt != null),
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [ticking]);

  if (!groups.length) return null;
  return (
    <ul aria-label="Worktrees at work" data-rail-worktrees={projectPath} className="flex flex-col gap-1 pt-0.5 pr-0.5 pb-1 pl-3">
      {groups.map((group) => (
        <WorktreeCard
          key={group.path}
          path={group.path}
          branch={group.branch}
          isMain={sameProjectPath(group.path, projectPath)}
          enabled={enabled}
          now={now}
          agents={group.agents}
          projectPath={projectPath}
          activeSessionId={activity?.activeSessionId}
          onSelectAgent={activity?.onSelectAgent}
        />
      ))}
    </ul>
  );
}
