// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactElement } from "react";
import type { AttachmentRead } from "../model/session";

/*
 * What an attachment was before it was read on this computer, drawn small and
 * crisp (the owner, 2026-11-03): a document, an image, a video or a sound,
 * each with the same three short lines in its lower corner, the mark that it
 * now goes to the AI as text. 16 px on a 16 grid, `currentColor` strokes, so
 * it follows the theme. Shown by `AttachmentChip.tsx` once a file is read.
 */

const STROKE = { fill: "none", stroke: "currentColor", strokeWidth: 1.25, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** The "read as text" mark: three lines, bottom right, on a filled plate. */
function TextMark() {
  return (
    <g className="text-accent">
      <rect x="8.5" y="8.5" width="7" height="7" rx="1.5" fill="currentColor" stroke="none" />
      <path d="M10.25 10.75h3.5M10.25 12h3.5M10.25 13.25h2.25" stroke="#fff" strokeWidth={0.9} strokeLinecap="round" />
    </g>
  );
}

const SHAPES: Record<AttachmentRead["kind"], ReactElement> = {
  // A page with a folded corner.
  document: <path {...STROKE} d="M3.5 1.75h4.75L11 4.5v3M3.5 1.75v12.5h4M8.25 1.75V4.5H11" />,
  // A picture frame with a sun and a hill.
  image: (
    <g {...STROKE}>
      <path d="M7 13.25H2.75a1 1 0 0 1-1-1V3.75a1 1 0 0 1 1-1h9.5a1 1 0 0 1 1 1V7" />
      <circle cx="5.25" cy="5.75" r="1" />
      <path d="M1.75 11l3.25-3 2.25 2" />
    </g>
  ),
  // A screen with a play triangle.
  video: (
    <g {...STROKE}>
      <path d="M7 12.75H2.75a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1h9.5a1 1 0 0 1 1 1V7" />
      <path d="M5.75 5.5v4l3.25-2-3.25-2z" />
    </g>
  ),
  // A sound wave.
  audio: <path {...STROKE} d="M1.75 8v0M4 5.5v5M6.25 3v10M8.5 5v2M10.75 6.25v.75" />,
};

const LABELS: Record<AttachmentRead["kind"], string> = {
  document: "Document, read as text",
  image: "Image, its text read",
  video: "Video, read as text",
  audio: "Audio, transcribed",
};

export function readKindLabel(kind: AttachmentRead["kind"]): string {
  return LABELS[kind];
}

export function ReadKindIcon({ kind, size = 16 }: { kind: AttachmentRead["kind"]; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" role="img" aria-label={LABELS[kind]} data-read-kind={kind}>
      {SHAPES[kind]}
      <TextMark />
    </svg>
  );
}
