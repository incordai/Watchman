// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useLayoutEffect, useRef, useState } from "react";
import { ExplorerMenu } from "../../files/ui/ExplorerMenu";
import { INBOX_SOURCE_LABELS, type InboxSource } from "../model/inboxFilters";
import { Plus } from "../../../shared/ui/icons";
import { InboxProviderMark } from "./InboxProviderMark";

/** An icon-only tab and the "+" button: `size-6`. */
export const SOURCE_ICON_TAB_WIDTH = 24;
/** Between tabs: `gap-px`. */
export const SOURCE_TAB_GAP = 1;

export type SourceStripLayout = {
  /** Tabs with their names, or icons only (the name as tooltip and label). */
  mode: "labels" | "icons";
  /** The tabs in the strip, in their usual order. */
  shown: InboxSource[];
  /** The rest, behind the "+" menu. */
  more: InboxSource[];
};

/**
 * How the source tabs fit `available` pixels: with their names when the
 * named tabs (`labelledWidth`, measured) fit, else as icons, else as the
 * selected one plus as many icons as fit beside a "+" holding the rest. An
 * unmeasured strip (0, before layout) shows the names.
 */
export function sourceStripLayout(
  sources: readonly InboxSource[],
  selected: InboxSource | null,
  available: number,
  labelledWidth: number,
): SourceStripLayout {
  const all = [...sources];
  if (available <= 0 || labelledWidth <= available) {
    return { mode: "labels", shown: all, more: [] };
  }
  const iconsWidth = (count: number) =>
    count * SOURCE_ICON_TAB_WIDTH + Math.max(0, count - 1) * SOURCE_TAB_GAP;
  if (iconsWidth(all.length) <= available) {
    return { mode: "icons", shown: all, more: [] };
  }
  // Icons that fit beside the "+" (one gap before it); never fewer than the
  // selected one.
  const fit =
    Math.floor(
      (available + SOURCE_TAB_GAP) / (SOURCE_ICON_TAB_WIDTH + SOURCE_TAB_GAP),
    ) - 1;
  const count = Math.max(1, Math.min(fit, all.length - 1));
  const keep = new Set<InboxSource>();
  if (selected && all.includes(selected)) keep.add(selected);
  for (const source of all) {
    if (keep.size >= count) break;
    keep.add(source);
  }
  return {
    mode: "icons",
    shown: all.filter((source) => keep.has(source)),
    more: all.filter((source) => !keep.has(source)),
  };
}

const TAB_TONE = (selected: boolean) =>
  selected
    ? "bg-selection text-content"
    : "text-content/50 hover:bg-content/5 hover:text-content";

/**
 * The inbox list's source tabs (GitHub, Linear, Jira, GitLab, ADO). The strip
 * measures itself (ResizeObserver) and its named tabs (a hidden copy), and
 * picks a layout that fits (`sourceStripLayout`), so tabs never overlap or
 * clip in a narrow pane.
 */
export function InboxSourceTabs({
  sources,
  selected,
  onSelect,
}: {
  sources: readonly InboxSource[];
  selected: InboxSource | null;
  onSelect: (source: InboxSource) => void;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ available: 0, labelled: 0 });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const sourcesKey = sources.join(",");

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const measure = () => {
      const available = strip.clientWidth;
      const labelled = rulerRef.current?.offsetWidth ?? 0;
      setSize((prev) =>
        prev.available === available && prev.labelled === labelled
          ? prev
          : { available, labelled },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [sourcesKey]);

  const layout = sourceStripLayout(
    sources,
    selected,
    size.available,
    size.labelled,
  );
  const icons = layout.mode === "icons";

  return (
    <div
      ref={stripRef}
      data-source-strip={layout.mode}
      className="relative flex min-w-0 basis-0 items-center gap-px overflow-hidden"
      style={{ flexGrow: sources.length }}
    >
      <div
        role="tablist"
        aria-label="Inbox source"
        className={`flex min-w-0 items-center gap-px ${icons ? "" : "flex-1"}`}
      >
        {layout.shown.map((source) => {
          const label = INBOX_SOURCE_LABELS[source];
          const on = source === selected;
          return (
            <button
              key={source}
              type="button"
              role="tab"
              aria-selected={on}
              aria-label={icons ? label : undefined}
              title={icons ? label : undefined}
              onClick={() => onSelect(source)}
              className={`flex h-6 items-center justify-center rounded-md text-[12px] leading-none ${
                icons ? "w-6 shrink-0" : "min-w-0 flex-auto gap-1.5 px-2"
              } ${TAB_TONE(on)}`}
            >
              <InboxProviderMark
                provider={source}
                className="block size-3.5 shrink-0"
              />
              {icons ? null : <span className="leading-none">{label}</span>}
            </button>
          );
        })}
      </div>
      {layout.more.length > 0 ? (
        <button
          type="button"
          aria-label="More inbox sources"
          title={`More: ${layout.more.map((source) => INBOX_SOURCE_LABELS[source]).join(", ")}`}
          aria-haspopup="menu"
          aria-expanded={menu != null}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu((open) => (open ? null : { x: rect.left, y: rect.bottom + 2 }));
          }}
          className={`grid size-6 shrink-0 place-items-center rounded-md ${TAB_TONE(menu != null)}`}
        >
          <Plus className="size-3.5" strokeWidth={1.75} />
        </button>
      ) : null}
      {/* The named tabs at their natural width, for the measure above. */}
      <div
        ref={rulerRef}
        aria-hidden
        className="pointer-events-none invisible absolute top-0 left-0 flex w-max items-center gap-px"
      >
        {sources.map((source) => (
          <span
            key={source}
            className="flex h-6 shrink-0 items-center gap-1.5 px-2 text-[12px] leading-none"
          >
            <span className="block size-3.5 shrink-0" />
            <span className="leading-none">{INBOX_SOURCE_LABELS[source]}</span>
          </span>
        ))}
      </div>
      {menu && layout.more.length > 0 ? (
        <ExplorerMenu
          x={menu.x}
          y={menu.y}
          ariaLabel="More inbox sources"
          items={layout.more.map((source) => ({
            kind: "item" as const,
            id: source,
            label: INBOX_SOURCE_LABELS[source],
          }))}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            setMenu(null);
            const source = layout.more.find((option) => option === id);
            if (source) onSelect(source);
          }}
        />
      ) : null}
    </div>
  );
}
