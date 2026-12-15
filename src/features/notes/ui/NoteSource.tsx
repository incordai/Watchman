// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Fragment, type RefObject } from "react";
import { MarkdownSourceHighlight } from "../../sessions/ui/AgentMarkdown";

/**
 * The note's markdown source: a transparent textarea over line-numbered,
 * highlighted lines.
 * Called by `NoteEditorBody` (NoteEditorBody.tsx); calls `NoteSourceLines`.
 */
export function NoteSource({
  value,
  onChange,
  textareaRef,
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
}) {
  const lines = value.split("\n");
  const gutterWidth = `calc(${Math.max(String(lines.length).length, 2)}ch + 1rem)`;
  const textOffset = `calc(${gutterWidth} + 0.875rem)`;

  return (
    <div className="relative min-h-[420px] min-w-0">
      <NoteSourceLines lines={lines} gutterWidth={gutterWidth} />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 w-px bg-content/10"
        style={{ left: gutterWidth }}
      />
      <textarea
        ref={textareaRef}
        value={value}
        autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        placeholder="Write markdown…"
        className="markdown-source-field absolute inset-0 h-full w-full resize-none overflow-hidden border-0 bg-transparent py-0 pr-2 font-mono text-[13px] leading-5 whitespace-pre-wrap wrap-break-word outline-none"
        style={{ paddingLeft: textOffset }}
      />
    </div>
  );
}

/**
 * The numbered, highlighted lines behind the source field.
 * Called by `NoteSource`; calls `MarkdownSourceHighlight`.
 */
function NoteSourceLines({
  lines,
  gutterWidth,
}: {
  lines: string[];
  gutterWidth: string;
}) {
  return (
    <div
      aria-hidden
      className="pointer-events-none grid font-mono text-[13px] leading-5 text-content/85"
      style={{
        gridTemplateColumns: `${gutterWidth} minmax(0, 1fr)`,
      }}
    >
      {lines.map((line, index) => (
        <Fragment key={index}>
          <div className="select-none pl-1 pr-2.5 text-right tabular-nums whitespace-nowrap text-content/40">
            {index + 1}
          </div>
          <div className="min-h-5 min-w-0 pl-3.5 pr-2 whitespace-pre-wrap wrap-break-word">
            {line ? <MarkdownSourceHighlight text={line} /> : "\u00A0"}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
