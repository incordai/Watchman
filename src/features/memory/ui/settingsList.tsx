// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { RefreshCw, Search } from "../../../shared/ui/icons";

/*
 * The Skills settings page's building blocks, shared by the Guards and Rules
 * pages so all three read as one family: a count + filter toolbar, one bordered
 * list of thin rows, and a side panel for the selected item.
 */

export const TOOLBAR_BUTTON =
  "rounded-md border border-content/10 px-2.5 py-1 text-[12px] text-content/70 hover:bg-content/10 disabled:opacity-40";

export const ICON_BUTTON =
  "grid size-6 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";

export const LIST_FRAME = "overflow-hidden rounded-lg border border-content/10";

export const LIST_ROW = "border-b border-content/5 px-3 py-2 last:border-b-0";

export const PANEL_BOX = "overflow-hidden rounded-lg border border-content/10 bg-content/[0.03]";

export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "warn" | "ok";
}) {
  const colors = {
    neutral: "bg-content/10 text-content/60",
    accent: "bg-accent/15 text-accent",
    warn: "bg-amber-500/15 text-amber-500",
    ok: "bg-emerald-500/15 text-emerald-400",
  }[tone];
  return (
    <span
      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${colors}`}
    >
      {children}
    </span>
  );
}

export function FilterBox({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <label className="flex h-7 w-52 min-w-0 flex-1 items-center gap-2 rounded-md border border-content/10 px-2 text-content/45 focus-within:border-content/20">
      <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Filter"
        aria-label={label}
        spellCheck={false}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35"
      />
    </label>
  );
}

export function RefreshButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={ICON_BUTTON}>
      <RefreshCw className="size-3.5" strokeWidth={1.75} />
    </button>
  );
}

/** The Skills page frame: a scrolling column, plus a side panel when one is open. */
export function ListPageFrame({
  container,
  panel,
  children,
}: {
  /** Container-query name, so the panel moves beside the list on wide windows. */
  container: "guards" | "rules";
  panel?: ReactNode;
  children: ReactNode;
}) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const row = container === "guards" ? "@3xl/guards:flex-row" : "@3xl/rules:flex-row";
  const wrap = container === "guards" ? "@container/guards" : "@container/rules";
  return (
    <div className={`${wrap} flex min-h-0 min-w-0 flex-1`}>
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${row}`}>
        <div ref={lockOverscroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none">
          <div className={`mx-auto w-full max-w-5xl py-8 ${panel ? "px-4" : "px-8"}`}>
            {children}
          </div>
        </div>
        {panel}
      </div>
    </div>
  );
}

/** Classes for the side panel, per container, matching the Skills preview pane. */
export function sidePanelClass(container: "guards" | "rules"): string {
  const wide =
    container === "guards"
      ? "@3xl/guards:max-w-[560px] @3xl/guards:border-t-0 @3xl/guards:border-l"
      : "@3xl/rules:max-w-[560px] @3xl/rules:border-t-0 @3xl/rules:border-l";
  return `flex min-h-0 min-w-0 flex-1 flex-col border-t border-stroke ${wide}`;
}
