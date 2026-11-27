// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ComponentType, type CSSProperties } from "react";
import {
  Bot,
  Brain,
  Folder,
  FolderTree,
  GitBranch,
  Globe,
  Inbox,
  MessageSquare,
  MoreHorizontal,
  Palette,
  Plus,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  Terminal,
  Users,
  Zap,
} from "../../shared/ui/icons";
import { setDecisionFooterSlot } from "../../features/notifications/model/decisionFooterSlot";
import { worksHere, type PhoneEntryId } from "../../platform/web/surface";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import { useTerminalAgents } from "../../features/sessions/model/terminalAgents";
import { PhoneWorkers, workingCount } from "./PhoneWorkers";
import "./phone.css";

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
  | "design"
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
  onOpenDesign?: () => void;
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
  // footer, and Work carries a dot while any is working.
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
        ...(props.onOpenDesign
          ? [{ entry: "footer:design", label: "Design", icon: Palette, on: active === "design", run: props.onOpenDesign } satisfies Item]
          : []),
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

  // The notifications are not here: they float over every page, above this
  // footer and the message box, in the app's one notice stack
  // (`app/shell/NoticeStack.tsx`; Ravi, 2026-11-02: seen at once, without
  // opening a tray first). This footer is one of what the stack keeps clear
  // of (`data-notice-floor`).
  return (
    <>
      {shown || workersOpen ? (
        <button type="button" aria-label="Close menu" className="phone-scrim" onClick={() => setOpen(null)} />
      ) : null}
      {workersOpen ? (
        // Workers slide up over the footer on a glass panel that scrolls when
        // the list is long.
        <section aria-label="Workers" className="phone-sheet phone-workers phone-panel phone-pop">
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
      {/* The minimized notifications (the owner, 2026-10-29: a minimized card
          vanished out of sight), in a strip of their own between the page and
          this footer: in the app's column, not over it, so the page and its
          message box move up to make room and nothing covers them (Ravi,
          2026-11-02); gone while it holds no chip (`phone.css`). The cards'
          own footer slot (`decisionFooterSlot.ts`, as `app/shell/UsageFooter.tsx`
          mounts it on the desktop), so `IncordCardToasts.tsx` portals its
          chips here. The notice stack keeps clear of it (`data-notice-floor`). */}
      <div
        ref={setDecisionFooterSlot}
        aria-label="Minimized notifications"
        data-notice-floor
        className="phone-chip-strip"
      />
      <nav aria-label="Watchman" data-notice-floor className="phone-footer phone-panel">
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
      </nav>
    </>
  );
}
