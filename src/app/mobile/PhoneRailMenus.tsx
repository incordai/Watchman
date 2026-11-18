// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "../../shared/ui/icons";
import { Popover } from "../../shared/ui/Popover";
import { SpacesRailSections } from "../../features/spaces/ui/SpacesRailSections";
import type { SpaceSelection } from "../../features/spaces/model/spaces";

type Menu = "agents" | "companies";

/**
 * The phone drawer's one row of three menus — Project ▾, Agent ▾, Company ▾ —
 * in place of the project rail, which on a phone opened as a second drawer
 * beside the first. Each lists what the rail's section of that name lists:
 * the projects (the drawer's own project picker, handed in as `project`), your
 * agents, and the companies with their departments.
 *
 * The coding sessions at work are not here: they have their own Workers button
 * in the footer (`PhoneWorkers.tsx`; the owner, 2026-10-28 — Agent ▾ had listed
 * them while the agents sat in Company ▾).
 *
 * Rendered by `app/shell/SidebarProjectPicker.tsx` on a phone only
 * (`phoneLayout.ts`); the desktop keeps the rail (`ProjectRail.tsx`).
 */
export function PhoneRailMenus({
  project,
  spaceSelection,
  onOpenSpace,
  onManageCompanies,
  onOpenConnectors,
}: {
  project: ReactNode;
  spaceSelection?: SpaceSelection | null;
  onOpenSpace?: (selection: SpaceSelection) => void;
  onManageCompanies?: () => void;
  onOpenConnectors?: () => void;
}) {
  const [open, setOpen] = useState<Menu | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const toggle = (menu: Menu) => setOpen((current) => (current === menu ? null : menu));

  return (
    <div ref={row} className="grid h-10 shrink-0 grid-cols-3 items-center gap-1 border-b border-stroke px-2">
      <div className="min-w-0">{project}</div>
      {onOpenSpace ? (
        <>
          <MenuButton label="Agent" open={open === "agents"} onClick={() => toggle("agents")} />
          <MenuButton label="Company" open={open === "companies"} onClick={() => toggle("companies")} />
        </>
      ) : null}
      {open && onOpenSpace ? (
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
          <SpacesRailSections
            only={open}
            selection={spaceSelection ?? null}
            capped={false}
            onOpen={(selection) => {
              setOpen(null);
              onOpenSpace(selection);
            }}
            onManageCompanies={onManageCompanies}
            onOpenConnectors={onOpenConnectors}
          />
        </Popover>
      ) : null}
    </div>
  );
}

function MenuButton({ label, open, onClick }: { label: string; open: boolean; onClick: () => void }) {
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
      <ChevronDown className="size-3.5 shrink-0 opacity-60" strokeWidth={1.75} />
    </button>
  );
}
