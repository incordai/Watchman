import {
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  MessageSquare,
  MoreHorizontal,
  StickyNote,
  Terminal,
} from "../../shared/ui/icons";
import { PhoneMore } from "./PhoneMore";
import { PhoneNotes } from "./PhoneNotes";
import { PhoneSessions } from "./PhoneSessions";
import { PhoneTerminal } from "./PhoneTerminal";

/**
 * The phone app: the web client on a narrow screen. `main.tsx` renders this
 * instead of the desktop `App` when `wantsPhoneLayout()` (phoneLayout.ts).
 * One screen at a time, switched by the footer menu. Each tab reaches the
 * desktop only through commands the web bridge carries (`platform/web/bridge.ts`).
 */
type TabId = "sessions" | "terminal" | "notes" | "more";

const TABS: { id: TabId; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { id: "sessions", label: "Sessions", icon: MessageSquare },
  { id: "terminal", label: "Terminal", icon: Terminal },
  { id: "notes", label: "Notes", icon: StickyNote },
  { id: "more", label: "More", icon: MoreHorizontal },
];

const TAB_KEY = "watchman.phone.tab";

function savedTab(): TabId {
  try {
    const saved = localStorage.getItem(TAB_KEY);
    return TABS.some((tab) => tab.id === saved) ? (saved as TabId) : "sessions";
  } catch {
    return "sessions";
  }
}

export function PhoneApp() {
  const [tab, setTab] = useState<TabId>(savedTab);

  useEffect(() => {
    try {
      localStorage.setItem(TAB_KEY, tab);
    } catch {
      // Opens on Sessions next time.
    }
  }, [tab]);

  // The page follows the phone's own light or dark setting.
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () =>
      document.documentElement.classList.toggle("theme-light", query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  return (
    <div
      data-phone-app
      className="flex h-dvh flex-col bg-background-base text-content"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <main className="relative min-h-0 flex-1">
        {/* Each tab keeps its place while another is shown. */}
        <TabPanel active={tab === "sessions"}>
          <PhoneSessions />
        </TabPanel>
        <TabPanel active={tab === "terminal"}>
          <PhoneTerminal active={tab === "terminal"} />
        </TabPanel>
        <TabPanel active={tab === "notes"}>
          <PhoneNotes />
        </TabPanel>
        <TabPanel active={tab === "more"}>
          <PhoneMore />
        </TabPanel>
      </main>
      <nav
        aria-label="Watchman"
        className="flex shrink-0 border-t border-stroke bg-background-base"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {TABS.map(({ id, label, icon: Icon }) => {
          const current = tab === id;
          return (
            <button
              key={id}
              type="button"
              aria-current={current ? "page" : undefined}
              onClick={() => setTab(id)}
              className={`flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] ${
                current ? "text-accent" : "text-content/55"
              }`}
            >
              <Icon className="size-5" />
              {label}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

function TabPanel({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  return (
    <section
      aria-hidden={!active}
      className={
        active ? "absolute inset-0 flex flex-col overflow-hidden" : "hidden"
      }
    >
      {children}
    </section>
  );
}
