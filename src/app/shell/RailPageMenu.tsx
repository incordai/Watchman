// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, type KeyboardEvent } from "react";
import { FoldVertical, UnfoldVertical, type IconComponent } from "../../shared/ui/icons";
import { IncordWordmark } from "../../shared/ui/IncordLogo";
import { readAppVersion } from "../model/updater";
import { RailAction } from "./RailAction";
import { ThemeSwitch } from "./ThemeSwitch";

/*
 * The top of the full project rail (`ProjectRail.tsx`): Incord's wordmark,
 * the light/dark switch, and Search with the pages, as rows or, folded, as
 * one row of icons. The collapsed strip draws its own (`Sidebar.tsx`
 * CompactProjectRail).
 */

/** One entry of the rail's menu: Search or a page. */
export type RailMenuItem = {
  label: string;
  icon: IconComponent;
  onClick?: () => void;
  onOpenContextMenu?: (x: number, y: number) => void;
  active: boolean;
  dot?: boolean;
  shortcut?: string;
  ariaLabel: string;
};

/** Hides the rail's menu to its icon row, or shows it again; beside the logo. */
function MenuFoldButton({ folded, onToggle }: { folded: boolean; onToggle: () => void }) {
  const Icon = folded ? UnfoldVertical : FoldVertical;
  const label = folded ? "Show" : "Hide";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!folded}
      aria-label={label}
      title={label}
      className="grid size-8 shrink-0 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content"
    >
      <Icon className="size-4 opacity-70" strokeWidth={1.75} />
    </button>
  );
}

function opensMenuKey(event: KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

/**
 * One icon of the folded menu. The icons share the rail's width on one line,
 * shrinking as it narrows; the hovered (or focused) one widens and slides its
 * name out while the others shrink to make room.
 */
function FoldedMenuIcon({ label, icon: Icon, onClick, onOpenContextMenu, active, dot, ariaLabel }: Omit<RailMenuItem, "shortcut">) {
  return (
    <button
      type="button"
      onClick={onClick}
      // Opens as the unfolded row does (`RailAction.tsx`): by right-click, the
      // menu key or Shift+F10, focusing the icon so closing returns there.
      onContextMenu={
        onOpenContextMenu
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus();
              onOpenContextMenu(event.clientX, event.clientY);
            }
          : undefined
      }
      onKeyDown={
        onOpenContextMenu
          ? (event) => {
              if (!opensMenuKey(event)) return;
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.focus();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenContextMenu(rect.left, rect.bottom);
            }
          : undefined
      }
      aria-label={ariaLabel}
      aria-current={active ? "page" : undefined}
      className={`group/rail relative flex h-8 min-w-0 max-w-8 flex-1 items-center justify-center overflow-hidden rounded-md px-2 transition-[max-width] duration-200 ease-out hover:max-w-40 hover:flex-none focus-visible:max-w-40 focus-visible:flex-none motion-reduce:transition-none ${
        active ? "bg-selection text-content" : "text-content/50 hover:bg-content/10 hover:text-content"
      }`}
    >
      <Icon className="size-4 shrink-0 opacity-70" strokeWidth={1.75} />
      <span
        aria-hidden
        className="max-w-0 shrink-0 overflow-hidden whitespace-nowrap text-[12px] font-medium opacity-0 transition-[max-width,opacity,margin] duration-200 ease-out group-hover/rail:ml-1.5 group-hover/rail:max-w-32 group-hover/rail:opacity-100 group-focus-visible/rail:ml-1.5 group-focus-visible/rail:max-w-32 group-focus-visible/rail:opacity-100 motion-reduce:transition-none"
      >
        {label}
      </span>
      {dot ? <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-accent" /> : null}
    </button>
  );
}

function foldClass(shown: boolean): string {
  return `grid min-h-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
    shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
  }`;
}

/**
 * "Beta" and the version this build is, beside "Watchman" under the wordmark
 * (the owner, 2026-10-27). The version is the running app's own
 * (`updater.ts` readAppVersion), so every build shows its real one; outside
 * the desktop app that read gives "0.0.0", and then only "Beta" shows.
 */
function BetaVersion() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void readAppVersion().then((read) => {
      if (!cancelled && read !== "0.0.0") setVersion(read);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <span
      className="flex min-w-0 items-center gap-1"
      title={version ? `Watchman beta, version ${version}` : "Watchman beta"}
    >
      <span className="shrink-0 rounded-full bg-accent/10 px-1.5 py-px text-[8.5px] font-semibold uppercase tracking-[0.08em] text-accent">
        Beta
      </span>
      {version ? (
        <span className="truncate font-mono text-[9px] text-content/45">v{version}</span>
      ) : null}
    </span>
  );
}

/** The brand row and the menu, unfolded as rows or folded to icons. */
export function RailBrandMenu({
  items,
  folded,
  onFold,
}: {
  items: RailMenuItem[];
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  return (
    // Shrinks in a short window (the owner, 2026-11-04): the rows scroll, and the list
    // below keeps its own least height (ProjectRail.tsx), so neither runs off the rail.
    <div className="flex min-h-0 flex-col px-2 pb-2 pt-0.5">
      {/* Incord's brand: the owner's INCORD wordmark, an orange light running through
          its letters' gaps, over "Watchman". The swirl mark shows only on the
          collapsed rail (`Sidebar.tsx`), so the full one has room (the owner,
          2026-10-26). Then light or dark, and the button that shows or hides the menu. */}
      <div className="mb-1.5 flex h-11 shrink-0 items-center gap-1">
        <div className="flex min-w-0 flex-1 items-center px-1.5 text-content">
          <span className="flex min-w-0 flex-col leading-[1.05]">
            {/* The wordmark in the theme's text colour (white on dark, black on light),
                and "Watchman" under it in the clay accent (the owner, 2026-11-02). */}
            <IncordWordmark className="h-[19px] w-[120px] max-w-full shrink-0 text-content" />
            <span className="mt-[3px] flex min-w-0 items-center gap-1.5">
              <span className="shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-accent">
                Watchman
              </span>
              <BetaVersion />
            </span>
          </span>
        </div>
        <ThemeSwitch />
        <MenuFoldButton folded={folded} onToggle={() => onFold(!folded)} />
      </div>
      {/* Unfolded: Search and the pages as rows. */}
      <div className={foldClass(!folded)} inert={folded || undefined}>
        <div className={`flex min-h-0 flex-col gap-px overflow-x-hidden overscroll-contain ${folded ? "overflow-y-hidden" : "overflow-y-auto"}`}>
          {items.map((item) => (
            <RailAction key={item.label} {...item} />
          ))}
        </div>
      </div>
      {/* Folded: the same, in the same order, as icons on one line that share the rail's width. */}
      <div className={foldClass(folded)} inert={!folded || undefined}>
        <div className="flex min-h-0 items-center gap-0.5 overflow-hidden">
          {items.map(({ shortcut: _shortcut, ...item }) => (
            <FoldedMenuIcon key={item.label} {...item} />
          ))}
        </div>
      </div>
    </div>
  );
}
