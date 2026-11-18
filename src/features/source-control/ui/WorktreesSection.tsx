// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  GitMerge,
  Trash2,
} from "../../../shared/ui/icons";
import { displayPath, pathKey, projectName } from "../../../shared/lib/paths";
import { ProjectIcon } from "../../projects/ui/ProjectIcon";
import { ProjectMascot } from "../../projects/ui/ProjectMascot";
import { formatLiveElapsed } from "../../sessions/model/liveAgents";
import { useProjectDiffStats } from "../hooks/useProjectDiffStats";
import { useProjectWorktrees } from "../hooks/useProjectWorktrees";
import { ConfirmDialog } from "../../team/ui/parts";
import {
  agentMascotSeed,
  agentsByWorktree,
  workingAgentCount,
  worktreeAgentCount,
  type MergeProgress,
  type MergeUi,
  type WorktreeActions,
  type WorktreeAgent,
} from "../model/worktreeActivity";
import { mergeSummary } from "../model/mergeJudge";
import type { MergeReview } from "../model/worktrees";

// Survive the panel remounting on a project switch, as the other sections do.
let worktreesOpen = true;
const collapsedTrees = new Set<string>();

/**
 * The project's working copies and the agents in each, live: a card per
 * worktree with its branch and changed lines, and inside it every agent at
 * work there — what it is doing, for how long, and whether it needs you.
 * Shown, main checkout first, while a Git project has a worktree beside its
 * main checkout or an agent at work in it. Rendered by the Sessions tab only (app/shell/Sidebar.tsx);
 * the Changes tab lists edited files and nothing else.
 */
export function WorktreesSection({
  cwd,
  enabled,
  agents,
  activeSessionId,
  onSelectAgent,
  actions,
  className = "border-t border-content/5",
}: {
  cwd: string;
  enabled: boolean;
  agents: readonly WorktreeAgent[];
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
  /** Merge or discard a worktree from its card; the main checkout has neither. */
  actions?: WorktreeActions;
  /** Where it sits: a top border under the changed files, a bottom one above the sessions list. */
  className?: string;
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
  const inProject = useMemo(() => [...byTree.values()].flat(), [byTree]);
  const working = workingAgentCount(inProject);
  const ticking = inProject.some((agent) => agent.state !== "idle" && agent.startedAt != null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [ticking]);

  // Shown while there is a worktree beside the main checkout, OR an agent at
  // work in the project: the owner looks for running agents in the Sessions
  // bar, and the project rail no longer lists them (2026-10-22). A project
  // with just its own folder and nobody working in it has nothing to show.
  if (trees.length < 2 && inProject.length === 0) return null;

  return (
    <section
      aria-label="Worktrees"
      className={`flex max-h-[45%] shrink-0 flex-col ${className}`}
    >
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
            <span className="ml-auto flex shrink-0 items-center gap-1 pr-1 text-[10px] text-content/50">
              <span
                aria-hidden
                className="size-1.5 rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)] motion-safe:animate-pulse"
              />
              {working} working
            </span>
          ) : null}
        </button>
      </div>
      {open ? (
        <ul className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-1.5 pb-2">
          {trees.map((tree) => (
            <WorktreeCard
              key={tree.path}
              path={tree.path}
              branch={tree.branch ?? `Detached ${tree.head.slice(0, 7)}`}
              isMain={tree.isMain}
              dirty={tree.dirty}
              enabled={enabled}
              now={now}
              agents={byTree.get(pathKey(tree.path)) ?? []}
              projectPath={cwd}
              activeSessionId={activeSessionId}
              onSelectAgent={onSelectAgent}
              onMerge={actions && !tree.isMain && tree.branch ? (ui) => actions.merge(cwd, tree.path, ui) : undefined}
              onDiscard={actions && !tree.isMain && tree.branch ? () => actions.discard(cwd, tree.path) : undefined}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** One working copy: its name, branch and changed lines, and the agents at work in it. */
export function WorktreeCard({
  path,
  branch,
  isMain,
  dirty,
  enabled,
  now,
  agents,
  projectPath,
  activeSessionId,
  onSelectAgent,
  onMerge,
  onDiscard,
}: {
  path: string;
  branch: string;
  isMain: boolean;
  dirty?: boolean | null;
  enabled: boolean;
  now: number;
  agents: readonly WorktreeAgent[];
  /** The project this working copy belongs to: its icon (from project settings) heads the card. */
  projectPath: string;
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
  /** Merge its branch into the main checkout's once the proxy (or the owner) agrees, then remove it. */
  onMerge?: (ui: MergeUi) => Promise<void>;
  /** Remove it and its uncommitted changes; the branch stays. */
  onDiscard?: () => Promise<void>;
}) {
  const key = pathKey(path);
  const [agentsOpen, setAgentsOpen] = useState(() => !collapsedTrees.has(key));
  const [finishing, setFinishing] = useState(false);
  const [confirming, setConfirming] = useState<"discard" | null>(null);
  const [progress, setProgress] = useState<MergeProgress | null>(null);
  // The owner's own say on a merge: no proxy answered, or overruling its no.
  const [asking, setAsking] = useState<{
    review: MergeReview;
    overrule: boolean;
    /** Why no proxy answered, when that is why the owner is asked. */
    why?: string;
    answer: (ok: boolean) => void;
  } | null>(null);
  const cancelMerge = useRef<AbortController | null>(null);
  const finish = (action: () => Promise<void>) => {
    setConfirming(null);
    setFinishing(true);
    // The card goes away once the worktree is removed; the caller reports failures.
    void action().finally(() => setFinishing(false));
  };
  const merge = (overrule: boolean) => {
    if (!onMerge) return;
    const controller = new AbortController();
    cancelMerge.current = controller;
    setProgress(null);
    finish(() =>
      onMerge({
        onProgress: setProgress,
        confirm: (review, why) =>
          new Promise<boolean>((resolve) =>
            setAsking({
              review,
              overrule,
              why,
              answer: (ok) => {
                setAsking(null);
                resolve(ok);
              },
            }),
          ),
        overrule,
        signal: controller.signal,
      }).finally(() => {
        if (cancelMerge.current === controller) cancelMerge.current = null;
      }),
    );
  };
  const stats = useProjectDiffStats(path, enabled);
  // The card's state is its most pressing agent's.
  const lead = agents.find((a) => a.state === "waiting") ?? agents.find((a) => a.state === "running");
  const state: WorktreeAgent["state"] | undefined = lead?.state;
  const count = worktreeAgentCount(agents);
  return (
    <li
      data-worktree-row={path}
      className="rounded-lg bg-content/5 px-2 py-1.5"
      title={path}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {/* The project's own icon (the owner, 2026-11-15): never an AI's or Incord's; it hops while an agent works. */}
        <ProjectIcon projectPath={projectPath} active={state === "running"} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-content/90">
          {projectName(path)}
        </span>
        {stats && (stats.additions || stats.deletions) ? (
          <span className="shrink-0 text-[11px] tabular-nums">
            <span className="text-emerald-400">+{stats.additions}</span>{" "}
            <span className="text-red-400">−{stats.deletions}</span>
          </span>
        ) : dirty ? (
          <span className="shrink-0 text-[11px] text-content/45">changed</span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-0.5 pl-5 text-[11px] text-content/45">
        <span className="min-w-0 flex-1 truncate">
          {branch}
          {isMain ? " · main checkout" : ""}
        </span>
        {onMerge ? (
          <CardAction
            label={`Merge ${branch} into the main checkout`}
            disabled={finishing || !!state}
            onClick={() => merge(false)}
          >
            <GitMerge className="size-3" strokeWidth={1.75} />
          </CardAction>
        ) : null}
        {onDiscard ? (
          <CardAction
            label="Discard this worktree"
            disabled={finishing || !!state}
            onClick={() => setConfirming("discard")}
          >
            <Trash2 className="size-3" strokeWidth={1.75} />
          </CardAction>
        ) : null}
      </div>
      {progress ? (
        <MergeStatus
          progress={progress}
          onCancel={() => cancelMerge.current?.abort()}
          onMergeAnyway={() => merge(true)}
          onClose={() => setProgress(null)}
        />
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={
            asking.overrule
              ? `Merge ${asking.review.branch} into ${asking.review.target} anyway?`
              : `No proxy answered. Merge ${asking.review.branch} into ${asking.review.target}?`
          }
          body={`${asking.why ? `The proxy did not decide: ${asking.why}. ` : ""}${mergeSummary(asking.review)} The worktree ${projectName(path)} is then removed; its branch and conversations are kept.`}
          confirmLabel={asking.overrule ? "Merge anyway" : "Merge"}
          onConfirm={() => asking.answer(true)}
          onCancel={() => asking.answer(false)}
        />
      ) : null}
      {confirming === "discard" && onDiscard ? (
        <ConfirmDialog
          title={`Discard the worktree ${projectName(path)}?`}
          body={`${dirty ? "Its uncommitted changes are deleted. " : ""}Work already committed stays on ${branch}, and its conversations are kept.`}
          confirmLabel="Discard"
          danger
          onConfirm={() => finish(onDiscard)}
          onCancel={() => setConfirming(null)}
        />
      ) : null}
      {agents.length ? (
        <>
          <button
            type="button"
            aria-expanded={agentsOpen}
            onClick={() => {
              if (agentsOpen) collapsedTrees.add(key);
              else collapsedTrees.delete(key);
              setAgentsOpen(!agentsOpen);
            }}
            className="mt-1 flex w-full items-center justify-between rounded-md pr-1 pl-5 text-left text-[11px] text-content/55 hover:text-content"
          >
            <span>
              {count} {count === 1 ? "agent" : "agents"}
            </span>
            {agentsOpen ? (
              <ChevronDown className="size-3 shrink-0" strokeWidth={1.75} />
            ) : (
              <ChevronRight className="size-3 shrink-0" strokeWidth={1.75} />
            )}
          </button>
          {agentsOpen
            ? agents.map((agent) => (
                <AgentRow
                  key={agent.sessionId}
                  agent={agent}
                  projectPath={projectPath}
                  now={now}
                  selected={agent.sessionId === activeSessionId}
                  onSelect={onSelectAgent}
                />
              ))
            : null}
        </>
      ) : null}
    </li>
  );
}

/** Where a card's merge stands: with the proxy, with you, refused, or under way. */
function MergeStatus({
  progress,
  onCancel,
  onMergeAnyway,
  onClose,
}: {
  progress: MergeProgress;
  onCancel: () => void;
  onMergeAnyway: () => void;
  onClose: () => void;
}) {
  const link = "rounded px-1 text-content/70 hover:bg-content/10 hover:text-content";
  return (
    <div
      role="status"
      data-merge-status={progress.kind}
      className="mt-1 ml-5 rounded-md bg-content/5 px-1.5 py-1 text-[11px] leading-snug text-content/60"
    >
      {progress.kind === "reviewing" ? (
        <div className="flex items-center gap-1">
          <span className="min-w-0 flex-1">The proxy is reviewing this merge…</span>
          <button type="button" className={link} onClick={onCancel}>Cancel</button>
        </div>
      ) : progress.kind === "waiting" ? (
        <>
          <div className="text-amber-400">The proxy passed this merge to you; answer it on its decision card.</div>
          {progress.note ? <div className="mt-0.5">{progress.note}</div> : null}
          <div className="mt-0.5 flex justify-end">
            <button type="button" className={link} onClick={onCancel}>Cancel</button>
          </div>
        </>
      ) : progress.kind === "declined" ? (
        <>
          <div>
            <span className="text-amber-400">
              {progress.by === "proxy" ? "The proxy said not yet:" : "Not merged:"}
            </span>{" "}
            {progress.reason}
          </div>
          <div className="mt-0.5 flex justify-end gap-1">
            <button type="button" className={link} onClick={onClose}>OK</button>
            <button type="button" className={link} onClick={onMergeAnyway}>Merge anyway</button>
          </div>
        </>
      ) : (
        <div>Merging…</div>
      )}
    </div>
  );
}

/** A small icon button on a worktree card; off while an agent there is at work. */
function CardAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={disabled ? `${label} (wait for its agents to finish)` : label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-5 shrink-0 place-items-center rounded text-content/50 hover:bg-content/10 hover:text-content disabled:pointer-events-none disabled:opacity-35"
    >
      {children}
    </button>
  );
}

const STATE_LABEL: Record<WorktreeAgent["state"], string> = {
  waiting: "Needs you",
  running: "Working",
  idle: "Done",
};

function AgentRow({
  agent,
  projectPath,
  now,
  selected,
  onSelect,
}: {
  agent: WorktreeAgent;
  projectPath: string;
  now: number;
  selected: boolean;
  onSelect?: (sessionId: string) => void;
}) {
  const doing = agent.state === "idle" ? agent.title : agent.activity || agent.title;
  const elapsed =
    agent.state !== "idle" && agent.startedAt != null ? formatLiveElapsed(agent.startedAt, now) : "";
  return (
    <>
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      data-worktree-agent={agent.sessionId}
      onClick={() => onSelect?.(agent.sessionId)}
      title={[agent.title, STATE_LABEL[agent.state], agent.activity, elapsed].filter(Boolean).join("\n")}
      className={`${AGENT_ROW} pl-1 ${selected ? "bg-selection" : "hover:bg-content/8"}`}
    >
      {/* The project's own mascot or icon (project settings), hopping while it works. */}
      <AgentMark state={agent.state}>
        <ProjectIcon projectPath={projectPath} active={agent.state === "running"} />
      </AgentMark>
      <span
        className={`min-w-0 flex-1 truncate ${agent.state === "waiting" ? "text-amber-400" : "text-content/80"}`}
      >
        {agent.state === "waiting" ? `${STATE_LABEL.waiting}: ${doing}` : doing}
      </span>
      {elapsed ? <span className="shrink-0 text-[11px] tabular-nums text-content/40">{elapsed}</span> : null}
    </button>
    {agent.files.length ? (
      <ul aria-label={`Files ${agent.title} edited`} className="pl-7">
        {agent.files.map((file) => {
          const editing = file === agent.editing;
          return (
            <li
              key={file}
              data-agent-file={file}
              data-editing={editing || undefined}
              title={file}
              className={`flex h-5 min-w-0 items-center gap-1 text-[11px] ${editing ? "text-content" : "text-content/50"}`}
            >
              <span className="min-w-0 truncate">{displayPath(file, agent.workCwd)}</span>
              {editing ? (
                <span
                  aria-label="Editing now"
                  className="h-3 w-[2px] shrink-0 rounded-full bg-accent motion-safe:animate-pulse"
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    ) : null}
    {/* Its subagents, under it: each opens the conversation they work for. */}
    {agent.subagents?.map((sub) => (
      <button
        key={sub.callId}
        type="button"
        data-worktree-subagent={sub.callId}
        onClick={() => onSelect?.(agent.sessionId)}
        title={[sub.brief, sub.model, STATE_LABEL.running, sub.activity].filter(Boolean).join("\n")}
        className={`${AGENT_ROW} pl-5 hover:bg-content/8`}
      >
        {/* Each subagent its own mascot, hopping: the transcript draws the same one. */}
        <AgentMark state="running">
          <ProjectMascot project={agentMascotSeed(agent, sub)} active className="size-3.5 shrink-0 text-content/70" />
        </AgentMark>
        <span className="min-w-0 flex-1 truncate text-content/80">{sub.name}</span>
      </button>
    ))}
    </>
  );
}

const AGENT_ROW = "mt-0.5 flex h-6 w-full min-w-0 items-center gap-1.5 rounded-md pr-1 text-left text-[12px]";

/**
 * An agent's mark in the worktree tab (the owner, 2026-11-15): its mascot alone, hopping,
 * while it works; with a sign beside it when it needs you or is done. Never the AI's
 * icon and never Incord's: the session tab is where the AI's icon shows, by its name.
 */
function AgentMark({ state, children }: { state: WorktreeAgent["state"]; children: ReactNode }) {
  if (state === "running")
    return (
      <span aria-label="Working" className="grid w-3.5 shrink-0 place-items-center">
        {children}
      </span>
    );
  return (
    <>
      {state === "waiting" ? (
        <CircleAlert aria-label="Needs you" className="size-3.5 shrink-0 text-amber-400" strokeWidth={1.75} />
      ) : (
        <Check aria-label="Done" className="size-3.5 shrink-0 text-emerald-400" strokeWidth={2.25} />
      )}
      {children}
    </>
  );
}
