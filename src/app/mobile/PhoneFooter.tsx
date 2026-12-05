// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ComponentType, type CSSProperties } from "react";
import {
  Bot,
  Brain,
  Eye,
  EyeOff,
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
import { saveMaskEmails, useMaskEmails } from "../../features/settings/model/displayPrefs";
import { worksHere, type PhoneEntryId } from "../../platform/web/surface";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import { useTerminalAgents } from "../../features/sessions/model/terminalAgents";
import { PhoneWorkers, workingCount } from "./PhoneWorkers";
import "./phone.css";

/**
 * How many columns a tab's menu lays its entries in (`phone.css` .phone-orbit):
 * up to three in one line; four to six over two lines; seven or more in four
 * balanced columns so none is squeezed past a phone's width or cut off.
 */
export function orbitColumns(count: number): number {
  if (count <= 3) return Math.max(count, 1);
  if (count <= 6) return Math.ceil(count / 2);
  return 4;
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
  entry?: PhoneEntryId;
  label: string;
  icon: ComponentType<{ className?: string }>;
  on: boolean;
  badge?: boolean;
  run: () => void;
};

type FooterTab = {
  id: "station" | "chat" | "design" | "settings" | "more";
  label: string;
  icon: ComponentType<{ className?: string }>;
  active: boolean;
  badge?: boolean;
  menuItems?: Item[];
  onPress: () => void;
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

const MORE_SURFACES = new Set<PhoneSurface>([
  "inbox",
  "automations",
  "memory",
  "notes",
  "network",
  "search",
]);

/**
 * The phone's 5-tab navigation bar: Station · Chat · Design · Settings · More.
 *
 * Primary tabs navigate in a single tap. Tapping Station while already on
 * Station opens the quick workspace orbit (Sessions, New session, Projects,
 * Explorer, Changes, Workers); More opens the floating glass orbit for every
 * secondary surface (Inbox, Automations, Workers, Memory, Notes, Network,
 * Explorer, Changes, Projects, New session, and Privacy Hide/Show).
 */
export function PhoneFooter(props: Props) {
  const [open, setOpen] = useState<"station" | "more" | "workers" | null>(null);
  const { active } = props;
  const masked = useMaskEmails();
  const terminals = useTerminalAgents();
  const workersOpen = open === "workers";
  const working = workingCount(props.liveAgents, terminals, Date.now());

  const filterWorking = (items: Item[]) =>
    items.filter((item) => !item.entry || worksHere(item.entry));

  const stationItems = filterWorking([
    { entry: "footer:sessions", label: "Sessions", icon: MessageSquare, on: active === "workspace", run: props.onShowSessions },
    { entry: "footer:new-session", label: "New session", icon: Plus, on: false, run: props.onNewSession },
    { entry: "footer:projects", label: "Projects", icon: Folder, on: false, run: props.onShowProjects },
    { entry: "footer:explorer", label: "Explorer", icon: FolderTree, on: false, run: props.onShowFiles },
    { entry: "footer:changes", label: "Changes", icon: GitBranch, on: false, run: props.onShowChanges },
    { entry: "footer:workers", label: "Workers", icon: Users, on: false, badge: working > 0, run: () => setOpen("workers") },
  ]);

  const moreItems = filterWorking([
    { entry: "footer:inbox", label: "Inbox", icon: Inbox, on: active === "inbox", badge: props.inboxUnseen, run: props.onOpenInbox },
    { entry: "footer:automations", label: "Automations", icon: Zap, on: active === "automations", run: props.onOpenAutomations },
    { entry: "footer:workers", label: "Workers", icon: Users, on: false, badge: working > 0, run: () => setOpen("workers") },
    { entry: "footer:memory", label: "Memory", icon: Brain, on: active === "memory", run: props.onOpenMemory },
    ...(props.notesEnabled
      ? [{ entry: "footer:notes", label: "Notes", icon: StickyNote, on: active === "notes", run: props.onOpenNotes } satisfies Item]
      : []),
    { entry: "footer:network", label: "Network", icon: Globe, on: active === "network", run: props.onOpenNetwork },
    { entry: "footer:explorer", label: "Explorer", icon: FolderTree, on: false, run: props.onShowFiles },
    { entry: "footer:changes", label: "Changes", icon: GitBranch, on: false, run: props.onShowChanges },
    { entry: "footer:projects", label: "Projects", icon: Folder, on: false, run: props.onShowProjects },
    { entry: "footer:new-session", label: "New session", icon: Plus, on: false, run: props.onNewSession },
    { entry: "footer:search", label: "Search", icon: Search, on: active === "search", run: props.onOpenSearch },
    { entry: "footer:terminal", label: "Terminal", icon: Terminal, on: false, run: props.onToggleTerminal },
    {
      label: masked ? "Show data" : "Hide data",
      icon: masked ? Eye : EyeOff,
      on: !masked,
      run: () => saveMaskEmails(!masked),
    },
  ]);

  const tabs: FooterTab[] = [
    {
      id: "station",
      label: "Station",
      icon: Bot,
      active: active === "workspace",
      badge: working > 0 && active !== "workspace",
      menuItems: stationItems,
      onPress: () => {
        if (active === "workspace") {
          setOpen((was) => (was === "station" ? null : "station"));
        } else {
          setOpen(null);
          props.onShowSessions();
        }
      },
    },
    ...(worksHere("footer:chat")
      ? [
          {
            id: "chat" as const,
            label: "Chat",
            icon: Sparkles,
            active: active === "chat",
            onPress: () => {
              setOpen(null);
              props.onOpenChat();
            },
          },
        ]
      : []),
    ...(props.onOpenDesign && worksHere("footer:design")
      ? [
          {
            id: "design" as const,
            label: "Design",
            icon: Palette,
            active: active === "design",
            onPress: () => {
              setOpen(null);
              props.onOpenDesign?.();
            },
          },
        ]
      : []),
    ...(worksHere("footer:settings")
      ? [
          {
            id: "settings" as const,
            label: "Settings",
            icon: Settings,
            active: active === "settings",
            onPress: () => {
              setOpen(null);
              props.onOpenSettings();
            },
          },
        ]
      : []),
    ...(moreItems.length > 0
      ? [
          {
            id: "more" as const,
            label: "More",
            icon: MoreHorizontal,
            active: MORE_SURFACES.has(active),
            badge: props.inboxUnseen || working > 0,
            menuItems: moreItems,
            onPress: () => setOpen((was) => (was === "more" ? null : "more")),
          },
        ]
      : []),
  ];

  const shownTab = open === "station" || open === "more"
    ? tabs.find((tab) => tab.id === open) ?? null
    : null;
  const shownItems = shownTab?.menuItems ?? null;

  return (
    <>
      {shownTab || workersOpen ? (
        <button type="button" aria-label="Close menu" className="phone-scrim" onClick={() => setOpen(null)} />
      ) : null}
      {workersOpen ? (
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
      {shownTab && shownItems ? (
        <div
          role="menu"
          aria-label={shownTab.label}
          className="phone-orbit phone-panel phone-pop"
          style={{ "--orbit-columns": orbitColumns(shownItems.length) } as CSSProperties}
        >
          {shownItems.map(({ label, icon: Icon, on, badge, run }, index) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              aria-current={on ? "page" : undefined}
              onClick={() => {
                setOpen(null);
                run();
              }}
              style={{ animationDelay: `${index * 24}ms` }}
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
      <div
        ref={setDecisionFooterSlot}
        aria-label="Minimized notifications"
        data-notice-floor
        className="phone-chip-strip"
      />
      <nav aria-label="Watchman" data-notice-floor className="phone-footer phone-panel">
        {tabs.map(({ id, label, icon: Icon, active: isTabActive, badge, menuItems, onPress }) => (
          <button
            key={id}
            type="button"
            aria-current={isTabActive ? "page" : undefined}
            aria-expanded={menuItems ? open === id : undefined}
            onClick={onPress}
            className={`phone-tab ${isTabActive || open === id ? "on" : ""}`}
          >
            <span className="relative">
              <Icon className="size-[22px]" />
              {badge ? (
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
