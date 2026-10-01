import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  GitBranch,
} from "../../../shared/ui/icons";
import { pathKey } from "../../../shared/lib/paths";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { TerminalSpinner } from "../../sessions/ui/TerminalSpinner";
import { useProjectDiffStats } from "../hooks/useProjectDiffStats";
import { useProjectWorktrees } from "../hooks/useProjectWorktrees";
import {
  agentsByWorktree,
  type WorktreeAgent,
} from "../model/worktreeActivity";
import type { Worktree } from "../model/worktrees";

// Survives the panel remounting on a project switch, as the other sections do.
let worktreesOpen = true;

/**
 * The project's working copies and the agents in each, live: who is working,
 * who is waiting on you, and how much each worktree has changed. Shown once a
 * project has a worktree beside its main checkout.
 */
export function WorktreesSection({
  cwd,
  enabled,
  agents,
  activeSessionId,
  onSelectAgent,
}: {
  cwd: string;
  enabled: boolean;
  agents: readonly WorktreeAgent[];
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
}) {
  const [open, setOpen] = useState(worktreesOpen);
  const { data } = useProjectWorktrees(cwd, enabled);
  const trees = useMemo(
    () =>
      (data?.worktrees ?? [])
        .filter((tree) => !tree.missing)
        // The main checkout first, then the rest in Git's order.
        .sort((a, b) => Number(b.isMain) - Number(a.isMain)),
    [data],
  );
  const byTree = useMemo(() => agentsByWorktree(trees, agents), [trees, agents]);
  if (trees.length < 2) return null;
  const working = agents.filter((agent) => agent.state !== "idle").length;

  return (
    <div className="flex max-h-[45%] shrink-0 flex-col border-t border-content/5">
      <div className="flex h-7 shrink-0 items-center gap-1 px-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            worktreesOpen = !open;
            setOpen(worktreesOpen);
          }}
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
        >
          {open ? (
            <ChevronDown className="size-3.5 shrink-0 text-content/50" strokeWidth={1.75} />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-content/50" strokeWidth={1.75} />
          )}
          <span className="min-w-0 truncate text-[10px] font-semibold tracking-[0.04em] text-content/55 uppercase">
            Worktrees
          </span>
          <span className="ml-1 grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-accent/80 px-1 text-[8px] text-white">
            {trees.length}
          </span>
          {working ? (
            <span className="ml-auto shrink-0 pr-1 text-[10px] text-content/45">
              {working} working
            </span>
          ) : null}
        </button>
      </div>
      {open ? (
        <ul className="min-h-0 overflow-y-auto pb-1">
          {trees.map((tree) => (
            <WorktreeRow
              key={tree.path}
              tree={tree}
              enabled={enabled}
              agents={byTree.get(pathKey(tree.path)) ?? []}
              activeSessionId={activeSessionId}
              onSelectAgent={onSelectAgent}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function WorktreeRow({
  tree,
  enabled,
  agents,
  activeSessionId,
  onSelectAgent,
}: {
  tree: Worktree;
  enabled: boolean;
  agents: readonly WorktreeAgent[];
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
}) {
  const stats = useProjectDiffStats(tree.path, enabled);
  const branch = tree.branch ?? `Detached ${tree.head.slice(0, 7)}`;
  return (
    <li className="px-1.5 py-0.5" data-worktree-row={tree.path}>
      <div className="flex h-6 min-w-0 items-center gap-1.5 px-1" title={tree.path}>
        <GitBranch className="size-3.5 shrink-0 text-content/50" strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-[12px] text-content/85">
          {branch}
          {tree.isMain ? <span className="ml-1.5 text-content/40">main checkout</span> : null}
        </span>
        {stats && (stats.additions || stats.deletions) ? (
          <span className="shrink-0 text-[11px] tabular-nums">
            <span className="text-emerald-400">+{stats.additions}</span>{" "}
            <span className="text-red-400">−{stats.deletions}</span>
          </span>
        ) : tree.dirty ? (
          <span className="shrink-0 text-[11px] text-content/45">changed</span>
        ) : null}
      </div>
      {agents.map((agent) => (
        <button
          key={agent.sessionId}
          type="button"
          aria-current={agent.sessionId === activeSessionId ? "true" : undefined}
          onClick={() => onSelectAgent?.(agent.sessionId)}
          title={`${agent.title} — ${STATE_LABEL[agent.state]}`}
          className={`flex h-6 w-full min-w-0 items-center gap-1.5 rounded-md pr-1 pl-6 text-left text-[11px] ${
            agent.sessionId === activeSessionId ? "bg-selection" : "hover:bg-content/8"
          }`}
        >
          <HarnessIcon harness={agent.harness} className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-content/75">{agent.title}</span>
          <AgentState state={agent.state} />
        </button>
      ))}
    </li>
  );
}

const STATE_LABEL: Record<WorktreeAgent["state"], string> = {
  waiting: "Needs you",
  running: "Working",
  idle: "Idle",
};

function AgentState({ state }: { state: WorktreeAgent["state"] }) {
  if (state === "waiting") {
    return (
      <span className="flex shrink-0 items-center gap-1 text-amber-400">
        <CircleAlert className="size-3" strokeWidth={1.75} />
        {STATE_LABEL.waiting}
      </span>
    );
  }
  if (state === "running") {
    return (
      <span className="flex shrink-0 items-center gap-1 text-content/50">
        <TerminalSpinner className="inline-block w-3 select-none text-center text-[11px] leading-none" />
        {STATE_LABEL.running}
      </span>
    );
  }
  return <span className="shrink-0 text-content/35">{STATE_LABEL.idle}</span>;
}
