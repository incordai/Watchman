// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Incord's turbine mark, the same path the Incord dashboard draws (its
 * `components/Logo.tsx`), so the apps read as one product. In the text colour
 * of wherever it sits. Shown at the top of the project rail
 * (app/shell/ProjectRail.tsx).
 */
const MARK =
  "M20.27,4.74a4.93,4.93,0,0,1,1.52,4.61,5.32,5.32,0,0,1-4.1,4.51,5.12,5.12,0,0,1-5.2-1.5,5.53,5.53,0,0,0,6.13-1.48A5.66,5.66,0,0,0,20.27,4.74ZM12.32,11.53a5.49,5.49,0,0,0-1.47-6.2A5.57,5.57,0,0,0,4.71,3.72,5.17,5.17,0,0,1,9.53,2.2,5.52,5.52,0,0,1,13.9,6.45,5.28,5.28,0,0,1,12.32,11.53ZM19.2,20.29a4.92,4.92,0,0,1-4.72,1.49,5.32,5.32,0,0,1-4.34-4.05A5.2,5.2,0,0,1,11.6,12.5a5.6,5.6,0,0,0,1.51,6.13A5.63,5.63,0,0,0,19.2,20.29ZM3.79,19.38A5.18,5.18,0,0,1,2.32,14a5.3,5.3,0,0,1,4.59-4,5,5,0,0,1,4.58,1.61,5.55,5.55,0,0,0-6.32,1.69A5.46,5.46,0,0,0,3.79,19.38ZM12.23,12a5.11,5.11,0,0,0,3.66-5,5.75,5.75,0,0,0-3.18-6,5,5,0,0,1,4.42,2.3,5.21,5.21,0,0,1,.24,5.92A5.4,5.4,0,0,1,12.23,12ZM11.76,12a5.18,5.18,0,0,0-3.68,5.09,5.58,5.58,0,0,0,3.19,5.79c-1,.35-2.9-.46-4-1.68A5.51,5.51,0,0,1,11.76,12ZM23,12.63a5.07,5.07,0,0,1-2.35,4.52,5.23,5.23,0,0,1-5.91.2,5.24,5.24,0,0,1-2.67-4.77,5.51,5.51,0,0,0,5.45,3.33A5.52,5.52,0,0,0,23,12.63ZM1,11.23a5,5,0,0,1,2.49-4.5,5.23,5.23,0,0,1,5.81-.06,5.3,5.3,0,0,1,2.61,4.74A5.56,5.56,0,0,0,6.56,8.06,5.71,5.71,0,0,0,1,11.23Z";

export function IncordMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d={MARK} />
    </svg>
  );
}

/**
 * The wordmark's letters, I N C O R D, 100 units tall, as the owner's "INCORD
 * wordmark" design draws them: each letter with a piece cut off by a gap. The
 * gaps are 6 units, not the design's 3, so they still show at sidebar size.
 * Also drawn in glass by the browser's search page (`features/browser/ui/IncordSearchHome.tsx`).
 */
export const LETTERS: ReadonlyArray<readonly [x: number, d: string]> = [
  [0, "M0,0 H29 V12 H0 Z M0,18 H29 V100 H0 Z"],
  [37, "M0,0 H86 A28,28 0 0 1 112.4,22 L123.6,78 H94.6 L86.2,36 A12,12 0 0 0 74,26 H27 V100 H0 Z M95.8,84 H124.8 L128,100 H99 Z"],
  [169, "M28,0 H68 V26 H40 A13,13 0 0 0 27,39 V74 H119 V100 H0 V28 A28,28 0 0 1 28,0 Z M74,0 H88 V26 H74 Z"],
  [306, "M0,74 V28 A28,28 0 0 1 28,0 H91 A28,28 0 0 1 119,28 V72 A28,28 0 0 1 91,100 H46 V74 H92 V26 H40 A13,13 0 0 0 27,39 V74 Z M27,74 H40 V100 H27 Z"],
  [442, "M0,78 V28 A28,28 0 0 1 28,0 H88 V50 H119 V100 H88 V74 H61 V26 H27 V78 Z M0,84 H27 V100 H0 Z"],
  [578, "M0,0 H72 V26 H27 V74 H92 V26 H119 V72 A28,28 0 0 1 91,100 H0 Z M78,0 H92 V26 H78 Z"],
];

/** Each letter's gap, I to D, as the line a light runs along: x1, y1, x2, y2. */
export const CUTS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 15, 29, 15],
  [132.2, 81, 161.2, 81],
  [240, 0, 240, 26],
  [349, 74, 349, 100],
  [442, 81, 469, 81],
  [653, 0, 653, 26],
];

/**
 * "INCORD" as the owner's wordmark design draws it, letters in the text colour
 * of wherever it sits. An orange light runs through each letter's gap in turn,
 * I to D, half a second apart (`incord-cut` in styles/index.css; with reduced
 * motion the gaps glow still). Shown at the top of the project rail
 * (app/shell/ProjectRail.tsx).
 */
export function IncordWordmark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="-6 -6 709 112" role="img" aria-label="Incord" className={className}>
      <g fill="currentColor" fillRule="evenodd">
        {LETTERS.map(([x, d]) => (
          <path key={x} transform={`translate(${x},0)`} d={d} />
        ))}
      </g>
      <g fill="none" strokeWidth="3" strokeLinecap="butt" style={{ stroke: "var(--color-logo)" }}>
        {CUTS.map(([x1, y1, x2, y2], i) => (
          <line
            key={i}
            className="incord-cut"
            pathLength={100}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            style={{ animationDelay: `${i * 0.5}s` }}
          />
        ))}
      </g>
    </svg>
  );
}
