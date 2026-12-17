// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Brain, ChevronRight } from "../../../shared/ui/icons";
import { MEMORY_PAGES, type MemoryPage, type MemoryPageId } from "./memoryPages";
import { MemoryHeaderSlot, MemoryMenuSlot } from "./menuSlot";
import { usePhoneSplit } from "../../../app/mobile/phoneSplit";
import { InfoTooltip } from "../../settings/ui/settingsControls";

type Props = {
  besideRail?: boolean;
  compactRail?: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
};

// Survives closing and reopening Memory within one run, like Automations'
// selection does.
let rememberedPage: MemoryPageId = "overview";

const MEMORY_OPEN_TAB_EVENT = "watchman:memory-open-tab";

/** Switch MemoryView to a specific tab (e.g. "graph") even if MemoryView is not yet mounted. */
export function requestMemoryPage(id: MemoryPageId): void {
  rememberedPage = id;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<MemoryPageId>(MEMORY_OPEN_TAB_EVENT, { detail: id }));
  }
}

export function MemoryView({
  besideRail = false,
  compactRail = false,
  onClose,
  onToggleSidebar,
}: Props) {
  const [pageId, setPageId] = useState<MemoryPageId>(rememberedPage);
  const page =
    MEMORY_PAGES.find((entry) => entry.id === pageId) ?? MEMORY_PAGES[0];
  const Page = page.component;
  const menuLock = useLockOverscroll<HTMLElement>();
  // Under the active row: where the page puts its own chooser.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // In the top bar, beside the title: where the page puts its own details.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  // A phone shows the page; its menu slides in over it (`app/mobile/phoneSplit.tsx`).
  const split = usePhoneSplit();

  const select = (id: MemoryPageId) => {
    rememberedPage = id;
    setPageId(id);
    split.showDetail();
  };

  useEffect(() => {
    const onOpenTab = (event: Event) => {
      const next = (event as CustomEvent<MemoryPageId>).detail;
      if (next && MEMORY_PAGES.some((entry) => entry.id === next)) {
        rememberedPage = next;
        setPageId(next);
        split.showDetail();
      }
    };
    window.addEventListener(MEMORY_OPEN_TAB_EVENT, onOpenTab);
    return () => window.removeEventListener(MEMORY_OPEN_TAB_EVENT, onOpenTab);
  }, [split]);

  return (
    <div
      role="region"
      aria-label="Memory"
      data-app-memory
      className="flex min-h-0 min-w-0 flex-1 flex-col text-content"
    >
      <div
        className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
        data-tauri-drag-region="deep"
      >
        {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
        {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
        {besideRail ? null : (
          <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
          <Brain
            className="size-3.5 shrink-0 text-content/45"
            strokeWidth={1.75}
          />
          <span className="shrink-0 text-content/50">Memory</span>
          <ChevronRight className="size-3 shrink-0 text-content/30" />
          <span className="min-w-0 truncate text-content">{page.label}</span>
          {page.description ? <InfoTooltip text={page.description} /> : null}
        </div>
        <div
          ref={setHeaderSlot}
          className="flex min-w-0 shrink items-center gap-2 px-3 text-[12px] text-content/50"
        />
        {IS_MAC ? null : <WindowControls />}
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        {split.scrim}
        <nav
          ref={menuLock}
          aria-label="Memory pages"
          className={`flex w-[220px] shrink-0 flex-col gap-px overflow-y-auto overscroll-none border-r border-stroke p-2 ${split.listClass}`}
        >
          {MEMORY_PAGES.map((entry) => (
            <div key={entry.id}>
              <MenuRow
                page={entry}
                active={entry.id === pageId}
                onSelect={() => select(entry.id)}
              />
              {entry.id === pageId ? <div ref={setSlot} /> : null}
            </div>
          ))}
        </nav>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <MemoryMenuSlot.Provider value={slot}>
            <MemoryHeaderSlot.Provider value={headerSlot}>
              <Page key={pageId} />
            </MemoryHeaderSlot.Provider>
          </MemoryMenuSlot.Provider>
        </main>
      </div>
    </div>
  );
}

function MenuRow({
  page,
  active,
  onSelect,
}: {
  page: MemoryPage;
  active: boolean;
  onSelect: () => void;
}) {
  const Icon = page.icon;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "page" : undefined}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
        active
          ? "bg-selection text-content"
          : "text-content/50 hover:bg-content/5 hover:text-content"
      }`}
    >
      <Icon className="size-4 shrink-0 opacity-70" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium leading-tight">
        {page.label}
      </span>
    </button>
  );
}
