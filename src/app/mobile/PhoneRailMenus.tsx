import { useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "../../shared/ui/icons";
import { Popover } from "../../shared/ui/Popover";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { SpacesRailSections } from "../../features/spaces/ui/SpacesRailSections";
import type { SpaceSelection } from "../../features/spaces/model/spaces";

type Menu = "agents" | "companies";

/**
 * The phone drawer's one row of three menus — Project ▾, Agent ▾, Company ▾ —
 * in place of the project rail, which on a phone opened as a second drawer
 * beside the first. Each lists what the rail's section of that name lists:
 * the projects (the drawer's own project picker, handed in as `project`), the
 * agents at work, and the companies with their departments.
 *
 * Rendered by `app/shell/Sidebar.tsx` SidebarProjectPicker on a phone only
 * (`phoneLayout.ts`); the desktop keeps the rail (`ProjectRail.tsx`).
 */
export function PhoneRailMenus({
  project,
  agents,
  activeSessionId,
  onSelectAgent,
  spaceSelection,
  onOpenSpace,
  onManageCompanies,
  onOpenConnectors,
}: {
  project: ReactNode;
  agents: LiveAgent[];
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
  const working = agents.filter((agent) => !agent.done).length;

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
            <AgentList
              agents={agents}
              activeSessionId={activeSessionId}
              onSelect={(id) => {
                setOpen(null);
                onSelectAgent?.(id);
              }}
            />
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
  activeSessionId,
  onSelect,
}: {
  agents: LiveAgent[];
  activeSessionId?: string | null;
  onSelect: (sessionId: string) => void;
}) {
  if (agents.length === 0) {
    return <p className="px-3 py-2.5 text-[13px] text-content/50">No agents at work right now.</p>;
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
