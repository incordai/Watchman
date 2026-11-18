# Copyright (c) 2026-2027 Incord Ai.
# https://incord.ai
#
# SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

"""Lumi, Watchman's own chibi pixel character, with the Watchwheel, at double detail.

An 8x9 pet atlas (1536x1872, 192x208 per frame, rows idle,
run-right, run-left, wave, jump, failed, waiting, working, review). Each frame
is drawn at 96x104 logical pixels and scaled 2x (nearest). Poses are written
in half-units (K) so the timing and layout carry over from the first draft.
"""
import json
import math
import sys
from pathlib import Path

from PIL import Image

W, H, SCALE, COLS, ROWS, K = 96, 104, 2, 8, 9, 2
OUT = (26, 22, 36, 255)
C = {
    "hood": (38, 166, 154, 255), "hood_dk": (22, 112, 106, 255), "hood_dk2": (16, 84, 80, 255),
    "hood_lt": (104, 214, 198, 255), "hood_lt2": (168, 236, 224, 255),
    "skin": (255, 218, 186, 255), "skin_dk": (236, 178, 144, 255), "skin_lt": (255, 236, 214, 255),
    "hair": (92, 56, 36, 255), "hair_dk": (62, 36, 24, 255), "hair_lt": (146, 96, 62, 255),
    "eye": (30, 26, 44, 255), "iris": (44, 104, 132, 255), "iris_lt": (90, 170, 196, 255),
    "white": (255, 255, 255, 255),
    "cheek": (255, 150, 150, 255), "cheek_lt": (255, 190, 190, 255),
    "mouth": (150, 52, 60, 255), "tongue": (236, 112, 112, 255),
    "scarf": (255, 142, 40, 255), "scarf_dk": (210, 92, 18, 255), "scarf_lt": (255, 190, 110, 255),
    "pants": (52, 64, 112, 255), "pants_dk": (36, 44, 82, 255), "pants_lt": (78, 92, 146, 255),
    "boot": (112, 72, 46, 255), "boot_dk": (76, 46, 28, 255), "boot_lt": (150, 104, 70, 255),
    "sole": (48, 34, 26, 255),
    "tear": (120, 192, 255, 255), "tear_lt": (200, 232, 255, 255), "star": (255, 226, 90, 255),
    "blade": [(252, 252, 252, 255), (230, 230, 230, 255), (206, 206, 206, 255), (182, 182, 182, 255),
              (156, 156, 156, 255), (132, 132, 132, 255), (180, 180, 180, 255), (218, 218, 218, 255)],
    "hub": (58, 58, 66, 255), "hub_lt": (120, 120, 132, 255),
    "glow": (255, 150, 40, 255), "glow_lt": (255, 210, 130, 255), "dim": (118, 118, 124, 255),
}


class Canvas:
    def __init__(self):
        self.px = [[None] * W for _ in range(H)]

    def put(self, x, y, col):
        x, y = int(math.floor(x)), int(math.floor(y))
        if 0 <= x < W and 0 <= y < H:
            self.px[y][x] = col

    def rect(self, x0, y0, x1, y1, col):
        for y in range(int(round(y0)), int(round(y1)) + 1):
            for x in range(int(round(x0)), int(round(x1)) + 1):
                self.put(x, y, col)

    def ellipse(self, cx, cy, rx, ry, col, only=None):
        for y in range(max(0, int(cy - ry) - 1), min(H, int(cy + ry) + 2)):
            for x in range(max(0, int(cx - rx) - 1), min(W, int(cx + rx) + 2)):
                if ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1:
                    if only is None or only(x, y):
                        self.put(x, y, col)

    def dot(self, cx, cy, r, col):
        self.ellipse(cx, cy, r, r, col)

    def line(self, x0, y0, x1, y1, col, th=1.0):
        steps = int(max(abs(x1 - x0), abs(y1 - y0)) * 2) + 1
        for i in range(steps + 1):
            t = i / steps
            self.dot(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, th / 2, col)

    def filled(self, x, y):
        return 0 <= x < W and 0 <= y < H and self.px[y][x] not in (None, OUT)

    def outline(self):
        add = [(x, y) for y in range(H) for x in range(W) if self.px[y][x] is None and any(
            self.filled(x + dx, y + dy) for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))]
        for x, y in add:
            self.px[y][x] = OUT

    def image(self):
        img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        img.putdata([col or (0, 0, 0, 0) for row in self.px for col in row])
        return img.resize((W * SCALE, H * SCALE), Image.NEAREST)


def watchwheel(c, x, y, rot, active, radius):
    """The Watchman logo as Lumi's prop: eight curved blades widening to the rim.
    Active it spins with a ring of accent sparks; at rest it is still and dimmer."""
    if active:
        for k in range(16):
            a = k * math.pi / 8 + rot * 0.5
            r = radius + 3.2 + (1.2 if k % 2 else 0)
            c.dot(x + math.cos(a) * r, y + math.sin(a) * r, 1.1 if k % 2 else 0.8,
                  C["glow_lt"] if k % 2 else C["glow"])
    for k in range(8):
        base = k * math.pi / 4 + rot
        col = C["blade"][k] if active else (C["blade"][k] if k % 2 else C["dim"])
        for i in range(28):
            t = i / 27
            r = 2.0 + t * (radius - 2.0)
            th = base + t * 1.15
            c.dot(x + math.cos(th) * r, y + math.sin(th) * r, 0.7 + 1.5 * t, col)
    c.dot(x, y, 2.6, C["hub"])
    c.put(x - 1, y - 1, C["hub_lt"])


def pose(**kw):
    base = dict(dy=0, lean=0, face=0, eyes="open", mouth="smile", tear=False, air=False,
                lhand=(-3, 6), rhand=(3, 6), lfoot=(0, 0), rfoot=(0, 0), tilt=0, sparkle=False,
                prop="r", active=False, rot=0.0, prop_at=(3, -2), brows=None,
                # Idle: sits cross-legged, eyes closed, the Watchwheel turning behind the head.
                meditate=False)
    base.update(kw)
    return base


def draw_eye(c, ex, ey, kind, look, left):
    if kind in ("open", "look_l", "look_r"):
        c.rect(ex, ey, ex + 5, ey + 7, C["eye"])
        ix = ex + 1 + look
        c.rect(ix, ey + 2, ix + 3, ey + 6, C["iris"])
        c.rect(ix + 1, ey + 5, ix + 2, ey + 6, C["iris_lt"])
        c.rect(ix + 1, ey + 3, ix + 2, ey + 4, C["eye"])
        c.rect(ex + 1 + max(look, 0), ey + 1, ex + 2 + max(look, 0), ey + 2, C["white"])
        c.put(ex + 4 + min(look, 0), ey + 5, C["white"])
    elif kind == "blink":
        c.rect(ex, ey + 5, ex + 5, ey + 5, C["eye"])
        c.put(ex, ey + 4, C["eye"]); c.put(ex + 5, ey + 4, C["eye"])
    elif kind == "happy":
        for i, dy_ in enumerate((5, 4, 3, 3, 4, 5)):
            c.rect(ex + i, ey + dy_, ex + i, ey + dy_ + 1, C["eye"])
    elif kind == "sad":
        c.rect(ex, ey + 2, ex + 5, ey + 7, C["eye"])
        c.rect(ex + 1, ey + 4, ex + 4, ey + 7, C["iris"])
        c.rect(ex + 1, ey + 3, ex + 2, ey + 4, C["white"])
        # The lid droops toward the outer corner.
        c.rect(ex if left else ex + 3, ey + 2, ex + 2 if left else ex + 5, ey + 2, C["skin"])
    elif kind == "focus":
        c.rect(ex, ey + 3, ex + 5, ey + 7, C["eye"])
        c.rect(ex + 1, ey + 4, ex + 4, ey + 7, C["iris"])
        c.rect(ex + 2, ey + 4, ex + 3, ey + 5, C["white"])
    elif kind == "calm":
        # Closed and at peace: a soft downward curve.
        for i, dy_ in enumerate((4, 5, 6, 6, 5, 4)):
            c.rect(ex + i, ey + dy_, ex + i, ey + dy_, C["eye"])
        c.put(ex - 1, ey + 3, C["eye"])
    elif kind == "squint":
        c.rect(ex, ey + 5, ex + 5, ey + 5, C["eye"])
        c.rect(ex + 1, ey + 4, ex + 4, ey + 4, C["eye"])


def draw(p):
    c = Canvas()
    cx = 48 + p["lean"] * K
    dy = p["dy"] * K
    ground = 99
    hip_y = 80 + dy
    foot_lift = dy if p["air"] else 0

    if p["meditate"]:
        # The Watchwheel as a halo behind the head, drawn first so Lumi sits in front.
        radius = 30
        reach = radius + 6
        wx = 48 + p["tilt"] * K
        wy = max(34 + dy - 6, reach)
        watchwheel(c, wx, wy, p["rot"], True, radius)
        # Crossed legs: a wide fold of trousers with the boots peeking out at the sides.
        ly = hip_y + 4
        c.ellipse(cx, ly, 25, 7.5, C["pants"])
        c.ellipse(cx, ly, 25, 7.5, C["pants_dk"], only=lambda x, y: y > ly + 3)
        c.ellipse(cx, ly, 25, 7.5, C["pants_lt"], only=lambda x, y: y < ly - 4)
        c.line(cx - 14, ly + 2, cx + 10, ly + 5, C["pants_dk"], 1.4)
        for side in (-1, 1):
            bx = cx + side * 23
            c.ellipse(bx, ly + 3, 5, 3.6, C["boot"])
            c.ellipse(bx, ly + 3, 5, 3.6, C["boot_dk"], only=lambda x, y: y > ly + 4)
            c.put(bx - 2 * side, ly + 1, C["boot_lt"])

    # Legs and boots.
    for side, foot in (() if p["meditate"] else ((-1, p["lfoot"]), (1, p["rfoot"]))):
        hx = 48 + side * 8
        fx, fy = hx + foot[0] * K, ground - 6 + foot_lift + foot[1] * K
        c.line(hx, hip_y, fx, fy - 2, C["pants"], 8)
        c.line(hx + 2.5, hip_y + 1, fx + 2.5, fy - 2, C["pants_dk"], 2.4)
        c.line(hx - 2.5, hip_y + 1, fx - 2.5, fy - 3, C["pants_lt"], 1.2)
        c.rect(fx - 5, fy - 3, fx + 5, fy + 2, C["boot"])
        c.rect(fx - 5, fy - 3, fx - 3, fy - 1, C["boot_lt"])
        c.rect(fx + 3, fy - 2, fx + 5, fy + 2, C["boot_dk"])
        c.rect(fx - 5, fy + 3, fx + 5, fy + 4, C["sole"])

    # Hoodie body: rounded, shaded, with a pocket and drawstrings.
    top = 58 + dy
    c.ellipse(cx, top + 6, 17, 8, C["hood"])
    c.rect(cx - 17, top + 6, cx + 17, hip_y + 2, C["hood"])
    c.ellipse(cx, hip_y + 2, 17, 3, C["hood"])
    c.rect(cx + 11, top + 6, cx + 17, hip_y + 3, C["hood_dk"])
    c.rect(cx + 14, top + 9, cx + 17, hip_y + 2, C["hood_dk2"])
    c.rect(cx - 17, top + 7, cx - 14, hip_y, C["hood_lt"])
    c.rect(cx - 16, top + 8, cx - 15, top + 14, C["hood_lt2"])
    c.rect(cx - 9, hip_y - 8, cx + 9, hip_y - 2, C["hood_dk"])
    c.rect(cx - 8, hip_y - 7, cx + 8, hip_y - 3, C["hood"])
    c.rect(cx - 9, hip_y - 8, cx + 9, hip_y - 8, C["hood_dk2"])
    c.line(cx - 3, top + 4, cx - 4, top + 13, C["hood_lt2"], 1.2)
    c.line(cx + 3, top + 4, cx + 4, top + 13, C["hood_lt2"], 1.2)
    c.dot(cx - 4, top + 14, 1.3, C["scarf"]); c.dot(cx + 4, top + 14, 1.3, C["scarf"])

    # Arms: sleeve, cuff, then the hand.
    hands = {}
    for side, hand, name in ((-1, p["lhand"], "l"), (1, p["rhand"], "r")):
        sx, sy = cx + side * 16, top + 6
        hx, hy = sx + hand[0] * K, sy + hand[1] * K
        hands[name] = (hx, hy)
        c.line(sx, sy, hx, hy, C["hood"], 7)
        c.line(sx + side * 1.5, sy + 1, hx + side * 1.5, hy, C["hood_dk"], 2)
        cuff_x, cuff_y = hx + (sx - hx) * 0.18, hy + (sy - hy) * 0.18
        c.dot(cuff_x, cuff_y, 3.6, C["hood_dk"])
        c.dot(hx, hy, 4.4, C["skin"])
        c.dot(hx + 1, hy + 1, 2.4, C["skin_dk"])
        c.dot(hx - 1, hy - 1.2, 1.6, C["skin_lt"])

    # Scarf: striped band and a fringed tail that flies when moving.
    c.rect(cx - 17, top - 3, cx + 17, top + 3, C["scarf"])
    for x in range(int(cx - 17), int(cx + 18)):
        if (x - int(cx)) % 6 in (0, 1):
            c.rect(x, top - 3, x, top + 3, C["scarf_dk"])
    c.rect(cx - 17, top - 3, cx + 17, top - 3, C["scarf_lt"])
    c.rect(cx - 17, top + 3, cx + 17, top + 3, C["scarf_dk"])
    tail = -4 if p["lean"] > 0 else (4 if p["lean"] < 0 else 0)
    tx = cx + 7 - tail
    c.rect(tx, top + 4, tx + 5, top + 12, C["scarf"])
    c.rect(tx + 4, top + 4, tx + 5, top + 12, C["scarf_dk"])
    for i in range(0, 6, 2):
        c.put(tx + i, top + 13, C["scarf"])

    # Head: hood with ear bumps, a darker rim around the face, then the face.
    hx = cx + p["tilt"] * K
    hy = 34 + dy
    for side in (-1, 1):
        c.ellipse(hx + side * 19, hy - 21, 7, 7.5, C["hood"])
        c.ellipse(hx + side * 19, hy - 20, 3.6, 4, C["hood_dk"])
        c.ellipse(hx + side * 19 - 2, hy - 24, 1.6, 1.8, C["hood_lt2"])
    c.ellipse(hx, hy, 28, 26, C["hood"])
    c.ellipse(hx, hy, 28, 26, C["hood_dk"], only=lambda x, y: (x - hx) + (y - hy) * 0.8 > 22)
    c.ellipse(hx, hy, 28, 26, C["hood_dk2"], only=lambda x, y: (x - hx) + (y - hy) * 0.8 > 30)
    c.ellipse(hx, hy, 28, 26, C["hood_lt"], only=lambda x, y: (x - hx) + (y - hy) * 0.9 < -26)
    c.ellipse(hx - 14, hy - 14, 4, 2.5, C["hood_lt2"])
    fx = hx + p["face"] * K
    fy = hy + 6
    c.ellipse(fx, fy, 21, 19, C["hood_dk"])
    c.ellipse(fx, fy, 19.5, 17.5, C["skin"])
    c.ellipse(fx, fy, 19.5, 17.5, C["skin_dk"], only=lambda x, y: y > fy + 12)
    c.ellipse(fx, fy, 19.5, 17.5, C["skin_dk"], only=lambda x, y: x > fx + 15)

    # Hair: a fringe of tufts with strands of light and shadow.
    for k in range(-4, 5):
        tx0 = fx + k * 4.4
        tip = fy - 9 + (3 if k % 2 == 0 else 0) + (2 if abs(k) == 4 else 0)
        for y in range(int(fy - 18), int(tip) + 1):
            half = 2.6 * (1 - (y - (fy - 18)) / max(1, tip - (fy - 18))) + 0.6
            c.rect(tx0 - half, y, tx0 + half, y, C["hair"])
        c.put(tx0 - 1, tip - 4, C["hair_lt"])
        c.put(tx0 + 1, tip - 1, C["hair_dk"])
    c.rect(fx - 18, fy - 18, fx + 18, fy - 15, C["hair"])
    c.rect(fx - 10, fy - 17, fx - 4, fy - 17, C["hair_lt"])

    # Brows show the mood.
    brows = p["brows"] or {"sad": "sad", "focus": "focus", "squint": "focus"}.get(p["eyes"], "calm")
    for side, bx in ((-1, fx - 10), (1, fx + 6)):
        if brows == "calm":
            c.rect(bx, fy - 6, bx + 5, fy - 6, C["hair_dk"])
        elif brows == "sad":
            inner = bx + 5 if side < 0 else bx
            c.line(bx, fy - 5 + (0 if side < 0 else -2), bx + 5, fy - 5 + (-2 if side < 0 else 0), C["hair_dk"], 1.2)
        elif brows == "focus":
            c.line(bx, fy - 6 + (0 if side < 0 else 2), bx + 5, fy - 6 + (2 if side < 0 else 0), C["hair_dk"], 1.2)

    # Eyes.
    look = {"look_l": -1, "look_r": 1}.get(p["eyes"], 0)
    for ex, left in ((fx - 10, True), (fx + 5, False)):
        draw_eye(c, ex, fy - 3, p["eyes"], look, left)
    # Nose and cheeks.
    c.put(fx, fy + 6, C["skin_dk"])
    for bx in (fx - 15, fx + 11):
        c.ellipse(bx + 2, fy + 8, 3, 1.6, C["cheek"])
        c.put(bx + 1, fy + 7, C["cheek_lt"])
    # Mouth.
    my = fy + 9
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
        c.rect(fx - 9, fy + 5, fx - 8, fy + 9, C["tear"])
        c.ellipse(fx - 8.5, fy + 10, 1.8, 1.8, C["tear"])
        c.put(fx - 9, fy + 6, C["tear_lt"])

    # The Watchwheel in hand.
    if p["prop"]:
        px_, py_ = hands[p["prop"]]
        ox, oy = p["prop_at"]
        radius = 14 if p["active"] else 11
        # The wheel, its sparks and the outline stay inside the frame.
        reach = radius + (6 if p["active"] else 2)
        wx = min(max(px_ + ox * K, reach), W - 1 - reach)
        wy = min(max(py_ + oy * K, reach), H - 1 - reach)
        watchwheel(c, wx, wy, p["rot"], p["active"], radius)
        c.dot(px_, py_, 4.0, C["skin"])
        c.dot(px_ + 1, py_ + 1, 2.0, C["skin_dk"])
    if p["sparkle"]:
        for sx, sy in ((cx + 34, 12 + dy), (cx - 34, 18 + dy)):
            c.rect(sx - 3, sy, sx + 3, sy, C["star"]); c.rect(sx, sy - 3, sx, sy + 3, C["star"])
            c.put(sx, sy, C["white"])
    c.outline()
    return c.image()


SPIN = math.pi / 8
REST = dict(prop="r", active=False, rot=0.0, rhand=(3, 6), prop_at=(3, -1))


def rest(**kw):
    return pose(**{**REST, **kw})


def active(i, **kw):
    return pose(**{**dict(prop="r", active=True, rot=i * SPIN), **kw})


def run_frames():
    frames = []
    for i in range(8):
        s = math.sin(i / 8 * 2 * math.pi)
        frames.append(active(
            i, lean=1, face=2, dy=-1 if abs(s) > 0.7 else 0,
            lfoot=(round(5 * s), -1 if s > 0.3 else 0), rfoot=(round(-5 * s), -1 if s < -0.3 else 0),
            lhand=(round(-5 * s) - 1, 4), rhand=(4, -3), prop_at=(3, -5), mouth="smile", brows="focus",
        ))
    return frames


def meditate(i, breath):
    """Idle: cross-legged, hands resting on the knees, eyes closed, breathing slowly
    while the Watchwheel turns behind the head. Six frames turn it one blade
    (pi/4), so the loop is seamless."""
    return pose(meditate=True, prop=None, dy=4 + breath, eyes="calm", mouth="smile",
                brows="calm", lhand=(-2.5, 8.5 - breath), rhand=(2.5, 8.5 - breath),
                rot=i * math.pi / 24)


ROWS_DEF = [
    [meditate(i, b) for i, b in enumerate((0, 0, 0.5, 0.5, 0.5, 0))],
    run_frames(),
    None,
    [active(i, rhand=hand, prop_at=(2, -5), mouth=m, eyes=e) for i, (hand, m, e) in enumerate([
        ((4, -9), "open", "happy"), ((7, -10), "open", "happy"),
        ((4, -10), "open", "happy"), ((7, -9), "smile", "open")])],
    [rest(dy=2, lhand=(-4, 4), eyes="focus", mouth="flat"),
     # The frame has no headroom above the hood's ears: the jump reads from
     # the tucked feet and raised arms, as the reference pets' jumps do.
     active(1, dy=-1, air=True, lhand=(-3, -7), rhand=(5, -6), prop_at=(3, -4), mouth="open", eyes="happy",
            lfoot=(-1, -2), rfoot=(1, -2)),
     active(2, dy=-2, air=True, lhand=(-4, -8), rhand=(6, -6), prop_at=(3, -4), mouth="open", eyes="happy",
            sparkle=True, lfoot=(-2, -3), rfoot=(2, -3)),
     active(3, dy=-1, air=True, lhand=(-5, -2), rhand=(5, -4), prop_at=(3, -4), mouth="smile",
            lfoot=(-1, -1), rfoot=(1, -1)),
     rest(dy=1, lhand=(-4, 4), mouth="smile")],
    [rest(eyes="sad", mouth="flat"), rest(eyes="sad", mouth="frown"), rest(dy=1, eyes="sad", mouth="frown"),
     rest(dy=2, eyes="sad", mouth="frown", tear=True, lhand=(1, 7), rhand=(0, 7), prop_at=(2, 1)),
     rest(dy=3, eyes="sad", mouth="frown", tear=True, lhand=(2, 6), rhand=(0, 7), prop_at=(2, 1)),
     rest(dy=4, eyes="blink", mouth="frown", tear=True, lhand=(2, 6), rhand=(0, 7), prop_at=(2, 1), brows="sad"),
     rest(dy=4, eyes="sad", mouth="frown", tear=True, lhand=(2, 6), rhand=(0, 7), prop_at=(2, 1)),
     rest(dy=3, eyes="sad", mouth="flat", lhand=(1, 7), rhand=(0, 7), prop_at=(2, 1))],
    [rest(eyes="look_l", mouth="flat"), rest(eyes="look_l", mouth="flat", rfoot=(0, -1)),
     rest(eyes="open", mouth="flat"), rest(eyes="look_r", mouth="flat", rfoot=(0, -1)),
     rest(eyes="look_r", mouth="flat"), rest(eyes="blink", mouth="flat")],
    [active(i, eyes=e, mouth=m, lhand=(4, 5 + i % 2), rhand=(4, -3), prop_at=(2, -4))
     for i, (e, m) in enumerate([("focus", "flat"), ("focus", "flat"), ("focus", "o"),
                                 ("focus", "flat"), ("blink", "flat"), ("focus", "smile")])],
    [pose(prop="l", lhand=(-3, 6), prop_at=(-3, -1), rhand=(-5, -3), eyes=e, mouth=m, tilt=t,
          brows="focus" if e == "squint" else None)
     for e, m, t in [("look_r", "flat", 1), ("squint", "flat", 1), ("squint", "o", 1),
                     ("look_l", "flat", 0), ("open", "o", 0), ("happy", "smile", 0)]],
]


def main(out_dir: Path):
    sheet = Image.new("RGBA", (COLS * W * SCALE, ROWS * H * SCALE), (0, 0, 0, 0))
    run_right = [draw(p) for p in ROWS_DEF[1]]
    for row, poses in enumerate(ROWS_DEF):
        frames = ([f.transpose(Image.FLIP_LEFT_RIGHT) for f in run_right] if poses is None
                  else run_right if row == 1 else [draw(p) for p in poses])
        for col, frame in enumerate(frames):
            sheet.paste(frame, (col * W * SCALE, row * H * SCALE))
    out_dir.mkdir(parents=True, exist_ok=True)
    sheet.save(out_dir / "spritesheet.png")
    sheet.save(out_dir / "spritesheet.webp", lossless=True)
    (out_dir / "pet.json").write_text(json.dumps({
        "id": "lumi",
        "displayName": "Lumi",
        "description": "Watchman's night-watch kid: a teal hoodie with ear bumps, an orange scarf and the Watchwheel.",
        "spritesheetPath": "spritesheet.webp",
    }, indent=2) + "\n")
    print("wrote", out_dir, sheet.size)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
