import { useEffect, useState, type ComponentType, type CSSProperties } from "react";
import {
  Bell,
  Bot,
  Brain,
  Folder,
  FolderTree,
  GitBranch,
  Globe,
  Inbox,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  Terminal,
  Users,
  Zap,
} from "../../shared/ui/icons";
import { setNoticeStack } from "../shell/noticeLayer";
import { setDecisionFooterSlot } from "../../features/notifications/model/decisionFooterSlot";
import { worksHere, type PhoneEntryId } from "../../platform/web/surface";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import { useTerminalAgents } from "../../features/sessions/model/terminalAgents";
import { PhoneWorkers, workingCount } from "./PhoneWorkers";
import "./phone.css";

/**
 * The phone's notifications: every notice that floats over the page on the
 * desktop renders in here instead (`noticeLayer.ts`), behind the footer's
 * bell, which counts them. The tray stays mounted while closed, so a notice
 * is in it the moment it is raised.
 */
function useNoticeTray() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    setNoticeStack(element);
    if (!element) return;
    const recount = () => setCount(element.querySelectorAll("[data-notice]").length);
    recount();
    const observer = new MutationObserver(recount);
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      setNoticeStack(null);
    };
  }, [element]);
  return { ref: setElement, count };
}

/**
 * How many columns a tab's menu lays its entries in (`phone.css` .phone-orbit):
 * up to three in one line; four or more over two lines, so none is squeezed
 * past a phone's width or cut off.
 */
export function orbitColumns(count: number): number {
  return count <= 3 ? Math.max(count, 1) : Math.ceil(count / 2);
}

/** The page the app shows, as `App.tsx` decides it (`phoneSurface`). */
export type PhoneSurface =
  | "workspace"
  | "chat"
  | "inbox"
  | "automations"
  | "memory"
  | "notes"
  | "network"
  | "search"
  | "settings";

type Item = {
  /** Its line in `platform/web/surface.ts` PHONE_ENTRIES: shown only where it works. */
  entry: PhoneEntryId;
  label: string;
  icon: ComponentType<{ className?: string }>;
  on: boolean;
  badge?: boolean;
  run: () => void;
};

type Group = {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  items: Item[];
};

type Props = {
  active: PhoneSurface;
  inboxUnseen: boolean;
  notesEnabled: boolean;
  onShowSessions: () => void;
  onShowProjects: () => void;
  onNewSession: () => void;
  onOpenChat: () => void;
  onOpenInbox: () => void;
  onOpenAutomations: () => void;
  onShowFiles: () => void;
  onShowChanges: () => void;
  onToggleTerminal: () => void;
  onOpenMemory: () => void;
  onOpenNotes: () => void;
  onOpenNetwork: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  /** Watchman's sessions at work, for Workers (`PhoneWorkers.tsx`). */
  liveAgents: LiveAgent[];
  activeSessionId?: string | null;
  /** Opens a session in the main view, as the drawer's list does. */
  onSelectAgent: (sessionId: string) => void;
};

/**
 * The phone's menu: the desktop's rails (`app/shell/ProjectRail.tsx`,
 * `Sidebar.tsx`) folded into a glass footer. Each main tab pops its entries
 * up from the footer; every entry calls the same `App.tsx` handler the rail
 * does, so each page is the desktop's own. Rendered by `App.tsx` in phone
 * mode only (`phoneLayout.ts`).
 */
export function PhoneFooter(props: Props) {
  const [open, setOpen] = useState<string | null>(null);
  const { active } = props;
  // Workers (`PhoneWorkers.tsx`) is an entry of Work, not a tab of its own: the
  // footer was already full (the owner, 2026-10-28). Its panel opens over the
  // footer like the notifications, and Work carries a dot while any is working.
  const terminals = useTerminalAgents();
  const workersOpen = open === "workers";
  const working = workingCount(props.liveAgents, terminals, Date.now());

  const everyGroup: Group[] = [
    {
      id: "agents",
      label: "Agents",
      icon: Bot,
      items: [
        { entry: "footer:sessions", label: "Sessions", icon: MessageSquare, on: active === "workspace", run: props.onShowSessions },
        { entry: "footer:new-session", label: "New session", icon: Plus, on: false, run: props.onNewSession },
        { entry: "footer:chat", label: "Chat", icon: Sparkles, on: active === "chat", run: props.onOpenChat },
        { entry: "footer:projects", label: "Projects", icon: Folder, on: false, run: props.onShowProjects },
      ],
    },
    {
      id: "work",
      label: "Work",
      icon: Inbox,
      items: [
        { entry: "footer:inbox", label: "Inbox", icon: Inbox, on: active === "inbox", badge: props.inboxUnseen, run: props.onOpenInbox },
        { entry: "footer:automations", label: "Automations", icon: Zap, on: active === "automations", run: props.onOpenAutomations },
        // Not `on` while open: it is a panel over the page, not a page, so the
        // tab of the page underneath stays lit.
        { entry: "footer:workers", label: "Workers", icon: Users, on: false, badge: working > 0, run: () => setOpen("workers") },
      ],
    },
    {
      id: "code",
      label: "Code",
      icon: FolderTree,
      items: [
        { entry: "footer:explorer", label: "Explorer", icon: FolderTree, on: false, run: props.onShowFiles },
        { entry: "footer:changes", label: "Changes", icon: GitBranch, on: false, run: props.onShowChanges },
        { entry: "footer:terminal", label: "Terminal", icon: Terminal, on: false, run: props.onToggleTerminal },
      ],
    },
    {
      id: "memory",
      label: "Memory",
      icon: Brain,
      items: [
        { entry: "footer:memory", label: "Memory", icon: Brain, on: active === "memory", run: props.onOpenMemory },
        ...(props.notesEnabled
          ? [{ entry: "footer:notes", label: "Notes", icon: StickyNote, on: active === "notes", run: props.onOpenNotes } satisfies Item]
          : []),
        { entry: "footer:network", label: "Network", icon: Globe, on: active === "network", run: props.onOpenNetwork },
      ],
    },
    {
      id: "more",
      label: "More",
      icon: MoreHorizontal,
      items: [
        { entry: "footer:search", label: "Search", icon: Search, on: active === "search", run: props.onOpenSearch },
        { entry: "footer:settings", label: "Settings", icon: Settings, on: active === "settings", run: props.onOpenSettings },
      ],
    },
  ];
  // Only what works where it is drawn (`platform/web/surface.ts` PHONE_ENTRIES).
  const groups = everyGroup
    .map((group) => ({ ...group, items: group.items.filter((item) => worksHere(item.entry)) }))
    .filter((group) => group.items.length > 0);

  const current = groups.find((group) => group.items.some((item) => item.on))?.id ?? "agents";
  const shown = groups.find((group) => group.id === open) ?? null;
  const tray = useNoticeTray();
  const trayOpen = open === "alerts";

  return (
    <>
      {shown || trayOpen || workersOpen ? (
        // The notifications open over the page as it is: no dimming, no blur
        // (the owner, 2026-10-29: the overlay washed the popups out). A tap
        // outside still closes them.
        <button
          type="button"
          aria-label="Close menu"
          className={trayOpen && !shown && !workersOpen ? "phone-scrim phone-scrim-clear" : "phone-scrim"}
          onClick={() => setOpen(null)}
        />
      ) : null}
      {/* The notices rise over the footer as they are, each its own card:
          no panel around them. */}
      <section aria-label="Notifications" hidden={!trayOpen} className="phone-tray-sheet phone-pop">
        <div ref={tray.ref} className="phone-tray flex flex-col gap-2 overflow-y-auto overscroll-contain" />
        {tray.count === 0 ? <p className="phone-tray-empty">Nothing new.</p> : null}
      </section>
      {workersOpen ? (
        // Workers slide up over the footer like the notifications, on a glass
        // panel that scrolls when the list is long.
        <section aria-label="Workers" className="phone-tray-sheet phone-workers phone-panel phone-pop">
          <PhoneWorkers
            agents={props.liveAgents}
            terminals={terminals}
            activeSessionId={props.activeSessionId}
            onSelectAgent={(id) => {
              setOpen(null);
              props.onSelectAgent(id);
            }}
          />
        </section>
      ) : null}
      {shown ? (
        // A tab's entries rise over the footer as round icons with their
        // names, on a floating glass panel that keeps the names readable,
        // wrapping onto a second line (`orbitColumns`).
        <div
          role="menu"
          aria-label={shown.label}
          className="phone-orbit phone-panel phone-pop"
          style={{ "--orbit-columns": orbitColumns(shown.items.length) } as CSSProperties}
        >
          {shown.items.map(({ label, icon: Icon, on, badge, run }, index) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              aria-current={on ? "page" : undefined}
              onClick={() => {
                setOpen(null);
                run();
              }}
              style={{ animationDelay: `${index * 35}ms` }}
              className={`phone-orbit-item phone-pop ${on ? "on" : ""}`}
            >
              <span className="phone-orbit-icon phone-glass">
                <Icon className="size-[22px]" />
                {badge ? <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent" /> : null}
              </span>
              <span className="phone-orbit-label">{label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {shown || trayOpen || workersOpen ? null : (
        // The minimized notifications, over the footer while the tray is
        // closed: without it they waited in the closed tray, out of sight (the
        // owner, 2026-10-29). The cards' own footer slot (`decisionFooterSlot.ts`,
        // as `app/shell/UsageFooter.tsx` mounts it on the desktop), so
        // `IncordCardToasts.tsx` portals its chips here, and back under its
        // pile in the tray while the tray, a menu or Workers is open.
        <div ref={setDecisionFooterSlot} aria-label="Minimized notifications" className="phone-chip-strip phone-panel" />
      )}
      <nav aria-label="Watchman" className="phone-footer phone-panel">
        {groups.map(({ id, label, icon: Icon, items }) => (
          <button
            key={id}
            type="button"
            aria-expanded={open === id}
            onClick={() => setOpen((was) => (was === id ? null : id))}
            className={`phone-tab ${current === id ? "on" : ""}`}
          >
            <span className="relative">
              <Icon className="size-[22px]" />
              {items.some((item) => item.badge) ? (
                <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-accent" />
              ) : null}
            </span>
            {label.toUpperCase()}
          </button>
        ))}
        <button
          type="button"
          aria-label={tray.count ? `Notifications (${tray.count})` : "Notifications"}
          aria-expanded={trayOpen}
          onClick={() => setOpen((was) => (was === "alerts" ? null : "alerts"))}
          className={`phone-tab ${trayOpen ? "on" : ""}`}
        >
          <span className="relative">
            <Bell className="size-[22px]" />
            {tray.count ? (
              <span className="absolute -top-1.5 -right-2.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[9px] font-semibold tracking-normal text-white tabular-nums">
                {tray.count}
              </span>
            ) : null}
          </span>
          ALERTS
        </button>
      </nav>
    </>
  );
}
