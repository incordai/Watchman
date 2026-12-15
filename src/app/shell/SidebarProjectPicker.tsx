// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  Bot,
  Brain,
  Building,
  Globe,
  Inbox,
  MessageSquare,
  Palette,
  Plus,
  Search,
  StickyNote,
  Zap,
} from "../../shared/ui/icons";
import type { ComponentProps } from "react";
import { MOD } from "../../platform/tauri/platform";
import type { RecentProject } from "../../features/projects/model/recents";
import { SearchableProjectPicker } from "../../features/projects/ui/SearchableProjectPicker";
import { IconButton } from "./TitleBar";
import { useProjectMenu } from "./useProjectMenu";
import { useInboxNotificationMenu } from "./CompactProjectRail";
import { PhoneRailMenus } from "../mobile/PhoneRailMenus";

/*
 * The session sidebar's top row while the project rail is closed and not
 * folded to its strip (`Sidebar.tsx`): the project picker, then New tab,
 * Search, Inbox and the pages as icons. On a phone the icons get their own line
 * and the project, agents and companies menus go below it (`PhoneRailMenus`).
 */

type RemoveProject = (path: string, options: { purgeData: boolean }) => void;

/** Project picker whose rows open the shared project context menu. */
function SearchableProjectPickerWithMenu({
  onRemoveProject,
  onOpenNotificationSettings,
  ...pickerProps
}: Omit<ComponentProps<typeof SearchableProjectPicker>, "onProjectContextMenu" | "projectMenuActive"> & {
  onRemoveProject?: RemoveProject;
  onOpenNotificationSettings?: (projectPath?: string) => void;
}) {
  const projectMenu = useProjectMenu({ onRemoveProject, onOpenNotificationSettings });
  return (
    <>
      <SearchableProjectPicker
        {...pickerProps}
        onProjectContextMenu={projectMenu.open}
        projectMenuActive={projectMenu.isActive}
      />
      {projectMenu.element}
    </>
  );
}

export type SidebarProjectPickerProps = {
  cwd: string;
  recents: RecentProject[];
  busy: boolean;
  /** On a phone: the icons get their own line and the menus go below it (`PhoneRailMenus`). */
  phoneMenus?: Omit<ComponentProps<typeof PhoneRailMenus>, "project">;
  onSelectProject: (path: string) => void;
  onOpenProject?: () => void;
  /** Starts a new project (`App.tsx` onNewProject). */
  onNewProject?: () => void;
  onRemoveProject?: RemoveProject;
  onNew?: () => string | void;
  onSearch?: () => void;
  onOpenInbox?: () => void;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onOpenNotes?: () => void;
  onOpenAutomations?: () => void;
  onOpenMemory?: () => void;
  onOpenNetwork?: () => void;
  onOpenChat?: () => void;
  onOpenDesign?: () => void;
  onOpenAgents?: () => void;
  onOpenCompany?: () => void;
  searchActive?: boolean;
  inboxActive?: boolean;
  notesActive?: boolean;
  automationsActive?: boolean;
  memoryActive?: boolean;
  networkActive?: boolean;
  chatActive?: boolean;
  designActive?: boolean;
  agentsActive?: boolean;
  companyActive?: boolean;
  inboxUnseen?: boolean;
};

/** The pages after Inbox, each shown only when the sidebar was given it. */
function pageButtons(p: SidebarProjectPickerProps) {
  return [
    { label: "Notes", icon: StickyNote, open: p.onOpenNotes, active: p.notesActive ?? false },
    { label: "Automations", icon: Zap, open: p.onOpenAutomations, active: p.automationsActive ?? false },
    { label: "Memory", icon: Brain, open: p.onOpenMemory, active: p.memoryActive ?? false },
    { label: "Network", icon: Globe, open: p.onOpenNetwork, active: p.networkActive ?? false },
    { label: "Chat", icon: MessageSquare, open: p.onOpenChat, active: p.chatActive ?? false },
    { label: "Design", icon: Palette, open: p.onOpenDesign, active: p.designActive ?? false },
    { label: "Agents", icon: Bot, open: p.onOpenAgents, active: p.agentsActive ?? false },
    { label: "Company", icon: Building, open: p.onOpenCompany, active: p.companyActive ?? false },
  ].flatMap((page) => (page.open ? [{ ...page, open: page.open }] : []));
}

function InboxButton({ p, onOpenMenu }: { p: SidebarProjectPickerProps; onOpenMenu: (x: number, y: number) => void }) {
  if (!p.onOpenInbox) return null;
  return (
    <IconButton
      label={p.inboxUnseen ? "Inbox, new items" : "Inbox"}
      active={p.inboxActive ?? false}
      onClick={p.onOpenInbox}
      onOpenContextMenu={onOpenMenu}
    >
      <span className="relative">
        <Inbox className="size-3.5" strokeWidth={1.75} />
        {p.inboxUnseen ? (
          <span aria-hidden className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-accent" />
        ) : null}
      </span>
    </IconButton>
  );
}

export function SidebarProjectPicker(p: SidebarProjectPickerProps) {
  const inboxMenu = useInboxNotificationMenu(p.recents, p.cwd, p.onOpenNotificationSettings);
  const phone = Boolean(p.phoneMenus);
  const picker = (
    <SearchableProjectPickerWithMenu
      cwd={p.cwd}
      recents={p.recents}
      busy={p.busy}
      className="flex-1"
      onSelectProject={p.onSelectProject}
      onOpenProject={p.onOpenProject}
      onNewProject={p.onNewProject}
      onRemoveProject={p.onRemoveProject}
      onOpenNotificationSettings={p.onOpenNotificationSettings}
    />
  );
  return (
    <>
      <div
        className={`flex items-center gap-0.5 border-b border-stroke px-2 ${phone ? "h-10 justify-between" : "h-9"}`}
        data-tauri-drag-region="deep"
      >
        {phone ? null : picker}
        <div className={phone ? "flex w-full items-center justify-between" : "ml-auto flex items-center"}>
          {p.onNew ? (
            <IconButton label={`New tab (${MOD}T)`} onClick={p.onNew}>
              <Plus className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ) : null}
          {p.onSearch ? (
            <IconButton label={`Search (${MOD}K)`} active={p.searchActive ?? false} onClick={p.onSearch}>
              <Search className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ) : null}
          <InboxButton p={p} onOpenMenu={inboxMenu.open} />
          {pageButtons(p).map(({ label, icon: Icon, open, active }) => (
            <IconButton key={label} label={label} active={active} onClick={open}>
              <Icon className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ))}
        </div>
        {inboxMenu.element}
      </div>
      {p.phoneMenus ? <PhoneRailMenus project={picker} {...p.phoneMenus} /> : null}
    </>
  );
}
