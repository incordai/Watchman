// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  Inbox,
  Plus,
  Search,
  Settings,
  Zap,
  Brain,
  Globe,
  MessageSquare,
  Palette,
  Folder,
  Sparkles,
} from "../../shared/ui/icons";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";

/** The collapsed strip's width (`w-12`, Sidebar.tsx `CompactProjectRail`): where the rail slides out from. */
const RAIL_STRIP_PX = 48;
import { useDragResize } from "../../shared/hooks/useDragResize";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import { useTabGroupLogos } from "../../features/projects/hooks/useTabGroupLogos";
import {
  loadProjectRailWidth,
  PROJECT_RAIL_WIDTH_DEFAULT,
  PROJECT_RAIL_WIDTH_MAX,
  PROJECT_RAIL_WIDTH_MIN,
  saveProjectRailWidth,
} from "../../features/settings/model/appearance";
import { IS_MAC, MOD } from "../../platform/tauri/platform";
import { pathKey } from "../../shared/lib/paths";
import {
  collectRailProjects,
  loadPinnedProjects,
  loadProjectRailOrder,
  projectRailSections,
  saveProjectRailOrder,
  subscribeProjectPathsChanged,
  syncProjectRailOrder,
  toggleProjectPin,
  type RecentProject,
} from "../../features/projects/model/recents";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLabels,
  loadTabGroupMascots,
} from "../../features/workspace/model/tabGroups";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupIdForPath,
  reorderProjectGroups,
  updateProjectGroup,
  type ProjectGroup,
} from "../../features/projects/model/projectGroups";
import type { WorktreeAgent } from "../../features/source-control/model/worktreeActivity";
// The project's working copies and their running agents are shown in the
// Sessions bar (`Sidebar.tsx` → `WorktreesSection`), not under the project
// here: the owner looks for running agents there (2026-10-22).
import { RailWorktreeContext } from "../../features/source-control/ui/RailWorktrees";
import { RailAction } from "./RailAction";
import { RailList, RailSectionFrame, RailSectionHeader } from "./RailSection";
import { useRailSectionPlaces } from "./useRailSectionPlaces";
import { useRailFlip } from "./useRailFlip";
import { DevModeSlot, TabVisitNav } from "./TitleBar";
import { SidebarUpdateFooter } from "./SidebarUpdate";
import type { InstalledUpdate } from "../model/updateNotice";
import { SettingsNav } from "./SettingsRail";
import {
  loadRailMenuFolded,
  saveRailMenuFolded,
  type SettingsSectionId,
} from "../../features/settings/model/settings";
import { InboxNotificationMenu } from "../../features/inbox/ui/InboxNotificationMenu";
import { notificationMuteStatus } from "../../features/notifications/ui/notificationMuteActions";
import { useProjectNotificationPreferences } from "../../features/notifications/hooks/useProjectNotificationPreferences";
import { useNotificationProjects } from "../../features/notifications/hooks/useNotificationProjects";
import { GithubStarPrompt } from "./GithubStarPrompt";
import { useProjectMenu } from "./useProjectMenu";
import type { SpaceSelection } from "../../features/spaces/model/spaces";
import { SpacesRailSections } from "../../features/spaces/ui/SpacesRailSections";
import {
  ProjectGroupSection,
  ProjectSection,
  ProjectSectionHeader,
  type RailCardShared,
  type SortableHandle,
} from "./ProjectRailCards";
import { RailBrandMenu, type RailMenuItem } from "./RailPageMenu";

type Props = {
  visible?: boolean;
  cwd: string;
  recents: RecentProject[];
  inboxUnseen?: boolean;
  busyPaths?: Iterable<string>;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onSearch?: () => void;
  searchActive?: boolean;
  onOpenInbox?: () => void;
  inboxActive?: boolean;
  /** Notes is open; its button is in the Workspace header (`Sidebar.tsx` WorkspaceTitleActions). */
  notesActive?: boolean;
  onOpenAutomations?: () => void;
  automationsActive?: boolean;
  onOpenMemory?: () => void;
  memoryActive?: boolean;
  onOpenNetwork?: () => void;
  networkActive?: boolean;
  onOpenChat?: () => void;
  chatActive?: boolean;
  onOpenDesign?: () => void;
  designActive?: boolean;
  /** The agent, company or department whose chat is open, if any. */
  spaceSelection?: SpaceSelection | null;
  onOpenSpace?: (selection: SpaceSelection) => void;
  onManageCompanies?: () => void;
  onOpenConnectors?: () => void;
  onTogglePanel?: () => void;
  onSelectProject: (path: string) => void;
  onOpenProject: () => void;
  /** Starts a new project: a session with no project, whose agent asks what to build (`App.tsx` onNewProject). */
  onNewProject?: () => void;
  onRemoveProject?: (path: string, options: { purgeData: boolean }) => void;
  /** Every started agent with its working copy: shown as worktree cards under its project. */
  worktreeAgents?: readonly WorktreeAgent[];
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
  settingsOpen?: boolean;
  settingsSection?: SettingsSectionId;
  onOpenSettings?: () => void;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onSelectSettingsSection?: (section: SettingsSectionId) => void;
  onCloseSettings?: () => void;
  updateNotice?: InstalledUpdate | null;
  onOpenWhatsNew?: (version: string) => void;
  onDismissUpdate?: () => void;
  /**
   * Phone mode (`app/mobile/phoneLayout.ts`): the rail is the drawer that
   * picks a project, so it keeps only what the phone footer (`PhoneFooter.tsx`)
   * does not already offer — the projects, agents and companies — and drops
   * the desktop chrome and page links.
   */
  phone?: boolean;
};

type ProjectMenu = ReturnType<typeof useProjectMenu>;
type InboxMenuAt = { x: number; y: number };

/**
 * Opening the rail (from the collapsed strip, Sidebar.tsx `CompactProjectRail`,
 * or its toggle) slides it out from the strip's width to its own. Not on the
 * first draw, not on a phone, not under reduced motion.
 */
function useRailSlideIn(visible: boolean, phone: boolean, setPaneRef: (el: HTMLDivElement | null) => void) {
  const navRef = useRef<HTMLElement | null>(null);
  const setNavRef = useCallback(
    (el: HTMLElement | null) => {
      navRef.current = el;
      setPaneRef(el as HTMLDivElement | null);
    },
    [setPaneRef],
  );
  const wasVisible = useRef(visible);
  useLayoutEffect(() => {
    const opened = visible && !wasVisible.current;
    wasVisible.current = visible;
    const nav = navRef.current;
    if (!opened || !nav || phone || typeof nav.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const full = nav.getBoundingClientRect().width;
    nav.style.overflow = "hidden";
    const slide = nav.animate(
      [
        { width: `${RAIL_STRIP_PX}px`, opacity: 0.6 },
        { width: `${full}px`, opacity: 1 },
      ],
      { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    const done = () => {
      nav.style.overflow = "";
    };
    slide.onfinish = done;
    slide.oncancel = done;
  }, [visible, phone]);
  return setNavRef;
}

function loadRailStore() {
  return {
    railOrder: loadProjectRailOrder(),
    pinnedPaths: loadPinnedProjects(),
    groupLabels: loadTabGroupLabels(),
    groupColors: loadTabGroupColors(),
    groupMascots: loadTabGroupMascots(),
    groupCustomColors: loadTabGroupCustomColors(),
    projectGroups: loadProjectGroups(),
    projectGroupAssignments: loadProjectGroupAssignments(),
  };
}

/**
 * What the rail keeps on this machine (order, pins, groups and how each
 * project looks), read again whenever any of it changes (`recents.ts`
 * subscribeProjectPathsChanged).
 */
function useRailStore() {
  const [store, setStore] = useState(loadRailStore);
  useEffect(() => subscribeProjectPathsChanged(() => setStore(loadRailStore())), []);
  const setRailOrder = useCallback(
    (update: (prev: string[]) => string[]) => setStore((prev) => {
      const railOrder = update(prev.railOrder);
      return railOrder === prev.railOrder ? prev : { ...prev, railOrder };
    }),
    [],
  );
  return { ...store, setRailOrder };
}

/** Each project in its group, the rest ungrouped, in rail order. */
function groupProjects(projects: RecentProject[], groups: ProjectGroup[], assignments: ReturnType<typeof loadProjectGroupAssignments>) {
  const byGroup = new Map<string, RecentProject[]>(groups.map((group) => [group.id, []]));
  const ungrouped: RecentProject[] = [];
  for (const project of projects) {
    const groupId = projectGroupIdForPath(project.path, assignments);
    const items = groupId ? byGroup.get(groupId) : undefined;
    if (items) items.push(project);
    else ungrouped.push(project);
  }
  return { ungrouped, grouped: groups.map((group) => ({ group, items: byGroup.get(group.id) ?? [] })) };
}

type GroupedProjects = ReturnType<typeof groupProjects>;

/**
 * Which project sits in which section, ignoring order within a section: a
 * change here (a pin, an unpin, a group assignment) glides (useRailFlip.ts),
 * while a drag within a section keeps its own motion.
 */
function railLayoutKey(pinned: RecentProject[], grouped: GroupedProjects): string {
  const members = (items: RecentProject[]) => items.map((item) => item.path).sort().join("\0");
  return [
    `pinned:${members(pinned)}`,
    ...grouped.grouped.map(({ group, items }) => `group:${group.id}:${members(items)}`).sort(),
    `others:${members(grouped.ungrouped)}`,
  ].join("\n");
}

/** `subsetOrder` written back into `fullOrder` at the places its paths held. */
function reorderSubset(fullOrder: string[], subsetOrder: string[], subsetPaths: Set<string>): string[] {
  const next: string[] = [];
  let subsetIndex = 0;
  for (const path of fullOrder) {
    if (!subsetPaths.has(path)) {
      next.push(path);
      continue;
    }
    if (subsetIndex < subsetOrder.length) next.push(subsetOrder[subsetIndex++]);
  }
  return next;
}

/** Each project's mute state, by `pathKey`, for the bell mark on its card. */
function useMuteStatuses(projectPaths: string[]): Map<string, string | null> {
  const preferences = useProjectNotificationPreferences();
  const notificationProjects = useNotificationProjects(projectPaths);
  const statuses = new Map<string, string | null>();
  for (const project of notificationProjects.projects) {
    const status = notificationMuteStatus(preferences[project.id]);
    for (const path of project.paths) statuses.set(pathKey(path), status);
  }
  return statuses;
}

/** Another page is open over the workspace, so no project shows as selected. */
function anotherPageOpen(p: Props): boolean {
  return [p.searchActive, p.inboxActive, p.notesActive, p.automationsActive, p.memoryActive, p.networkActive, p.chatActive, p.designActive].some(
    Boolean,
  ) || (p.spaceSelection ?? null) !== null;
}

/** Search and the pages, drawn as rows, or as one row of icons while folded. */
function railMenuItems(p: Props, openInboxMenu: (x: number, y: number) => void): RailMenuItem[] {
  const optional = (label: string, icon: RailMenuItem["icon"], onClick?: () => void, active = false) =>
    onClick ? [{ label, icon, onClick, active, ariaLabel: label }] : [];
  return [
    { label: "Search", icon: Search, onClick: p.onSearch, active: Boolean(p.searchActive), shortcut: `${MOD}K`, ariaLabel: `Search (${MOD}K)` },
    {
      label: "Inbox",
      icon: Inbox,
      onClick: p.onOpenInbox,
      onOpenContextMenu: openInboxMenu,
      active: Boolean(p.inboxActive),
      dot: Boolean(p.inboxUnseen),
      ariaLabel: p.inboxUnseen ? "Inbox, new items" : "Inbox",
    },
    // Notes, Browser and Agent Terminal are in the Workspace header beside
    // search and + (`Sidebar.tsx` WorkspaceTitleActions), not in this row.
    { label: "Automations", icon: Zap, onClick: p.onOpenAutomations, active: Boolean(p.automationsActive), ariaLabel: "Automations" },
    ...optional("Memory", Brain, p.onOpenMemory, p.memoryActive),
    ...optional("Network", Globe, p.onOpenNetwork, p.networkActive),
    ...optional("Chat", MessageSquare, p.onOpenChat, p.chatActive),
    ...optional("Design", Palette, p.onOpenDesign, p.designActive),
  ];
}

/** The rail's top bar: a phone's page name, or the visit arrows and the panel toggle. */
function RailTopBar({ p }: { p: Props }) {
  if (p.phone) {
    return (
      <div className="flex h-10 shrink-0 select-none items-center px-4 text-[13px] font-semibold text-content">
        {p.settingsOpen ? "Settings" : "Projects"}
      </div>
    );
  }
  return (
    <div className="flex h-10 shrink-0 select-none items-center pr-1.5" data-tauri-drag-region="deep">
      {IS_MAC ? <div className="w-[78px] shrink-0" /> : null}
      <DevModeSlot />
      <TabVisitNav
        canGoBack={p.canGoBack ?? false}
        canGoForward={p.canGoForward ?? false}
        onGoBack={p.onGoBack}
        onGoForward={p.onGoForward}
        onTogglePanel={p.settingsOpen ? undefined : p.onTogglePanel}
        panelActive
      />
    </div>
  );
}

/** Pinned, groups and the rest under one Projects header. */
function RailProjects({
  pinned,
  grouped,
  projectGroups,
  hasProjects,
  shared,
  sortables,
  menu,
  onReorderProjects,
}: {
  pinned: RecentProject[];
  grouped: GroupedProjects;
  projectGroups: ProjectGroup[];
  hasProjects: boolean;
  shared: RailCardShared;
  sortables: { group: SortableHandle; pinned: SortableHandle; projects: SortableHandle };
  menu: ProjectMenu;
  onReorderProjects: (ids: string[]) => void;
}) {
  return (
    <>
      {pinned.length > 0 ? (
        <ProjectSection label="Pinned" items={pinned} sortable={sortables.pinned} pinned shared={shared} />
      ) : null}
      {projectGroups.length > 0 ? (
        <div className="shrink-0">
          <ProjectSectionHeader label="Groups" onAddGroup={(x, y) => menu.createGroup(x, y)} />
          <div className="flex flex-col gap-px">
            {grouped.grouped.map(({ group, items }) => (
              <ProjectGroupSection
                key={group.id}
                group={group}
                groupSortable={sortables.group}
                items={items}
                shared={shared}
                onReorder={onReorderProjects}
                onToggleCollapsed={() =>
                  updateProjectGroup(group.id, (current) => ({ ...current, collapsed: !current.collapsed }))
                }
                onOpenGroupMenu={(x, y) => menu.openGroupMenu(group.id, x, y)}
              />
            ))}
          </div>
        </div>
      ) : null}
      <ProjectSection
        label={pinned.length > 0 || projectGroups.length > 0 ? "Others" : undefined}
        items={grouped.ungrouped}
        emptyLabel={!hasProjects && projectGroups.length === 0 ? "No projects yet" : undefined}
        sortable={sortables.projects}
        pinned={false}
        shared={shared}
      />
    </>
  );
}

/** The update notice, the GitHub star prompt and Settings, under the lists. */
function RailFooter({ p }: { p: Props }) {
  return (
    <>
      <SidebarUpdateFooter
        update={p.updateNotice ?? null}
        onOpenWhatsNew={p.onOpenWhatsNew}
        onDismissUpdate={p.onDismissUpdate}
      />
      <div className="flex shrink-0 flex-col gap-px p-2">
        <GithubStarPrompt />
        <RailAction
          label="Settings"
          icon={Settings}
          onClick={p.onOpenSettings}
          shortcut={`${MOD},`}
          ariaLabel={`Settings (${MOD},)`}
        />
      </div>
    </>
  );
}

function RailResizeHandle({ resize }: { resize: ReturnType<typeof useDragResize> }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize project sidebar"
      aria-valuenow={resize.width}
      aria-valuemin={PROJECT_RAIL_WIDTH_MIN}
      aria-valuemax={PROJECT_RAIL_WIDTH_MAX}
      className={`absolute inset-y-0 -right-px z-10 w-1.5 cursor-col-resize touch-none ${
        resize.dragging ? "bg-content/15" : "hover:bg-content/10"
      }`}
      onPointerDown={resize.onPointerDown}
      onDoubleClick={resize.onDoubleClick}
    />
  );
}

/**
 * The rail's project lists and their state: order kept in step with the
 * projects, reordering within Pinned and Others, groups, and the cards'
 * shared look and actions.
 */
function useRailProjects(p: Props, menu: ProjectMenu, selectProject: (path: string) => void) {
  const store = useRailStore();
  const { setRailOrder, railOrder } = store;
  const allProjects = useMemo(() => collectRailProjects(p.recents, p.cwd), [p.cwd, p.recents]);
  const projectPaths = useMemo(() => [...allProjects.keys()], [allProjects]);
  const sections = useMemo(
    () => projectRailSections(p.recents, p.cwd, railOrder, store.pinnedPaths),
    [p.cwd, store.pinnedPaths, railOrder, p.recents],
  );
  const grouped = useMemo(
    () => groupProjects(sections.projects, store.projectGroups, store.projectGroupAssignments),
    [store.projectGroupAssignments, store.projectGroups, sections.projects],
  );
  const railListRef = useRef<HTMLDivElement>(null);
  useRailFlip(railListRef, useMemo(() => railLayoutKey(sections.pinned, grouped), [grouped, sections.pinned]));

  useEffect(() => {
    setRailOrder((prev) => {
      const synced = syncProjectRailOrder(prev, allProjects);
      if (synced.join("\0") === prev.join("\0")) return prev;
      saveProjectRailOrder(synced);
      return synced;
    });
  }, [allProjects, setRailOrder]);

  // PINS ARE PERMANENT, and as many as the owner likes. An effect here used to
  // drop every pin not found in `allProjects` — keyed by `pathKey`, lower-case
  // on Windows, while pins are saved as the path is written — so on Windows
  // every load and every pin wiped the pins (the owner, 2026-10-26). Removing a
  // project (Delete or Archive) unpins it already (`recents.ts` `dropFromRail`),
  // and a pin whose project is not in the list is simply not shown.

  const reorder = (ids: string[], subset: Set<string>) => {
    const next = reorderSubset(railOrder, ids, subset);
    setRailOrder(() => next);
    saveProjectRailOrder(next);
  };
  const onReorderPinned = (ids: string[]) => reorder(ids, new Set(sections.pinned.map((item) => item.path)));
  const onReorderProjects = (ids: string[]) => reorder(ids, new Set(ids));
  const sortables = {
    group: useAnimatedReorder(grouped.grouped.map(({ group }) => group.id), reorderProjectGroups, "y"),
    pinned: useAnimatedReorder(sections.pinned.map((item) => item.path), onReorderPinned, "y"),
    projects: useAnimatedReorder(grouped.ungrouped.map((item) => item.path), onReorderProjects, "y"),
  };

  const groupLogos = useTabGroupLogos();
  const muteStatuses = useMuteStatuses(projectPaths);
  const busy = useMemo(() => new Set<string>(p.busyPaths ?? []), [p.busyPaths]);
  const onContextMenu = (path: string, event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLButtonElement>("button")?.focus();
    menu.open(path, event.clientX, event.clientY);
  };
  const shared: RailCardShared = {
    muteStatuses,
    cwd: p.cwd,
    busy,
    statsEnabled: p.visible ?? true,
    searchActive: anotherPageOpen(p),
    onSelect: selectProject,
    onTogglePin: toggleProjectPin,
    onContextMenu,
    onOpenMenu: menu.open,
    groupLabels: store.groupLabels,
    groupColors: store.groupColors,
    groupCustomColors: store.groupCustomColors,
    groupLogos,
    groupMascots: store.groupMascots,
  };
  return {
    projectPaths,
    railListRef,
    view: {
      pinned: sections.pinned,
      grouped,
      projectGroups: store.projectGroups,
      hasProjects: sections.projects.length > 0,
      shared,
      sortables,
      menu,
      onReorderProjects,
    },
  };
}

/** The project menu and the Inbox's notification menu, which close each other, on scroll and when the rail hides. */
function useRailMenus(p: Props, scrollRef: RefObject<HTMLDivElement | null>) {
  const [inboxMenu, setInboxMenu] = useState<InboxMenuAt | null>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const projectMenu = useProjectMenu({
    onRemoveProject: p.onRemoveProject,
    onOpenNotificationSettings: p.onOpenNotificationSettings,
    onOpen: () => setInboxMenu(null),
  });
  useEffect(() => {
    if (p.visible ?? true) return;
    projectMenu.dismiss();
    setInboxMenu(null);
  }, [p.visible]);
  useEffect(() => {
    if (!projectMenu.isOpen) return;
    const onScroll = () => projectMenu.close();
    const scrollParent = scrollRef.current ?? window;
    scrollParent.addEventListener("scroll", onScroll, true);
    return () => scrollParent.removeEventListener("scroll", onScroll, true);
  }, [projectMenu.isOpen]);
  const openInboxMenu = (x: number, y: number) => {
    menuTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    projectMenu.close();
    setInboxMenu({ x, y });
  };
  const closeInboxMenu = () => {
    setInboxMenu(null);
    menuTrigger.current?.focus();
  };
  return { projectMenu, inboxMenu, openInboxMenu, closeInboxMenu };
}

/** The rail's menu folds away when a project opens, so the projects have the room (not on a phone, which has no menu here). */
function useMenuFold(phone: boolean, onSelectProject: (path: string) => void) {
  const [folded, setFolded] = useState(loadRailMenuFolded);
  const fold = (next: boolean) => {
    saveRailMenuFolded(next);
    setFolded(next);
  };
  const selectProject = (path: string) => {
    if (!phone && !folded) fold(true);
    onSelectProject(path);
  };
  return { folded, fold, selectProject };
}

export function ProjectRail(props: Props) {
  const { visible = true, phone = false, cwd } = props;
  const resize = useDragResize({
    min: PROJECT_RAIL_WIDTH_MIN,
    max: () => Math.min(PROJECT_RAIL_WIDTH_MAX, Math.floor(window.innerWidth * 0.35)),
    defaultWidth: PROJECT_RAIL_WIDTH_DEFAULT,
    initial: loadProjectRailWidth(),
    onCommit: saveProjectRailWidth,
  });
  const setNavRef = useRailSlideIn(visible, phone, resize.setPaneRef);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const scrollRef = useRef<HTMLDivElement>(null);
  const menus = useRailMenus(props, scrollRef);
  const menuFold = useMenuFold(phone, props.onSelectProject);
  const rail = useRailProjects(props, menus.projectMenu, menuFold.selectProject);
  const { worktreeAgents, activeSessionId, onSelectAgent } = props;
  const worktreeActivity = useMemo(
    () => (worktreeAgents ? { agents: worktreeAgents, activeSessionId, onSelectAgent } : null),
    [worktreeAgents, activeSessionId, onSelectAgent],
  );
  // The three sections in the order the owner dragged them to, the empty ones
  // last (`useRailSectionPlaces.ts`). Agents and Companies say when they are empty.
  const [spacesEmpty, setSpacesEmpty] = useState({ agents: false, companies: false });
  const { view } = rail;
  const places = useRailSectionPlaces({
    projects: view.pinned.length === 0 && !view.hasProjects && view.projectGroups.length === 0,
    ...spacesEmpty,
  });

  return (
    <RailWorktreeContext.Provider value={worktreeActivity}>
    <nav
      ref={setNavRef}
      aria-label="Projects"
      className={`sidebar-glass relative shrink-0 flex-col border-r border-stroke ${visible ? "flex" : "hidden"}`}
    >
      <RailTopBar p={props} />
      {props.settingsOpen ? (
        <SettingsNav
          section={props.settingsSection ?? "general"}
          onSelect={(next) => props.onSelectSettingsSection?.(next)}
          onClose={() => props.onCloseSettings?.()}
        />
      ) : (
        <>
          {phone ? null : (
            <RailBrandMenu
              items={railMenuItems(props, menus.openInboxMenu)}
              folded={menuFold.folded}
              onFold={menuFold.fold}
            />
          )}
          <div
            ref={(el) => {
              lockOverscroll(el);
              scrollRef.current = el;
            }}
            // The least height is what's left to the lists when the menu above shrinks
            // in a short window (`RailPageMenu.tsx`), so they never close to nothing.
            className="flex min-h-24 flex-1 flex-col overflow-y-auto overscroll-none pb-2"
          >
            {/* Pinned, groups and the rest under one header, in a list of five rows that scrolls on its own (RailSection.tsx). */}
            <RailSectionFrame id="projects" place={phone ? undefined : places.projects}>
              <RailSectionHeader icon={Folder} label="Projects" onGrab={phone ? undefined : places.projects.onGrab}>
                {props.onNewProject ? (
                  <button
                    type="button"
                    title="New project"
                    aria-label="New project"
                    onClick={props.onNewProject}
                    className="grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content"
                  >
                    <Sparkles className="size-3.5" strokeWidth={1.75} />
                  </button>
                ) : null}
                <button
                  type="button"
                  title="Open project"
                  aria-label="Open project"
                  onClick={props.onOpenProject}
                  className="grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content"
                >
                  <Plus className="size-3.5" strokeWidth={1.75} />
                </button>
              </RailSectionHeader>
              <RailList capped={!phone} focusKey={cwd} listRef={rail.railListRef} sizeKey="projects" label="Projects">
                <RailProjects {...rail.view} />
              </RailList>
            </RailSectionFrame>
            {props.onOpenSpace ? (
              <SpacesRailSections
                selection={props.spaceSelection ?? null}
                capped={!phone}
                places={phone ? undefined : { agents: places.agents, companies: places.companies }}
                onEmpty={setSpacesEmpty}
                onOpen={props.onOpenSpace}
                onManageCompanies={props.onManageCompanies}
                onOpenConnectors={props.onOpenConnectors}
              />
            ) : null}
          </div>
          {/* No "Working" list here (the owner, 2026-10-26): running sessions
              are tabs in the title bar, every project's (`App.tsx`
              `deckProjectTabs`). */}
          {phone ? null : <RailFooter p={props} />}
        </>
      )}
      {visible ? menus.projectMenu.element : null}
      {visible && menus.inboxMenu ? (
        <InboxNotificationMenu
          {...menus.inboxMenu}
          projectPaths={rail.projectPaths}
          onOpenSettings={props.onOpenNotificationSettings}
          onClose={menus.closeInboxMenu}
        />
      ) : null}
      <RailResizeHandle resize={resize} />
    </nav>
    </RailWorktreeContext.Provider>
  );
}
