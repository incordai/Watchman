# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

"""Kai: Watchman's chibi martial-arts hero, with the Watchman logo on his chest
and the Watchwheel as his weapon (a halo when he meditates).

An 8x9 pet atlas (1536x1872, 192x208 per frame). Shares the
canvas, the Watchwheel, the eyes and every pose with make_lumi2.py; only the
character is new: spiky teal-blue hair, an orange headband, a navy gi with
teal trim, a black undershirt, an orange belt, white wrist wraps, black shoes.
"""
import json
import math
import sys
from pathlib import Path

from PIL import Image

import make_lumi2 as base
from make_lumi2 import C, Canvas, K, W, H, SCALE, COLS, ROWS, draw_eye, watchwheel

C.update({
    "hairk": (34, 142, 172, 255), "hairk_dk": (18, 84, 112, 255), "hairk_dk2": (12, 58, 80, 255),
    "hairk_lt": (110, 214, 228, 255),
    "gi": (50, 62, 108, 255), "gi_dk": (34, 42, 78, 255), "gi_lt": (78, 94, 150, 255),
    "trim": (38, 166, 154, 255), "trim_dk": (22, 112, 106, 255),
    "under": (30, 30, 40, 255),
    "belt": (255, 142, 40, 255), "belt_dk": (210, 92, 18, 255), "belt_lt": (255, 190, 110, 255),
    "wrap": (240, 240, 236, 255), "wrap_dk": (196, 196, 196, 255),
    "shoe": (34, 32, 40, 255), "shoe_lt": (70, 68, 82, 255), "shoe_sole": (232, 232, 232, 255),
    "band": (255, 142, 40, 255), "band_dk": (210, 92, 18, 255),
})


def tri(c, a, b, t, col):
    """Fill the triangle a-b-t."""
    xs, ys = (a[0], b[0], t[0]), (a[1], b[1], t[1])
    for y in range(int(min(ys)) - 1, int(max(ys)) + 2):
        for x in range(int(min(xs)) - 1, int(max(xs)) + 2):
            px, py = x + 0.5, y + 0.5
            d1 = (px - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (py - b[1])
            d2 = (px - t[0]) * (b[1] - t[1]) - (b[0] - t[0]) * (py - t[1])
            d3 = (px - a[0]) * (t[1] - a[1]) - (t[0] - a[0]) * (py - a[1])
            neg = d1 < 0 or d2 < 0 or d3 < 0
            pos = d1 > 0 or d2 > 0 or d3 > 0
            if not (neg and pos):
                c.put(x, y, col)


def spike(c, cx, cy, angle_deg, r0, length, width):
    """One spike of hair from the hair mass outward, shaded on one edge."""
    a = math.radians(angle_deg)
    ux, uy = math.cos(a), math.sin(a)
    nx, ny = -uy, ux
    b0 = (cx + ux * r0 + nx * width / 2, cy + uy * r0 + ny * width / 2)
    b1 = (cx + ux * r0 - nx * width / 2, cy + uy * r0 - ny * width / 2)
    tip = (cx + ux * (r0 + length), cy + uy * (r0 + length))
    tri(c, b0, b1, tip, C["hairk"])
    mid = ((b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2)
    tri(c, b1, mid, tip, C["hairk_dk"])
    c.line(b0[0] * 0.7 + tip[0] * 0.3, b0[1] * 0.7 + tip[1] * 0.3,
           b0[0] * 0.3 + tip[0] * 0.7, b0[1] * 0.3 + tip[1] * 0.7, C["hairk_lt"], 1.1)


# The back spikes: (angle in degrees, 0 = right, -90 = up; length; base width).
# The upward spikes are the shortest: the frame has no headroom above them.
BACK_SPIKES = [(-200, 13, 13), (-178, 15, 14), (-155, 13, 14), (-130, 10, 14), (-105, 9, 14),
               (-80, 9, 14), (-55, 10, 14), (-30, 13, 14), (-6, 15, 14), (16, 12, 13)]
# The bangs over the forehead: (x offset from the face's centre, length, width).
BANGS = [(-14, 9, 8), (-8, 12, 9), (-1, 10, 9), (6, 12, 9), (13, 9, 8)]


def emblem(c, x, y):
    """The Watchman logo on the gi, as a small patch."""
    c.dot(x, y, 6.2, C["gi_dk"])
    for k in range(8):
        col = C["blade"][k]
        for i in range(10):
            t = i / 9
            r = 1.0 + t * 4.6
            th = k * math.pi / 4 + t * 1.15
            c.dot(x + math.cos(th) * r, y + math.sin(th) * r, 0.5 + 0.6 * t, col)
    c.dot(x, y, 1.2, C["hub"])


def draw(p):
    c = Canvas()
    cx = 48 + p["lean"] * K
    dy = p["dy"] * K
    ground = 99
    hip_y = 80 + dy
    foot_lift = dy if p["air"] else 0
    hx = cx + p["tilt"] * K
    hy = 37 + dy
    fx = hx + p["face"] * K
    fy = hy + 6

    if p["meditate"]:
        # The Watchwheel turning behind him like an aura, drawn first. Centred
        # at the shoulders so it shows around the hair and the body.
        radius = 34
        reach = radius + 8
        watchwheel(c, hx, min(max(hy + 12, reach), H - 1 - reach), p["rot"], True, radius)

    # Headband tails flying out behind the head.
    flow = -1 if p["lean"] >= 0 else 1
    for i, (tx, ty) in enumerate(((22, 2), (19, 9))):
        sway = 1.5 if (p["rot"] * 8 / math.pi) % 2 >= 1 else 0
        c.line(hx - flow * 17, hy - 8, hx - flow * (17 + tx), hy - 8 + ty + sway, C["band"], 3.4)
        c.line(hx - flow * 17, hy - 7, hx - flow * (17 + tx), hy - 7 + ty + sway, C["band_dk"], 1.2)

    # Back hair: the mass and its spikes.
    for ang, length, width in BACK_SPIKES:
        spike(c, hx, hy - 4, ang, 17, length, width)
    c.ellipse(hx, hy - 4, 25, 21, C["hairk"])
    c.ellipse(hx, hy - 4, 25, 21, C["hairk_dk"], only=lambda x, y: (x - hx) + (y - hy) * 0.6 > 14)
    c.ellipse(hx - 9, hy - 16, 6, 3, C["hairk_lt"])

    if p["meditate"]:
        # Crossed legs in baggy gi trousers, shoes at the sides.
        ly = hip_y + 4
        c.ellipse(cx, ly, 25, 7.5, C["gi"])
        c.ellipse(cx, ly, 25, 7.5, C["gi_dk"], only=lambda x, y: y > ly + 3)
        c.ellipse(cx, ly, 25, 7.5, C["gi_lt"], only=lambda x, y: y < ly - 4)
        c.line(cx - 14, ly + 2, cx + 10, ly + 5, C["gi_dk"], 1.4)
        for side in (-1, 1):
            bx = cx + side * 23
            c.ellipse(bx, ly + 3, 5, 3.4, C["shoe"])
            c.ellipse(bx, ly + 5, 5, 1.2, C["shoe_sole"])
    else:
        for side, foot in ((-1, p["lfoot"]), (1, p["rfoot"])):
            lx = 48 + side * 8
            ffx, ffy = lx + foot[0] * K, ground - 6 + foot_lift + foot[1] * K
            c.line(lx, hip_y, ffx, ffy - 3, C["gi"], 10)
            c.line(lx + 3, hip_y + 1, ffx + 3, ffy - 3, C["gi_dk"], 3)
            c.line(lx - 3, hip_y + 1, ffx - 3, ffy - 4, C["gi_lt"], 1.2)
            c.rect(ffx - 4, ffy - 4, ffx + 4, ffy - 3, C["gi_dk"])
            c.rect(ffx - 5, ffy - 2, ffx + 5, ffy + 2, C["shoe"])
            c.rect(ffx - 4, ffy - 2, ffx - 2, ffy - 1, C["shoe_lt"])
            c.rect(ffx - 5, ffy + 3, ffx + 5, ffy + 4, C["shoe_sole"])

    # The gi top: navy, a V collar with teal trim over a black undershirt.
    top = 58 + dy
    c.ellipse(cx, top + 6, 17, 8, C["gi"])
    c.rect(cx - 17, top + 6, cx + 17, hip_y + 2, C["gi"])
    c.rect(cx + 12, top + 6, cx + 17, hip_y + 2, C["gi_dk"])
    c.rect(cx - 17, top + 7, cx - 14, hip_y, C["gi_lt"])
    tri(c, (cx - 7, top), (cx + 7, top), (cx, top + 13), C["under"])
    c.line(cx - 8, top, cx + 1, top + 15, C["trim"], 2.2)
    c.line(cx + 8, top, cx + 1, top + 15, C["trim_dk"], 2.2)
    emblem(c, cx - 9, top + 11)

    # The belt: orange, with a knot and two hanging ends.
    c.rect(cx - 17, hip_y - 4, cx + 17, hip_y, C["belt"])
    c.rect(cx - 17, hip_y - 4, cx + 17, hip_y - 4, C["belt_lt"])
    c.rect(cx - 17, hip_y, cx + 17, hip_y, C["belt_dk"])
    c.dot(cx + 2, hip_y - 2, 2.6, C["belt_dk"])
    c.line(cx + 1, hip_y, cx - 2, hip_y + 8, C["belt"], 2.4)
    c.line(cx + 3, hip_y, cx + 6, hip_y + 7, C["belt"], 2.4)

    # Arms: a short gi sleeve, the bare forearm, a white wrist wrap, the hand.
    hands = {}
    for side, hand, name in ((-1, p["lhand"], "l"), (1, p["rhand"], "r")):
        sx, sy = cx + side * 16, top + 6
        hx2, hy2 = sx + hand[0] * K, sy + hand[1] * K
        hands[name] = (hx2, hy2)
        ex, ey = sx + (hx2 - sx) * 0.45, sy + (hy2 - sy) * 0.45
        c.line(ex, ey, hx2, hy2, C["skin"], 5.2)
        c.line(ex + side, ey + 1, hx2 + side, hy2, C["skin_dk"], 1.4)
        c.line(sx, sy, ex, ey, C["gi"], 8)
        c.dot(ex, ey, 3.8, C["trim"])
        wx, wy = hx2 + (sx - hx2) * 0.16, hy2 + (sy - hy2) * 0.16
        c.dot(wx, wy, 3.2, C["wrap"])
        c.dot(wx + side * 0.8, wy + 0.8, 1.5, C["wrap_dk"])
        c.dot(hx2, hy2, 4.4, C["skin"])
        c.dot(hx2 + 1, hy2 + 1, 2.4, C["skin_dk"])
        c.dot(hx2 - 1, hy2 - 1.2, 1.6, C["skin_lt"])

    # Ears, then the face.
    for side in (-1, 1):
        c.ellipse(fx + side * 19, fy + 1, 3.2, 4.2, C["skin"])
        c.ellipse(fx + side * 19, fy + 1, 1.4, 2.2, C["skin_dk"])
    c.ellipse(fx, fy, 19, 17.5, C["skin"])
    c.ellipse(fx, fy, 19, 17.5, C["skin_dk"], only=lambda x, y: y > fy + 12)
    c.ellipse(fx, fy, 19, 17.5, C["skin_dk"], only=lambda x, y: x > fx + 15)

    # Hairline across the top of the face, the headband, then the bangs below it.
    c.ellipse(fx, fy - 13, 20, 7, C["hairk"], only=lambda x, y: y < fy - 9)
    c.rect(fx - 19, fy - 14, fx + 19, fy - 11, C["band"])
    c.rect(fx - 19, fy - 14, fx + 19, fy - 14, C["belt_lt"])
    c.rect(fx - 19, fy - 11, fx + 19, fy - 11, C["band_dk"])
    for ox, length, width in BANGS:
        bx = fx + ox
        tri(c, (bx - width / 2, fy - 11), (bx + width / 2, fy - 11), (bx + ox * 0.15, fy - 11 + length),
            C["hairk"])
        tri(c, (bx, fy - 11), (bx + width / 2, fy - 11), (bx + ox * 0.15, fy - 11 + length), C["hairk_dk"])
        c.put(bx - 1, fy - 9, C["hairk_lt"])

    # Brows, eyes, nose, cheeks, mouth.
    brows = p["brows"] or {"sad": "sad", "focus": "focus", "squint": "focus"}.get(p["eyes"], "calm")
    for side, bx in ((-1, fx - 10), (1, fx + 6)):
        if brows == "calm":
            c.rect(bx, fy - 5, bx + 5, fy - 5, C["hairk_dk2"])
        elif brows == "sad":
            c.line(bx, fy - 4 + (0 if side < 0 else -2), bx + 5, fy - 4 + (-2 if side < 0 else 0),
                   C["hairk_dk2"], 1.2)
        elif brows == "focus":
            c.line(bx, fy - 5 + (0 if side < 0 else 2), bx + 5, fy - 5 + (2 if side < 0 else 0),
                   C["hairk_dk2"], 1.4)
    look = {"look_l": -1, "look_r": 1}.get(p["eyes"], 0)
    for ex, left in ((fx - 10, True), (fx + 5, False)):
        draw_eye(c, ex, fy - 2, p["eyes"], look, left)
    c.put(fx, fy + 6, C["skin_dk"])
    for bx in (fx - 15, fx + 11):
        c.ellipse(bx + 2, fy + 8, 2.6, 1.2, C["cheek"])
    my = fy + 10
    m = p["mouth"]
    if m == "smile":
        for i, d in enumerate((0, 1, 2, 2, 1, 0)):
            c.put(fx - 3 + i, my + d, C["mouth"])
    elif m == "open":
        c.ellipse(fx, my + 2, 3.6, 3.2, C["mouth"])
        c.ellipse(fx, my + 3.5, 2.4, 1.4, C["tongue"])
    elif m == "flat":
        c.rect(fx - 2, my + 1, fx + 2, my + 1, C["mouth"])
    elif m == "frown":
        for i, d in enumerate((2, 1, 0, 0, 1, 2)):
            c.put(fx - 3 + i, my + d, C["mouth"])
    elif m == "o":
        c.ellipse(fx, my + 1.5, 2, 2, C["mouth"])
    if p["tear"]:
        c.rect(fx - 9, fy + 6, fx - 8, fy + 10, C["tear"])
        c.ellipse(fx - 8.5, fy + 11, 1.8, 1.8, C["tear"])

    # The Watchwheel in hand.
    if p["prop"]:
        px_, py_ = hands[p["prop"]]
        ox, oy = p["prop_at"]
        radius = 14 if p["active"] else 11
        reach = radius + (7 if p["active"] else 3)
        wx = min(max(px_ + ox * K, reach), W - 1 - reach)
        wy = min(max(py_ + oy * K, reach), H - 1 - reach)
        watchwheel(c, wx, wy, p["rot"], p["active"], radius)
        c.dot(px_, py_, 4.0, C["skin"])
        c.dot(px_ + 1, py_ + 1, 2.0, C["skin_dk"])
    if p["sparkle"]:
        for sx, sy in ((cx + 36, 14 + dy), (cx - 36, 20 + dy)):
            c.rect(sx - 3, sy, sx + 3, sy, C["star"]); c.rect(sx, sy - 3, sx, sy + 3, C["star"])
    c.outline()
    return c.image()


def main(out_dir: Path):
    sheet = Image.new("RGBA", (COLS * W * SCALE, ROWS * H * SCALE), (0, 0, 0, 0))
    run_right = [draw(p) for p in base.ROWS_DEF[1]]
    for row, poses in enumerate(base.ROWS_DEF):
        frames = ([f.transpose(Image.FLIP_LEFT_RIGHT) for f in run_right] if poses is None
                  else run_right if row == 1 else [draw(p) for p in poses])
        for col, frame in enumerate(frames):
            sheet.paste(frame, (col * W * SCALE, row * H * SCALE))
    out_dir.mkdir(parents=True, exist_ok=True)
    sheet.save(out_dir / "spritesheet.png")
    sheet.save(out_dir / "spritesheet.webp", lossless=True)
    (out_dir / "pet.json").write_text(json.dumps({
        "id": "kai",
        "displayName": "Kai",
        "description": "Watchman's martial-arts hero: spiky teal hair, an orange headband, a navy gi with the "
                       "Watchman logo, and the Watchwheel.",
        "spritesheetPath": "spritesheet.webp",
    }, indent=2) + "\n")
    print("wrote", out_dir, sheet.size)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
