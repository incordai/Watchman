// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Check, Whiteboard, X } from "../../../shared/ui/icons";

/*
 * Whiteboard mode's switch (whiteboard/model/whiteboardMode.ts), where the chat modes already are: a row of the
 * composer's + menu, under Research, and a chip beside the + while it is on, as Research has. Used by
 * sessions/ui/Composer.tsx (a project chat) and chat/ui/ChatPage.tsx (the Chat page).
 */

const ROW = "flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10";

/** The + menu's Whiteboard switch. */
export function WhiteboardMenuItem({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      data-whiteboard-mode=""
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      className={ROW}
    >
      <Whiteboard className="mt-0.5 size-4 shrink-0 text-accent/80" />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px]">Whiteboard</span>
        <span className="block truncate whitespace-nowrap text-[11px] leading-4 text-content/45">
          Answers on the board, with a short spoken summary
        </span>
      </span>
      {on ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
    </button>
  );
}

/** Beside the +, while the chat is in Whiteboard mode. */
export function WhiteboardChip({ on, onClear }: { on: boolean; onClear: () => void }) {
  if (!on) return null;
  return (
    <span
      data-phone-pill
      tabIndex={0}
      title="Whiteboard"
      className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-accent/10 pl-2 pr-1 text-[11.5px] text-accent/90"
    >
      <Whiteboard className="size-3 shrink-0" />
      <span data-phone-pill-label>Whiteboard</span>
      <button
        type="button"
        data-phone-pill-chevron
        aria-label="Turn off Whiteboard mode"
        title="Turn off Whiteboard mode"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClear}
        className="grid size-4 shrink-0 place-items-center rounded hover:bg-accent/15"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}
