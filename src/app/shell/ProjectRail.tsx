import {
  BellOff,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Inbox,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Zap,
  Brain,
  Globe,
  MessageSquare,
  Folder,
  FoldVertical,
  UnfoldVertical,
  type IconComponent,
} from "../../shared/ui/icons";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";

/** The collapsed strip's width (`w-12`, Sidebar.tsx `CompactProjectRail`): where the rail slides out from. */
const RAIL_STRIP_PX = 48;
import { useDragResize } from "../../shared/hooks/useDragResize";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import { useProjectDiffStats } from "../../features/source-control/hooks/useProjectDiffStats";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import { useTabGroupLogos } from "../../features/projects/hooks/useTabGroupLogos";
import {
  loadProjectRailWidth,
  PROJECT_RAIL_WIDTH_DEFAULT,
  PROJECT_RAIL_WIDTH_MAX,
  PROJECT_RAIL_WIDTH_MIN,
  saveProjectRailWidth,
} from "../../features/settings/model/appearance";
import {
  basename,
  type GitDiffStats,
} from "../../platform/tauri/fs";
import { IS_MAC, MOD } from "../../platform/tauri/platform";
import { formatInteger } from "../../shared/lib/numbers";
import { pathKey, projectKey, projectName } from "../../shared/lib/paths";
import {
  collectRailProjects,
  loadPinnedProjects,
  loadProjectRailOrder,
  projectRailSections,
  sameProjectPath,
  savePinnedProjects,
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
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../features/workspace/model/tabGroups";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  projectGroupColor,
  projectGroupIdForPath,
  reorderProjectGroups,
  updateProjectGroup,
  type ProjectGroup,
} from "../../features/projects/model/projectGroups";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import type { WorktreeAgent } from "../../features/source-control/model/worktreeActivity";
// The project's working copies and their running agents are shown in the
// Sessions bar (`Sidebar.tsx` → `WorktreesSection`), not under the project
// here: the owner looks for running agents there (2026-10-22).
import { RailWorktreeContext } from "../../features/source-control/ui/RailWorktrees";
import { LiveAgentsPreview } from "../../features/sessions/ui/LiveAgentsPreview";
import { ProjectLogoIcon } from "../../features/projects/ui/ProjectLogoIcon";
import { ProjectMascot } from "../../features/projects/ui/ProjectMascot";
import { RailAction } from "./RailAction";
import { IncordMark, IncordWordmark } from "../../shared/ui/IncordLogo";
import { RailList, RailSectionHeader } from "./RailSection";
import { useRailFlip } from "./useRailFlip";
import { DevModeSlot, TabVisitNav } from "./TitleBar";
import { SidebarUpdateFooter } from "./SidebarUpdate";
import type { InstalledUpdate } from "../model/updateNotice";
import { SettingsNav } from "./SettingsRail";
import { Shimmer } from "../../shared/ui/Shimmer";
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
  /** The agent, company or department whose chat is open, if any. */
  spaceSelection?: SpaceSelection | null;
  onOpenSpace?: (selection: SpaceSelection) => void;
  onManageCompanies?: () => void;
  onOpenConnectors?: () => void;
  onTogglePanel?: () => void;
  onSelectProject: (path: string) => void;
  onOpenProject: () => void;
  onRemoveProject?: (path: string, options: { purgeData: boolean }) => void;
  liveAgents?: LiveAgent[];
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

export function ProjectRail({
  visible = true,
  cwd,
  recents,
  inboxUnseen = false,
  busyPaths,
  canGoBack = false,
  canGoForward = false,
  onGoBack,
  onGoForward,
  onSearch,
  searchActive = false,
  onOpenInbox,
  inboxActive = false,
  notesActive = false,
  onOpenAutomations,
  automationsActive = false,
  onOpenMemory,
  memoryActive = false,
  onOpenNetwork,
  networkActive = false,
  onOpenChat,
  chatActive = false,
  spaceSelection = null,
  onOpenSpace,
  onManageCompanies,
  onOpenConnectors,
  onTogglePanel,
  onSelectProject,
  onOpenProject,
  onRemoveProject,
  liveAgents = [],
  worktreeAgents,
  activeSessionId,
  onSelectAgent,
  settingsOpen = false,
  settingsSection = "general",
  onOpenSettings,
  onOpenNotificationSettings,
  onSelectSettingsSection,
  onCloseSettings,
  updateNotice = null,
  onOpenWhatsNew,
  onDismissUpdate,
  phone = false,
}: Props) {
  const resize = useDragResize({
    min: PROJECT_RAIL_WIDTH_MIN,
    max: () =>
      Math.min(PROJECT_RAIL_WIDTH_MAX, Math.floor(window.innerWidth * 0.35)),
    defaultWidth: PROJECT_RAIL_WIDTH_DEFAULT,
    initial: loadProjectRailWidth(),
    onCommit: saveProjectRailWidth,
  });
  // Opening the rail (from the collapsed strip, Sidebar.tsx `CompactProjectRail`,
  // or its toggle) slides it out from the strip's width to its own. Not on the
  // first draw, not on a phone, not under reduced motion.
  const navRef = useRef<HTMLElement | null>(null);
  const setNavRef = useCallback(
    (el: HTMLElement | null) => {
      navRef.current = el;
      resize.setPaneRef(el as HTMLDivElement | null);
    },
    [resize.setPaneRef],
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
  const [railOrder, setRailOrder] = useState(loadProjectRailOrder);
  const [pinnedPaths, setPinnedPaths] = useState(loadPinnedProjects);
  const [groupLabels, setGroupLabels] = useState(loadTabGroupLabels);
  const [groupColors, setGroupColors] = useState(loadTabGroupColors);
  const [groupMascots, setGroupMascots] = useState(loadTabGroupMascots);
  const [groupCustomColors, setGroupCustomColors] = useState(
    loadTabGroupCustomColors,
  );
  const [projectGroups, setProjectGroups] = useState(loadProjectGroups);
  const [projectGroupAssignments, setProjectGroupAssignments] = useState(
    loadProjectGroupAssignments,
  );
  useEffect(
    () =>
      subscribeProjectPathsChanged(() => {
        setRailOrder(loadProjectRailOrder());
        setPinnedPaths(loadPinnedProjects());
        setGroupLabels(loadTabGroupLabels());
        setGroupColors(loadTabGroupColors());
        setGroupMascots(loadTabGroupMascots());
        setGroupCustomColors(loadTabGroupCustomColors());
        setProjectGroups(loadProjectGroups());
        setProjectGroupAssignments(loadProjectGroupAssignments());
      }),
    [],
  );
  const [inboxMenu, setInboxMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const projectMenu = useProjectMenu({
    onRemoveProject,
    onOpenNotificationSettings,
    onOpen: () => setInboxMenu(null),
  });
  useEffect(() => {
    if (visible) return;
    projectMenu.dismiss();
    setInboxMenu(null);
  }, [visible]);
  const notificationPreferences = useProjectNotificationPreferences();
  const allProjects = useMemo(
    () => collectRailProjects(recents, cwd),
    [cwd, recents],
  );
  const notificationProjects = useNotificationProjects([...allProjects.keys()]);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [menuFolded, setMenuFolded] = useState(loadRailMenuFolded);
  const foldMenu = (folded: boolean) => {
    saveRailMenuFolded(folded);
    setMenuFolded(folded);
  };
  // Opening a project folds the menu away, so the projects have the room (not on a phone, which has no menu here).
  const selectProject = (path: string) => {
    if (!phone && !menuFolded) foldMenu(true);
    onSelectProject(path);
  };
  const groupLogos = useTabGroupLogos();
  const muteStatuses = new Map<string, string | null>();
  for (const project of notificationProjects.projects) {
    const status = notificationMuteStatus(notificationPreferences[project.id]);
    for (const path of project.paths) muteStatuses.set(pathKey(path), status);
  }
  const sections = useMemo(
    () => projectRailSections(recents, cwd, railOrder, pinnedPaths),
    [cwd, pinnedPaths, railOrder, recents],
  );
  const groupedProjectSections = useMemo(() => {
    const byGroup = new Map<string, RecentProject[]>(
      projectGroups.map((group) => [group.id, []]),
    );
    const ungrouped: RecentProject[] = [];
    for (const project of sections.projects) {
      const groupId = projectGroupIdForPath(
        project.path,
        projectGroupAssignments,
      );
      const items = groupId ? byGroup.get(groupId) : undefined;
      if (items) items.push(project);
      else ungrouped.push(project);
    }
    return {
      ungrouped,
      grouped: projectGroups.map((group) => ({
        group,
        items: byGroup.get(group.id) ?? [],
      })),
    };
  }, [projectGroupAssignments, projectGroups, sections.projects]);
  // Which project sits in which section, ignoring order within a section: a
  // change here (a pin, an unpin, a group assignment) glides (useRailFlip.ts),
  // while a drag within a section keeps its own motion.
  const railListRef = useRef<HTMLDivElement>(null);
  const railLayout = useMemo(() => {
    const members = (items: RecentProject[]) =>
      items.map((item) => item.path).sort().join("\0");
    return [
      `pinned:${members(sections.pinned)}`,
      ...groupedProjectSections.grouped
        .map(({ group, items }) => `group:${group.id}:${members(items)}`)
        .sort(),
      `others:${members(groupedProjectSections.ungrouped)}`,
    ].join("\n");
  }, [groupedProjectSections, sections.pinned]);
  useRailFlip(railListRef, railLayout);
  const busy = useMemo(() => {
    const set = new Set<string>();
    for (const path of busyPaths ?? []) set.add(path);
    return set;
  }, [busyPaths]);

  useEffect(() => {
    setRailOrder((prev) => {
      const synced = syncProjectRailOrder(prev, allProjects);
      if (synced.join("\0") === prev.join("\0")) return prev;
      saveProjectRailOrder(synced);
      return synced;
    });
  }, [allProjects]);

  useEffect(() => {
    // Saving announces the change, which reloads `pinnedPaths`.
    const pinned = loadPinnedProjects();
    const next = pinned.filter((path) => allProjects.has(path));
    if (next.length !== pinned.length) savePinnedProjects(next);
  }, [allProjects]);

  useEffect(() => {
    if (!projectMenu.isOpen) return;
    const onScroll = () => projectMenu.close();
    const scrollParent = scrollRef.current ?? window;
    scrollParent.addEventListener("scroll", onScroll, true);
    return () => scrollParent.removeEventListener("scroll", onScroll, true);
  }, [projectMenu.isOpen]);

  const onProjectContextMenu = (
    path: string,
    event: MouseEvent<HTMLElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLButtonElement>("button")?.focus();
    projectMenu.open(path, event.clientX, event.clientY);
  };

  const reorderSubset = (
    fullOrder: string[],
    subsetOrder: string[],
    subsetPaths: Set<string>,
  ) => {
    const next: string[] = [];
    let subsetIndex = 0;
    for (const path of fullOrder) {
      if (!subsetPaths.has(path)) {
        next.push(path);
        continue;
      }
      if (subsetIndex < subsetOrder.length) {
        next.push(subsetOrder[subsetIndex++]);
      }
    }
    return next;
  };

  const onReorderPinned = (ids: string[]) => {
    const subset = new Set(sections.pinned.map((item) => item.path));
    const next = reorderSubset(railOrder, ids, subset);
    setRailOrder(next);
    saveProjectRailOrder(next);
  };

  const onReorderProjects = (ids: string[]) => {
    const subset = new Set(ids);
    const next = reorderSubset(railOrder, ids, subset);
    setRailOrder(next);
    saveProjectRailOrder(next);
  };

  const pinnedIds = sections.pinned.map((item) => item.path);
  const projectIds = groupedProjectSections.ungrouped.map((item) => item.path);
  const groupIds = groupedProjectSections.grouped.map(({ group }) => group.id);
  const groupSortable = useAnimatedReorder(groupIds, reorderProjectGroups, "y");
  const pinnedSortable = useAnimatedReorder(pinnedIds, onReorderPinned, "y");
  const projectSortable = useAnimatedReorder(projectIds, onReorderProjects, "y");
  const worktreeActivity = useMemo(
    () => (worktreeAgents ? { agents: worktreeAgents, activeSessionId, onSelectAgent } : null),
    [worktreeAgents, activeSessionId, onSelectAgent],
  );
  // Search and the pages, drawn as rows, or as one row of icons while folded.
  const menuItems: Array<{
    label: string;
    icon: IconComponent;
    onClick?: () => void;
    onOpenContextMenu?: (x: number, y: number) => void;
    active: boolean;
    dot?: boolean;
    shortcut?: string;
    ariaLabel: string;
  }> = [
    { label: "Search", icon: Search, onClick: onSearch, active: searchActive, shortcut: `${MOD}K`, ariaLabel: `Search (${MOD}K)` },
    {
      label: "Inbox",
      icon: Inbox,
      onClick: onOpenInbox,
      onOpenContextMenu: (x, y) => {
        menuTrigger.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        projectMenu.close();
        setInboxMenu({ x, y });
      },
      active: inboxActive,
      dot: inboxUnseen,
      ariaLabel: inboxUnseen ? "Inbox, new items" : "Inbox",
    },
    // Notes, Browser and Agent Terminal are in the Workspace header beside
    // search and + (`Sidebar.tsx` WorkspaceTitleActions), not in this row.
    { label: "Automations", icon: Zap, onClick: onOpenAutomations, active: automationsActive, ariaLabel: "Automations" },
    ...(onOpenMemory ? [{ label: "Memory", icon: Brain, onClick: onOpenMemory, active: memoryActive, ariaLabel: "Memory" }] : []),
    ...(onOpenNetwork ? [{ label: "Network", icon: Globe, onClick: onOpenNetwork, active: networkActive, ariaLabel: "Network" }] : []),
    ...(onOpenChat ? [{ label: "Chat", icon: MessageSquare, onClick: onOpenChat, active: chatActive, ariaLabel: "Chat" }] : []),
  ];
  return (
    <RailWorktreeContext.Provider value={worktreeActivity}>
    <nav
      ref={setNavRef}
      aria-label="Projects"
      className={`sidebar-glass relative shrink-0 flex-col border-r border-stroke ${visible ? "flex" : "hidden"}`}
    >
      {phone ? (
        <div className="flex h-10 shrink-0 select-none items-center px-4 text-[13px] font-semibold text-content">
          {settingsOpen ? "Settings" : "Projects"}
        </div>
      ) : (
        <div
          className="flex h-10 shrink-0 select-none items-center pr-1.5"
          data-tauri-drag-region="deep"
        >
          {IS_MAC ? <div className="w-[78px] shrink-0" /> : null}
          <DevModeSlot />
          <TabVisitNav
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onGoBack={onGoBack}
            onGoForward={onGoForward}
            onTogglePanel={settingsOpen ? undefined : onTogglePanel}
            panelActive
          />
        </div>
      )}

      {settingsOpen ? (
        <SettingsNav
          section={settingsSection}
          onSelect={(next) => onSelectSettingsSection?.(next)}
          onClose={() => onCloseSettings?.()}
        />
      ) : (
        <>
          {phone ? null : (
          <div className="flex shrink-0 flex-col px-2 pb-2 pt-0.5">
            {/* Incord's brand: the dashboard's mark (its App.tsx top bar), spinning while
                hovered, beside the owner's INCORD wordmark, an orange light running through
                its letters' gaps, over "Watchman". Then the button that shows or hides the menu. */}
            <div className="mb-1.5 flex h-11 items-center gap-1">
              <div className="group/logo flex min-w-0 flex-1 items-center gap-2.5 px-1.5 text-content">
                <IncordMark className="size-7 shrink-0 group-hover/logo:animate-spin group-hover/logo:[animation-duration:1.4s] motion-reduce:animate-none" />
                <span className="flex min-w-0 flex-col leading-[1.05]">
                  <IncordWordmark className="h-[19px] w-[120px] max-w-full shrink-0" />
                  <span className="mt-[3px] truncate text-[9.5px] font-semibold uppercase tracking-[0.1em] text-content/45">
                    Watchman
                  </span>
                </span>
              </div>
              <MenuFoldButton folded={menuFolded} onToggle={() => foldMenu(!menuFolded)} />
            </div>
            {/* Unfolded: Search and the pages as rows. */}
            <div
              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
                menuFolded ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
              }`}
              inert={menuFolded || undefined}
            >
              <div className="flex min-h-0 flex-col gap-px overflow-hidden">
                {menuItems.map((item) => (
                  <RailAction key={item.label} {...item} />
                ))}
              </div>
            </div>
            {/* Folded: the same, in the same order, as icons on one line that share the rail's width. */}
            <div
              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
                menuFolded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
              }`}
              inert={!menuFolded || undefined}
            >
              <div className="flex min-h-0 items-center gap-0.5 overflow-hidden">
                {menuItems.map(({ shortcut: _shortcut, ...item }) => (
                  <FoldedMenuIcon key={item.label} {...item} />
                ))}
              </div>
            </div>
          </div>
          )}

          <div
            ref={(el) => {
              lockOverscroll(el);
              scrollRef.current = el;
            }}
            className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-none pb-2"
          >
            {/* Pinned, groups and the rest under one header, in a list of five rows that scrolls on its own (RailSection.tsx). */}
            <div className="mb-2 shrink-0">
            <RailSectionHeader icon={Folder} label="Projects">
              <button
                type="button"
                title="Open project"
                aria-label="Open project"
                onClick={onOpenProject}
                className="grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content"
              >
                <Plus className="size-3.5" strokeWidth={1.75} />
              </button>
            </RailSectionHeader>
            <RailList capped={!phone} focusKey={cwd} listRef={railListRef}>
            {sections.pinned.length > 0 ? (
              <ProjectSection
                label="Pinned"
                items={sections.pinned}
                muteStatuses={muteStatuses}
                cwd={cwd}
                busy={busy}
                statsEnabled={visible}
                sortable={pinnedSortable}
                pinned
                searchActive={
                  searchActive ||
                  inboxActive ||
                  notesActive ||
                  automationsActive ||
                  memoryActive ||
                  networkActive ||
                  chatActive ||
                  spaceSelection !== null
                }
                onSelect={selectProject}
                onTogglePin={toggleProjectPin}
                onContextMenu={onProjectContextMenu}
                onOpenMenu={projectMenu.open}
                groupLabels={groupLabels}
                groupColors={groupColors}
                groupCustomColors={groupCustomColors}
                groupLogos={groupLogos}
                groupMascots={groupMascots}
              />
            ) : null}

            {projectGroups.length > 0 ? (
              <div className="shrink-0">
                <ProjectSectionHeader
                  label="Groups"
                  onAddGroup={(x, y) => projectMenu.createGroup(x, y)}
                />
                <div className="flex flex-col gap-px">
                  {groupedProjectSections.grouped.map(({ group, items }) => (
                    <ProjectGroupSection
                      key={group.id}
                      group={group}
                      groupSortable={groupSortable}
                      items={items}
                      muteStatuses={muteStatuses}
                      cwd={cwd}
                      busy={busy}
                      statsEnabled={visible}
                      searchActive={
                        searchActive ||
                        inboxActive ||
                        notesActive ||
                        automationsActive ||
                        memoryActive ||
                        networkActive ||
                        chatActive ||
                        spaceSelection !== null
                      }
                      onSelect={selectProject}
                      onTogglePin={toggleProjectPin}
                      onContextMenu={onProjectContextMenu}
                      onOpenMenu={projectMenu.open}
                      onReorder={onReorderProjects}
                      onToggleCollapsed={() =>
                        updateProjectGroup(group.id, (current) => ({
                          ...current,
                          collapsed: !current.collapsed,
                        }))
                      }
                      onOpenGroupMenu={(x, y) =>
                        projectMenu.openGroupMenu(group.id, x, y)
                      }
                      groupLabels={groupLabels}
                      groupColors={groupColors}
                      groupCustomColors={groupCustomColors}
                      groupLogos={groupLogos}
                      groupMascots={groupMascots}
                    />
                  ))}
                </div>
              </div>
            ) : null}

            <ProjectSection
              label={sections.pinned.length > 0 || projectGroups.length > 0 ? "Others" : undefined}
              items={groupedProjectSections.ungrouped}
              muteStatuses={muteStatuses}
              emptyLabel={
                sections.projects.length === 0 && projectGroups.length === 0
                  ? "No projects yet"
                  : undefined
              }
              cwd={cwd}
              busy={busy}
              statsEnabled={visible}
              sortable={projectSortable}
              pinned={false}
              searchActive={
                searchActive ||
                inboxActive ||
                notesActive ||
                automationsActive ||
                memoryActive ||
                networkActive ||
                chatActive ||
                spaceSelection !== null
              }
              onSelect={selectProject}
              onTogglePin={toggleProjectPin}
              onContextMenu={onProjectContextMenu}
              onOpenMenu={projectMenu.open}
              groupLabels={groupLabels}
              groupColors={groupColors}
              groupCustomColors={groupCustomColors}
              groupLogos={groupLogos}
              groupMascots={groupMascots}
            />
            </RailList>
            </div>
            {onOpenSpace ? (
              <SpacesRailSections
                selection={spaceSelection}
                capped={!phone}
                onOpen={onOpenSpace}
                onManageCompanies={onManageCompanies}
                onOpenConnectors={onOpenConnectors}
              />
            ) : null}
          </div>
          <LiveAgentsPreview
            agents={liveAgents}
            activeSessionId={activeSessionId}
            onSelect={onSelectAgent}
            groupLabels={groupLabels}
            groupColors={groupColors}
            groupCustomColors={groupCustomColors}
            groupMascots={groupMascots}
          />
          {phone ? null : (
            <>
              <SidebarUpdateFooter
                update={updateNotice}
                onOpenWhatsNew={onOpenWhatsNew}
                onDismissUpdate={onDismissUpdate}
              />
              <div className="flex shrink-0 flex-col gap-px p-2">
                <GithubStarPrompt />
                <RailAction
                  label="Settings"
                  icon={Settings}
                  onClick={onOpenSettings}
                  shortcut={`${MOD},`}
                  ariaLabel={`Settings (${MOD},)`}
                />
              </div>
            </>
          )}
        </>
      )}
      {visible ? projectMenu.element : null}
      {visible && inboxMenu ? (
        <InboxNotificationMenu
          {...inboxMenu}
          projectPaths={[...allProjects.keys()]}
          onOpenSettings={onOpenNotificationSettings}
          onClose={() => {
            setInboxMenu(null);
            menuTrigger.current?.focus();
          }}
        />
      ) : null}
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
    </nav>
    </RailWorktreeContext.Provider>
  );
}

type SortableHandle = ReturnType<typeof useAnimatedReorder>;

function ProjectSection({
  label,
  items,
  muteStatuses,
  emptyLabel,
  onAdd,
  cwd,
  busy,
  statsEnabled,
  sortable,
  pinned,
  searchActive,
  onSelect,
  onTogglePin,
  onContextMenu,
  onOpenMenu,
  groupLabels,
  groupColors,
  groupCustomColors,
  groupLogos,
  groupMascots,
}: {
  /** A small label over the rows ("Pinned"); none for the plain project list under the Projects header. */
  label?: string;
  items: RecentProject[];
  muteStatuses: ReadonlyMap<string, string | null>;
  emptyLabel?: string;
  onAdd?: () => void;
  cwd: string;
  busy: Set<string>;
  statsEnabled: boolean;
  sortable: SortableHandle;
  pinned: boolean;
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
        {items.map((item) => (
          <ProjectCard
            key={item.path}
            item={item}
            muteStatus={muteStatuses.get(pathKey(item.path)) ?? undefined}
            selected={!searchActive && sameProjectPath(item.path, cwd)}
            busy={isBusyPath(item.path, busy)}
            statsEnabled={statsEnabled}
            pinned={pinned}
            sortable={sortable}
            onSelect={onSelect}
            onTogglePin={onTogglePin}
            onContextMenu={onContextMenu}
            onOpenMenu={onOpenMenu}
            groupLabels={groupLabels}
            groupColors={groupColors}
            groupCustomColors={groupCustomColors}
            groupLogos={groupLogos}
            groupMascots={groupMascots}
          />
        ))}
      </div>
    </div>
  );
}

/** Hides the rail's menu to its icon row, or shows it again; beside the logo. */
function MenuFoldButton({ folded, onToggle }: { folded: boolean; onToggle: () => void }) {
  const Icon = folded ? UnfoldVertical : FoldVertical;
  const label = folded ? "Show" : "Hide";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!folded}
      aria-label={label}
      title={label}
      className="grid size-8 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content"
    >
      <Icon className="size-4 opacity-70" strokeWidth={1.75} />
    </button>
  );
}

/**
 * One icon of the folded menu. The icons share the rail's width on one line,
 * shrinking as it narrows; the hovered (or focused) one widens and slides its
 * name out while the others shrink to make room.
 */
function FoldedMenuIcon({
  label,
  icon: Icon,
  onClick,
  onOpenContextMenu,
  active,
  dot,
  ariaLabel,
}: {
  label: string;
  icon: IconComponent;
  onClick?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  active: boolean;
  dot?: boolean;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      // Opens as the unfolded row does (`RailAction.tsx`): by right-click, the
      // menu key or Shift+F10, focusing the icon so closing returns there.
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
              if (
                event.key !== "ContextMenu" &&
                !(event.shiftKey && event.key === "F10")
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenContextMenu(rect.left, rect.bottom);
            }
          : undefined
      }
      aria-label={ariaLabel}
      aria-current={active ? "page" : undefined}
      className={`group/rail relative flex h-8 min-w-0 max-w-8 flex-1 items-center justify-center overflow-hidden rounded-md px-2 transition-[max-width] duration-200 ease-out hover:max-w-40 hover:flex-none focus-visible:max-w-40 focus-visible:flex-none motion-reduce:transition-none ${
        active ? "bg-selection text-content" : "text-content/50 hover:bg-content/10 hover:text-content"
      }`}
    >
      <Icon className="size-4 shrink-0 opacity-70" strokeWidth={1.75} />
      <span
        aria-hidden
        className="max-w-0 shrink-0 overflow-hidden whitespace-nowrap text-[12px] font-medium opacity-0 transition-[max-width,opacity,margin] duration-200 ease-out group-hover/rail:ml-1.5 group-hover/rail:max-w-32 group-hover/rail:opacity-100 group-focus-visible/rail:ml-1.5 group-focus-visible/rail:max-w-32 group-focus-visible/rail:opacity-100 motion-reduce:transition-none"
      >
        {label}
      </span>
      {dot ? <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-accent" /> : null}
    </button>
  );
}

function ProjectSectionHeader({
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
          className="grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content"
        >
          <FolderPlus className="size-3.5" strokeWidth={1.75} />
        </button>
      ) : null}
      {onAdd ? (
        <button
          type="button"
          title="Open project"
          aria-label="Open project"
          onClick={onAdd}
          className="grid size-5 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/8 hover:text-content"
        >
          <Plus className="size-3.5" strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}

/** One collapsible group in the rail; its header row is the drag handle for reordering groups. */
function ProjectGroupSection({
  group,
  groupSortable,
  items,
  muteStatuses,
  cwd,
  busy,
  statsEnabled,
  searchActive,
  onSelect,
  onTogglePin,
  onContextMenu,
  onOpenMenu,
  onReorder,
  onToggleCollapsed,
  onOpenGroupMenu,
  groupLabels,
  groupColors,
  groupCustomColors,
  groupLogos,
  groupMascots,
}: {
  group: ProjectGroup;
  groupSortable: SortableHandle;
  items: RecentProject[];
  muteStatuses: ReadonlyMap<string, string | null>;
  cwd: string;
  busy: Set<string>;
  statsEnabled: boolean;
  searchActive: boolean;
  onSelect: (path: string) => void;
  onTogglePin: (path: string) => void;
  onContextMenu: (path: string, event: MouseEvent<HTMLElement>) => void;
  onOpenMenu: (path: string, x: number, y: number) => void;
  onReorder: (ids: string[]) => void;
  onToggleCollapsed: () => void;
  onOpenGroupMenu: (x: number, y: number) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupLogos: ReturnType<typeof useTabGroupLogos>;
  groupMascots: Record<string, string>;
}) {
  const sortable = useAnimatedReorder(
    items.map((item) => item.path),
    onReorder,
    "y",
  );
  const countLabel = `${items.length} ${items.length === 1 ? "project" : "projects"}`;
  const expanded = !group.collapsed;
  const openMenu = (target: HTMLElement, x?: number, y?: number) => {
    const rect = target.getBoundingClientRect();
    onOpenGroupMenu(x ?? rect.left, y ?? rect.bottom);
  };

  return (
    <div
      ref={(el) => groupSortable.setItemRef(group.id, el)}
      className={`reorder-item relative shrink-0 overflow-hidden rounded-md ${
        expanded ? "mb-1.5 bg-content/5" : ""
      }`}
      data-project-group={group.id}
      role="group"
      aria-label={group.name}
    >
      <div
        className="project-reorder-item group relative flex h-8 touch-none items-stretch rounded-md px-2 opacity-65 cursor-default"
        onPointerDown={(event) =>
          groupSortable.onItemPointerDown(group.id, event)
        }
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
            {group.collapsed ? (
              <>
                <span
                  data-group-mascot
                  className="grid size-4 place-items-center group-hover:hidden group-has-[button:focus-visible]:hidden"
                >
                  <ProjectMascot
                    project={group.id}
                    color={projectGroupColor(group)}
                    name={group.mascot ?? null}
                    className="size-3"
                  />
                </span>
                <ChevronRight
                  data-group-chevron
                  className="hidden size-3.5 group-hover:block group-has-[button:focus-visible]:block"
                  strokeWidth={1.75}
                />
              </>
            ) : (
              <ChevronDown
                data-group-chevron
                className="size-3.5"
                strokeWidth={1.75}
              />
            )}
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
          className="absolute right-1 top-1/2 hidden size-6 -translate-y-1/2 place-items-center rounded-md text-content/55 hover:bg-content/8 hover:text-content group-hover:grid group-has-[button:focus-visible]:grid"
        >
          <MoreHorizontal className="size-4" strokeWidth={1.75} />
        </button>
      </div>
      {expanded ? (
        <div data-project-group-items className="flex flex-col gap-px p-1">
          {items.map((item) => (
            <ProjectCard
              key={item.path}
              item={item}
              muteStatus={muteStatuses.get(pathKey(item.path)) ?? undefined}
              selected={!searchActive && sameProjectPath(item.path, cwd)}
              busy={isBusyPath(item.path, busy)}
              statsEnabled={statsEnabled}
              pinned={false}
              sortable={sortable}
              onSelect={onSelect}
              onTogglePin={onTogglePin}
              onContextMenu={onContextMenu}
              onOpenMenu={onOpenMenu}
              groupLabels={groupLabels}
              groupColors={groupColors}
              groupCustomColors={groupCustomColors}
              groupLogos={groupLogos}
              groupMascots={groupMascots}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

const nameClassName =
  "min-w-0 flex-1 truncate text-sm font-medium leading-tight";

function ProjectCard({
  item,
  muteStatus,
  selected,
  busy,
  statsEnabled,
  pinned,
  sortable,
  onSelect,
  onTogglePin,
  onContextMenu,
  onOpenMenu,
  groupLabels,
  groupColors,
  groupCustomColors,
  groupLogos,
  groupMascots,
}: {
  item: RecentProject;
  muteStatus?: string;
  selected: boolean;
  busy: boolean;
  statsEnabled: boolean;
  pinned: boolean;
  sortable: SortableHandle;
  onSelect: (path: string) => void;
  onTogglePin: (path: string) => void;
  onContextMenu: (path: string, event: MouseEvent<HTMLElement>) => void;
  onOpenMenu: (path: string, x: number, y: number) => void;
  groupLabels: Record<string, string>;
  groupColors: Record<string, number>;
  groupCustomColors: Record<string, string>;
  groupLogos: ReturnType<typeof useTabGroupLogos>;
  groupMascots: Record<string, string>;
}) {
  const fallbackName = basename(item.path);
  const key = projectKey(item.path);
  const seed = projectName(item.path);
  const name = resolveTabGroupLabel(key, groupLabels, fallbackName);
  const logoPath = resolveTabGroupLogo(key, groupLogos);
  const color = resolveTabGroupColor(key, groupColors, groupCustomColors, seed);
  const diffEnabled = statsEnabled && Boolean(item.path) && item.path !== "~";
  const stats = useProjectDiffStats(item.path, diffEnabled);
  const files = stats?.files ?? 0;
  const additions = stats?.additions ?? 0;
  const deletions = stats?.deletions ?? 0;
  const hasChanges = files > 0 || additions > 0 || deletions > 0;
  const cardTitle = projectCardTitle(item.path, name, stats, busy);
  const cardAriaLabel = projectCardAriaLabel(name, stats, busy);

  return (
    <>
    <div
      ref={(el) => sortable.setItemRef(item.path, el)}
      data-project-path={item.path}
      data-selected={selected || undefined}
      className={`reorder-item project-reorder-item group relative flex touch-none items-stretch rounded-md px-2 h-8 ${
        selected
          ? "bg-selection-strong text-content"
          : "opacity-65"
      } cursor-default`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
          return;
        }
        sortable.onItemPointerDown(item.path, event);
      }}
      onClick={(event) => {
        if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
          return;
        }
        if (sortable.consumeClick()) return;
        onSelect(item.path);
      }}
      onContextMenu={(event) => onContextMenu(item.path, event)}
      onKeyDown={(event) => {
        if (
          event.key !== "ContextMenu" &&
          !(event.shiftKey && event.key === "F10")
        ) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        onOpenMenu(item.path, rect.left, rect.bottom);
      }}
    >
      <button
        type="button"
        title={muteStatus ? `${cardTitle}\n${muteStatus}` : cardTitle}
        aria-label={muteStatus ? `${cardAriaLabel}, ${muteStatus}` : cardAriaLabel}
        aria-current={selected ? "true" : undefined}
        className="flex min-w-0 flex-1 cursor-default items-center gap-2 text-left transition-[padding] duration-150 motion-reduce:transition-none group-hover:pr-6 group-has-[button:focus-visible]:pr-6"
      >
        <div className="project-card-logo grid size-4 shrink-0 place-items-center transition-opacity group-hover:opacity-0">
          {logoPath && !busy ? (
            <ProjectLogoIcon
              path={logoPath}
              className="size-4 rounded-sm"
              imageClassName="size-4"
            />
          ) : (
            <ProjectMascot
              project={seed}
              color={color}
              name={resolveTabGroupMascot(key, groupMascots)}
              className="size-3"
              active={busy}
            />
          )}
        </div>
        {busy ? (
          <Shimmer as="span" duration={1.4} className={nameClassName}>
            {name}
          </Shimmer>
        ) : (
          <span className={nameClassName}>{name}</span>
        )}
        {hasChanges ? (
          <span className="project-card-stats shrink-0 group-hover:hidden group-has-[button:focus-visible]:hidden">
            <ProjectDiffStat additions={additions} deletions={deletions} />
          </span>
        ) : null}
        {muteStatus ? (
          <span
            role="img"
            aria-label={muteStatus}
            title={muteStatus}
            className="grid size-4 shrink-0 place-items-center text-amber-400"
          >
            <BellOff className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </span>
        ) : null}
      </button>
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
          onOpenMenu(
            item.path,
            event.detail === 0 ? rect.left : event.clientX,
            event.detail === 0 ? rect.bottom : event.clientY,
          );
        }}
        className="absolute right-1 top-1/2 hidden size-6 -translate-y-1/2 place-items-center rounded-md text-content/55 hover:bg-content/8 hover:text-content group-hover:grid group-has-[button:focus-visible]:grid"
      >
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </button>
      <button
        type="button"
        data-no-drag
        title={pinned ? "Unpin project" : "Pin project"}
        aria-label={pinned ? "Unpin project" : "Pin project"}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onTogglePin(item.path);
        }}
        className="absolute left-2 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded-sm text-content/55 opacity-0 pointer-events-none transition-opacity hover:text-content group-hover:pointer-events-auto group-hover:opacity-100"
      >
        {pinned ? (
          <PinOff className="size-3.5" strokeWidth={1.75} />
        ) : (
          <Pin className="size-3.5" strokeWidth={1.75} />
        )}
      </button>
    </div>
    </>
  );
}

function isBusyPath(path: string, busy: Set<string>): boolean {
  for (const other of busy) {
    if (sameProjectPath(path, other)) return true;
  }
  return false;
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

function projectCardTitle(
  path: string,
  name: string,
  stats: GitDiffStats | null,
  busy: boolean,
): string {
  const parts = [name, path];
  if (busy) parts.push("Working");
  const files = stats?.files ?? 0;
  const additions = stats?.additions ?? 0;
  const deletions = stats?.deletions ?? 0;
  if (files > 0 || additions > 0 || deletions > 0) {
    parts.push(
      [
        files > 0 ? `${files} ${files === 1 ? "file" : "files"} changed` : "",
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
  const files = stats?.files ?? 0;
  const additions = stats?.additions ?? 0;
  const deletions = stats?.deletions ?? 0;
  if (files > 0) {
    parts.push(`${files} ${files === 1 ? "file" : "files"} changed`);
  }
  if (additions > 0) parts.push(`+${formatInteger(additions)}`);
  if (deletions > 0) parts.push(`-${formatInteger(deletions)}`);
  return parts.join(", ");
}
