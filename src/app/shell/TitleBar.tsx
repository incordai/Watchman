// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  DashboardSquare,
  Inbox,
  PanelLeft,
  Settings,
  StickyNote,
} from "../../shared/ui/icons";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { looksLikeProject, type RecentProject } from "../../features/projects/model/recents";
import { CwdPicker } from "../../features/projects/ui/CwdPicker";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import {
  useAnimatedReorder,
  type ReorderExternalDrop,
} from "../../shared/hooks/useAnimatedReorder";
import { useTabCloseMotion } from "../../features/workspace/hooks/useTabCloseMotion";
import { TabWidthMotion } from "./ClosingTab";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WindowControls } from "./WindowControls";
import { isPhoneMode } from "../mobile/phoneLayout";
import { IS_MAC, IS_WIN, MOD, SHIFT } from "../../platform/tauri/platform";
import { ExplorerMenu } from "../../features/files/ui/ExplorerMenu";
import {
  paneDropFromPoint,
  setExternalPaneDrop,
  useExternalTitleTabDrop,
} from "../../features/workspace/model/paneDrop";
import type { PaneEdge } from "../../features/workspace/model/layout";
import {
  IconButton,
  OverlayNav,
  TabStripChevron,
  TabVisitNav,
  WorkspaceTitleActions,
} from "./TitleBarControls";
import { TitleTabItem } from "./TitleTabItem";
import {
  tabCopy,
  tabStripOverflow,
  titleTabClosable,
  titleTabContextCloseIds,
  titleTabMenuItems,
  windowTitle,
  type Tab,
} from "./titleTabModel";

// The title bar's public pieces, wherever they now live, under the one import
// every page already uses.
export {
  DevModeLabel,
  DevModeSlot,
  IconButton,
  OverlayNav,
  TabVisitNav,
  WorkspaceTitleActions,
} from "./TitleBarControls";
export {
  tabCopy,
  tabStripOverflow,
  titleTabClosable,
  titleTabContextCloseIds,
  titleTabsCanCloseAll,
  type Tab,
  type TitleTabContextAction,
} from "./titleTabModel";

type Props = {
  tabs: Tab[];
  activeId: string;
  cwd: string;
  projectRailOpen?: boolean;
  sessionSidebarOpen?: boolean;
  compactRail?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onToggleSidebar: () => void;
  onToggleSessionSidebar?: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onNewTerminal?: () => void;
  onOpenSettings?: () => void;
  onOpenInbox?: () => void;
  onOpenNotes?: () => void;
  /** Notes is the open page: its button shows as active. */
  notesActive?: boolean;
  onOpenBrowser?: () => void;
  onNewAgentTerminal?: () => void;
  onClose: (id: string) => void;
  onCloseMany: (ids: string[], fallbackId: string) => void;
  /** Closes the given tabs, keeping the active one as a blank session. */
  onCloseAll?: (ids: string[]) => void;
  onArchiveTab?: (id: string) => void;
  onDeleteTab?: (id: string) => void;
  onReorder: (ids: string[], movedId?: string) => void;
  onPlaceOnPane?: (tabId: string, targetId: string, edge: PaneEdge) => void;
  onGoToFile?: () => void;
  onPinFile?: (fileId: string) => void;
  recents?: RecentProject[];
  onSelectProject?: (path: string) => void;
};

type TabMenuAt = { tabId: string; x: number; y: number };

/**
 * A tab dragged out of the strip onto a pane is placed beside it there
 * (`paneDrop.ts`); the active tab is already on screen and stays put.
 */
function usePaneTabDrop(
  activeId: string,
  onPlaceOnPane: Props["onPlaceOnPane"],
): ReorderExternalDrop<string> | undefined {
  return useMemo(() => {
    if (!onPlaceOnPane) return undefined;
    return {
      onMove: (tabId, event) => {
        if (tabId === activeId) {
          setExternalPaneDrop(null);
          return false;
        }
        const over = paneDropFromPoint(event.clientX, event.clientY);
        setExternalPaneDrop({ fromId: tabId, overId: over?.id ?? null, edge: over?.edge ?? "left" });
        return over != null;
      },
      onDrop: (tabId, event) => {
        if (tabId === activeId) return false;
        const over = paneDropFromPoint(event.clientX, event.clientY);
        if (!over) return false;
        onPlaceOnPane(tabId, over.id, over.edge);
        return true;
      },
      onEnd: () => setExternalPaneDrop(null),
    };
  }, [activeId, onPlaceOnPane]);
}

/**
 * The strip's scrolling: which edges have more tabs to show, the arrows that
 * scroll toward them, a vertical wheel scrolling sideways, and the active tab
 * brought into view (not while a tab is dragged).
 */
function useTabStrip(activeId: string, tabs: Tab[], draggingId: string | null) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const stripRef = useRef<HTMLDivElement | null>(null);
  const activeTabRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const setStripRef = useCallback(
    (el: HTMLDivElement | null) => {
      stripRef.current = el;
      lockOverscroll(el);
    },
    [lockOverscroll],
  );
  const syncOverflow = useCallback(() => {
    const el = stripRef.current;
    const next = el ? tabStripOverflow(el.scrollLeft, el.clientWidth, el.scrollWidth) : { left: false, right: false };
    setOverflow((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);
  const scrollBy = useCallback((direction: -1 | 1) => {
    const el = stripRef.current;
    if (!el) return;
    const amount = Math.max(el.clientWidth * 0.6, 112);
    el.scrollBy({ left: direction * amount, behavior: "smooth" });
  }, []);
  const onWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const el = stripRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (event.deltaX === 0 && event.deltaY !== 0) el.scrollLeft += event.deltaY;
  }, []);

  useEffect(() => {
    if (draggingId) return;
    activeTabRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeId, draggingId]);

  useLayoutEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    syncOverflow();
    el.addEventListener("scroll", syncOverflow, { passive: true });
    const ro = new ResizeObserver(syncOverflow);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", syncOverflow);
      ro.disconnect();
    };
  }, [syncOverflow]);

  useLayoutEffect(() => {
    syncOverflow();
  }, [activeId, syncOverflow, tabs]);

  return { setStripRef, activeTabRef, overflow, scrollBy, onWheel };
}

/** The window's and the document's title follow the active tab and the project. */
function useWindowTitle(tabs: Tab[], activeId: string, cwd: string): string {
  const activeTab = useMemo(() => tabs.find((t) => t.id === activeId), [activeId, tabs]);
  const title = useMemo(() => windowTitle(activeTab, cwd), [activeTab, cwd]);
  useEffect(() => {
    document.title = title;
    try {
      void getCurrentWindow().setTitle(title);
    } catch {}
  }, [title]);
  return title;
}

/** Right-click on a tab: close it or its neighbours, or archive or delete its conversations. */
function TitleTabMenu({
  tabs,
  menu,
  onDismiss,
  onClose,
  onCloseMany,
  onCloseAll,
  onArchiveTab,
  onDeleteTab,
}: Pick<Props, "tabs" | "onClose" | "onCloseMany" | "onCloseAll" | "onArchiveTab" | "onDeleteTab"> & {
  menu: TabMenuAt;
  onDismiss: () => void;
}) {
  const tab = tabs.find((t) => t.id === menu.tabId);
  if (!tab) return null;
  const pick = (id: string) => {
    onDismiss();
    if (id === "close") onClose(tab.id);
    else if (id === "archive") onArchiveTab?.(tab.id);
    else if (id === "delete") onDeleteTab?.(tab.id);
    else if (id === "all") onCloseAll?.(tabs.map((t) => t.id));
    else if (id === "others" || id === "right" || id === "left") {
      onCloseMany(titleTabContextCloseIds(tabs, tab.id, id), tab.id);
    }
  };
  return (
    <ExplorerMenu
      x={menu.x}
      y={menu.y}
      width={244}
      items={titleTabMenuItems(tabs, tab, {
        closeAll: Boolean(onCloseAll),
        archive: Boolean(onArchiveTab),
        delete: Boolean(onDeleteTab),
      })}
      ariaLabel={`Tab actions for ${tabCopy(tab).headline}`}
      onPick={pick}
      onClose={onDismiss}
    />
  );
}

/** Where the title bar stands: no project, the rails folded, a phone. */
type BarState = { phone: boolean; railClosed: boolean; projectless: boolean };

/**
 * Left of the tabs: the phone's menu, the folded rail's visit arrows, the
 * sidebar toggles the rails would show, and the project picker without a project.
 */
function TitleBarLeading({
  state,
  compactRail,
  sessionSidebarOpen,
  showProjectButton,
  ...props
}: Pick<
  Props,
  | "canGoBack"
  | "canGoForward"
  | "onGoBack"
  | "onGoForward"
  | "onToggleSidebar"
  | "onToggleSessionSidebar"
  | "cwd"
  | "recents"
  | "onSelectProject"
  | "onNewTerminal"
> & { state: BarState; compactRail: boolean; sessionSidebarOpen: boolean; showProjectButton: boolean }) {
  const { phone, railClosed, projectless } = state;
  return (
    <>
      {/* A phone's menu button for the session sidebar (`App.tsx` opens it). */}
      {phone ? <OverlayNav /> : null}
      {compactRail ? (
        <div data-compact-title-nav className="flex shrink-0 items-center pl-[70px]">
          <TabVisitNav
            canGoBack={props.canGoBack}
            canGoForward={props.canGoForward}
            onGoBack={props.onGoBack}
            onGoForward={props.onGoForward}
          />
        </div>
      ) : null}
      {/* Both the rail and the sidebar step aside without a project, so the
          title bar takes over the traffic lights and the rail toggle. */}
      {projectless && railClosed && !compactRail && !phone ? (
        <>
          <div className="w-[78px] shrink-0" />
          <div className="flex shrink-0 items-center px-1.5">
            <IconButton label={`Toggle Sidebar (${MOD}B)`} onClick={props.onToggleSidebar}>
              <PanelLeft className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          </div>
        </>
      ) : null}
      {!sessionSidebarOpen && !projectless && props.onToggleSessionSidebar && !phone ? (
        <div className="flex shrink-0 items-center px-1.5">
          {IS_MAC && railClosed && !compactRail ? <div className="w-[70px] shrink-0" /> : null}
          <IconButton
            label={`Toggle Session Sidebar (${MOD}${SHIFT}B)`}
            onClick={props.onToggleSessionSidebar}
          >
            <DashboardSquare className="size-3.5" strokeWidth={1.75} />
          </IconButton>
        </div>
      ) : null}
      {showProjectButton && props.onSelectProject ? (
        <CwdPicker
          cwd={props.cwd}
          recents={props.recents ?? []}
          placement="below"
          onCwdChange={props.onSelectProject}
          onNewTerminal={props.onNewTerminal}
          buttonClassName="flex h-full min-w-0 max-w-64 shrink items-center gap-2 px-6 text-left text-sm font-medium leading-tight"
        >
          <span className="min-w-0 truncate text-content/50">No project</span>
        </CwdPicker>
      ) : null}
    </>
  );
}

/**
 * Right of the tabs while the rail is folded: the workspace's buttons with a
 * project; Inbox, Notes and Settings without one. Then the window's own
 * buttons, except on a Mac, whose traffic lights sit on the left.
 */
function TitleBarTrailing({
  state,
  ...props
}: Pick<
  Props,
  | "onOpenInbox"
  | "onOpenNotes"
  | "notesActive"
  | "onOpenSettings"
  | "onOpenBrowser"
  | "onNewAgentTerminal"
  | "onGoToFile"
  | "onNew"
> & { state: BarState }) {
  const { railClosed, projectless } = state;
  const bare = projectless && railClosed;
  const show = (bare && Boolean(props.onOpenInbox || props.onOpenNotes || props.onOpenSettings)) || (railClosed && !projectless);
  if (!show && IS_MAC) return null;
  return (
    <div className="flex h-full shrink-0 items-stretch">
      {show ? (
        <div className="flex items-center gap-0.5 px-2">
          {bare && props.onOpenInbox ? (
            <IconButton label="Inbox" onClick={props.onOpenInbox}>
              <Inbox className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ) : null}
          {bare && props.onOpenNotes ? (
            <IconButton label="Notes" onClick={props.onOpenNotes}>
              <StickyNote className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ) : null}
          {railClosed && !projectless ? (
            <WorkspaceTitleActions
              onOpenNotes={props.onOpenNotes}
              notesActive={props.notesActive}
              onOpenBrowser={props.onOpenBrowser}
              onNewAgentTerminal={props.onNewAgentTerminal}
              onSearch={props.onGoToFile}
              onNew={props.onNew}
            />
          ) : null}
          {bare && props.onOpenSettings ? (
            <IconButton label={`Settings (${MOD},)`} onClick={props.onOpenSettings}>
              <Settings className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          ) : null}
        </div>
      ) : null}
      {!IS_MAC ? <WindowControls /> : null}
    </div>
  );
}

type StripProps = Pick<Props, "tabs" | "activeId" | "onSelect" | "onClose" | "onPinFile" | "onReorder" | "onPlaceOnPane"> & {
  phone: boolean;
  onOpenMenu: (menu: TabMenuAt) => void;
};

function tabSlotClass(moving: boolean, phone: boolean): string {
  if (moving) return "relative flex h-full w-full min-w-0 overflow-hidden items-center";
  // One tab fills a phone's bar, two share it, more are a swipe away.
  if (phone) return "relative flex h-full min-w-[calc(50%-2px)] flex-1 cursor-default items-center";
  return "relative flex h-full w-56 min-w-28 shrink cursor-default items-center";
}

/** The scrolling strip of tabs, each sliding in and out as it opens and closes. */
function TitleTabStrip({ tabs, activeId, phone, onOpenMenu, ...props }: StripProps) {
  const { displayed, tabNodeRef, finishMotion } = useTabCloseMotion(tabs);
  const externalTabDrop = usePaneTabDrop(activeId, props.onPlaceOnPane);
  const sortable = useAnimatedReorder(tabs.map((tab) => tab.id), props.onReorder, "x", externalTabDrop);
  const paneToTabDrop = useExternalTitleTabDrop();
  const strip = useTabStrip(activeId, tabs, sortable.draggingId);
  // Not on a phone: a finger swiping the strip began a tab drag, which fought
  // the scroll and swallowed the tap.
  const canDrag = tabs.length > 1 && !phone;
  // Tabs of more than one project share the bar: each names its own.
  const manyProjects = new Set(tabs.map((tab) => tab.project.trim())).size > 1;
  const openMenu = (tabId: string, event: ReactMouseEvent<HTMLDivElement>) =>
    onOpenMenu({ tabId, x: event.clientX, y: event.clientY });

  return (
    <div className="relative h-full min-w-0 flex-1 overflow-hidden" onWheel={strip.onWheel}>
      {/* A phone swipes the strip; the arrows only covered the next tab. */}
      {strip.overflow.left && !phone ? <TabStripChevron side="left" onClick={() => strip.scrollBy(-1)} /> : null}
      {strip.overflow.right && !phone ? <TabStripChevron side="right" onClick={() => strip.scrollBy(1)} /> : null}
      <div
        ref={strip.setStripRef}
        data-title-tab-strip
        className="scrollbar-none flex h-full min-w-0 cursor-default items-center gap-0.5 overflow-x-auto overflow-y-hidden overscroll-none pl-1.5 pr-2.5"
      >
        {displayed.map((entry) => {
          const tab = entry.item;
          const live = !entry.closing;
          const isActive = live && tab.id === activeId;
          const shell = (
            <div
              ref={live ? tabNodeRef(tab.id) : undefined}
              className={tabSlotClass(Boolean(entry.closing || entry.opening), phone)}
              data-title-tab-id={live ? tab.id : undefined}
              data-tab-slot-id={live ? tab.id : undefined}
              data-tauri-drag-region="false"
            >
              {live && paneToTabDrop?.targetTabId === tab.id ? (
                <span
                  data-pane-tab-drop-hint
                  className={`pointer-events-none absolute inset-y-1 z-50 w-0.5 rounded-full bg-accent shadow-[0_0_8px_var(--color-accent)] ${
                    paneToTabDrop.position === "before" ? "left-0" : "right-0"
                  }`}
                />
              ) : null}
              <TitleTabItem
                tab={tab}
                active={isActive}
                showProject={manyProjects}
                closable={live && titleTabClosable(tab, tabs.length)}
                canDrag={live && canDrag}
                sortable={sortable}
                onSelect={props.onSelect}
                onClose={props.onClose}
                onPinFile={props.onPinFile}
                onContextMenu={openMenu}
                itemRef={isActive ? (el) => void (strip.activeTabRef.current = el) : undefined}
              />
            </div>
          );
          if (entry.closing || entry.opening) {
            return (
              <TabWidthMotion
                key={tab.id}
                phase={entry.closing ? "closing" : "opening"}
                width={entry.width}
                onFinish={() => finishMotion(tab.id)}
              >
                {shell}
              </TabWidthMotion>
            );
          }
          return (
            <div key={tab.id} className="contents">
              {shell}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TitleBarComponent(props: Props) {
  const { tabs, activeId, cwd, projectRailOpen = true, compactRail = false } = props;
  const [tabMenu, setTabMenu] = useState<TabMenuAt | null>(null);
  const systemTitle = useWindowTitle(tabs, activeId, cwd);
  // A phone has no window buttons to make room for, and its footer menu
  // (`app/mobile/PhoneFooter.tsx`) opens the projects and sessions, so the
  // desktop's spacer and sidebar toggles stay out of its title bar.
  const phone = isPhoneMode();
  // Until a project is picked, the rail and the sidebar hide, so nothing
  // project-scoped is actionable and the window controls need room.
  const state: BarState = { phone, railClosed: !projectRailOpen, projectless: !looksLikeProject(cwd) };
  // An open project is labeled in the sidebar, above Sessions / Explorer /
  // Changes. Without a project that sidebar is gone, so the picker stays here.
  // A phone picks its project from the footer's Projects and starts a
  // session with +, so its bar has no project picker.
  const showProjectButton = state.railClosed && Boolean(props.onSelectProject) && state.projectless && !phone;

  // "deep" drags from anywhere in the subtree. The bare attribute only drags
  // on a direct hit, which left every label and spacer dead. Tauri still
  // exempts buttons, links and inputs on its own.
  return (
    <header
      className={`flex h-10 shrink-0 select-none items-stretch border-b border-stroke${compactRail ? " body-glass" : ""}`}
      data-tauri-drag-region="deep"
    >
      <TitleBarLeading
        {...props}
        state={state}
        compactRail={compactRail}
        sessionSidebarOpen={props.sessionSidebarOpen ?? true}
        showProjectButton={showProjectButton}
      />
      <div className={`flex min-w-0 flex-1 items-stretch${showProjectButton ? " border-l border-stroke" : ""}`}>
        <TitleTabStrip {...props} phone={phone} onOpenMenu={setTabMenu} />
        {/* Not on a phone: its browser is neither, and the window's title
            beside the tab that already names it took half the bar. */}
        {!IS_MAC && !IS_WIN && !phone ? (
          <div className="flex min-w-0 flex-1 items-center justify-center px-4">
            <span className="pointer-events-none truncate text-[11.5px] font-medium text-content/40 select-none">
              {systemTitle}
            </span>
          </div>
        ) : null}
        <TitleBarTrailing {...props} state={state} />
      </div>
      {tabMenu ? <TitleTabMenu {...props} menu={tabMenu} onDismiss={() => setTabMenu(null)} /> : null}
    </header>
  );
}

export const TitleBar = memo(TitleBarComponent);
