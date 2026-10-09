import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { PhoneAutomations } from "./PhoneAutomations";
import { PhoneMore } from "./PhoneMore";
import { PhoneNotes } from "./PhoneNotes";
import { PhoneSessions } from "./PhoneSessions";
import { PhoneSoon } from "./PhoneSoon";
import { PhoneTerminal } from "./PhoneTerminal";
import {
  GROUPS,
  groupOf,
  PhoneChromeContext,
  saveNavigation,
  savedLastSections,
  savedSection,
  sectionById,
  type GroupId,
  type PhoneChrome,
  type SectionId,
} from "./phoneNav";
import "./phone.css";

/**
 * The phone app: the web client on a narrow screen. `main.tsx` renders this
 * instead of the desktop `App` when `wantsPhoneLayout()` (phoneLayout.ts).
 *
 * Laid out like the owner app (incord-memory-service assets/owner): a top
 * bar, the page, and a floating glass dock of main tabs (`phoneNav.ts`).
 * Tapping a main tab pops its pages up from the dock. A conversation trades
 * the dock for its composer, whose menu button brings the dock back over it.
 * Each page reaches the desktop only through commands the web bridge carries
 * (`platform/web/bridge.ts`).
 */
export function PhoneApp() {
  const [section, setSection] = useState<SectionId>(savedSection);
  const [lastSections, setLastSections] = useState(savedLastSections);
  /** The main tab whose pages are popped up, if any. */
  const [popup, setPopup] = useState<GroupId | null>(null);
  /** The dock, brought back over a composer by its menu button. */
  const [summoned, setSummoned] = useState(false);
  /** Pages with their own bottom bar (a composer) showing now. */
  const [bottomClaims, setBottomClaims] = useState<ReadonlySet<SectionId>>(new Set());
  /** Pages opened so far: each keeps its place while another is shown. */
  const [visited, setVisited] = useState<ReadonlySet<SectionId>>(() => new Set([section]));

  const group = groupOf(section);

  useEffect(() => {
    saveNavigation(section, lastSections);
  }, [section, lastSections]);

  // The page follows the phone's own light or dark setting.
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => document.documentElement.classList.toggle("theme-light", query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  const show = useCallback((next: SectionId) => {
    setSection(next);
    setLastSections((current) => ({ ...current, [groupOf(next).id]: next }));
    setVisited((current) => (current.has(next) ? current : new Set(current).add(next)));
    setPopup(null);
    setSummoned(false);
  }, []);

  const tapGroup = (id: GroupId) => {
    const target = GROUPS.find((g) => g.id === id) ?? GROUPS[0];
    if (target.id !== group.id) {
      show(lastSections[target.id] ?? target.sections[0].id);
    }
    // A main tab with several pages shows them; tapping it again hides them.
    setPopup(target.sections.length > 1 && !(popup === target.id) ? target.id : null);
    if (target.sections.length === 1) setSummoned(false);
  };

  const chrome = useMemo<PhoneChrome>(
    () => ({
      claimBottom: (claimed) => {
        setBottomClaims((current) => new Set(current).add(claimed));
        return () =>
          setBottomClaims((current) => {
            const next = new Set(current);
            next.delete(claimed);
            return next;
          });
      },
      summonDock: () => setSummoned(true),
    }),
    [],
  );

  const composerShown = bottomClaims.has(section);
  const dockShown = !composerShown || summoned;
  const dismiss = () => {
    setPopup(null);
    setSummoned(false);
  };
  const current = sectionById(section);

  return (
    <PhoneChromeContext.Provider value={chrome}>
      <div data-phone-app className="phone-shell flex h-dvh flex-col text-content">
        <div className="phone-aura" aria-hidden>
          <b className="a1" />
          <b className="a2" />
          <b className="a3" />
        </div>

        <header
          className="relative z-10 flex shrink-0 items-center gap-3 px-4 pb-2"
          style={{ paddingTop: "calc(12px + env(safe-area-inset-top))" }}
        >
          <img src="/watchman.png" alt="" className="size-8 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-bold tracking-[0.26em]">WATCHMAN</div>
            <div className="truncate text-[10px] tracking-[0.2em] text-content/55 uppercase">
              {group.label} · {current.label}
            </div>
          </div>
          <span className="phone-glass-lite flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] tracking-wide text-content/75">
            <span className="size-1.5 rounded-full bg-emerald-400" />
            {location.hostname}
          </span>
        </header>

        <main className="relative min-h-0 flex-1">
          {GROUPS.flatMap((g) => g.sections).map(({ id }) =>
            visited.has(id) ? (
              <Page key={id} active={id === section}>
                {page(id, id === section)}
              </Page>
            ) : null,
          )}
        </main>

        {popup || summoned ? (
          <button type="button" aria-label="Close menu" className="phone-scrim" onClick={dismiss} />
        ) : null}

        {dockShown ? (
          <nav
            aria-label="Watchman"
            className={`phone-dock phone-glass ${summoned ? "summoned phone-pop" : ""}`}
          >
            {GROUPS.map(({ id, label, icon: Icon }) => {
              const on = id === group.id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={on ? "page" : undefined}
                  aria-expanded={GROUPS.find((g) => g.id === id)!.sections.length > 1 ? popup === id : undefined}
                  onClick={() => tapGroup(id)}
                  className={`phone-tab ${on ? "on" : ""}`}
                >
                  <Icon className="size-[22px]" />
                  {label.toUpperCase()}
                </button>
              );
            })}
          </nav>
        ) : null}

        {popup ? (
          <SubMenu
            group={popup}
            current={section}
            onPick={show}
          />
        ) : null}
      </div>
    </PhoneChromeContext.Provider>
  );
}

/** The pages of one main tab, popped up from the dock. */
function SubMenu({
  group,
  current,
  onPick,
}: {
  group: GroupId;
  current: SectionId;
  onPick: (section: SectionId) => void;
}) {
  const target = GROUPS.find((g) => g.id === group) ?? GROUPS[0];
  return (
    <div role="menu" aria-label={target.label} className="phone-submenu phone-glass phone-pop">
      <div className="px-3 pt-1 pb-2 text-[10px] tracking-[0.24em] text-content/50">
        {target.label.toUpperCase()}
      </div>
      <div className="flex flex-col gap-1">
        {target.sections.map(({ id, label, hint, icon: Icon }) => {
          const on = id === current;
          return (
            <button
              key={id}
              type="button"
              role="menuitem"
              aria-current={on ? "page" : undefined}
              onClick={() => onPick(id)}
              className={`flex items-center gap-3 rounded-2xl px-3 py-2.5 text-left active:bg-content/10 ${
                on ? "bg-accent/12" : ""
              }`}
            >
              <span
                className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${
                  on ? "bg-accent text-white" : "phone-glass-lite text-content/80"
                }`}
              >
                <Icon className="size-[18px]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-[15px] font-medium ${on ? "text-accent" : ""}`}>{label}</span>
                <span className="block truncate text-[12px] text-content/50">{hint}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function page(id: SectionId, active: boolean): ReactNode {
  switch (id) {
    case "sessions":
      return <PhoneSessions />;
    case "automations":
      return <PhoneAutomations />;
    case "terminal":
      return <PhoneTerminal active={active} />;
    case "notes":
      return <PhoneNotes />;
    case "settings":
      return <PhoneMore />;
    default:
      return <PhoneSoon section={id} />;
  }
}

function Page({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <section
      aria-hidden={!active}
      className={active ? "absolute inset-0 flex flex-col overflow-hidden" : "hidden"}
    >
      {children}
    </section>
  );
}
