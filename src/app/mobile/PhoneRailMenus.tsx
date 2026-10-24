import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDown } from "../../shared/ui/icons";
import { Popover } from "../../shared/ui/Popover";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import {
  ACTIVE_MS,
  folderName,
  useTerminalAgents,
  type TerminalSession,
} from "../../features/sessions/model/terminalAgents";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { SpacesRailSections } from "../../features/spaces/ui/SpacesRailSections";
import type { SpaceSelection } from "../../features/spaces/model/spaces";

type Menu = "agents" | "companies";

/**
 * [`PhoneRailMenus`] with the agents running in a terminal kept live
 * (`terminalAgents.ts`). Rendered by `app/shell/Sidebar.tsx` on a phone only,
 * so the desktop never opens the feed.
 */
export function LivePhoneRailMenus(props: Omit<ComponentProps<typeof PhoneRailMenus>, "terminals">) {
  return <PhoneRailMenus {...props} terminals={useTerminalAgents()} />;
}

/**
 * The phone drawer's one row of three menus — Project ▾, Agent ▾, Company ▾ —
 * in place of the project rail, which on a phone opened as a second drawer
 * beside the first. Each lists what the rail's section of that name lists:
 * the projects (the drawer's own project picker, handed in as `project`), the
 * agents at work (Watchman's, then those running in a terminal), and the
 * companies with their departments.
 *
 * Rendered through `LivePhoneRailMenus` by `app/shell/Sidebar.tsx`
 * SidebarProjectPicker on a phone only (`phoneLayout.ts`); the desktop keeps
 * the rail (`ProjectRail.tsx`).
 */
export function PhoneRailMenus({
  project,
  agents,
  terminals = [],
  now = Date.now(),
  activeSessionId,
  onSelectAgent,
  spaceSelection,
  onOpenSpace,
  onManageCompanies,
  onOpenConnectors,
}: {
  project: ReactNode;
  agents: LiveAgent[];
  /** Agents running in a terminal on the desktop, live (`terminalAgents.ts`). */
  terminals?: TerminalSession[];
  /** The time activity is judged against; the clock unless a test pins it. */
  now?: number;
  activeSessionId?: string | null;
  onSelectAgent?: (sessionId: string) => void;
  spaceSelection?: SpaceSelection | null;
  onOpenSpace?: (selection: SpaceSelection) => void;
  onManageCompanies?: () => void;
  onOpenConnectors?: () => void;
}) {
  const [open, setOpen] = useState<Menu | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const toggle = (menu: Menu) => setOpen((current) => (current === menu ? null : menu));
  const working =
    agents.filter((agent) => !agent.done).length + terminals.filter((t) => now - t.lastMs < ACTIVE_MS).length;

  return (
    <div ref={row} className="grid h-10 shrink-0 grid-cols-3 items-center gap-1 border-b border-stroke px-2">
      <div className="min-w-0">{project}</div>
      <MenuButton label="Agent" count={working} open={open === "agents"} onClick={() => toggle("agents")} />
      {onOpenSpace ? (
        <MenuButton label="Company" open={open === "companies"} onClick={() => toggle("companies")} />
      ) : (
        <span />
      )}
      {open ? (
        <Popover
          anchor={row}
          side="bottom"
          align="start"
          width={row.current?.clientWidth}
          maxHeight={420}
          className="overflow-auto overscroll-contain p-1"
          onDismiss={() => setOpen(null)}
          aria-label={open === "agents" ? "Agents" : "Companies"}
        >
          {open === "agents" ? (
            <>
              <AgentList
                agents={agents}
                hasTerminals={terminals.length > 0}
                activeSessionId={activeSessionId}
                onSelect={(id) => {
                  setOpen(null);
                  onSelectAgent?.(id);
                }}
              />
              <TerminalList terminals={terminals} now={now} />
            </>
          ) : onOpenSpace ? (
            <SpacesRailSections
              selection={spaceSelection ?? null}
              capped={false}
              onOpen={(selection) => {
                setOpen(null);
                onOpenSpace(selection);
              }}
              onManageCompanies={onManageCompanies}
              onOpenConnectors={onOpenConnectors}
            />
          ) : null}
        </Popover>
      ) : null}
    </div>
  );
}

function MenuButton({ label, count, open, onClick }: { label: string; count?: number; open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={onClick}
      className={`flex h-8 min-w-0 items-center justify-center gap-1 rounded-md px-2 text-[13px] ${
        open ? "bg-content/10 text-content" : "text-content/75"
      }`}
    >
      <span className="truncate">{label}</span>
      {count ? <span className="rounded-full bg-accent/20 px-1.5 text-[11px] text-accent tabular-nums">{count}</span> : null}
      <ChevronDown className="size-3.5 shrink-0 opacity-60" strokeWidth={1.75} />
    </button>
  );
}

function AgentList({
  agents,
  hasTerminals,
  activeSessionId,
  onSelect,
}: {
  agents: LiveAgent[];
  hasTerminals: boolean;
  activeSessionId?: string | null;
  onSelect: (sessionId: string) => void;
}) {
  if (agents.length === 0) {
    return hasTerminals ? null : <p className="px-3 py-2.5 text-[13px] text-content/50">No agents at work right now.</p>;
  }
  return (
    <ul role="menu" className="flex flex-col gap-px">
      {agents.map((agent) => (
        <li key={agent.id} role="none">
          <button
            type="button"
            role="menuitem"
            onClick={() => onSelect(agent.id)}
            className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left ${
              agent.id === activeSessionId ? "bg-content/10" : "active:bg-content/8"
            }`}
          >
            <HarnessIcon harness={agent.harness} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] text-content">{agent.title}</span>
              <span className="block truncate text-[12px] text-content/50">{agent.done ? "Finished" : agent.activity}</span>
            </span>
            {agent.needsApproval ? <span aria-label="Waiting for you" className="size-2 shrink-0 rounded-full bg-amber-400" /> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

const KIND_LABEL = { prompt: "You", tool: "Tool", reply: "Agent" } as const;

/**
 * The agents running in a terminal: each one's folder and latest step, opened
 * in place to its live feed (read-only; they run in the desktop's terminal).
 */
function TerminalList({ terminals, now }: { terminals: TerminalSession[]; now: number }) {
  const [opened, setOpened] = useState<string | null>(null);
  if (terminals.length === 0) return null;
  return (
    <section aria-label="In a terminal" className="mt-1 border-t border-stroke pt-1">
      <p className="px-2.5 pb-1 pt-1.5 text-[11px] uppercase tracking-wide text-content/45">In a terminal</p>
      <ul className="flex flex-col gap-px">
        {terminals.map((t) => {
          const last = t.items[t.items.length - 1];
          const active = now - t.lastMs < ACTIVE_MS;
          const isOpen = opened === t.session;
          return (
            <li key={t.session}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpened(isOpen ? null : t.session)}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left ${isOpen ? "bg-content/10" : "active:bg-content/8"}`}
              >
                <span
                  aria-label={active ? "Working" : "Idle"}
                  className={`size-2 shrink-0 rounded-full ${active ? "bg-emerald-400" : "bg-content/25"}`}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-content">{folderName(t.cwd) || t.session.slice(0, 8)}</span>
                  <span className="block truncate text-[12px] text-content/50">{last ? last.text : ""}</span>
                </span>
              </button>
              {isOpen ? (
                <ol aria-label="Live feed" className="flex flex-col gap-1.5 px-3 pb-2 pt-1">
                  {t.items.map((item, i) => (
                    <li key={`${item.atMs}-${i}`} className="text-[12px] leading-snug">
                      <span className="mr-1.5 text-content/45">{KIND_LABEL[item.kind]}</span>
                      <span
                        className={
                          item.kind === "tool" ? "font-mono text-[11px] text-content/70" : "whitespace-pre-wrap break-words text-content"
                        }
                      >
                        {item.text}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
