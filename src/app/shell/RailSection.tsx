import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { IconComponent } from "../../shared/ui/icons";

/**
 * The project rail's list sections: Projects (ProjectRail.tsx) and Agents and
 * Companies (features/spaces/ui/SpacesRailSections.tsx). Each has a header in
 * the menu items' own type and icon (RailAction.tsx), and its rows in a list
 * that shows `RAIL_LIST_ROWS` rows and scrolls on its own past that.
 */

/** Rows a section shows before its list scrolls. */
export const RAIL_LIST_ROWS = 5;
/** A row (`h-8`) and the 1 px gap between rows (`gap-px`). */
const ROW_PX = 33;

export function RailSectionHeader({
  icon: Icon,
  label,
  children,
}: {
  icon: IconComponent;
  label: string;
  /** The header's own buttons (add, manage), on its right. */
  children?: ReactNode;
}) {
  return (
    <div data-icon-hover className="flex h-8 shrink-0 items-center gap-2 px-4 text-content/50">
      <Icon className="size-4 shrink-0 opacity-70" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">{label}</span>
      {children}
    </div>
  );
}

/**
 * A section's rows, scrolling past `RAIL_LIST_ROWS` (unless `capped` is off:
 * the phone's drawer lists everything). The wheel passes on to the rail once
 * the list reaches its end. When `focusKey` changes, the current row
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
}: {
  children: ReactNode;
  capped?: boolean;
  focusKey?: string;
  listRef?: RefObject<HTMLDivElement | null>;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = listRef ?? ownRef;
  // Rows hidden above or below: that edge fades out, so a longer list reads as one to scroll.
  const [more, setMore] = useState({ above: false, below: false });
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
  return (
    <div
      ref={ref}
      data-more-above={more.above || undefined}
      data-more-below={more.below || undefined}
      className="relative flex flex-col gap-px overflow-y-auto overscroll-auto px-2"
      style={
        capped
          ? {
              maxHeight: RAIL_LIST_ROWS * ROW_PX,
              ...(more.above || more.below ? { maskImage: fade, WebkitMaskImage: fade } : {}),
            }
          : undefined
      }
    >
      {children}
    </div>
  );
}
