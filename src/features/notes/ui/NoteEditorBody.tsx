// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo, useState, type DragEvent as ReactDragEvent, type RefObject } from "react";
import { Sparkles } from "../../../shared/ui/icons";
import type { MarkdownViewMode } from "../../sessions/ui/MarkdownModeToggle";
import { AgentMarkdown } from "../../sessions/ui/AgentMarkdown";
import { extractDiagramBlocks } from "../model/diagramIr";
import { sliceDocumentSections } from "../model/surgicalDocEdit";
import { extractWidgetBlocks, replaceWidgetBlockHtml } from "../model/widgetDiff";
import { ExplainerPageView } from "./ExplainerPageView";
import { InteractiveDiagram } from "./InteractiveDiagram";
import { NoteSource } from "./NoteSource";
import { SandboxedWidget } from "./SandboxedWidget";
import { SurgicalEditBar } from "./SurgicalEditBar";

export type NoteViewTab = MarkdownViewMode | "page";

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
  hasRichBlocks = false,
}: {
  mode: NoteViewTab;
  setMode: (mode: NoteViewTab) => void;
  hasRichBlocks?: boolean;
}) {
  return (
    <div
      role="tablist"
      aria-label="Note sections"
      className="flex min-w-0 items-center gap-2 border-b border-stroke pb-2.5"
    >
      <NoteDetailTab
        label={hasRichBlocks ? "Interactive Page" : "Page"}
        selected={mode === "page"}
        onSelect={() => setMode("page")}
      />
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
 * One tab of `NoteModeTabs`, padded cleanly so its active glass edge never clips text.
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
      className={`relative inline-flex h-8 shrink-0 items-center justify-center rounded-md px-3.5 text-[12px] font-medium leading-none whitespace-nowrap transition-colors ${
        selected
          ? "bg-content/10 text-content"
          : "border border-transparent text-content/55 hover:bg-content/5 hover:text-content"
      }`}
    >
      {label}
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
  title,
  body,
  sourceCwd,
  autoFocus,
  sourceFieldRef,
  dropZoneRef,
  imageDrag,
  imageBusy,
  dragHandlers,
  onBeforeSurgicalApply,
  onChange,
  onAskFollowUp,
}: {
  mode: NoteViewTab;
  title: string;
  body: string;
  sourceCwd?: string;
  autoFocus: boolean;
  sourceFieldRef: RefObject<HTMLTextAreaElement | null>;
  dropZoneRef: RefObject<HTMLDivElement | null>;
  imageDrag: boolean;
  imageBusy: boolean;
  dragHandlers: DropHandlers;
  onBeforeSurgicalApply?: (label: string) => void;
  onChange: (body: string) => void;
  onAskFollowUp?: (prompt: string) => void;
}) {
  const [showSurgicalEdit, setShowSurgicalEdit] = useState(false);
  const sectionCount = useMemo(
    () => (mode === "preview" && body.trim() ? sliceDocumentSections(body).length : 0),
    [mode, body],
  );
  const diagrams = mode === "preview" ? extractDiagramBlocks(body) : [];
  const widgets = mode === "preview" ? extractWidgetBlocks(body) : [];
  const cleanedMarkdown =
    mode === "preview" && (diagrams.length > 0 || widgets.length > 0)
      ? body.replace(/```(?:diagram|archify|widget|html-widget)[^\n]*\n[\s\S]*?```/gi, "").trim()
      : body;

  return (
    <div
      ref={dropZoneRef}
      aria-busy={imageBusy}
      className={`relative min-h-[448px] min-w-0 overflow-x-auto rounded-lg border px-4 py-3.5 sm:px-5 sm:py-4 transition-colors ${
        imageDrag ? "border-accent/60 bg-accent/5" : "border-stroke/60 bg-content/[0.015]"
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
      ) : mode === "page" ? (
        <ExplainerPageView
          title={title}
          body={body}
          onBeforeSurgicalApply={onBeforeSurgicalApply}
          onUpdateBody={onChange}
          onAskFollowUp={(prompt) => onAskFollowUp?.(prompt)}
        />
      ) : body.trim() ? (
        <div className="flex flex-col gap-3">
          {sectionCount >= 2 ? (
            <div className="flex flex-col">
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setShowSurgicalEdit((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    showSurgicalEdit
                      ? "border-accent/60 bg-accent/12 text-accent"
                      : "border-stroke text-content/65 hover:border-accent/50 hover:text-content"
                  }`}
                >
                  <Sparkles className="size-3" />
                  {showSurgicalEdit ? "Hide surgical edit" : `Edit 1 section via Haru (${sectionCount} sections)`}
                </button>
              </div>
              {showSurgicalEdit ? (
                <SurgicalEditBar
                  title={title || "Untitled"}
                  body={body}
                  onBeforeApply={onBeforeSurgicalApply}
                  onApplyBody={onChange}
                  onAskFollowUp={onAskFollowUp}
                  onClose={() => setShowSurgicalEdit(false)}
                />
              ) : null}
            </div>
          ) : null}
          {cleanedMarkdown ? <AgentMarkdown text={cleanedMarkdown} cwd={sourceCwd} hardBreaks /> : null}
          {diagrams.map((d) => (
            <InteractiveDiagram key={`diag-${d.index}`} diagram={d.diagram} />
          ))}
          {widgets.map((w, idx) => (
            <SandboxedWidget
              key={w.id}
              title={w.title}
              html={w.html}
              onPatchHtml={(nextHtml) => onChange(replaceWidgetBlockHtml(body, idx, nextHtml))}
              onRefineInChat={onAskFollowUp}
            />
          ))}
        </div>
      ) : (
        <p className="text-[13px] text-content/45">No description</p>
      )}
    </div>
  );
}
