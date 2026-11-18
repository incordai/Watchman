# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

"""Pack a loosely drawn pet sheet into the pet atlas the app reads.

The app plays every pet from one layout (`spritePet.ts` `KAI_ATLAS` and
`KAI_ANIMATIONS`): an 8 x 9 atlas of 192 x 208 frames, one animation per row,
unused cells transparent. Art drawn freehand rarely lands on that grid, so
this finds each figure on the source by its transparent outline, scales every
figure so the heads match (the art draws some rows smaller than others), and
lays the poses `LAYOUT` names into the atlas, feet on the floor Kai stands on.

    python pack_pet.py <source.webp> <out.webp>

Needs Pillow. Reads only the source; writes only `<out.webp>`.
"""

import statistics
import sys
from collections import deque

from PIL import Image

COLS, ROWS = 8, 9
CELL_W, CELL_H = 192, 208
# Kai's feet sit 8 px above the cell's bottom; a pet standing anywhere else
# would float or sink in the runner game, which draws them on one ground line.
FLOOR_Y = 200
# A standing pet is about Kai's height (186 px of the 208).
STANDING_HEIGHT = 190
# The figures each source row holds, top to bottom, left to right.
EXPECTED_ROWS = [6, 7, 7, 7, 7, 7]
# Smaller pieces are flecks of a figure (a tissue, a fingertip), not figures.
MIN_FIGURE_PX = 2000
HAIR_DEPTH = 30

# Each atlas row, in `KAI_ANIMATIONS` order, as (source row, column) poses.
# "RUN" rows are filled from whichever source row runs that way.
LAYOUT = [
    # idle: the hands-in-pockets stances; the arms-crossed one would flicker.
    [(0, 0), (0, 1), (0, 2), (0, 4), (0, 5), (0, 1)],
    "RUN_RIGHT",
    "RUN_LEFT",
    # wave: the waving hand up, then down.
    [(3, 0), (3, 1), (3, 0), (3, 1)],
    # jump for joy: thumbs up, arms up, thumbs up.
    [(3, 2), (4, 3), (4, 3), (4, 3), (3, 2)],
    # sad: chin in hands, head in hands, wiping a tear.
    [(4, 4), (4, 4), (4, 5), (4, 5), (4, 6), (4, 6), (4, 5), (4, 5)],
    # waiting: arms crossed, then arms crossed and frowning.
    [(5, 3), (5, 3), (5, 6), (5, 6), (5, 3), (5, 3)],
    # working: typing on the laptop.
    [(4, 0), (4, 1), (4, 0), (4, 1), (4, 0), (4, 1)],
    # thinking: a hand on the chin.
    [(3, 4), (3, 4), (3, 4), (3, 5), (3, 5), (3, 5)],
]
# Poses whose top is not the hair (fists raised over the head).
NOT_HAIR_TOPPED = {(4, 3)}
RUN_SOURCE_ROWS = (1, 2)


def find_figures(image):
    """Each figure's pixel set, grouped into rows and sorted left to right."""
    width, height = image.size
    alpha = image.getchannel("A").tobytes()
    label = [0] * (width * height)
    parts = []
    for start in range(width * height):
        if not alpha[start] or label[start]:
            continue
        part_id = len(parts) + 1
        label[start] = part_id
        pixels = []
        queue = deque([start])
        while queue:
            index = queue.popleft()
            pixels.append(index)
            x, y = index % width, index // width
            for dy in (-1, 0, 1):
                ny = y + dy
                if ny < 0 or ny >= height:
                    continue
                for dx in (-1, 0, 1):
                    nx = x + dx
                    if nx < 0 or nx >= width:
                        continue
                    other = ny * width + nx
                    if alpha[other] and not label[other]:
                        label[other] = part_id
                        queue.append(other)
        parts.append(pixels)

    def box(pixels):
        xs = [p % width for p in pixels]
        ys = [p // width for p in pixels]
        return min(xs), min(ys), max(xs) + 1, max(ys) + 1

    figures = [{"pixels": p, "box": box(p)} for p in parts if len(p) >= MIN_FIGURE_PX]
    flecks = [p for p in parts if len(p) < MIN_FIGURE_PX]
    dropped = 0
    for fleck in flecks:
        x0, y0, x1, y1 = box(fleck)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        owner = next(
            (
                f
                for f in figures
                if f["box"][0] - 12 <= cx <= f["box"][2] + 12
                and f["box"][1] - 12 <= cy <= f["box"][3] + 12
            ),
            None,
        )
        if owner is None:
            dropped += 1
            continue
        owner["pixels"].extend(fleck)
        ob = owner["box"]
        owner["box"] = (min(ob[0], x0), min(ob[1], y0), max(ob[2], x1), max(ob[3], y1))

    figures.sort(key=lambda f: (f["box"][1] + f["box"][3]) / 2)
    rows, current = [], [figures[0]]
    for figure in figures[1:]:
        previous = current[-1]["box"]
        if (figure["box"][1] + figure["box"][3]) / 2 - (previous[1] + previous[3]) / 2 > 90:
            rows.append(current)
            current = [figure]
        else:
            current.append(figure)
    rows.append(current)
    for row in rows:
        row.sort(key=lambda f: f["box"][0])
    counts = [len(row) for row in rows]
    if counts != EXPECTED_ROWS:
        sys.exit(f"expected figures per row {EXPECTED_ROWS}, found {counts}")
    return rows, len(flecks), dropped


def cut_out(image, figure):
    """The figure alone on transparency, cropped to its box."""
    width = image.size[0]
    x0, y0, x1, y1 = figure["box"]
    mask = Image.new("L", (x1 - x0, y1 - y0), 0)
    mask_px = mask.load()
    for index in figure["pixels"]:
        mask_px[index % width - x0, index // width - y0] = 255
    crop = image.crop(figure["box"])
    clear = Image.new("RGBA", crop.size, (0, 0, 0, 0))
    return Image.composite(crop, clear, mask)


def opaque_runs(alpha, width, y):
    """The opaque spans of one pixel row, as (start, end) pairs."""
    runs, start = [], None
    for x in range(width):
        if alpha[x, y] > 24:
            if start is None:
                start = x
        elif start is not None:
            runs.append((start, x))
            start = None
    if start is not None:
        runs.append((start, width))
    return runs


def hair_width(cut, hair_topped=True):
    """The widest opaque span across the top of the head: its width.

    The head's top is the figure's top, or, for a pose with its fists raised
    over its head, the first row with a span between the two arms.
    """
    alpha = cut.getchannel("A").load()
    w, h = cut.size
    top = 0
    if not hair_topped:
        top = next((y for y in range(h) if len(opaque_runs(alpha, w, y)) >= 3), None)
        if top is None:
            sys.exit("a raised-arms pose has no head between its arms")
    widest = 0
    for y in range(top, min(top + HAIR_DEPTH, h)):
        runs = opaque_runs(alpha, w, y)
        if not hair_topped:
            runs = runs[1:-1]  # the head, without the arms either side
        if runs:
            widest = max(widest, runs[-1][1] - runs[0][0])
    return widest


def leans_right(cuts):
    """Whether a run row's heads lead to the right of their bodies."""
    lean = 0.0
    for cut in cuts:
        alpha = cut.getchannel("A").load()
        w, h = cut.size

        def centre(top, bottom):
            xs = [x for y in range(top, bottom) for x in range(w) if alpha[x, y] > 24]
            return sum(xs) / len(xs)

        lean += centre(0, h // 4) - centre(0, h)
    return lean > 0


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    source = Image.open(sys.argv[1]).convert("RGBA")
    rows, fleck_count, dropped = find_figures(source)
    cuts = [[cut_out(source, figure) for figure in row] for row in rows]

    # Per row, the median head of the hair-topped poses: one stray pose does
    # not move the row, and a figure in a row drawn smaller grows to match.
    row_head = []
    for r, row in enumerate(cuts):
        widths = [hair_width(cut) for c, cut in enumerate(row) if (r, c) not in NOT_HAIR_TOPPED]
        row_head.append(statistics.median(widths))
    standing = cuts[0]
    target_head = row_head[0] * STANDING_HEIGHT / statistics.median(c.size[1] for c in standing)

    if leans_right(cuts[RUN_SOURCE_ROWS[0]]) == leans_right(cuts[RUN_SOURCE_ROWS[1]]):
        sys.exit("both run rows lean the same way: cannot tell right from left")
    run_right = RUN_SOURCE_ROWS[0] if leans_right(cuts[RUN_SOURCE_ROWS[0]]) else RUN_SOURCE_ROWS[1]
    run_left = RUN_SOURCE_ROWS[1] if run_right == RUN_SOURCE_ROWS[0] else RUN_SOURCE_ROWS[0]

    def run(row):
        return [(row, c) for c in range(len(cuts[row]))] + [(row, 0)]

    layout = [
        run(run_right) if spec == "RUN_RIGHT" else run(run_left) if spec == "RUN_LEFT" else spec
        for spec in LAYOUT
    ]

    atlas = Image.new("RGBA", (COLS * CELL_W, ROWS * CELL_H), (0, 0, 0, 0))
    for atlas_row, poses in enumerate(layout):
        if len(poses) > COLS:
            sys.exit(f"atlas row {atlas_row} has {len(poses)} poses; the atlas is {COLS} wide")
        for atlas_col, (r, c) in enumerate(poses):
            cut = cuts[r][c]
            head = hair_width(cut, False) if (r, c) in NOT_HAIR_TOPPED else row_head[r]
            scale = target_head / head
            size = (round(cut.size[0] * scale), round(cut.size[1] * scale))
            if size[0] > CELL_W - 4 or size[1] > FLOOR_Y - 2:
                sys.exit(f"pose ({r}, {c}) is {size[0]}x{size[1]} at scale; it does not fit a cell")
            # Resize premultiplied, so transparent edges do not bleed dark.
            frame = cut.convert("RGBa").resize(size, Image.Resampling.LANCZOS).convert("RGBA")
            left = atlas_col * CELL_W + (CELL_W - size[0]) // 2
            top = atlas_row * CELL_H + FLOOR_Y - size[1]
            atlas.alpha_composite(frame, (left, top))
            print(f"atlas row {atlas_row} col {atlas_col}: pose ({r}, {c}) at {size[0]}x{size[1]}")

    # Clear the colour under fully transparent pixels, and save it `exact`:
    # otherwise the encoder refills them with whatever compresses best, which
    # shows as coloured boxes in any viewer that ignores alpha. It costs no size.
    seen = atlas.getchannel("A").point(lambda a: 255 if a else 0)
    atlas = Image.composite(atlas, Image.new("RGBA", atlas.size, (0, 0, 0, 0)), seen)
    atlas.save(sys.argv[2], lossless=True, exact=True)
    print(
        f"{sum(len(row) for row in rows)} figures, {fleck_count} flecks "
        f"({dropped} unowned, dropped); run right = source row {run_right}; "
        f"head {target_head:.1f}px; wrote {sys.argv[2]}"
    )


if __name__ == "__main__":
    main()
