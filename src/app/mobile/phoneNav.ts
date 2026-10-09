import { createContext, useContext, useEffect } from "react";
import {
  Bot,
  Brain,
  FolderTree,
  GitBranch,
  Globe,
  Inbox,
  MessageSquare,
  MoreHorizontal,
  Settings,
  Sparkles,
  StickyNote,
  Terminal,
  Zap,
  type IconComponent,
} from "../../shared/ui/icons";

/**
 * The phone app's map: the dock's main tabs (`PhoneApp.tsx`), each with the
 * pages it pops up as a sub-menu, covering what the desktop's rails offer
 * (`app/shell/ProjectRail.tsx`, `Sidebar.tsx`).
 */
export type SectionId =
  | "sessions"
  | "chat"
  | "inbox"
  | "automations"
  | "terminal"
  | "files"
  | "changes"
  | "memory"
  | "notes"
  | "network"
  | "settings";

export type GroupId = "agents" | "work" | "code" | "memory" | "more";

export type Section = {
  id: SectionId;
  label: string;
  hint: string;
  icon: IconComponent;
};

export type Group = {
  id: GroupId;
  label: string;
  icon: IconComponent;
  sections: Section[];
};

export const GROUPS: Group[] = [
  {
    id: "agents",
    label: "Agents",
    icon: Bot,
    sections: [
      { id: "sessions", label: "Sessions", hint: "Conversations in your projects", icon: MessageSquare },
      { id: "chat", label: "Chat", hint: "Ask anything, outside a project", icon: Sparkles },
    ],
  },
  {
    id: "work",
    label: "Work",
    icon: Inbox,
    sections: [
      { id: "inbox", label: "Inbox", hint: "Issues and pull requests for you", icon: Inbox },
      { id: "automations", label: "Automations", hint: "Scheduled and triggered runs", icon: Zap },
    ],
  },
  {
    id: "code",
    label: "Code",
    icon: Terminal,
    sections: [
      { id: "terminal", label: "Terminal", hint: "A shell on your computer", icon: Terminal },
      { id: "files", label: "Files", hint: "Browse a project's files", icon: FolderTree },
      { id: "changes", label: "Changes", hint: "Uncommitted work and worktrees", icon: GitBranch },
    ],
  },
  {
    id: "memory",
    label: "Memory",
    icon: Brain,
    sections: [
      { id: "memory", label: "Memory", hint: "What your agents remember", icon: Brain },
      { id: "notes", label: "Notes", hint: "Your notes", icon: StickyNote },
      { id: "network", label: "Network", hint: "Your machines and team", icon: Globe },
    ],
  },
  {
    id: "more",
    label: "More",
    icon: MoreHorizontal,
    sections: [
      { id: "settings", label: "Settings", hint: "This phone and its connection", icon: Settings },
    ],
  },
];

export function groupOf(section: SectionId): Group {
  return GROUPS.find((group) => group.sections.some((s) => s.id === section)) ?? GROUPS[0];
}

export function sectionById(id: SectionId): Section {
  return groupOf(id).sections.find((section) => section.id === id) ?? GROUPS[0].sections[0];
}

const SECTION_KEY = "watchman.phone.section";
const LAST_KEY = "watchman.phone.lastSections";

const ALL_SECTIONS = new Set<string>(GROUPS.flatMap((g) => g.sections.map((s) => s.id)));

function isSection(value: unknown): value is SectionId {
  return typeof value === "string" && ALL_SECTIONS.has(value);
}

/** The page the phone shows on opening: the last one, else Sessions. */
export function savedSection(): SectionId {
  try {
    const saved = localStorage.getItem(SECTION_KEY);
    return isSection(saved) ? saved : "sessions";
  } catch {
    return "sessions";
  }
}

/** Each main tab's last page, so tapping it returns there. */
export function savedLastSections(): Partial<Record<GroupId, SectionId>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    const out: Partial<Record<GroupId, SectionId>> = {};
    for (const group of GROUPS) {
      const value = (parsed as Record<string, unknown>)[group.id];
      if (isSection(value) && groupOf(value).id === group.id) out[group.id] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveNavigation(
  section: SectionId,
  lastSections: Partial<Record<GroupId, SectionId>>,
) {
  try {
    localStorage.setItem(SECTION_KEY, section);
    localStorage.setItem(LAST_KEY, JSON.stringify(lastSections));
  } catch {
    // Opens on Sessions next time.
  }
}

/**
 * What a page can ask of the shell: a conversation trades the dock for its
 * composer, and its menu button brings the dock back over it, as the owner
 * app does.
 */
export type PhoneChrome = {
  /** Hides the dock while `section` is shown; returns the release. */
  claimBottom: (section: SectionId) => () => void;
  /** Shows the dock over the composer. */
  summonDock: () => void;
};

export const PhoneChromeContext = createContext<PhoneChrome>({
  claimBottom: () => () => {},
  summonDock: () => {},
});

/** For a page with its own bottom bar (a composer) on `section`. */
export function useBottomBar(section: SectionId): PhoneChrome {
  const chrome = useContext(PhoneChromeContext);
  useEffect(() => chrome.claimBottom(section), [chrome, section]);
  return chrome;
}
