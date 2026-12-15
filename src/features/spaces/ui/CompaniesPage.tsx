// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Building, Sparkles } from "../../../shared/ui/icons";

const UPCOMING_ITEMS = [
  {
    title: "Isolated company & department memory",
    detail: "Keep separate memory spaces for each company and department like Finance, Marketing, HR, and Ops.",
  },
  {
    title: "Shared Boardroom & department bots",
    detail: "Assign dedicated lead bots per department that coordinate in one shared company room.",
  },
  {
    title: "Per-company connector routing",
    detail: "Attach databases, mailboxes, GitHub, X, and LinkedIn directly to a company or single department.",
  },
] as const;

/**
 * Settings › Companies: gated with Coming Soon so users cannot create
 * companies from Settings while Company Workspaces are in active build.
 */
export function CompaniesPage({ onOpenConnectors }: { onOpenConnectors?: () => void } = {}) {
  return (
    <section
      data-settings-companies-coming-soon
      className="overflow-hidden rounded-xl border border-content/10 bg-content/[0.03] divide-y divide-content/5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-5">
        <div className="flex min-w-0 items-start gap-3.5">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent">
            <Building className="size-4" strokeWidth={1.75} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14px] font-semibold text-content">Company Workspaces</h2>
              <span className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10.5px] font-medium uppercase tracking-wider text-accent">
                <Sparkles className="size-3" />
                Coming Soon
              </span>
            </div>
            <p className="mt-1.5 max-w-xl text-[12.5px] leading-relaxed text-content/60">
              Creating companies, departments, and per-company memory rules is currently in active build.
              Company setup in Settings will unlock here soon.
            </p>
          </div>
        </div>

        {onOpenConnectors ? (
          <button
            type="button"
            onClick={onOpenConnectors}
            className="btn btn-sm shrink-0 rounded-md"
          >
            Open Connectors
          </button>
        ) : null}
      </div>

      {UPCOMING_ITEMS.map((item) => (
        <div key={item.title} className="flex items-start justify-between gap-6 px-5 py-3.5">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-content">{item.title}</div>
            <div className="mt-0.5 text-[12px] leading-relaxed text-content/50">{item.detail}</div>
          </div>
          <span className="shrink-0 rounded-md bg-content/[0.06] px-2 py-0.5 text-[11px] font-medium text-content/50">
            Coming Soon
          </span>
        </div>
      ))}
    </section>
  );
}
