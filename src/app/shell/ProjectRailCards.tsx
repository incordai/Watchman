// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  BellOff,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
} from "../../shared/ui/icons";
import type { MouseEvent, KeyboardEvent, PointerEvent } from "react";
import { useProjectDiffStats } from "../../features/source-control/hooks/useProjectDiffStats";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import type { useTabGroupLogos } from "../../features/projects/hooks/useTabGroupLogos";
import { basename, type GitDiffStats } from "../../platform/tauri/fs";
import { formatInteger } from "../../shared/lib/numbers";
import { pathKey, projectKey, projectName } from "../../shared/lib/paths";
import { sameProjectPath, type RecentProject } from "../../features/projects/model/recents";
import {
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../features/workspace/model/tabGroups";
import { projectGroupColor, type ProjectGroup } from "../../features/projects/model/projectGroups";
import { ProjectLogoIcon } from "../../features/projects/ui/ProjectLogoIcon";
import { ProjectMascot } from "../../features/projects/ui/ProjectMascot";
import { Shimmer } from "../../shared/ui/Shimmer";

/*
 * The project rail's lists (`ProjectRail.tsx` RailProjects): the Pinned and
 * Others sections, collapsible project groups, and one card per project with
 * its logo or mascot, name, uncommitted changes, mute mark, menu and pin.
 */

export type SortableHandle = ReturnType<typeof useAnimatedReorder>;

/** What every card in the rail shares: how it looks, what is selected, and what it does. */
export type RailCardShared = {
  muteStatuses: ReadonlyMap<string, string | null>;
  cwd: string;
  busy: Set<string>;
  statsEnabled: boolean;
  /** Another page is open, so no project shows as selected. */
  searchActive: boolean;
  onSelect: (path: string) => void;
  onTogglePin: (path: string) => void;
  onContextMenu: (path: string, event: MouseEvent<HTMLElement>) => void;
  onOpenMenu: (path: string, x: number, y: number) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupLogos: ReturnType<typeof useTabGroupLogos>;
  groupMascots: Record<string, string>;
};

const nameClassName = "min-w-0 flex-1 truncate text-sm font-medium leading-tight";

function isBusyPath(path: string, busy: Set<string>): boolean {
  for (const other of busy) {
    if (sameProjectPath(path, other)) return true;
  }
  return false;
}

function CardList({
  items,
  shared,
  pinned,
  sortable,
}: {
  items: RecentProject[];
  shared: RailCardShared;
  pinned: boolean;
  sortable: SortableHandle;
}) {
  return (
    <>
      {items.map((item) => (
        <ProjectCard key={item.path} item={item} shared={shared} pinned={pinned} sortable={sortable} />
      ))}
    </>
  );
}

export function ProjectSection({
  label,
  items,
  emptyLabel,
  onAdd,
  sortable,
  pinned,
  shared,
}: {
  /** A small label over the rows ("Pinned"); none for the plain project list under the Projects header. */
  label?: string;
  items: RecentProject[];
  emptyLabel?: string;
  onAdd?: () => void;
  sortable: SortableHandle;
  pinned: boolean;
  shared: RailCardShared;
}) {
  return (
    <div className="shrink-0" data-rail-section={pinned ? "pinned" : "others"}>
      {label ? <ProjectSectionHeader label={label} onAdd={onAdd} /> : null}
      {items.length === 0 && emptyLabel ? (
        <p className="px-2 pb-1 text-[11px] leading-tight text-content/40">
          {emptyLabel}
        </p>
      ) : null}
      <div className="flex flex-col gap-px">
        <CardList items={items} shared={shared} pinned={pinned} sortable={sortable} />
      </div>
    </div>
  );
}

const sectionButtonClass =
  "grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content";

export function ProjectSectionHeader({
  label,
  onAdd,
  onAddGroup,
}: {
  label: string;
  onAdd?: () => void;
  onAddGroup?: (x: number, y: number) => void;
}) {
  return (
    <div data-rail-label={label} className="flex items-center gap-1 px-1 pb-1 pt-1.5">
      <span className="min-w-0 flex-1 truncate px-1 text-xs text-content/40">
        {label}
      </span>
      {onAddGroup ? (
        <button
          type="button"
          title="New project group"
          aria-label="New project group"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            onAddGroup(rect.left, rect.bottom);
          }}
          className={sectionButtonClass}
        >
          <FolderPlus className="size-3.5" strokeWidth={1.75} />
        </button>
      ) : null}
      {onAdd ? (
        <button type="button" title="Open project" aria-label="Open project" onClick={onAdd} className={sectionButtonClass}>
          <Plus className="size-3.5" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}

/** A group's mark: its mascot while folded (a chevron on hover), a chevron while open. */
function GroupMark({ group }: { group: ProjectGroup }) {
  if (!group.collapsed) return <ChevronDown data-group-chevron className="size-3.5" strokeWidth={1.75} />;
  return (
    <>
      <span
        data-group-mascot
        className="grid size-4 place-items-center group-hover:hidden group-has-[button:focus-visible]:hidden"
      >
        <ProjectMascot project={group.id} color={projectGroupColor(group)} name={group.mascot ?? null} className="size-3" />
      </span>
      <ChevronRight
        data-group-chevron
        className="hidden size-3.5 group-hover:block group-has-[button:focus-visible]:block"
        strokeWidth={1.75}
      />
    </>
  );
}

const optionsButtonClass =
  "absolute right-1 top-1/2 hidden size-6 -translate-y-1/2 place-items-center rounded-md text-content/55 hover:bg-content/8 hover:text-content group-hover:grid group-has-[button:focus-visible]:grid";

/** A group's header row: folds the group, drags it to reorder, and opens its menu. */
function GroupHeader({
  group,
  count,
  groupSortable,
  onToggleCollapsed,
  onOpenGroupMenu,
}: {
  group: ProjectGroup;
  count: number;
  groupSortable: SortableHandle;
  onToggleCollapsed: () => void;
  onOpenGroupMenu: (x: number, y: number) => void;
}) {
  const countLabel = `${count} ${count === 1 ? "project" : "projects"}`;
  const openMenu = (target: HTMLElement, x?: number, y?: number) => {
    const rect = target.getBoundingClientRect();
    onOpenGroupMenu(x ?? rect.left, y ?? rect.bottom);
  };
  return (
    <div
      className="project-reorder-item group relative flex h-8 touch-none items-stretch rounded-md px-2 opacity-65 cursor-default"
      onPointerDown={(event) => groupSortable.onItemPointerDown(group.id, event)}
      onContextMenu={(event) => {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLButtonElement>("button")?.focus();
        openMenu(event.currentTarget, event.clientX, event.clientY);
      }}
    >
      <button
        type="button"
        aria-expanded={!group.collapsed}
        aria-label={`${group.name}, ${countLabel}`}
        title={`${group.name} · ${countLabel}`}
        onClick={() => {
          if (groupSortable.consumeClick()) return;
          onToggleCollapsed();
        }}
        className="flex min-w-0 flex-1 cursor-default items-center gap-2 text-left transition-[padding] duration-150 motion-reduce:transition-none group-hover:pr-6 group-has-[button:focus-visible]:pr-6"
      >
        <div className="grid size-4 shrink-0 place-items-center">
          <GroupMark group={group} />
        </div>
        <span className={nameClassName}>{group.name}</span>
      </button>
      <button
        type="button"
        data-no-drag
        title="Group options"
        aria-label={`${group.name} group options`}
        aria-haspopup="menu"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          openMenu(event.currentTarget);
        }}
        className={optionsButtonClass}
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** One collapsible group in the rail; its header row is the drag handle for reordering groups. */
export function ProjectGroupSection({
  group,
  groupSortable,
  items,
  shared,
  onReorder,
  onToggleCollapsed,
  onOpenGroupMenu,
}: {
  group: ProjectGroup;
  groupSortable: SortableHandle;
  items: RecentProject[];
  shared: RailCardShared;
  onReorder: (ids: string[]) => void;
  onToggleCollapsed: () => void;
  onOpenGroupMenu: (x: number, y: number) => void;
}) {
  const sortable = useAnimatedReorder(items.map((item) => item.path), onReorder, "y");
  const expanded = !group.collapsed;
  return (
    <div
      ref={(el) => groupSortable.setItemRef(group.id, el)}
      className={`reorder-item relative shrink-0 overflow-hidden rounded-md ${expanded ? "mb-1.5 bg-content/5" : ""}`}
      data-project-group={group.id}
      role="group"
      aria-label={group.name}
    >
      <GroupHeader
        group={group}
        count={items.length}
        groupSortable={groupSortable}
        onToggleCollapsed={onToggleCollapsed}
        onOpenGroupMenu={onOpenGroupMenu}
      />
      {expanded ? (
        <div data-project-group-items className="flex flex-col gap-px p-1">
          <CardList items={items} shared={shared} pinned={false} sortable={sortable} />
        </div>
      ) : null}
    </div>
  );
}

/** A project's name, logo, mascot and colour, as the owner set them for its group. */
function projectLook(path: string, shared: RailCardShared) {
  const key = projectKey(path);
  const seed = projectName(path);
  return {
    seed,
    name: resolveTabGroupLabel(key, shared.groupLabels, basename(path)),
    logoPath: resolveTabGroupLogo(key, shared.groupLogos),
    color: resolveTabGroupColor(key, shared.groupColors, shared.groupCustomColors, seed),
    mascot: resolveTabGroupMascot(key, shared.groupMascots),
  };
}

function fromNoDrag(target: EventTarget | null): boolean {
  return Boolean((target as HTMLElement | null)?.closest("[data-no-drag]"));
}

function opensMenuKey(event: KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

/** The card's own events: drag to reorder, click to open, menu by right-click or key. */
function cardHandlers(path: string, sortable: SortableHandle, shared: RailCardShared) {
  return {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || fromNoDrag(event.target)) return;
      sortable.onItemPointerDown(path, event);
    },
    onClick: (event: MouseEvent<HTMLDivElement>) => {
      if (fromNoDrag(event.target) || sortable.consumeClick()) return;
      shared.onSelect(path);
    },
    onContextMenu: (event: MouseEvent<HTMLDivElement>) => shared.onContextMenu(path, event),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (!opensMenuKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      shared.onOpenMenu(path, rect.left, rect.bottom);
    },
  };
}

function diffCounts(stats: GitDiffStats | null) {
  return { files: stats?.files ?? 0, additions: stats?.additions ?? 0, deletions: stats?.deletions ?? 0 };
}

/** The card's face: logo or mascot, name (shimmering while an agent works), changes and mute mark. */
function ProjectCardFace({
  item,
  busy,
  muteStatus,
  stats,
  selected,
  shared,
}: {
  item: RecentProject;
  busy: boolean;
  muteStatus?: string;
  stats: GitDiffStats | null;
  selected: boolean;
  shared: RailCardShared;
}) {
  const look = projectLook(item.path, shared);
  const { files, additions, deletions } = diffCounts(stats);
  const cardTitle = projectCardTitle(item.path, look.name, stats, busy);
  const cardAriaLabel = projectCardAriaLabel(look.name, stats, busy);
  return (
    <button
      type="button"
      title={muteStatus ? `${cardTitle}\n${muteStatus}` : cardTitle}
      aria-label={muteStatus ? `${cardAriaLabel}, ${muteStatus}` : cardAriaLabel}
      aria-current={selected ? "true" : undefined}
      className="flex min-w-0 flex-1 cursor-default items-center gap-2 text-left transition-[padding] duration-150 motion-reduce:transition-none group-hover:pr-6 group-has-[button:focus-visible]:pr-6"
    >
      <div className="project-card-logo grid size-4 shrink-0 place-items-center transition-opacity group-hover:opacity-0">
        {look.logoPath && !busy ? (
          <ProjectLogoIcon path={look.logoPath} className="size-4 rounded-sm" imageClassName="size-4" />
        ) : (
          <ProjectMascot project={look.seed} color={look.color} name={look.mascot} className="size-3" active={busy} />
        )}
      </div>
      {busy ? (
        <Shimmer as="span" duration={1.4} className={nameClassName}>
          {look.name}
        </Shimmer>
      ) : (
        <span className={nameClassName}>{look.name}</span>
      )}
      {files > 0 || additions > 0 || deletions > 0 ? (
        <span className="project-card-stats shrink-0 group-hover:hidden group-has-[button:focus-visible]:hidden">
          <ProjectDiffStat additions={additions} deletions={deletions} />
        </span>
      ) : null}
      {muteStatus ? (
        <span role="img" aria-label={muteStatus} title={muteStatus} className="grid size-4 shrink-0 place-items-center text-amber-400">
          <BellOff className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </span>
      ) : null}
    </button>
  );
}

function ProjectCard({
  item,
  shared,
  pinned,
  sortable,
}: {
  item: RecentProject;
  shared: RailCardShared;
  pinned: boolean;
  sortable: SortableHandle;
}) {
  const selected = !shared.searchActive && sameProjectPath(item.path, shared.cwd);
  const busy = isBusyPath(item.path, shared.busy);
  const muteStatus = shared.muteStatuses.get(pathKey(item.path)) ?? undefined;
  const stats = useProjectDiffStats(item.path, shared.statsEnabled && Boolean(item.path) && item.path !== "~");
  const pinLabel = pinned ? "Unpin project" : "Pin project";

  return (
    <div
      ref={(el) => sortable.setItemRef(item.path, el)}
      data-project-path={item.path}
      data-selected={selected || undefined}
      className={`reorder-item project-reorder-item group relative flex touch-none items-stretch rounded-md px-2 h-8 ${
        selected ? "bg-selection-strong text-content" : "opacity-65"
      } cursor-default`}
      {...cardHandlers(item.path, sortable, shared)}
    >
      <ProjectCardFace item={item} busy={busy} muteStatus={muteStatus} stats={stats} selected={selected} shared={shared} />
      <button
        type="button"
        data-no-drag
        title="Project options"
        aria-label="Project options"
        aria-haspopup="menu"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          const byKey = event.detail === 0;
          shared.onOpenMenu(item.path, byKey ? rect.left : event.clientX, byKey ? rect.bottom : event.clientY);
        }}
        className={optionsButtonClass}
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </button>
      <button
        type="button"
        data-no-drag
        title={pinLabel}
        aria-label={pinLabel}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          shared.onTogglePin(item.path);
        }}
        className="absolute left-2 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded-sm text-content/55 opacity-0 pointer-events-none transition-opacity hover:text-content group-hover:pointer-events-auto group-hover:opacity-100"
      >
        {pinned ? <PinOff className="size-3.5" strokeWidth={1.75} /> : <Pin className="size-3.5" strokeWidth={1.75} />}
      </button>
    </div>
  );
}

function ProjectDiffStat({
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
      className="flex shrink-0 items-center gap-1 font-sans text-[11px] font-semibold tabular-nums"
    >
      {additions > 0 ? (
        <span className="text-emerald-400">+{formatInteger(additions)}</span>
      ) : null}
      {deletions > 0 ? (
        <span className="text-red-400">-{formatInteger(deletions)}</span>
      ) : null}
    </span>
  );
}

function filesChanged(files: number): string {
  return `${files} ${files === 1 ? "file" : "files"} changed`;
}

function projectCardTitle(
  path: string,
  name: string,
  stats: GitDiffStats | null,
  busy: boolean,
): string {
  const parts = [name, path];
  if (busy) parts.push("Working");
  const { files, additions, deletions } = diffCounts(stats);
  if (files > 0 || additions > 0 || deletions > 0) {
    parts.push(
      [
        files > 0 ? filesChanged(files) : "",
        additions > 0 ? `+${formatInteger(additions)}` : "",
        deletions > 0 ? `-${formatInteger(deletions)}` : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  return parts.join("\n");
}

function projectCardAriaLabel(
  name: string,
  stats: GitDiffStats | null,
  busy: boolean,
): string {
  const parts = [name];
  if (busy) parts.push("working");
  const { files, additions, deletions } = diffCounts(stats);
  if (files > 0) parts.push(filesChanged(files));
  if (additions > 0) parts.push(`+${formatInteger(additions)}`);
  if (deletions > 0) parts.push(`-${formatInteger(deletions)}`);
  return parts.join(", ");
}
