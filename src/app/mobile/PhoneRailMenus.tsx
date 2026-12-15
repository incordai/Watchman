// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import { Bot, Building } from "../../shared/ui/icons";
import type { SpaceSelection } from "../../features/spaces/model/spaces";

/**
 * The phone drawer's one row of three controls — Project ▾, Agents, Company —
 * in place of the project rail. Agents and Company now open their full Studio
 * pages directly, with no inline "+" or settings icons.
 */
export function PhoneRailMenus({
  project,
  spaceSelection,
  onOpenSpace,
}: {
  project: ReactNode;
  spaceSelection?: SpaceSelection | null;
  onOpenSpace?: (selection: SpaceSelection) => void;
  onManageCompanies?: () => void;
  onOpenConnectors?: () => void;
}) {
  const agentsActive =
    spaceSelection?.kind === "agents-studio" || spaceSelection?.kind === "agent";
  const companyActive =
    spaceSelection?.kind === "company-studio" || spaceSelection?.kind === "company";

  return (
    <div className="grid h-10 shrink-0 grid-cols-3 items-center gap-1 border-b border-stroke px-2">
      <div className="min-w-0">{project}</div>
      {onOpenSpace ? (
        <>
          <button
            type="button"
            aria-pressed={agentsActive}
            onClick={() => onOpenSpace({ kind: "agents-studio" })}
            className={`flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] ${
              agentsActive ? "bg-selection text-content" : "text-content/75 hover:bg-content/10 hover:text-content"
            }`}
          >
            <Bot className="size-3.5 shrink-0 opacity-70" strokeWidth={1.75} />
            <span className="truncate">Agents</span>
          </button>
          <button
            type="button"
            aria-pressed={companyActive}
            onClick={() => onOpenSpace({ kind: "company-studio" })}
            className={`flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] ${
              companyActive ? "bg-selection text-content" : "text-content/75 hover:bg-content/10 hover:text-content"
            }`}
          >
            <Building className="size-3.5 shrink-0 opacity-70" strokeWidth={1.75} />
            <span className="truncate">Company</span>
          </button>
        </>
      ) : null}
    </div>
  );
}
