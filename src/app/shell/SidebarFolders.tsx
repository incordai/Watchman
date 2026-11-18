// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Check, ChevronDown, ChevronRight, CircleAlert, Clock, Folder, Pin, Plus } from "../../shared/ui/icons";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  folderAccent,
  folderShellFill,
  type SessionFolder,
} from "../../features/sessions/model/sessionFolders";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { TAB_GROUP_COLORS } from "../../features/workspace/model/tabGroups";
import type { useSortable } from "../../shared/hooks/useSortable";
import { normalizeHex } from "../../shared/lib/colorUtils";
import { ColorPickerPopover, ColorSwatchRow } from "../../shared/ui/ColorPickerPopover";
import { TerminalSpinner } from "../../features/sessions/ui/TerminalSpinner";

/*
 * The session sidebar's groups (`Sidebar.tsx` session list): Pinned and
 * Reminders, and the owner's folders, each a row that folds its sessions away,
 * with a rename row and the folder's colour swatches for its menu.
 */

const REMINDERS_COLOR = "#f59e0b";

/** Which sessions are working, finished unseen or waiting for approval. */
export type SessionStates = {
  busy: ReadonlySet<string>;
  done: ReadonlySet<string>;
  approval: ReadonlySet<string>;
};

type FolderSortable = ReturnType<typeof useSortable>;

function anyIn(sessions: SessionSummary[], ids: ReadonlySet<string>): boolean {
  return sessions.some((session) => ids.has(session.id));
}

export function FolderColorSwatches({
  colorIndex,
  customColor,
  onChange,
  onCustomChange,
}: {
  colorIndex: number | undefined;
  customColor: string | undefined;
  onChange: (index: number | null) => void;
  onCustomChange: (color: string) => void;
}) {
  const paletteColor =
    colorIndex != null ? TAB_GROUP_COLORS[colorIndex] : TAB_GROUP_COLORS[0];
  const pickerValue =
    customColor ?? normalizeHex(paletteColor ?? TAB_GROUP_COLORS[0]);
  return (
    <div className="px-1 py-1">
      <ColorSwatchRow
        colors={TAB_GROUP_COLORS}
        colorIndex={colorIndex}
        customColor={customColor}
        customPickerOpen
        customHighlighted={customColor != null}
        onPickIndex={(index) => onChange(index === 0 ? null : index)}
      />
      <ColorPickerPopover value={pickerValue} onChange={onCustomChange} />
    </div>
  );
}

/** Open: the group's icon, a chevron on hover. Folded: its icon (a folder by default), a chevron on hover. */
function FolderIcon({ expanded, groupIcon }: { expanded: boolean; groupIcon?: ReactNode }) {
  if (expanded && !groupIcon) return <ChevronDown className="size-3.5 text-content" strokeWidth={1.75} />;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <>
      <span className="group-hover:hidden group-focus-visible:hidden">
        {groupIcon ?? <Folder className="size-3.5 text-content" strokeWidth={1.75} />}
      </span>
      <Chevron
        className="hidden size-3.5 text-content group-hover:block group-focus-visible:block"
        strokeWidth={1.75}
      />
    </>
  );
}

/** A folded group says what its sessions are doing: waiting for approval, working, or done. */
function FolderStatus({ states }: { states: { needsApproval: boolean; busy: boolean; done: boolean } }) {
  if (states.needsApproval) return <CircleAlert className="size-3 text-amber-400" strokeWidth={1.75} />;
  if (states.busy) {
    return <TerminalSpinner className="inline-block w-3 select-none text-center text-[11px] leading-none text-accent" />;
  }
  if (states.done) return <Check className="size-3 text-emerald-400" strokeWidth={2.25} />;
  return null;
}

function folderRowTone(dropTarget: boolean, expanded: boolean): string {
  if (dropTarget) return "text-content";
  return expanded ? "text-content hover:bg-content/10" : "text-content/80 hover:bg-content/10 hover:text-content";
}

export function FolderRow({
  folder,
  sessions,
  expanded,
  dropTarget,
  busy,
  done,
  needsApproval,
  groupIcon,
  onPointerDown,
  onToggle,
  onContextMenu,
  onRename,
}: {
  folder: Pick<SessionFolder, "name" | "colorIndex" | "customColor">;
  sessions: SessionSummary[];
  expanded: boolean;
  dropTarget: boolean;
  busy: boolean;
  done: boolean;
  needsApproval: boolean;
  groupIcon?: ReactNode;
  onPointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onToggle: () => void;
  onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onRename?: () => void;
}) {
  const accent = folderAccent(folder.colorIndex, folder.customColor);
  return (
    <button
      type="button"
      title={folder.name}
      aria-expanded={expanded}
      data-tauri-drag-region="false"
      onPointerDown={onPointerDown}
      onClick={onToggle}
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (event.key === "F2" && onRename) {
          event.preventDefault();
          onRename();
        }
      }}
      className={`group relative flex w-full touch-none items-center gap-1.5 px-2 h-8 text-left ${
        expanded ? "rounded-md" : ""
      } ${folderRowTone(dropTarget, expanded)}`}
    >
      {dropTarget ? <div className="pointer-events-none absolute inset-0 rounded-md bg-accent/20" /> : null}
      <span
        className={`relative grid size-4 shrink-0 place-items-center ${accent ? "" : "text-content/50"}`}
        style={accent ? { color: accent } : undefined}
      >
        <FolderIcon expanded={expanded} groupIcon={groupIcon} />
      </span>
      <span className="relative min-w-0 flex-1 truncate text-[13px] font-semibold leading-snug text-content">
        {folder.name}
      </span>
      <span className="relative flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-content/45">
        {expanded ? null : <FolderStatus states={{ needsApproval, busy, done }} />}
        <span>{sessions.length}</span>
      </span>
    </button>
  );
}

/** The inline editor that replaces a folder's row while it is renamed: Enter or blur saves, Escape cancels. */
function FolderRenameRow({
  folder,
  memberCount,
  dropTarget,
  onCommit,
  onCancel,
}: {
  folder: SessionFolder;
  memberCount: number;
  dropTarget: boolean;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const [value, setValue] = useState(folder.name);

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

  return (
    <div
      className={`relative flex w-full items-center gap-1.5 px-2 py-1.5 ${
        dropTarget ? "" : "text-content"
      }`}
    >
      {dropTarget ? (
        <div className="pointer-events-none absolute inset-0 rounded-md bg-accent/20" />
      ) : null}
      <span className="relative grid size-4 shrink-0 place-items-center text-content/50">
        <ChevronDown className="size-3.5" strokeWidth={1.75} />
      </span>
      <input
        ref={inputRef}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            finish(true);
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            finish(false);
          }
        }}
        className="relative min-w-0 flex-1 rounded bg-content/10 px-2 py-0.5 text-[13px] font-semibold leading-snug text-content outline-none ring-1 ring-accent/40"
      />
      <span className="relative shrink-0 text-[11px] tabular-nums text-content/45">
        {memberCount}
      </span>
    </div>
  );
}

/** A group's sessions, as compact cards, while it is open. */
function GroupCards({ sessions, renderCard }: { sessions: SessionSummary[]; renderCard: (session: SessionSummary) => ReactNode }) {
  return (
    <ul className="flex flex-col gap-px p-1">
      {sessions.map((session) => (
        <li key={session.id}>{renderCard(session)}</li>
      ))}
    </ul>
  );
}

/**
 * Pinned or Reminders: a group that folds, never a drop target. While a
 * search narrows the list it stays open and cannot be folded.
 */
export function SessionGroupEntry({
  kind,
  sessions,
  collapsed,
  beforeUngrouped,
  searchNarrowed,
  states,
  renderCard,
  onToggleCollapsed,
}: {
  kind: "pinned" | "reminders";
  sessions: SessionSummary[];
  collapsed: boolean;
  beforeUngrouped: boolean;
  searchNarrowed: boolean;
  states: SessionStates;
  renderCard: (session: SessionSummary) => ReactNode;
  onToggleCollapsed: (collapsed: boolean) => void;
}) {
  const isReminders = kind === "reminders";
  const expanded = searchNarrowed || !collapsed;
  return (
    <li
      data-pinned-sessions={isReminders ? undefined : ""}
      data-reminder-sessions={isReminders ? "" : undefined}
      className={`relative ${expanded || beforeUngrouped ? "mb-1.5" : ""}`}
    >
      <div className="overflow-hidden rounded-md bg-content/5">
        <FolderRow
          folder={isReminders ? { name: "Reminders", customColor: REMINDERS_COLOR } : { name: "Pinned" }}
          sessions={sessions}
          expanded={expanded}
          dropTarget={false}
          busy={anyIn(sessions, states.busy)}
          done={anyIn(sessions, states.done)}
          needsApproval={anyIn(sessions, states.approval)}
          groupIcon={
            isReminders ? (
              <Clock className="size-3.5" strokeWidth={1.75} />
            ) : (
              <Pin className="size-3.5 text-content" strokeWidth={1.75} />
            )
          }
          onToggle={() => {
            if (searchNarrowed) return;
            onToggleCollapsed(!collapsed);
          }}
        />
        {expanded ? <GroupCards sessions={sessions} renderCard={renderCard} /> : null}
      </div>
    </li>
  );
}

/** What a folder entry can do: rename, fold, open its menu, take a new session. */
export type FolderEntryActions = {
  onRename: (name: string) => void;
  onCancelRename: () => void;
  onStartRename: () => void;
  onToggleCollapsed: () => void;
  onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  /** Absent when the sidebar cannot start a session. */
  onNewSession?: () => void;
};

/** The accent line where a dragged folder would land: above it when moving up, below when moving down. */
function folderDropEdge(sortable: FolderSortable, index: number): "start" | "end" | null {
  const { draggingId, toIndex, fromIndex } = sortable;
  if (!draggingId || toIndex !== index || fromIndex === null) return null;
  if (toIndex < fromIndex) return "start";
  return toIndex > fromIndex ? "end" : null;
}

function NewSessionInFolder({ onNew }: { onNew: () => void }) {
  return (
    <div className="border-t border-stroke p-1">
      <button
        type="button"
        data-no-drag
        data-tauri-drag-region="false"
        title="New session"
        aria-label="New session"
        onClick={onNew}
        className="relative flex w-full items-center gap-1 rounded-md border border-transparent px-2.5 py-1.5 text-left text-content/45 hover:bg-content/10 hover:text-content"
      >
        <Plus className="size-3 shrink-0" strokeWidth={1.75} />
        <span className="text-[13px] font-semibold leading-snug">New session</span>
      </button>
    </div>
  );
}

/** One of the owner's folders: drag to reorder, fold, rename, recolour, and a new session inside it. */
export function SessionFolderEntry({
  folder,
  sessions,
  index,
  beforeUngrouped,
  searchNarrowed,
  renaming,
  dropTarget,
  states,
  sortable,
  renderCard,
  actions,
}: {
  folder: SessionFolder;
  sessions: SessionSummary[];
  /** The folder's place among the shown folders, for its drop line. */
  index: number;
  beforeUngrouped: boolean;
  searchNarrowed: boolean;
  renaming: boolean;
  dropTarget: boolean;
  states: SessionStates;
  sortable: FolderSortable;
  renderCard: (session: SessionSummary) => ReactNode;
  actions: FolderEntryActions;
}) {
  const expanded = searchNarrowed || !folder.collapsed;
  const shellFill = folderShellFill(folder.colorIndex, folder.customColor);
  const dropEdge = folderDropEdge(sortable, index);
  return (
    <li
      ref={(el) => sortable.setItemRef(folder.id, el)}
      data-session-folder={folder.id}
      className={`relative ${expanded || beforeUngrouped ? "mb-1.5" : ""} ${
        sortable.draggingId === folder.id ? "opacity-40" : ""
      }`}
    >
      {dropEdge === "start" ? (
        <div className="pointer-events-none absolute inset-x-1 top-0 z-20 h-0.5 rounded-full bg-accent" />
      ) : null}
      {dropEdge === "end" ? (
        <div className="pointer-events-none absolute inset-x-1 bottom-0 z-20 h-0.5 rounded-full bg-accent" />
      ) : null}
      <div
        className={`overflow-hidden rounded-md ${shellFill ? "" : "bg-content/5"}`}
        style={shellFill ? { background: shellFill } : undefined}
      >
        {renaming ? (
          <FolderRenameRow
            folder={folder}
            memberCount={sessions.length}
            dropTarget={dropTarget}
            onCommit={actions.onRename}
            onCancel={actions.onCancelRename}
          />
        ) : (
          <FolderRow
            folder={folder}
            sessions={sessions}
            expanded={expanded}
            dropTarget={dropTarget}
            busy={anyIn(sessions, states.busy)}
            done={anyIn(sessions, states.done)}
            needsApproval={anyIn(sessions, states.approval)}
            onPointerDown={(event) => sortable.onItemPointerDown(folder.id, event)}
            onToggle={() => {
              if (sortable.consumeClick() || searchNarrowed) return;
              actions.onToggleCollapsed();
            }}
            onContextMenu={actions.onContextMenu}
            onRename={actions.onStartRename}
          />
        )}
        {expanded ? (
          <>
            <GroupCards sessions={sessions} renderCard={renderCard} />
            {actions.onNewSession ? <NewSessionInFolder onNew={actions.onNewSession} /> : null}
          </>
        ) : null}
      </div>
    </li>
  );
}
