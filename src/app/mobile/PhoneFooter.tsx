import { useState, type ComponentType } from "react";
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
  Plus,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  Terminal,
  Zap,
} from "../../shared/ui/icons";
import "./phone.css";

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

  const groups: Group[] = [
    {
      id: "agents",
      label: "Agents",
      icon: Bot,
      items: [
        { label: "Sessions", icon: MessageSquare, on: active === "workspace", run: props.onShowSessions },
        { label: "New session", icon: Plus, on: false, run: props.onNewSession },
        { label: "Chat", icon: Sparkles, on: active === "chat", run: props.onOpenChat },
        { label: "Projects", icon: Folder, on: false, run: props.onShowProjects },
      ],
    },
    {
      id: "work",
      label: "Work",
      icon: Inbox,
      items: [
        { label: "Inbox", icon: Inbox, on: active === "inbox", badge: props.inboxUnseen, run: props.onOpenInbox },
        { label: "Automations", icon: Zap, on: active === "automations", run: props.onOpenAutomations },
      ],
    },
    {
      id: "code",
      label: "Code",
      icon: Terminal,
      items: [
        { label: "Explorer", icon: FolderTree, on: false, run: props.onShowFiles },
        { label: "Changes", icon: GitBranch, on: false, run: props.onShowChanges },
        { label: "Terminal", icon: Terminal, on: false, run: props.onToggleTerminal },
      ],
    },
    {
      id: "memory",
      label: "Memory",
      icon: Brain,
      items: [
        { label: "Memory", icon: Brain, on: active === "memory", run: props.onOpenMemory },
        ...(props.notesEnabled
          ? [{ label: "Notes", icon: StickyNote, on: active === "notes", run: props.onOpenNotes }]
          : []),
        { label: "Network", icon: Globe, on: active === "network", run: props.onOpenNetwork },
      ],
    },
    {
      id: "more",
      label: "More",
      icon: MoreHorizontal,
      items: [
        { label: "Search", icon: Search, on: active === "search", run: props.onOpenSearch },
        { label: "Settings", icon: Settings, on: active === "settings", run: props.onOpenSettings },
      ],
    },
  ];

  const current = groups.find((group) => group.items.some((item) => item.on))?.id ?? "agents";
  const shown = groups.find((group) => group.id === open) ?? null;

  return (
    <>
      {shown ? (
        <>
          <button
            type="button"
            aria-label="Close menu"
            className="phone-scrim"
            onClick={() => setOpen(null)}
          />
          <div role="menu" aria-label={shown.label} className="phone-submenu phone-glass phone-pop">
            <div className="px-3 pt-1 pb-2 text-[10px] tracking-[0.24em] text-content/50">
              {shown.label.toUpperCase()}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {shown.items.map(({ label, icon: Icon, on, badge, run }) => (
                <button
                  key={label}
                  type="button"
                  role="menuitem"
                  aria-current={on ? "page" : undefined}
                  onClick={() => {
                    setOpen(null);
                    run();
                  }}
                  className={`relative flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left text-[14px] active:scale-[0.98] ${
                    on ? "bg-accent/15 text-accent" : "phone-glass-lite"
                  }`}
                >
                  <Icon className="size-[18px] shrink-0" />
                  <span className="truncate">{label}</span>
                  {badge ? <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" /> : null}
                </button>
              ))}
            </div>
          </div>
        </>
      ) : null}
      <nav aria-label="Watchman" className="phone-footer phone-glass">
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
