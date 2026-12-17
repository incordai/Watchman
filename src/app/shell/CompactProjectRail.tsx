// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { IncordMark } from "../../shared/ui/IncordLogo";
import { useThemeSwitch } from "./ThemeSwitch";
import {
  Brain,
  Building,
  Bot,
  Folder,
  Globe,
  Inbox,
  MessageSquare,
  Palette,
  PanelLeft,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  Zap,
} from "../../shared/ui/icons";
import { openSpatialHud } from "../../features/spatial/model/spatialHudCatalog";
import { useRef, useState } from "react";
import { MOD } from "../../platform/tauri/platform";
import { collectRailProjects, type RecentProject } from "../../features/projects/model/recents";
import { InboxNotificationMenu } from "../../features/inbox/ui/InboxNotificationMenu";
import { useRailTooltip } from "./RailTooltip";

/*
 * The collapsed rail (`Sidebar.tsx`, while the full ProjectRail.tsx is
 * folded): the same menu as the full one, as icons, under Incord's turbine,
 * with the light/dark switch above Settings. Nothing about a project: that
 * stays in the second panel, as it does with the full rail open.
 */

export type CompactRailProps = {
  cwd: string;
  recents: RecentProject[];
  inboxUnseen: boolean;
  onSearch?: () => void;
  searchActive: boolean;
  onOpenInbox?: () => void;
  inboxActive: boolean;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onOpenNotes?: () => void;
  notesActive: boolean;
  onOpenAutomations?: () => void;
  automationsActive: boolean;
  onOpenMemory?: () => void;
  memoryActive: boolean;
  onOpenNetwork?: () => void;
  onOpenChat?: () => void;
  onOpenDesign?: () => void;
  onOpenAgents?: () => void;
  onOpenCompany?: () => void;
  networkActive: boolean;
  chatActive: boolean;
  designActive?: boolean;
  agentsActive?: boolean;
  companyActive?: boolean;
  onOpenSettings?: () => void;
  onTogglePanel?: () => void;
  /** A page's icon while it is open goes back from it instead. */
  onLeaveActive?: () => void;
  titleBarAbove: boolean;
};

/** A compact-rail button; its instant tooltip is drawn by `RailTooltip.tsx`. */
export function CompactRailAction({
  label,
  shortcut,
  tooltip = true,
  tipLabel = label,
  diff,
  icon: Icon,
  tab = false,
  active = false,
  dot = false,
  onClick,
  onOpenContextMenu,
}: {
  label: string;
  shortcut?: string;
  tooltip?: boolean;
  /** The tooltip's name, when the accessible label carries more. */
  tipLabel?: string;
  /** Coloured +n -n beside the tooltip's name. */
  diff?: { additions: number; deletions: number };
  icon: typeof PanelLeft;
  tab?: boolean;
  active?: boolean;
  dot?: boolean;
  onClick?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
}) {
  return (
    <button
      type="button"
      role={tab ? "tab" : undefined}
      data-rail-tip={tooltip ? tipLabel : undefined}
      data-rail-tip-detail={tooltip ? shortcut : undefined}
      data-rail-tip-additions={tooltip && diff?.additions ? diff.additions : undefined}
      data-rail-tip-deletions={tooltip && diff?.deletions ? diff.deletions : undefined}
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      aria-selected={tab ? active : undefined}
      aria-pressed={tab ? undefined : active}
      disabled={!onClick}
      onClick={onClick}
      onContextMenu={
        onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus();
              onOpenContextMenu(event.clientX, event.clientY);
            }
          : undefined
      }
      onKeyDown={
        onOpenContextMenu
          ? (event) => {
              if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenContextMenu(rect.right, rect.top);
            }
          : undefined
      }
      className={`relative grid size-8 shrink-0 place-items-center rounded-md active:scale-[0.97] ${
        active ? "bg-selection text-content" : "text-content/50 hover:bg-content/10 hover:text-content"
      } disabled:cursor-default disabled:opacity-35`}
    >
      <Icon className={`size-4 ${dot ? "compact-rail-icon-with-dot" : ""}`} strokeWidth={1.75} />
      {dot ? <span aria-hidden className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-accent" /> : null}
    </button>
  );
}

/**
 * The Inbox icon's notification menu (right-click, the menu key or Shift+F10),
 * returning focus to what opened it. Also used by the sidebar's project picker.
 */
export function useInboxNotificationMenu(
  recents: RecentProject[],
  cwd: string,
  onOpenNotificationSettings?: (projectPath?: string) => void,
) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const open = (x: number, y: number) => {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAt({ x, y });
  };
  const element = at ? (
    <InboxNotificationMenu
      {...at}
      projectPaths={[...collectRailProjects(recents, cwd).keys()]}
      onOpenSettings={onOpenNotificationSettings}
      onClose={() => {
        setAt(null);
        trigger.current?.focus();
      }}
    />
  ) : null;
  return { open, element };
}

/** The optional pages, each shown only when the app offers it, in the full rail's order. */
function pageActions(p: CompactRailProps) {
  return [
    { label: "Notes", icon: StickyNote, open: p.onOpenNotes, active: p.notesActive, optional: true },
    { label: "Automations", icon: Zap, open: p.onOpenAutomations, active: p.automationsActive, optional: false },
    { label: "Memory", icon: Brain, open: p.onOpenMemory, active: p.memoryActive, optional: true },
    { label: "Network", icon: Globe, open: p.onOpenNetwork, active: p.networkActive, optional: true },
    { label: "Chat", icon: MessageSquare, open: p.onOpenChat, active: p.chatActive, optional: true },
    { label: "Design", icon: Palette, open: p.onOpenDesign, active: Boolean(p.designActive), optional: true },
    { label: "Agents", icon: Bot, open: p.onOpenAgents, active: Boolean(p.agentsActive), optional: true },
    { label: "Company", icon: Building, open: p.onOpenCompany, active: Boolean(p.companyActive), optional: true },
  ].filter((page) => !page.optional || page.open);
}

export function CompactProjectRail(p: CompactRailProps) {
  const inboxMenu = useInboxNotificationMenu(p.recents, p.cwd, p.onOpenNotificationSettings);
  const action = (active: boolean, open?: () => void) => (active && p.onLeaveActive ? p.onLeaveActive : open);
  const railTooltip = useRailTooltip();
  const theme = useThemeSwitch();

  return (
    <nav
      aria-label="Project shortcuts"
      data-compact-project-rail
      {...railTooltip.handlers}
      className="sidebar-glass relative flex h-full w-12 shrink-0 flex-col items-center"
    >
      {p.titleBarAbove ? null : <div className="h-10 w-full shrink-0 border-b border-stroke" data-tauri-drag-region="deep" />}
      <span
        aria-hidden
        data-compact-rail-divider
        className={`pointer-events-none absolute bottom-0 right-0 w-px bg-stroke ${p.titleBarAbove ? "top-0" : "top-10"}`}
      />
      {/* Scrolls when the window is too short for them all (the owner, 2026-11-04:
          the icons ran off the bottom), with Settings still in view below. */}
      <div
        data-compact-rail-actions
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto overflow-x-hidden overscroll-contain py-1.5"
      >
        {/* Incord's turbine, as at the top of the full rail (ProjectRail.tsx), spinning while hovered. */}
        <span className="group/logo grid size-8 place-items-center text-content" aria-label="Incord" role="img">
          <IncordMark className="size-6 text-logo group-hover/logo:animate-spin group-hover/logo:[animation-duration:1.4s] motion-reduce:animate-none" />
        </span>
        <CompactRailAction label="Expand projects" tooltip={false} icon={PanelLeft} onClick={p.onTogglePanel} />
        <CompactRailAction
          label="Search"
          shortcut={`${MOD}K`}
          icon={Search}
          active={p.searchActive}
          onClick={action(p.searchActive, p.onSearch)}
        />
        <CompactRailAction
          label={p.inboxUnseen ? "Inbox, new items" : "Inbox"}
          icon={Inbox}
          active={p.inboxActive}
          dot={p.inboxUnseen}
          onClick={action(p.inboxActive, p.onOpenInbox)}
          onOpenContextMenu={inboxMenu.open}
        />
        {pageActions(p).map((page) => (
          <CompactRailAction
            key={page.label}
            label={page.label}
            icon={page.icon}
            active={page.active}
            onClick={action(page.active, page.open)}
          />
        ))}
        {/* The full rail's project list, which needs its width: opens the rail. */}
        <span aria-hidden className="my-0.5 h-px w-5 bg-stroke" />
        <CompactRailAction label="Projects" icon={Folder} onClick={p.onTogglePanel} />
      </div>
      <div className="flex w-full shrink-0 flex-col items-center gap-1 py-1.5">
        {/* Light or dark, just above Settings while the rail is folded (the
            owner, 2026-10-26), drawn as one of the rail's own buttons; the
            full rail has it beside its logo (ProjectRail.tsx). */}
        <CompactRailAction label={theme.label} icon={theme.icon} onClick={theme.toggle} />
        <CompactRailAction label="Air Menu" shortcut={`${MOD}⇧G`} icon={Sparkles} onClick={() => openSpatialHud()} />
        <CompactRailAction label="Settings" shortcut={`${MOD},`} tooltip={false} icon={Settings} onClick={p.onOpenSettings} />
      </div>
      {inboxMenu.element}
      {railTooltip.tooltip}
    </nav>
  );
}
