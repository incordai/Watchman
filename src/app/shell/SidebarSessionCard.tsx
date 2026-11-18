// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { NO_BRANCH_LABEL } from "../../features/source-control/model/worktrees";
import { OrchestrationSidebarAgents } from "../../features/orchestration/ui/OrchestrationSidebarAgents";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Archive,
  Check,
  CircleAlert,
  CircleDashed,
  CircleDot,
  GitBranch,
  GitPullRequest,
  Pin,
  Share,
  X,
  Zap,
} from "../../shared/ui/icons";
import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { formatInteger } from "../../shared/lib/numbers";
import { MOD } from "../../platform/tauri/platform";
import { findModel, resolveModel } from "../../features/sessions/model/models";
import { sessionDisplayTitle, type LinkedWorkItem } from "../../features/sessions/model/session";
import { laneLabel } from "../../features/orchestration/model/orchestrationSummary";
import { paneDropFromPoint, setExternalPaneDrop } from "../../features/workspace/model/paneDrop";
import type { PaneEdge } from "../../features/workspace/model/layout";
import { suppressTextSelection } from "../../shared/lib/drag";
import type { SessionListDropTarget } from "../../features/sessions/model/sessionFolders";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { ProjectIcon } from "../../features/projects/ui/ProjectIcon";
import { AgentMemoryFigure } from "../../features/sessions/ui/AgentMemoryFigure";
import { TerminalSpinner } from "../../features/sessions/ui/TerminalSpinner";
import { LAYER } from "../../shared/lib/layers";
import { Popover } from "../../shared/ui/Popover";
import { SessionMemoryMark } from "../../features/sessions/ui/SessionMemoryMark";
import { isCold, type CloseStage } from "../../features/sessions/model/closeSession";
import { closeEligibility } from "../../features/sessions/model/closeEligibility";

/*
 * One conversation in the session sidebar (`Sidebar.tsx` → `SidebarSessionList.tsx`):
 * its agent, model and status, title, branch, linked GitHub work, memory link
 * and subagents. Pressing it warms its transcript; dragging it places it on a
 * pane (`paneDrop.ts`) or into a folder (`sessionFolders.ts`).
 */

const SESSION_PREFETCH_DELAY_MS = 120;

type SelectEvent = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
type Orchestration = NonNullable<SessionSummary["orchestration"]>;

export type SessionCardProps = {
  session: SessionSummary;
  isActive: boolean;
  isSelected: boolean;
  busy: boolean;
  done: boolean;
  linkedUpdate: boolean;
  /**
   * The engine session ids this running session's work is kept under in
   * Incord memory (`Session.memoryLink.sessions`, oldest first), when linked.
   */
  memorySessions?: readonly string[];
  needsApproval: boolean;
  dropTarget?: boolean;
  compact?: boolean;
  now: number;
  onSelect: (sessionId: string, event: SelectEvent) => void;
  onOpenWorkItem?: (item: LinkedWorkItem, sessionId: string) => void;
  onPrefetch?: (sessionId: string) => void;
  onPlaceOnPane?: (sessionId: string, targetId: string, edge: PaneEdge) => void;
  onListDrop?: (draggedId: string, target: SessionListDropTarget) => void;
  onListDropTargetChange?: (target: SessionListDropTarget | null) => void;
  onContextMenu?: (sessionId: string, e: ReactMouseEvent<HTMLDivElement>) => void;
  onArchive?: (sessionId: string, archived: boolean) => void;
  onRename?: (sessionId: string) => void;
  onDelete?: (sessionId: string) => void;
  /** The X: opens the popup that removes the chat from Watchman (`closeSession.ts`). */
  onClose?: (sessionId: string) => void;
  /**
   * Whether the chat is cold and memory has saved it (`closeSession.ts`): the X
   * is drawn only when this resolves true, asked once per change of the chat and
   * never while the list is drawn (`closeEligibility.ts`).
   */
  canClose?: (sessionId: string) => Promise<boolean>;
  /** A close is running: the card says so and has no X. */
  closeStage?: CloseStage;
};

/** The folder or card a dragged card would land on, under the pointer. */
export function sessionListDropFromPoint(x: number, y: number, draggedId: string): SessionListDropTarget | null {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  if (el.closest("[data-reminder-sessions]")) return null;
  const card = el.closest("[data-session-card]") as HTMLElement | null;
  const cardId = card?.dataset.sessionCard;
  if (cardId === draggedId) return null;
  const folder = el.closest("[data-session-folder]") as HTMLElement | null;
  const folderId = folder?.dataset.sessionFolder;
  if (folderId && cardId && card && folder.contains(card)) {
    return { kind: "folder", id: folderId };
  }
  if (cardId) return { kind: "session", id: cardId };
  if (folderId) return { kind: "folder", id: folderId };
  return null;
}

export function formatGitLabel(repo?: string, branch?: string): string {
  if (repo && branch) return `${repo}/${branch}`;
  return branch || repo || "";
}

export function formatRelative(value: number, now: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  const seconds = Math.max(0, Math.round((now - value) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `${hours}h ${rest}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
    }).format(new Date(value));
  } catch {
    return "";
  }
}

/** Where a card dragged to `x, y` would go on the panes, for their drop hint. */
function paneHint(sessionId: string, x: number, y: number) {
  const over = paneDropFromPoint(x, y);
  if (!over || over.id === sessionId) {
    return { fromId: sessionId, overId: over?.id === sessionId ? sessionId : null, edge: over?.edge ?? ("left" as PaneEdge) };
  }
  return { fromId: sessionId, overId: over.id, edge: over.edge };
}

type DragTargets = Pick<SessionCardProps, "onPlaceOnPane" | "onListDrop" | "onListDropTargetChange">;

/** A drop at `x, y`: into a folder or onto a card first, else beside a pane. */
function dropSession(sessionId: string, x: number, y: number, targets: DragTargets): void {
  const listOver = targets.onListDrop ? sessionListDropFromPoint(x, y, sessionId) : null;
  if (listOver) {
    targets.onListDrop?.(sessionId, listOver);
    return;
  }
  const over = paneDropFromPoint(x, y);
  if (over && over.id !== sessionId) targets.onPlaceOnPane?.(sessionId, over.id, over.edge);
}

/**
 * Follow one press of a card: past 5 px it is a drag that shows where it would
 * land, on a folder or card and on the panes; release drops it there, Escape
 * cancels. `onDragging` marks the card; `onDragged` tells it a drag ended, so
 * the click that follows is not taken as a pick.
 */
function startSessionDrag(
  event: ReactPointerEvent<HTMLDivElement>,
  sessionId: string,
  targets: DragTargets,
  onDragging: (dragging: boolean) => void,
  onDragged: () => void,
): void {
  const handle = event.currentTarget;
  const { pointerId, clientX: startX, clientY: startY } = event;
  let active = false;
  let last = { x: startX, y: startY };
  let lastList: SessionListDropTarget | null = null;
  handle.setPointerCapture(pointerId);
  const restoreSelection = suppressTextSelection();

  const setListTarget = (next: SessionListDropTarget | null) => {
    if (lastList?.kind === next?.kind && lastList?.id === next?.id) return;
    lastList = next;
    targets.onListDropTargetChange?.(next);
  };
  const begin = () => {
    active = true;
    onDragging(true);
    if (targets.onPlaceOnPane) setExternalPaneDrop({ fromId: sessionId, overId: null, edge: "left" });
  };
  const onMove = (ev: PointerEvent) => {
    last = { x: ev.clientX, y: ev.clientY };
    if (!active) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
      begin();
    }
    setListTarget(targets.onListDrop ? sessionListDropFromPoint(ev.clientX, ev.clientY, sessionId) : null);
    if (targets.onPlaceOnPane) setExternalPaneDrop(paneHint(sessionId, ev.clientX, ev.clientY));
  };
  const onUp = () => finish(true);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    finish(false);
  };
  function finish(commit: boolean) {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    window.removeEventListener("keydown", onKey);
    restoreSelection();
    onDragging(false);
    setExternalPaneDrop(null);
    setListTarget(null);
    try {
      handle.releasePointerCapture(pointerId);
    } catch {
      /* already released */
    }
    if (!active) return;
    onDragged();
    if (commit) dropSession(sessionId, last.x, last.y, targets);
  }
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  window.addEventListener("keydown", onKey);
}

/** Warm a session's transcript a moment after the pointer rests on its card. */
function useSessionPrefetch(sessionId: string, onPrefetch?: (sessionId: string) => void) {
  const timer = useRef<number | null>(null);
  const cancel = () => {
    if (timer.current == null) return;
    window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, [onPrefetch, sessionId]);
  const schedule = () => {
    if (!onPrefetch || timer.current != null) return;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      onPrefetch(sessionId);
    }, SESSION_PREFETCH_DELAY_MS);
  };
  return { schedule, cancel };
}

function statusTone(card: Pick<SessionCardProps, "needsApproval" | "busy" | "done" | "closeStage">, draft: boolean): string {
  if (card.closeStage) return "text-accent";
  if (card.needsApproval) return "text-amber-400";
  if (card.busy) return "text-accent";
  if (card.done) return "text-emerald-400";
  return draft ? "text-content/55" : "text-content/45";
}

function StatusLabel({ card, draft, time, orchestrated }: { card: Pick<SessionCardProps, "needsApproval" | "busy" | "done" | "closeStage">; draft: boolean; time: string; orchestrated: boolean }) {
  if (card.closeStage) {
    return (
      <>
        <TerminalSpinner className="inline-block w-3 select-none text-center text-[11px] leading-none text-accent" />
        <span>Closing…</span>
      </>
    );
  }
  if (card.needsApproval) {
    return (
      <>
        <CircleAlert className="size-3" strokeWidth={1.75} />
        <span>{orchestrated ? "Needs input" : "Need approval"}</span>
      </>
    );
  }
  if (card.busy) {
    return (
      <>
        <TerminalSpinner className="inline-block w-3 select-none text-center text-[11px] leading-none text-accent" />
        <span>Working...</span>
      </>
    );
  }
  if (card.done) {
    return (
      <>
        <Check className="size-3" strokeWidth={2.25} />
        <span>Done</span>
      </>
    );
  }
  if (draft) {
    return (
      <>
        <CircleDashed className="size-3" strokeWidth={1.75} />
        <span>Draft</span>
      </>
    );
  }
  return <span>{time}</span>;
}

/** The card's status, its memory link and the linked-work update dot, together. */
function CardMarks({ props, draft }: { props: SessionCardProps; draft: boolean }) {
  const { session, linkedUpdate, memorySessions } = props;
  const kind = session.linkedWorkItem?.kind === "pr" ? "PR" : "issue";
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {/* THE SESSION'S LINK TO MEMORY (the owner, 2026-10-25: "add the memory
          session link to the running session"). The mark names the engine ids,
          newest first, and opens the session's memory record — the packet an agent
          taking it over is handed (`SessionMemoryMark.tsx`); once the engine titles
          the session, that title is the row's (`sessionTitle.ts` engineTitleUpdate). */}
      {memorySessions?.length ? <SessionMemoryMark cwd={session.cwd} sessions={memorySessions} /> : null}
      {linkedUpdate ? (
        <span
          title={`Linked ${kind} updated since this session`}
          aria-label="Linked work item updated"
          className="size-1.5 shrink-0 rounded-full bg-accent"
        />
      ) : null}
      <span className={`flex shrink-0 items-center gap-1 text-[11px] tabular-nums ${statusTone(props, draft)}`}>
        <StatusLabel
          card={props}
          draft={draft}
          time={formatRelative(session.updatedAt, props.now)}
          orchestrated={Boolean(session.orchestration)}
        />
      </span>
    </span>
  );
}

/** The linked GitHub issue or PR: opens beside the session, or on GitHub with the modifier or a middle click. */
function WorkItemBadge({ item, sessionId, onOpen }: { item: LinkedWorkItem; sessionId: string; onOpen?: SessionCardProps["onOpenWorkItem"] }) {
  const kind = item.kind === "pr" ? "PR" : "issue";
  const openOnGithub = () => void openUrl(item.url).catch(() => undefined);
  return (
    <button
      type="button"
      data-no-drag
      data-tauri-drag-region="false"
      title={`Open ${kind} #${item.number} beside this session (${MOD}-click for GitHub)`}
      aria-label={`Open ${kind} #${item.number}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.metaKey || event.ctrlKey || !onOpen) openOnGithub();
        else onOpen(item, sessionId);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        openOnGithub();
      }}
      className="flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-0.5 text-[11px] tabular-nums text-accent hover:underline"
    >
      {item.kind === "pr" ? <GitPullRequest className="size-3" strokeWidth={1.75} /> : <CircleDot className="size-3" strokeWidth={1.75} />}
      <span>#{item.number}</span>
    </button>
  );
}

function taskTone(task: Orchestration["tasks"][number], label: string): string {
  const stuck = task.needsInput || task.status === "failed" || task.status === "blocked" || task.status === "interrupted";
  if (stuck) return "text-amber-400";
  if (label === "Working" || task.lane?.state === "testing") return "text-accent";
  return task.status === "completed" ? "text-emerald-400" : "text-content/45";
}

/** The orchestrator's subagents, shown beside its icon while hovered or focused. */
function OrchestrationTooltip({ orchestration, id, anchor, done }: { orchestration: Orchestration; id: string; anchor: RefObject<HTMLDivElement | null>; done: number }) {
  return (
    <Popover
      anchor={anchor}
      side="right"
      align="end"
      layer={LAYER.tooltip}
      width={248}
      maxHeight={320}
      role="tooltip"
      id={id}
      className="pointer-events-none overflow-y-auto p-2.5"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-semibold text-content/85">Subagents</span>
        <span className="shrink-0 text-[10px] tabular-nums text-content/45">
          {done}/{orchestration.tasks.length} done
        </span>
      </div>
      <div className="mt-1.5 flex flex-col gap-0.5">
        {orchestration.tasks.map((task) => {
          // One live lane per to-do (`workerLanes.ts`): who has it, its state, its last step.
          const label = laneLabel(task, orchestration);
          const step = orchestration.live ? task.lane?.lastStep : undefined;
          const who = findModel(task.model)?.name ?? task.model;
          return (
            <div key={task.sessionId} data-worker-lane={task.sessionId} className="min-w-0 rounded-md px-1 py-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <HarnessIcon harness={task.harness} className="size-3.5 shrink-0 opacity-75" />
                <span className="min-w-0 flex-1 truncate text-[11px] text-content/75">{task.title}</span>
                <span className={`shrink-0 text-[10px] ${taskTone(task, label)}`}>{label}</span>
              </div>
              <div className="truncate pl-5 text-[10px] text-content/45">{step ? `${who} · ${step}` : who}</div>
            </div>
          );
        })}
      </div>
    </Popover>
  );
}

/** The orchestrator's icon: says how many subagents are done, and opens the session. */
function OrchestrationBadge({ props, orchestration }: { props: SessionCardProps; orchestration: Orchestration }) {
  const anchor = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const done = orchestration.tasks.filter((task) => task.status === "completed").length;
  const count = orchestration.tasks.length;
  return (
    <>
      <div ref={anchor} className="relative shrink-0" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
        <button
          type="button"
          data-no-drag
          data-tauri-drag-region="false"
          data-orchestration-icon
          aria-label={`Orchestrator, ${count} ${count === 1 ? "subagent" : "subagents"}, ${done} done`}
          aria-describedby={open ? id : undefined}
          onPointerDown={(event) => event.stopPropagation()}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(false);
            props.onSelect(props.session.id, event);
          }}
          className="grid size-5 shrink-0 place-items-center rounded-md text-fuchsia-300/65 hover:bg-content/10 hover:text-fuchsia-200/90"
        >
          <Share className="size-3" />
        </button>
      </div>
      {open ? <OrchestrationTooltip orchestration={orchestration} id={id} anchor={anchor} done={done} /> : null}
    </>
  );
}

/**
 * Whether the X is drawn: the chat is cold (`isCold`) and memory has saved it
 * (`canClose`). Not drawn until both are known, so not while it is checked and
 * not when the check failed, was refused or timed out.
 */
function useCloseVisible(props: SessionCardProps): boolean {
  const { session, canClose, busy, needsApproval, now } = props;
  // The card knows nothing of queued messages; `canClose` looks at the chat itself.
  const cold = isCold({ busy, needsApproval, queued: false, updatedAt: session.updatedAt, now });
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!canClose || !cold) return;
    let live = true;
    // What was known of the chat before it changed no longer counts.
    setSaved(false);
    void closeEligibility(session.id, String(session.updatedAt), () => canClose(session.id)).then((ok) => {
      if (live) setSaved(ok);
    });
    return () => {
      live = false;
    };
  }, [canClose, cold, session.id, session.updatedAt]);
  return !!canClose && cold && saved;
}

/** The card's last line: branch, then archive, linked work, automation and orchestrator. */
function CardFooter({ props, title }: { props: SessionCardProps; title: string }) {
  const { session, onArchive, onClose, closeStage } = props;
  const closable = useCloseVisible(props);
  const gitLabel = session.worktreeRemoved ? NO_BRANCH_LABEL : formatGitLabel(session.repo, session.branch);
  const archiveLabel = session.archived ? "Unarchive" : "Archive";
  return (
    <span className="relative mt-1 flex items-center gap-2">
      {gitLabel ? (
        <span className="flex min-w-0 flex-1 items-center gap-1 text-[11px] text-content/45">
          <GitBranch className="size-3 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 truncate">{gitLabel}</span>
        </span>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
      <AgentMemoryFigure sessionId={session.id} />
      <span className="relative flex shrink-0 items-center gap-px">
        {onArchive ? (
          <button
            type="button"
            data-no-drag
            data-tauri-drag-region="false"
            title={archiveLabel}
            aria-label={`${archiveLabel} ${title}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onArchive(session.id, !session.archived);
            }}
            className="pointer-events-none grid size-5 place-items-center rounded-md text-content/50 opacity-0 hover:bg-content/10 hover:text-content group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
          >
            <Archive className="size-3 shrink-0" strokeWidth={1.75} />
          </button>
        ) : null}
        {session.linkedWorkItem ? (
          <WorkItemBadge item={session.linkedWorkItem} sessionId={session.id} onOpen={props.onOpenWorkItem} />
        ) : null}
        {session.automationId ? (
          <span
            data-automation-icon
            role="img"
            title="Started by an automation"
            aria-label="Started by an automation"
            className="grid size-5 -mr-1 shrink-0 place-items-center text-amber-400"
          >
            <Zap className="size-3" strokeWidth={1.75} />
          </span>
        ) : null}
        {session.orchestration ? <OrchestrationBadge props={props} orchestration={session.orchestration} /> : null}
        {onClose && closable && !closeStage ? (
          // THE X (the owner, 2026-11-04): drawn only on a cold chat that memory
          // has saved (`useCloseVisible`), never while that is checked. Hover
          // reveals it as it does Archive; where there is no hover (a phone, a
          // tablet) it is always shown, and larger. It opens a popup.
          <button
            type="button"
            data-no-drag
            data-tauri-drag-region="false"
            data-close-session={session.id}
            title="Remove this chat from Watchman"
            aria-label={`Remove ${title} from Watchman`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onClose(session.id);
            }}
            className="pointer-events-none grid size-5 place-items-center rounded-md text-content/50 opacity-0 hover:bg-red-500/15 hover:text-red-400 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:size-7 [@media(hover:none)]:opacity-100"
          >
            <X className="size-3 shrink-0" strokeWidth={1.75} />
          </button>
        ) : null}
      </span>
    </span>
  );
}

/** Enter or Space opens the card, F2 renames it, Delete or Backspace deletes it. */
function cardKeyDown(props: SessionCardProps) {
  return (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const { session, onSelect, onRename, onDelete } = props;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(session.id, e);
    } else if (e.key === "F2" && onRename) {
      e.preventDefault();
      onRename(session.id);
    } else if ((e.key === "Delete" || e.key === "Backspace") && onDelete) {
      e.preventDefault();
      onDelete(session.id);
    }
  };
}

function cardTone(props: SessionCardProps, draft: boolean, expanded: boolean): string {
  const outline = draft ? "border-content/30 border-dashed" : "border-transparent";
  if (props.dropTarget) return "text-content border-transparent";
  if (props.isSelected) return `bg-accent/15 text-content ${outline}`;
  if (props.needsApproval) return "bg-content/20 text-content border-content/30 border-dashed";
  if (props.isActive) return `bg-selection text-content ${outline}`;
  if (draft) return "border-content/25 border-dashed text-content/80 hover:bg-content/5 hover:text-content";
  return `text-content/80 hover:text-content border-transparent ${expanded ? "bg-content/5 hover:bg-content/10" : "hover:bg-content/5"}`;
}

/**
 * Expanding an orchestration card must not move its existing header. Keep the
 * collapsed top inset and give only the new detail area extra room at the bottom.
 */
function cardPadding(compact: boolean, expanded: boolean): string {
  if (expanded) return compact ? "pb-2.5 pt-1.5" : "pb-2.5 pt-2";
  return compact ? "py-1.5" : "py-2";
}

/**
 * The card's header lines: agent and model over the title, or the title alone when compact.
 * THE ICONS (the owner, 2026-11-15): the AI's icon only beside the AI's name, still; the
 * project's own mascot or icon (project settings) beside the title, still, the same one the
 * worktree tab shows; while it works, Watchman's own spinning mark (`StatusLabel`).
 */
function CardHeading({ props, title, draft, short }: { props: SessionCardProps; title: string; draft: boolean; short: boolean }) {
  const { session } = props;
  const marks = <CardMarks props={props} draft={draft} />;
  return (
    <>
      {short ? null : (
        <span className="relative flex items-center gap-2">
          <span data-ai-name className="flex min-w-0 flex-1 items-center gap-1.5">
            <HarnessIcon harness={session.harness} className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate text-[11px] text-content/50">
              {resolveModel(session.harness, session.model).name}
            </span>
          </span>
          {marks}
        </span>
      )}
      <span className={`relative flex min-w-0 items-center gap-1.5 ${short ? "" : "mt-1"}`}>
        {session.pinned ? <Pin className="size-3 shrink-0 text-content/45" strokeWidth={1.75} /> : null}
        <ProjectIcon projectPath={session.cwd} />
        <span className="min-w-0 flex-1 line-clamp-1 text-[13px] font-semibold leading-snug text-content">{title}</span>
        {short ? marks : null}
      </span>
    </>
  );
}

function SessionCardView(props: SessionCardProps) {
  const { session, isActive, isSelected, busy, compact = false, onSelect, onContextMenu } = props;
  const skipClickUntil = useRef(0);
  const [dragging, setDragging] = useState(false);
  const prefetch = useSessionPrefetch(session.id, props.onPrefetch);
  const orchestration = session.orchestration;
  const draft = !!session.draft;
  const expanded = !!orchestration && (isActive || isSelected || busy);
  const title = sessionDisplayTitle(session.title, session.harness);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Warm the transcript during the press. Opening stays on click so a
    // drag-to-pane gesture does not switch conversations.
    prefetch.cancel();
    props.onPrefetch?.(session.id);
    if (!props.onPlaceOnPane && !props.onListDrop) return;
    startSessionDrag(event, session.id, props, setDragging, () => {
      skipClickUntil.current = performance.now() + 400;
    });
  };

  return (
    <div className="group relative">
      <div
        title={title}
        data-session-card={session.id}
        data-orchestration-card={orchestration ? "true" : undefined}
        data-session-selected={isSelected ? "true" : undefined}
        data-tauri-drag-region="false"
        onPointerDown={onPointerDown}
        onPointerEnter={prefetch.schedule}
        onPointerLeave={prefetch.cancel}
        onClick={(event) => {
          if (performance.now() < skipClickUntil.current) return;
          onSelect(session.id, event);
        }}
        onContextMenu={onContextMenu ? (event) => onContextMenu(session.id, event) : undefined}
        className={`relative border flex w-full cursor-default select-none touch-none flex-col rounded-md px-2.5 text-left ${cardPadding(compact, expanded)} ${
          dragging ? "opacity-40" : ""
        } ${cardTone(props, draft, expanded)}`}
      >
        {props.dropTarget ? <div className="pointer-events-none absolute inset-0 rounded-md bg-accent/20" /> : null}
        <div
          role="button"
          tabIndex={0}
          aria-current={isActive ? "true" : undefined}
          aria-pressed={isSelected}
          data-session-select={session.id}
          onKeyDown={cardKeyDown(props)}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            // Shift-click can trigger :focus-visible. Mouse selection should
            // only highlight the card; Tab can still focus this button.
            event.preventDefault();
            // Clear prior focus too, so shortcuts cannot target another card.
            const focused = event.currentTarget.ownerDocument.activeElement;
            if (focused instanceof HTMLElement) focused.blur();
          }}
          className="rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-accent/50"
        >
          <CardHeading props={props} title={title} draft={draft} short={compact && !expanded} />
        </div>
        {expanded && orchestration ? <OrchestrationSidebarAgents leadId={session.id} summary={orchestration} /> : null}
        <CardFooter props={props} title={title} />
      </div>
    </div>
  );
}

export const SessionCard = memo(SessionCardView);

/** The inline editor that replaces a card while it is renamed: Enter or blur saves, Escape cancels. */
export function SessionRenameRow({
  session,
  isActive,
  needsApproval,
  onCommit,
  onCancel,
}: {
  session: SessionSummary;
  isActive: boolean;
  needsApproval: boolean;
  onCommit: (title: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [value, setValue] = useState(() =>
    sessionDisplayTitle(session.title, session.harness),
  );

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const finish = (success: boolean) => {
    if (finished.current) return;
    if (success) {
      const trimmed = value.trim();
      if (!trimmed) {
        onCancel();
        return;
      }
      finished.current = true;
      onCommit(trimmed);
      return;
    }
    finished.current = true;
    onCancel();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  };

  return (
    <div
      className={`flex w-full flex-col rounded-md px-2.5 py-2 ${
        needsApproval
          ? "bg-amber-400/10 text-content"
          : isActive
            ? "bg-selection text-content"
            : "text-content/80"
      }`}
    >
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={onKeyDown}
        className="w-full rounded bg-content/10 px-2 py-1 text-[13px] font-semibold leading-snug text-content outline-none ring-1 ring-accent/40"
      />
    </div>
  );
}

/** Green and red uncommitted additions and deletions, as on the Changes tab. */
export function DiffStat({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  if (additions <= 0 && deletions <= 0) return null;

  const label = [
    additions > 0 ? `+${formatInteger(additions)}` : "",
    deletions > 0 ? `-${formatInteger(deletions)}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      title={`${label} uncommitted`}
      className="flex shrink-0 items-center gap-1.5 font-sans text-[11px] font-semibold tabular-nums"
    >
      {additions > 0 ? (
        <span className="text-emerald-400">
          +<TightDiffNumber value={additions} />
        </span>
      ) : null}
      {deletions > 0 ? (
        <span className="text-red-400">
          -<TightDiffNumber value={deletions} />
        </span>
      ) : null}
    </span>
  );
}

function TightDiffNumber({ value }: { value: number }): ReactNode {
  const [first, ...rest] = formatInteger(value).split(",");
  return (
    <>
      {first}
      {rest.map((part, index) => (
        <span key={index}>
          <span className="-mr-px">,</span>
          {part}
        </span>
      ))}
    </>
  );
}
