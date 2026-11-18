// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { DragEvent as ReactDragEvent, RefObject } from "react";
import type { MarkdownViewMode } from "../../sessions/ui/MarkdownModeToggle";
import { AgentMarkdown } from "../../sessions/ui/AgentMarkdown";
import { NoteSource } from "./NoteSource";

type DropHandlers = {
  onDragOver: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => void;
  onDrop: (event: ReactDragEvent<HTMLDivElement>) => void;
};

/**
 * The note's Preview and Source tabs.
 * Called by `NoteEditor` (NoteEditor.tsx); calls `NoteDetailTab`.
 */
export function NoteModeTabs({
  mode,
  setMode,
}: {
  mode: MarkdownViewMode;
  setMode: (mode: MarkdownViewMode) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Note sections"
      className="flex h-9 items-stretch gap-4 border-b border-stroke"
    >
      <NoteDetailTab
        label="Preview"
        selected={mode === "preview"}
        onSelect={() => setMode("preview")}
      />
      <NoteDetailTab
        label="Source"
        selected={mode === "source"}
        onSelect={() => setMode("source")}
      />
    </div>
  );
}

/**
 * One tab of `NoteModeTabs`, underlined when selected.
 * Called by `NoteModeTabs`; calls nothing.
 */
function NoteDetailTab({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onSelect}
      className={`relative flex h-9 items-center text-[12px] leading-none ${
        selected ? "text-content" : "text-content/50 hover:text-content"
      }`}
    >
      {label}
      {selected ? (
        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-content" />
      ) : null}
    </button>
  );
}

/**
 * The note's body, also the image drop zone: the source editor or the
 * rendered markdown, under a "Drop images here" / "Adding images…" veil while
 * a drag is over it or images are saving.
 * Called by `NoteEditor` (NoteEditor.tsx); calls `NoteSource`, `AgentMarkdown`.
 */
export function NoteEditorBody({
  mode,
  body,
  sourceCwd,
  autoFocus,
  sourceFieldRef,
  dropZoneRef,
  imageDrag,
  imageBusy,
  dragHandlers,
  onChange,
}: {
  mode: MarkdownViewMode;
  body: string;
  sourceCwd?: string;
  autoFocus: boolean;
  sourceFieldRef: RefObject<HTMLTextAreaElement | null>;
  dropZoneRef: RefObject<HTMLDivElement | null>;
  imageDrag: boolean;
  imageBusy: boolean;
  dragHandlers: DropHandlers;
  onChange: (body: string) => void;
}) {
  return (
    <div
      ref={dropZoneRef}
      aria-busy={imageBusy}
      className={`relative min-h-[448px] rounded-lg border transition-colors ${
        imageDrag ? "border-accent/60 bg-accent/5" : "border-transparent"
      }`}
      onDragOver={dragHandlers.onDragOver}
      onDragLeave={dragHandlers.onDragLeave}
      onDrop={dragHandlers.onDrop}
    >
      {imageDrag || imageBusy ? (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg bg-background-base/80 text-[12px] text-content/70 backdrop-blur-sm">
          {imageBusy ? "Adding images…" : "Drop images here"}
        </div>
      ) : null}
      {mode === "source" ? (
        <NoteSource
          textareaRef={sourceFieldRef}
          autoFocus={autoFocus}
          value={body}
          onChange={onChange}
        />
      ) : body.trim() ? (
        <AgentMarkdown text={body} cwd={sourceCwd} hardBreaks />
      ) : (
        <p className="text-[13px] text-content/45">No description</p>
      )}
    </div>
  );
}
