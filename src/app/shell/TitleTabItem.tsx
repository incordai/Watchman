// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { CheckCircle, Gamepad, Terminal, X } from "../../shared/ui/icons";
import { BrowserTabIcon } from "../../features/browser/ui/BrowserTabIcon";
import { useSyncExternalStore, type MouseEvent as ReactMouseEvent } from "react";
import {
  playingGameIn,
  subscribePlayingGames,
} from "../../features/terminal/arcade/arcadePlaying";
import type { HarnessId } from "../../features/sessions/model/session";
import type { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import { FileTypeIcon } from "../../features/files/ui/FileTypeIcon";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { TerminalSpinner } from "../../features/sessions/ui/TerminalSpinner";
import { isPhoneMode } from "../mobile/phoneLayout";
import { tabCopy, type Tab } from "./titleTabModel";

/*
 * One tab in the title bar's strip (`TitleBar.tsx` TitleTabStrip): its icon
 * (a game being played, its agents' state, a terminal or a file), its two
 * lines of text, and its close button.
 */

type SortableApi = ReturnType<typeof useAnimatedReorder>;
type PlayingGame = NonNullable<ReturnType<typeof playingGameIn>>;

function harnessStatus(harness: HarnessId, busy: Set<HarnessId>, done: Set<HarnessId>) {
  if (busy.has(harness)) return "busy";
  return done.has(harness) ? "done" : "idle";
}

function HarnessMark({ harness, status }: { harness: HarnessId; status: "busy" | "done" | "idle" }) {
  if (status === "busy") {
    return <TerminalSpinner className="inline-block w-3.5 select-none text-center text-[11px] leading-none text-accent" />;
  }
  if (status === "done") return <CheckCircle className="size-3.5 shrink-0 text-teal-400" strokeWidth={2} />;
  return <HarnessIcon harness={harness} className="size-3.5 shrink-0" />;
}

function TabHarnesses({
  harnesses,
  busyHarnesses,
  doneHarnesses,
  dimmed,
}: {
  harnesses: HarnessId[];
  busyHarnesses: HarnessId[];
  doneHarnesses: HarnessId[];
  dimmed: boolean;
}) {
  const shown = harnesses.slice(0, 3);
  const extra = harnesses.length - shown.length;
  const opacity = dimmed ? "opacity-55" : "opacity-100";
  const busy = new Set(busyHarnesses);
  const done = new Set(doneHarnesses);

  return (
    <span className="flex shrink-0 items-center">
      {shown.map((harness, i) => {
        const status = harnessStatus(harness, busy, done);
        return (
          <span
            key={harness}
            data-harness-status={status}
            className={`grid size-3.5 shrink-0 place-items-center ${
              status === "done" ? "opacity-100" : opacity
            } ${i > 0 ? "-ml-0.5" : ""}`}
          >
            <HarnessMark harness={harness} status={status} />
          </span>
        );
      })}
      {extra > 0 ? (
        <span
          className={`pl-0.5 text-[10px] leading-none ${dimmed ? "text-content/50" : "text-content"}`}
        >
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

/** What the tab holds: its agents, else a terminal, else its file. */
function TabKindIcon({ tab, active }: { tab: Tab; active: boolean }) {
  if (tab.harnesses.length > 0) {
    return (
      <TabHarnesses
        harnesses={tab.harnesses}
        busyHarnesses={tab.busyHarnesses}
        doneHarnesses={tab.doneHarnesses ?? []}
        dimmed={!active}
      />
    );
  }
  const fileIcon = tab.files[0];
  if (tab.browser) {
    // The site's own icon, as Chrome shows it, and a globe until it arrives or if it has none.
    return (
      <span className={`flex shrink-0 ${active ? "text-content" : "text-content/55"}`}>
        <BrowserTabIcon url={tab.browserUrl ?? ""} />
      </span>
    );
  }
  if (tab.terminal || !fileIcon) {
    return <Terminal className={`size-3.5 shrink-0 ${active ? "text-content" : "text-content/55"}`} strokeWidth={1.75} />;
  }
  return (
    <span className={!active ? "opacity-55" : undefined}>
      <FileTypeIcon name={fileIcon} isDir={false} size={14} />
    </span>
  );
}

function TabIcons({ tab, game, active }: { tab: Tab; game: PlayingGame | null; active: boolean }) {
  // Another pane's turn still shows beside the game: it is news.
  const news = tab.busyHarnesses.length > 0 || (tab.doneHarnesses?.length ?? 0) > 0;
  return (
    <>
      {game ? (
        <Gamepad
          data-tab-game={game.id}
          aria-hidden
          className={`size-3.5 shrink-0 ${active ? "text-content" : "text-content/55"}`}
          strokeWidth={1.75}
        />
      ) : null}
      {game && !news ? null : <TabKindIcon tab={tab} active={active} />}
    </>
  );
}

/** Keep two-line tabs compact while leaving room for descenders. */
function TabText({ tab, headline, meta }: { tab: Tab; headline: string; meta: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col justify-center">
      <span className="flex min-w-0 items-center gap-1">
        <span
          className={`min-w-0 truncate leading-tight ${tab.previewFileId ? "italic" : ""} ${
            meta ? "text-[13px] @min-[11rem]:text-[10px] @min-[11rem]:font-medium" : "text-[13px]"
          }`}
        >
          {headline}
        </span>
        {tab.dirty ? (
          <span
            className="size-1.5 shrink-0 rounded-full bg-content/70"
            title="Unsaved changes"
            aria-label="Unsaved changes"
          />
        ) : null}
      </span>
      {meta ? (
        <span className="hidden min-w-0 truncate text-[10px] leading-tight text-content/45 @min-[11rem]:block">
          {meta}
        </span>
      ) : null}
    </span>
  );
}

function TabCloseButton({ headline, onClose }: { headline: string; onClose: () => void }) {
  const phone = isPhoneMode();
  return (
    <button
      type="button"
      title="Close Tab"
      aria-label={`Close ${headline}`}
      data-no-drag
      data-tauri-drag-region="false"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      // A phone has no hover to reveal it: there it always shows, and is
      // big enough for a finger.
      className={`absolute right-1 top-1/2 grid -translate-y-1/2 place-items-center rounded text-content/50 hover:bg-content/10 hover:text-content ${
        phone ? "size-7 opacity-100" : "size-5 opacity-0 group-hover:opacity-100"
      }`}
    >
      <X className={phone ? "size-4" : "size-3"} strokeWidth={1.75} />
    </button>
  );
}

/** The tab's text, named after a game while one is played in one of its empty panes. */
function useTabCopy(tab: Tab, showProject: boolean) {
  const copy = tabCopy(tab, { showProject });
  const game = useSyncExternalStore(
    subscribePlayingGames,
    () => playingGameIn(tab.sessionIds),
    () => null,
  );
  const tooltip = game ? `Playing ${game.label} · ${copy.tooltip}` : copy.tooltip;
  const done = (tab.doneHarnesses?.length ?? 0) > 0;
  return {
    game,
    headline: game ? game.label : copy.headline,
    meta: copy.meta,
    tooltip: done ? `${tooltip} · Response complete` : tooltip,
  };
}

function tabButtonClass(closable: boolean, active: boolean): string {
  const room = closable ? (isPhoneMode() ? "pr-9" : "pr-7") : "pr-2.5";
  const tone = active ? "bg-selection text-content" : "text-content/50 hover:bg-content/5 hover:text-content";
  return `relative flex h-7.5 min-w-0 flex-1 cursor-default items-center gap-1.5 self-center rounded-md px-2 text-left ${room} ${tone}`;
}

export function TitleTabItem({
  tab,
  active,
  showProject = false,
  closable,
  canDrag,
  sortable,
  onSelect,
  onClose,
  onPinFile,
  onContextMenu,
  itemRef,
}: {
  tab: Tab;
  active: boolean;
  /** The bar holds more than one project's tabs: name this tab's. */
  showProject?: boolean;
  closable: boolean;
  canDrag: boolean;
  sortable: SortableApi;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onPinFile?: (fileId: string) => void;
  onContextMenu: (id: string, event: ReactMouseEvent<HTMLDivElement>) => void;
  itemRef?: (el: HTMLDivElement | null) => void;
}) {
  const { game, headline, meta, tooltip } = useTabCopy(tab, showProject);

  return (
    <div
      ref={(el) => {
        sortable.setItemRef(tab.id, el);
        itemRef?.(el);
      }}
      // `touch-none` keeps a desktop drag from scrolling the page. On a phone,
      // where tabs are not dragged, it left no finger room to swipe the strip:
      // the tabs cover all of it.
      className={`reorder-item tab-motion group @container relative flex h-full cursor-default ${
        isPhoneMode() ? "touch-pan-x" : "touch-none"
      } items-center self-stretch min-w-0 w-full`}
      data-tauri-drag-region="false"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onContextMenu(tab.id, event);
      }}
      onMouseDownCapture={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 1 || !closable) return;
        event.preventDefault();
        event.stopPropagation();
        onClose(tab.id);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
          return;
        }
        if (canDrag) sortable.onItemPointerDown(tab.id, event);
      }}
    >
      <button
        type="button"
        title={tooltip}
        aria-label={tooltip}
        data-tauri-drag-region="false"
        onClick={() => {
          if (sortable.consumeClick()) return;
          onSelect(tab.id);
        }}
        onDoubleClick={() => {
          if (tab.previewFileId) onPinFile?.(tab.previewFileId);
        }}
        className={tabButtonClass(closable, active)}
      >
        <TabIcons tab={tab} game={game} active={active} />
        <TabText tab={tab} headline={headline} meta={meta} />
      </button>
      {closable ? <TabCloseButton headline={headline} onClose={() => onClose(tab.id)} /> : null}
    </div>
  );
}
