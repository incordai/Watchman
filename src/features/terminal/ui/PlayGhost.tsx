// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The face of the break strip's play button (the owner, 2026-10-28: not a
 * round button but a see-through pixel ghost that bobs, flaps its skirt and
 * looks about). Drawn on a 14×14 pixel grid; the motion is CSS (`.play-ghost*`
 * in styles/index.css), still under reduced motion.
 *
 * Wired in `TerminalGridBackground.tsx` (the magnet play button). Not the
 * canvas ghosts drawn behind the terminal by that file's `drawGhost`.
 */

/** Each row of the grid: `#` is a pixel. */
type Pixels = readonly string[];

const BODY: Pixels = [
  ".....####.....",
  "...########...",
  "..##########..",
  ".############.",
  ".############.",
  ".############.",
  "##############",
  "##############",
  "##############",
  "##############",
  "##############",
  "##############",
];

/** The skirt's two frames, swapped every half beat (rows 13 and 14). */
const SKIRT_A: Pixels = ["##.###..###.##", "#...##..##...#"];
const SKIRT_B: Pixels = ["####.####.####", ".##...##...##."];

const EYES: Pixels = [
  "",
  "",
  "",
  "..##....##....",
  ".####..####...",
  ".####..####...",
  ".####..####...",
  "..##....##....",
];

const PUPILS: Pixels = ["", "", "", "", "", ".##....##.....", ".##....##....."];

/** One path for a set of pixels, a run of them at a time, so a see-through fill has no seams. */
function pixelPath(rows: Pixels, top = 0): string {
  return pixelRuns(rows, top, 1);
}

function pixelRuns(rows: Pixels, top: number, scale: number): string {
  const runs: string[] = [];
  rows.forEach((row, y) => {
    for (const run of row.matchAll(/#+/g)) {
      const width = run[0].length * scale;
      runs.push(`M${(run.index ?? 0) * scale} ${(top + y) * scale}h${width}v${scale}h-${width}z`);
    }
  });
  return runs.join("");
}

/** The pixels both skirt frames share: the blur behind the glass stays still while the skirt flaps. */
const SKIRT_STILL: Pixels = SKIRT_A.map((row, y) =>
  [...row].map((pixel, x) => (pixel === "#" && SKIRT_B[y]![x] === "#" ? "#" : ".")).join(""),
);

/** One grid pixel on screen, in CSS px: the frosted layer is clipped in px, so the ghost is sized in px too. */
const PIXEL_PX = 4;
const GHOST_PX = BODY.length + SKIRT_A.length;

const BODY_PATH = pixelPath(BODY);
const SKIRT_A_PATH = pixelPath(SKIRT_A, BODY.length);
const SKIRT_B_PATH = pixelPath(SKIRT_B, BODY.length);
const EYES_PATH = pixelPath(EYES);
const PUPILS_PATH = pixelPath(PUPILS);
/** The ghost's still outline in px, for the frosted layer's clip. */
const FROST_CLIP = `path("${pixelRuns(BODY, 0, PIXEL_PX)}${pixelRuns(SKIRT_STILL, BODY.length, PIXEL_PX)}")`;

/**
 * Glass, not paint (the owner, 2026-10-28): a blurred see-through layer cut to
 * the ghost's shape, a faint white tint over it, a light rim, soft eyes. On
 * the light theme the tint and rim are dark (`.play-ghost-tint` in
 * styles/index.css): white on a light page could not be seen (the owner,
 * 2026-10-29).
 */
export function PlayGhost() {
  const size = GHOST_PX * PIXEL_PX;
  return (
    <span data-play-ghost aria-hidden className="relative block" style={{ width: size, height: size }}>
      <span className="play-ghost-shadow absolute left-1/2 top-[88%] block h-2.5 w-12 -translate-x-1/2 rounded-[50%] bg-black blur-sm" />
      <span className="play-ghost absolute inset-0 block">
        <span data-play-ghost-frost className="absolute inset-0 block backdrop-blur-md" style={{ clipPath: FROST_CLIP }} />
        <svg
          viewBox={`0 0 ${GHOST_PX} ${GHOST_PX}`}
          shapeRendering="crispEdges"
          className="play-ghost-glass relative block size-full"
        >
          <g className="play-ghost-tint">
            <path d={BODY_PATH} />
            <path data-skirt="a" className="play-ghost-skirt-a" d={SKIRT_A_PATH} />
            <path data-skirt="b" className="play-ghost-skirt-b" d={SKIRT_B_PATH} />
          </g>
          <path d={EYES_PATH} fill="white" fillOpacity={0.6} />
          <path className="play-ghost-pupils" d={PUPILS_PATH} fill="rgb(15 23 42)" fillOpacity={0.55} />
        </svg>
      </span>
    </span>
  );
}
