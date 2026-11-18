// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { IconComponent } from "../../shared/ui/icons";
import { loadRailSectionRows, RAIL_LIST_ROWS, saveRailSectionRows, type RailSectionId } from "./railSections";

/**
 * The project rail's list sections: Projects (ProjectRail.tsx) and Agents and
 * Companies (features/spaces/ui/SpacesRailSections.tsx). Each has a header in
 * the menu items' own type and icon (RailAction.tsx), and its rows in a list
 * that shows `RAIL_LIST_ROWS` rows and scrolls on its own past that. The list
 * is dragged taller at its bottom edge, and the section moved by its header
 * (the owner, 2026-10-29; the order and heights are kept by `railSections.ts`).
 */

export { RAIL_LIST_ROWS } from "./railSections";

/** A row (`h-8`) and the 1 px gap between rows (`gap-px`). */
const ROW_PX = 33;

/**
 * Where a section sits in the rail's column, and how it is dragged there
 * (`ProjectRail.tsx` useRailSectionPlaces). `setRef` and `onGrab` are absent
 * while the section is empty: it stays last and is not moved.
 */
export type RailSectionPlace = {
  order: number;
  setRef?: (el: HTMLElement | null) => void;
  onGrab?: (event: PointerEvent<HTMLElement>) => void;
};

/** A section in the rail's column: in its place, or in source order without one (the phone's drawer). */
export function RailSectionFrame({
  id,
  place,
  children,
}: {
  id: RailSectionId;
  place?: RailSectionPlace;
  children: ReactNode;
}) {
  return (
    <div
      ref={place?.setRef}
      data-rail-section={id}
      style={place ? { order: place.order } : undefined}
      className="mb-2 shrink-0"
    >
      {children}
    </div>
  );
}

export function RailSectionHeader({
  icon: Icon,
  label,
  onGrab,
  children,
}: {
  icon: IconComponent;
  label: string;
  /** Starts moving the section, from anywhere on the header but its buttons. */
  onGrab?: (event: PointerEvent<HTMLElement>) => void;
  /** The header's own buttons (add, manage), on its right. */
  children?: ReactNode;
}) {
  return (
    <div
      data-icon-hover
      data-rail-section-grip={onGrab ? "" : undefined}
      onPointerDown={
        onGrab
          ? (event) => {
              if (event.button !== 0 || (event.target as HTMLElement).closest("button, a, input")) return;
              onGrab(event);
            }
          : undefined
      }
      className={`flex h-8 shrink-0 items-center gap-2 px-4 text-content/50${onGrab ? " cursor-grab touch-none" : ""}`}
    >
      <Icon className="size-4 shrink-0 opacity-70" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">{label}</span>
      {children}
    </div>
  );
}

/**
 * A section's rows, scrolling past the rows it shows (unless `capped` is off:
 * the phone's drawer lists everything). It shows `RAIL_LIST_ROWS` rows, or
 * as many as its bottom edge was dragged to (`sizeKey` keeps them; never
 * fewer, never more than it has). The wheel passes on to the rail once the
 * list reaches its end. When `focusKey` changes, the current row
 * (`aria-current="true"`) is scrolled into view inside the list. `listRef`
 * hands the scrolling element to its owner (the project rail animates moves
 * between its sections, `useRailFlip.ts`); it is positioned, so what that
 * places over the rows scrolls and clips with them.
 */
export function RailList({
  children,
  capped = true,
  focusKey,
  listRef,
  sizeKey,
  label = "list",
}: {
  children: ReactNode;
  capped?: boolean;
  focusKey?: string;
  listRef?: RefObject<HTMLDivElement | null>;
  /** The section whose height is dragged and kept; without one the list stays at `RAIL_LIST_ROWS`. */
  sizeKey?: RailSectionId;
  /** The section's name, for the resize edge's label. */
  label?: string;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = listRef ?? ownRef;
  // Rows hidden above or below: that edge fades out, so a longer list reads as one to scroll.
  const [more, setMore] = useState({ above: false, below: false });
  // Rows shown, and rows the list holds (what dragging can open it to).
  const [rows, setRows] = useState(() => (sizeKey ? loadRailSectionRows(sizeKey) : RAIL_LIST_ROWS));
  const [total, setTotal] = useState(0);
  useEffect(() => {
    const list = ref.current;
    if (!list || !capped) return;
    const current = list.querySelector<HTMLElement>('[aria-current="true"]');
    if (!current) return;
    const box = list.getBoundingClientRect();
    const row = current.getBoundingClientRect();
    if (row.top < box.top) list.scrollTop -= box.top - row.top;
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
  }, [capped, focusKey]);
  useEffect(() => {
    const list = ref.current;
    if (!list || !capped) return;
    const measure = () => {
      const above = list.scrollTop > 1;
      const below = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
      setMore((prev) => (prev.above === above && prev.below === below ? prev : { above, below }));
      setTotal(Math.round((list.scrollHeight + 1) / ROW_PX));
    };
    measure();
    list.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(list);
    for (const child of list.children) observer?.observe(child);
    return () => {
      list.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  });
  const fade = `linear-gradient(to bottom, ${more.above ? "transparent" : "black"}, black 14px, black calc(100% - 14px), ${
    more.below ? "transparent" : "black"
  })`;
  // At least the default, at most what the list holds.
  const fit = (next: number) => Math.max(RAIL_LIST_ROWS, Math.min(next, Math.max(total, RAIL_LIST_ROWS)));
  const shown = fit(rows);
  const keep = (next: number) => {
    setRows(next);
    if (sizeKey) saveRailSectionRows(sizeKey, next);
  };
  const resizable = capped && sizeKey !== undefined && total > RAIL_LIST_ROWS;
  return (
    <>
      <div
        ref={ref}
        data-more-above={more.above || undefined}
        data-more-below={more.below || undefined}
        data-rail-rows={capped ? shown : undefined}
        className="relative flex flex-col gap-px overflow-y-auto overscroll-auto px-2"
        style={
          capped
            ? {
                maxHeight: shown * ROW_PX,
                ...(more.above || more.below ? { maskImage: fade, WebkitMaskImage: fade } : {}),
              }
            : undefined
        }
      >
        {children}
      </div>
      {resizable ? (
        <RailResizeEdge label={label} shown={shown} total={total} fit={fit} onPreview={setRows} onKeep={keep} />
      ) : null}
    </>
  );
}

/**
 * A list's bottom edge, dragged (or moved with the arrow keys) to show more or
 * fewer rows, in whole rows: `onPreview` while dragging, `onKeep` on release.
 */
function RailResizeEdge({
  label,
  shown,
  total,
  fit,
  onPreview,
  onKeep,
}: {
  label: string;
  shown: number;
  total: number;
  /** Rows clamped to what the list may show. */
  fit: (rows: number) => number;
  onPreview: (rows: number) => void;
  onKeep: (rows: number) => void;
}) {
  // A drag's start, and the height it has reached: read on release, since a
  // release can arrive before React renders the last move.
  const drag = useRef<{ y: number; rows: number; now: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={`Resize ${label}`}
      aria-valuemin={RAIL_LIST_ROWS}
      aria-valuemax={total}
      aria-valuenow={shown}
      tabIndex={0}
      data-rail-resize
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { y: event.clientY, rows: shown, now: shown };
      }}
      onPointerMove={(event) => {
        const held = drag.current;
        if (!held) return;
        held.now = fit(held.rows + Math.round((event.clientY - held.y) / ROW_PX));
        onPreview(held.now);
      }}
      onPointerUp={() => {
        const held = drag.current;
        if (!held) return;
        drag.current = null;
        onKeep(held.now);
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        onKeep(fit(shown + step));
      }}
      className="group mx-3 flex h-2 cursor-row-resize touch-none items-center focus-visible:outline-none"
    >
      <span className="h-px w-full bg-transparent group-hover:bg-content/25 group-focus-visible:bg-accent/60" />
    </div>
  );
}
