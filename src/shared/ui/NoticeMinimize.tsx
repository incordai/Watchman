// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDecisionFooterSlot } from "../../app/shell/decisionFooterSlot";
import { LAYER } from "../lib/layers";
import { Minus } from "./icons";

const MAX_CHIPS_PER_GROUP = 4;

/**
 * Topic: popup minimize controls
 * The − button in a popup or notification corner: sends that single card to the
 * footer as its own restorable chip so it never blocks the window.
 */
export function MinimizeButton({ onMinimize }: { onMinimize: () => void }) {
  return (
    <button
      type="button"
      aria-label="Minimize"
      title="Minimize to the footer"
      onClick={(event) => {
        event.stopPropagation();
        onMinimize();
      }}
      className="grid size-6 shrink-0 place-items-center rounded-md bg-content/15 text-content/85 hover:bg-content/25 hover:text-content"
    >
      <Minus className="size-3.5" strokeWidth={2.5} aria-hidden />
    </button>
  );
}

export type MinimizedChipSpec = {
  key: string;
  label: string;
  title: string;
  urgent?: boolean;
  bottomBar?: ReactNode;
  onRestore: () => void;
};

/**
 * Topic: popup minimize controls
 * One minimized popup or notification in the footer; clicking it restores that card.
 */
export function FooterChip({
  label,
  title,
  urgent = false,
  bottomBar = null,
  onRestore,
}: {
  label: string;
  title: string;
  urgent?: boolean;
  bottomBar?: ReactNode;
  onRestore: () => void;
}) {
  return (
    <button
      type="button"
      data-notice
      data-minimized-chip
      onClick={onRestore}
      title={title}
      className={`relative inline-flex h-5 max-w-[14rem] shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded bg-content/10 px-1.5 text-[11px] hover:bg-content/20 ${
        urgent ? "text-accent" : "text-content/60 hover:text-content"
      }`}
    >
      <span
        aria-hidden
        className={`size-1.5 shrink-0 rounded-full ${urgent ? "bg-accent" : "bg-content/40"}`}
      />
      <span className="truncate tabular-nums">{label}</span>
      {bottomBar}
    </button>
  );
}

/**
 * Topic: popup minimize controls
 * Renders a row of restorable chips for minimized popups, capping visible chips
 * with a +N overflow restore button.
 */
export function MinimizedChipRow({ items }: { items: readonly MinimizedChipSpec[] }) {
  if (items.length === 0) return null;
  const overflow = items.length - MAX_CHIPS_PER_GROUP;
  return (
    <span className="pointer-events-auto flex shrink-0 items-center gap-1 self-end">
      {items.slice(0, MAX_CHIPS_PER_GROUP).map((item) => (
        <FooterChip
          key={item.key}
          label={item.label}
          title={item.title}
          urgent={item.urgent}
          bottomBar={item.bottomBar}
          onRestore={item.onRestore}
        />
      ))}
      {overflow > 0 ? (
        <FooterChip
          label={`+${overflow}`}
          title={`${overflow} more minimized: show them`}
          urgent={false}
          onRestore={() => {
            for (const item of items.slice(MAX_CHIPS_PER_GROUP)) item.onRestore();
          }}
        />
      ) : null}
    </span>
  );
}

/**
 * Topic: popup minimize controls
 * Portals minimized chips into the footer slot when present, or floats them in the
 * bottom-right corner on pages without a footer (such as full-screen dialogs).
 */
export function FloatingMinimizedChips({ items }: { items: readonly MinimizedChipSpec[] }) {
  const footerSlot = useDecisionFooterSlot();
  if (items.length === 0) return null;
  const row = <MinimizedChipRow items={items} />;
  if (footerSlot) return createPortal(row, footerSlot);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      style={{ zIndex: LAYER.dialog }}
      className="pointer-events-none fixed right-3 bottom-3 flex items-center gap-1"
    >
      {row}
    </div>,
    document.body,
  );
}
