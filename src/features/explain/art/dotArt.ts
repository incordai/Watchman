// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The dot figures an explanation's scenes are made of, drawn as masks for the dot field (`ui/dotField.ts`): DIM
 * paint gives the theme's quiet dots, HOT paint gives accent ones, and what is erased stays empty, which is how an
 * eye or a screen reads at this size. The canvas is 640 by 440 (`FULL_VIEW`).
 *
 * Ported unchanged from the owner's website (incord-website `src/components/deck/dot-art.ts`), so a figure looks
 * the same in the app as in the website's decks; Watchman never loads the website at run time. Named by the
 * scenes (`scenes.ts`) through `deckDraw.ts`.
 */
export const DIM = "#777";
export const HOT = "#fff";

type C = CanvasRenderingContext2D;

function erasing(c: C, draw: () => void) {
  c.globalCompositeOperation = "destination-out";
  c.fillStyle = "#000";
  c.strokeStyle = "#000";
  draw();
  c.globalCompositeOperation = "source-over";
}

function box(c: C, x: number, y: number, w: number, h: number, r: number, color: string) {
  c.fillStyle = color;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
}

function line(c: C, points: number[], width: number, color: string) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = "round";
  c.lineJoin = "round";
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.stroke();
}

function dot(c: C, x: number, y: number, r: number, color: string) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}

/** Lines of "text" of uneven length, as on a screen. */
function textRows(c: C, x: number, y: number, w: number, n: number, color: string, gap = 11) {
  const lengths = [0.9, 0.6, 0.78, 0.45, 0.85, 0.55, 0.7];
  c.fillStyle = color;
  for (let i = 0; i < n; i++) c.fillRect(x, y + i * gap, w * lengths[i % lengths.length], 5);
}

/** The agent: a robot head seen from the front. `broken` splits it in two with one eye out. */
export function agentFace(c: C, cx: number, cy: number, s = 1, mood: "awake" | "busy" | "broken" | "asleep" | "blank" = "awake") {
  const half = (dx: number) => {
    const w = 190 * s, h = 150 * s;
    const x = cx - w / 2 + dx, y = cy - h / 2;
    box(c, x, y, w, h, 34 * s, DIM);
    // Ears
    box(c, x - 16 * s, cy - 26 * s, 12 * s, 52 * s, 5 * s, DIM);
    box(c, x + w + 4 * s, cy - 26 * s, 12 * s, 52 * s, 5 * s, DIM);
    // Visor
    erasing(c, () => {
      c.beginPath();
      c.roundRect(x + 20 * s, y + 28 * s, w - 40 * s, 62 * s, 28 * s);
      c.fill();
    });
  };
  const eyeY = cy - 16 * s;
  if (mood === "blank") {
    // Nothing behind the visor: two small dots that have stopped looking at anything.
    half(0);
    line(c, [cx, cy - 75 * s, cx, cy - 104 * s], 7 * s, DIM);
    dot(c, cx - 40 * s, eyeY, 5 * s, HOT);
    dot(c, cx + 40 * s, eyeY, 5 * s, HOT);
    erasing(c, () => c.fillRect(cx - 30 * s, cy + 44 * s, 60 * s, 7 * s));
    return;
  }
  if (mood === "asleep") {
    half(0);
    line(c, [cx, cy - 75 * s, cx, cy - 104 * s], 7 * s, DIM);
    line(c, [cx - 58 * s, eyeY, cx - 40 * s, eyeY + 9 * s, cx - 22 * s, eyeY], 7 * s, HOT);
    line(c, [cx + 22 * s, eyeY, cx + 40 * s, eyeY + 9 * s, cx + 58 * s, eyeY], 7 * s, HOT);
    erasing(c, () => dot(c, cx, cy + 46 * s, 8 * s, "#000"));
    c.fillStyle = HOT;
    c.font = `700 ${34 * s}px sans-serif`;
    c.fillText("z", cx + 92 * s, cy - 76 * s);
    c.font = `700 ${50 * s}px sans-serif`;
    c.fillText("z", cx + 116 * s, cy - 112 * s);
    return;
  }
  if (mood !== "broken") {
    half(0);
    line(c, [cx, cy - 75 * s, cx, cy - 104 * s], 7 * s, DIM);
    dot(c, cx, cy - 112 * s, 11 * s, HOT);
    dot(c, cx - 40 * s, eyeY, 17 * s, HOT);
    dot(c, cx + 40 * s, eyeY, 17 * s, HOT);
    erasing(c, () => {
      dot(c, cx - 35 * s, eyeY - 5 * s, 5 * s, "#000");
      dot(c, cx + 45 * s, eyeY - 5 * s, 5 * s, "#000");
    });
    // Mouth
    if (mood === "awake") {
      erasing(c, () => line(c, [cx - 34 * s, cy + 40 * s, cx - 14 * s, cy + 52 * s, cx + 14 * s, cy + 52 * s, cx + 34 * s, cy + 40 * s], 8 * s, "#000"));
    } else {
      erasing(c, () => c.fillRect(cx - 38 * s, cy + 40 * s, 76 * s, 14 * s));
      c.fillStyle = HOT;
      for (let i = 0; i < 6; i++) c.fillRect(cx - 36 * s + i * 13 * s, cy + 42 * s, 8 * s, 10 * s);
    }
    return;
  }
  half(0);
  line(c, [cx - 6 * s, cy - 75 * s, cx - 22 * s, cy - 100 * s], 7 * s, DIM);
  // One eye still lit, the other crossed out.
  dot(c, cx - 40 * s, eyeY, 13 * s, HOT);
  line(c, [cx + 28 * s, eyeY - 12 * s, cx + 52 * s, eyeY + 12 * s], 6 * s, DIM);
  line(c, [cx + 52 * s, eyeY - 12 * s, cx + 28 * s, eyeY + 12 * s], 6 * s, DIM);
  // The crack, top to bottom.
  erasing(c, () => line(c, [cx + 4 * s, cy - 82 * s, cx - 8 * s, cy - 44 * s, cx + 10 * s, cy - 14 * s, cx - 6 * s, cy + 22 * s, cx + 8 * s, cy + 82 * s], 8 * s, "#000"));
  // A mouth that has given up.
  erasing(c, () => line(c, [cx - 30 * s, cy + 54 * s, cx - 12 * s, cy + 42 * s, cx + 12 * s, cy + 42 * s, cx + 30 * s, cy + 54 * s], 7 * s, "#000"));
}

/**
 * A person at a laptop, side on, facing right. `hipX, hipY` is where they sit.
 * `down` has them slumped forward, head in their hands.
 */
export function personAtLaptop(c: C, hipX: number, hipY: number, s = 1, down = false) {
  const X = (n: number) => hipX + n * s;
  const Y = (n: number) => hipY + n * s;
  // Chair
  line(c, [X(-42), Y(30), X(36), Y(30)], 9 * s, DIM);
  line(c, [X(-44), Y(30), X(-54), Y(-58)], 8 * s, DIM);
  line(c, [X(-6), Y(30), X(-6), Y(88)], 8 * s, DIM);
  line(c, [X(-38), Y(92), X(26), Y(92)], 7 * s, DIM);
  // Legs
  line(c, [X(-4), Y(6), X(70), Y(8), X(72), Y(84)], 22 * s, DIM);
  line(c, [X(72), Y(90), X(100), Y(92)], 12 * s, DIM);
  // Table
  line(c, [X(62), Y(-30), X(250), Y(-30)], 8 * s, DIM);
  line(c, [X(236), Y(-30), X(236), Y(92)], 8 * s, DIM);
  // Laptop
  line(c, [X(92), Y(-40), X(186), Y(-40)], 7 * s, DIM);
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(X(186), Y(-40));
  c.lineTo(X(226), Y(-142));
  c.lineTo(X(136), Y(-142));
  c.lineTo(X(112), Y(-44));
  c.closePath();
  c.fill();
  erasing(c, () => {
    c.beginPath();
    c.moveTo(X(177), Y(-50));
    c.lineTo(X(214), Y(-133));
    c.lineTo(X(145), Y(-133));
    c.lineTo(X(124), Y(-50));
    c.closePath();
    c.fill();
  });
  // The screen's text leans with it.
  c.fillStyle = HOT;
  [[150, -122, 48], [145, -108, 34], [140, -94, 44], [135, -80, 26], [131, -66, 36]].forEach(([x, y, w]) => c.fillRect(X(x), Y(y), w * s, 6 * s));
  // Body
  const shoulder = down ? [34, -86] : [4, -92];
  const head = down ? [66, -112] : [18, -142];
  line(c, [X(-6), Y(-4), X(shoulder[0]), Y(shoulder[1])], 44 * s, DIM);
  line(c, [X(shoulder[0] + 2), Y(shoulder[1] - 8), X(head[0] - 2), Y(head[1] + 16)], 16 * s, DIM);
  // Head, with a nose and chin so it reads as a face in profile.
  dot(c, X(head[0]), Y(head[1]), 31 * s, DIM);
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(X(head[0] + 27), Y(head[1] - 10));
  c.lineTo(X(head[0] + 41), Y(head[1] + 6));
  c.lineTo(X(head[0] + 26), Y(head[1] + 11));
  c.lineTo(X(head[0] + 22), Y(head[1] + 28));
  c.lineTo(X(head[0] + 4), Y(head[1] + 30));
  c.closePath();
  c.fill();
  // Hair, set apart from the face by a gap.
  erasing(c, () => line(c, [X(head[0] - 8), Y(head[1] + 26), X(head[0] - 4), Y(head[1] - 8), X(head[0] + 26), Y(head[1] - 16)], 5 * s, "#000"));
  // Eye
  erasing(c, () => dot(c, X(head[0] + 18), Y(head[1] - 3), 4.5 * s, "#000"));
  // Arm, cut out of the body so it shows in front of it.
  const hand = down ? [head[0] + 16, head[1] + 22] : [106, -48];
  const elbow = down ? [84, -60] : [52, -46];
  erasing(c, () => line(c, [X(shoulder[0]), Y(shoulder[1] + 8), X(elbow[0]), Y(elbow[1]), X(hand[0]), Y(hand[1])], 24 * s, "#000"));
  line(c, [X(shoulder[0]), Y(shoulder[1] + 8), X(elbow[0]), Y(elbow[1]), X(hand[0]), Y(hand[1])], 15 * s, DIM);
  if (down) {
    // What is on their mind.
    c.fillStyle = HOT;
    c.font = `700 ${72 * s}px sans-serif`;
    c.fillText("?", X(head[0] - 18), Y(head[1] - 38));
  }
}

export function browserWindow(c: C, x: number, y: number, w: number, h: number) {
  box(c, x, y, w, h, 10, DIM);
  erasing(c, () => {
    c.fillRect(x + 6, y + 24, w - 12, h - 30);
    dot(c, x + 14, y + 12, 4, "#000");
    dot(c, x + 28, y + 12, 4, "#000");
    dot(c, x + 42, y + 12, 4, "#000");
    c.beginPath();
    c.roundRect(x + 56, y + 6, w - 68, 12, 6);
    c.fill();
  });
  box(c, x + 14, y + 34, Math.min(46, w * 0.3), h - 52, 3, HOT);
  textRows(c, x + 20 + Math.min(46, w * 0.3), y + 34, w - 44 - Math.min(46, w * 0.3), Math.floor((h - 42) / 11), DIM);
}

export function terminal(c: C, x: number, y: number, w: number, h: number) {
  box(c, x, y, w, h, 10, DIM);
  erasing(c, () => {
    c.beginPath();
    c.roundRect(x + 6, y + 6, w - 12, h - 12, 6);
    c.fill();
  });
  line(c, [x + 16, y + 18, x + 26, y + 26, x + 16, y + 34], 5, HOT);
  textRows(c, x + 34, y + 22, w - 54, Math.floor((h - 34) / 11), HOT);
}

/** Stacked discs: stored memory. */
export function database(c: C, cx: number, cy: number, s = 1) {
  for (let i = 2; i >= 0; i--) {
    const y = cy - 26 * s + i * 26 * s;
    c.fillStyle = DIM;
    c.beginPath();
    c.ellipse(cx, y + 12 * s, 40 * s, 16 * s, 0, 0, Math.PI * 2);
    c.fill();
    c.fillRect(cx - 40 * s, y, 80 * s, 12 * s);
    erasing(c, () => {
      c.beginPath();
      c.ellipse(cx, y - 4 * s, 44 * s, 18 * s, 0, 0, Math.PI * 2);
      c.fill();
    });
    c.fillStyle = i === 0 ? HOT : DIM;
    c.beginPath();
    c.ellipse(cx, y, 40 * s, 14 * s, 0, 0, Math.PI * 2);
    c.fill();
  }
}

export function shield(c: C, cx: number, cy: number, s = 1) {
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(cx, cy - 46 * s);
  c.lineTo(cx + 40 * s, cy - 32 * s);
  c.quadraticCurveTo(cx + 42 * s, cy + 22 * s, cx, cy + 48 * s);
  c.quadraticCurveTo(cx - 42 * s, cy + 22 * s, cx - 40 * s, cy - 32 * s);
  c.closePath();
  c.fill();
  erasing(c, () => line(c, [cx - 20 * s, cy, cx - 5 * s, cy + 16 * s, cx + 22 * s, cy - 16 * s], 15 * s, "#000"));
  line(c, [cx - 20 * s, cy, cx - 5 * s, cy + 16 * s, cx + 22 * s, cy - 16 * s], 8 * s, HOT);
}

export function microphone(c: C, cx: number, cy: number, s = 1) {
  box(c, cx - 17 * s, cy - 46 * s, 34 * s, 58 * s, 17 * s, HOT);
  c.strokeStyle = DIM;
  c.lineWidth = 7 * s;
  c.beginPath();
  c.arc(cx, cy - 8 * s, 30 * s, 0.1, Math.PI - 0.1);
  c.stroke();
  line(c, [cx, cy + 22 * s, cx, cy + 42 * s], 7 * s, DIM);
  line(c, [cx - 20 * s, cy + 44 * s, cx + 20 * s, cy + 44 * s], 7 * s, DIM);
}

export function phone(c: C, cx: number, cy: number, s = 1) {
  box(c, cx - 26 * s, cy - 48 * s, 52 * s, 96 * s, 9 * s, DIM);
  erasing(c, () => c.fillRect(cx - 20 * s, cy - 38 * s, 40 * s, 72 * s));
  textRows(c, cx - 15 * s, cy - 30 * s, 30 * s, 5, HOT, 12 * s);
}

export function documentPage(c: C, cx: number, cy: number, s = 1) {
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(cx - 34 * s, cy - 46 * s);
  c.lineTo(cx + 14 * s, cy - 46 * s);
  c.lineTo(cx + 34 * s, cy - 26 * s);
  c.lineTo(cx + 34 * s, cy + 46 * s);
  c.lineTo(cx - 34 * s, cy + 46 * s);
  c.closePath();
  c.fill();
  erasing(c, () => {
    for (let i = 0; i < 5; i++) c.fillRect(cx - 24 * s, cy - 18 * s + i * 13 * s, (i % 2 ? 34 : 48) * s, 5 * s);
  });
}

/** A hollow rounded box: the frame round a thing kept on its own. */
export function outline(c: C, x: number, y: number, w: number, h: number, r = 12, t = 5, color = DIM) {
  box(c, x, y, w, h, r, color);
  erasing(c, () => {
    c.beginPath();
    c.roundRect(x + t, y + t, w - t * 2, h - t * 2, Math.max(0, r - t));
    c.fill();
  });
}

/** A note: lines of text in a frame, with a clay title once it has one. */
export function noteCard(c: C, x: number, y: number, w: number, h: number, titled = false) {
  outline(c, x, y, w, h, 7, 4);
  if (titled) c.fillStyle = HOT, c.fillRect(x + 10, y + 11, w * 0.55, 7);
  textRows(c, x + 10, y + (titled ? 26 : 13), w - 20, Math.max(1, Math.floor((h - (titled ? 32 : 18)) / 11)), DIM);
}

/** The Watchman mark as drawn in the deck: an open eye in a ring. */
export function watchmanEye(c: C, cx: number, cy: number, s = 1) {
  c.strokeStyle = DIM;
  c.lineWidth = 7 * s;
  c.beginPath();
  c.arc(cx, cy, 92 * s, 0, Math.PI * 2);
  c.stroke();
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(cx - 70 * s, cy);
  c.quadraticCurveTo(cx, cy - 66 * s, cx + 70 * s, cy);
  c.quadraticCurveTo(cx, cy + 66 * s, cx - 70 * s, cy);
  c.fill();
  erasing(c, () => dot(c, cx, cy, 30 * s, "#000"));
  dot(c, cx, cy, 22 * s, HOT);
  erasing(c, () => dot(c, cx + 7 * s, cy - 7 * s, 6 * s, "#000"));
}

export function gear(c: C, cx: number, cy: number, s = 1, color = DIM) {
  c.fillStyle = color;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    line(c, [cx + Math.cos(a) * 26 * s, cy + Math.sin(a) * 26 * s, cx + Math.cos(a) * 40 * s, cy + Math.sin(a) * 40 * s], 13 * s, color);
  }
  dot(c, cx, cy, 30 * s, color);
  erasing(c, () => dot(c, cx, cy, 13 * s, "#000"));
}

export function cloudShape(c: C, cx: number, cy: number, s = 1, color = DIM) {
  dot(c, cx - 48 * s, cy + 8 * s, 30 * s, color);
  dot(c, cx - 8 * s, cy - 18 * s, 40 * s, color);
  dot(c, cx + 44 * s, cy + 2 * s, 34 * s, color);
  box(c, cx - 76 * s, cy + 4 * s, 152 * s, 34 * s, 16 * s, color);
}

export function server(c: C, cx: number, cy: number, s = 1) {
  for (let i = 0; i < 3; i++) {
    const y = cy - 40 * s + i * 28 * s;
    box(c, cx - 44 * s, y, 88 * s, 22 * s, 5 * s, DIM);
    erasing(c, () => c.fillRect(cx - 4 * s, y + 8 * s, 38 * s, 5 * s));
    dot(c, cx - 28 * s, y + 11 * s, 5 * s, HOT);
  }
}

export function building(c: C, cx: number, cy: number, s = 1) {
  box(c, cx - 42 * s, cy - 56 * s, 84 * s, 112 * s, 4 * s, DIM);
  erasing(c, () => {
    for (let row = 0; row < 4; row++) for (let col = 0; col < 3; col++) c.fillRect(cx - 32 * s + col * 24 * s, cy - 46 * s + row * 21 * s, 14 * s, 12 * s);
  });
  c.fillStyle = HOT;
  c.fillRect(cx - 9 * s, cy + 34 * s, 18 * s, 22 * s);
}

export function magnifier(c: C, cx: number, cy: number, s = 1) {
  c.strokeStyle = HOT;
  c.lineWidth = 9 * s;
  c.beginPath();
  c.arc(cx, cy, 30 * s, 0, Math.PI * 2);
  c.stroke();
  line(c, [cx + 22 * s, cy + 22 * s, cx + 50 * s, cy + 50 * s], 12 * s, HOT);
}

export function lock(c: C, cx: number, cy: number, s = 1, color = HOT) {
  c.strokeStyle = color;
  c.lineWidth = 6 * s;
  c.beginPath();
  c.arc(cx, cy - 8 * s, 12 * s, Math.PI, 0);
  c.lineTo(cx + 12 * s, cy);
  c.moveTo(cx - 12 * s, cy - 8 * s);
  c.lineTo(cx - 12 * s, cy);
  c.stroke();
  box(c, cx - 18 * s, cy - 2 * s, 36 * s, 26 * s, 4 * s, color);
}

/** Arcs of sound leaving a point, to the right (`dir` 1) or the left (-1). */
export function soundWaves(c: C, cx: number, cy: number, s = 1, dir = 1, color = HOT) {
  c.strokeStyle = color;
  c.lineWidth = 6 * s;
  c.lineCap = "round";
  for (let i = 1; i <= 3; i++) {
    c.beginPath();
    const middle = dir > 0 ? 0 : Math.PI;
    c.arc(cx, cy, 20 * s * i, middle - 0.65, middle + 0.65);
    c.stroke();
  }
}

export function checkMark(c: C, cx: number, cy: number, s = 1, color = HOT) {
  line(c, [cx - 24 * s, cy, cx - 6 * s, cy + 20 * s, cx + 28 * s, cy - 22 * s], 10 * s, color);
}

export function crossMark(c: C, cx: number, cy: number, s = 1, color = DIM) {
  line(c, [cx - 20 * s, cy - 20 * s, cx + 20 * s, cy + 20 * s], 9 * s, color);
  line(c, [cx + 20 * s, cy - 20 * s, cx - 20 * s, cy + 20 * s], 9 * s, color);
}

/** Someone seen from the front, head and shoulders. */
export function personBust(c: C, cx: number, cy: number, s = 1, color = DIM) {
  dot(c, cx, cy - 22 * s, 19 * s, color);
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(cx - 34 * s, cy + 34 * s);
  c.quadraticCurveTo(cx - 34 * s, cy + 2 * s, cx, cy + 2 * s);
  c.quadraticCurveTo(cx + 34 * s, cy + 2 * s, cx + 34 * s, cy + 34 * s);
  c.closePath();
  c.fill();
}

/** A head in profile, large, facing right, with shoulders below it. */
export function speakingHead(c: C, cx: number, cy: number, s = 1) {
  dot(c, cx, cy, 62 * s, DIM);
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(cx + 54 * s, cy - 20 * s);
  c.lineTo(cx + 84 * s, cy + 14 * s);
  c.lineTo(cx + 56 * s, cy + 22 * s);
  c.lineTo(cx + 52 * s, cy + 60 * s);
  c.lineTo(cx + 8 * s, cy + 62 * s);
  c.closePath();
  c.fill();
  box(c, cx - 30 * s, cy + 44 * s, 56 * s, 50 * s, 8 * s, DIM);
  c.beginPath();
  c.moveTo(cx - 90 * s, cy + 170 * s);
  c.quadraticCurveTo(cx - 88 * s, cy + 92 * s, cx - 10 * s, cy + 92 * s);
  c.quadraticCurveTo(cx + 62 * s, cy + 92 * s, cx + 72 * s, cy + 170 * s);
  c.closePath();
  c.fill();
  erasing(c, () => {
    line(c, [cx - 16 * s, cy + 54 * s, cx - 8 * s, cy - 16 * s, cx + 52 * s, cy - 32 * s], 8 * s, "#000");
    dot(c, cx + 36 * s, cy - 6 * s, 8 * s, "#000");
    line(c, [cx + 44 * s, cy + 34 * s, cx + 68 * s, cy + 28 * s], 7 * s, "#000");
  });
}

export function monitor(c: C, cx: number, cy: number, s = 1) {
  outline(c, cx - 100 * s, cy - 76 * s, 200 * s, 130 * s, 9 * s, 7 * s);
  textRows(c, cx - 84 * s, cy - 58 * s, 168 * s, 8, HOT, 12 * s);
  line(c, [cx, cy + 56 * s, cx, cy + 82 * s], 12 * s, DIM);
  line(c, [cx - 44 * s, cy + 84 * s, cx + 44 * s, cy + 84 * s], 8 * s, DIM);
}

export function laptopFront(c: C, cx: number, cy: number, s = 1) {
  outline(c, cx - 56 * s, cy - 44 * s, 112 * s, 72 * s, 6 * s, 5 * s);
  textRows(c, cx - 46 * s, cy - 34 * s, 92 * s, 4, HOT, 12 * s);
  line(c, [cx - 70 * s, cy + 34 * s, cx + 70 * s, cy + 34 * s], 8 * s, DIM);
}

export function imageIcon(c: C, cx: number, cy: number, s = 1) {
  outline(c, cx - 42 * s, cy - 34 * s, 84 * s, 68 * s, 6 * s, 5 * s);
  dot(c, cx - 18 * s, cy - 12 * s, 8 * s, HOT);
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(cx - 32 * s, cy + 26 * s);
  c.lineTo(cx - 4 * s, cy - 4 * s);
  c.lineTo(cx + 12 * s, cy + 10 * s);
  c.lineTo(cx + 22 * s, cy);
  c.lineTo(cx + 34 * s, cy + 26 * s);
  c.closePath();
  c.fill();
}

export function videoIcon(c: C, cx: number, cy: number, s = 1) {
  outline(c, cx - 42 * s, cy - 34 * s, 84 * s, 68 * s, 6 * s, 5 * s);
  c.fillStyle = HOT;
  c.beginPath();
  c.moveTo(cx - 14 * s, cy - 18 * s);
  c.lineTo(cx + 20 * s, cy);
  c.lineTo(cx - 14 * s, cy + 18 * s);
  c.closePath();
  c.fill();
}

/** Scattered specks with no order to them, always the same. */
export function noise(c: C, x: number, y: number, w: number, h: number, density = 0.42) {
  c.fillStyle = DIM;
  for (let py = 0; py < h; py += 4) {
    for (let px = 0; px < w; px += 4) {
      const v = Math.sin((px + x) * 12.9898 + (py + y) * 78.233) * 43758.5453;
      if (v - Math.floor(v) < density) c.fillRect(x + px, y + py, 4, 4);
    }
  }
}

export function downArrow(c: C, cx: number, cy: number, s = 1, color = HOT) {
  line(c, [cx, cy - 34 * s, cx, cy + 26 * s], 11 * s, color);
  line(c, [cx - 24 * s, cy + 4 * s, cx, cy + 30 * s, cx + 24 * s, cy + 4 * s], 11 * s, color);
}

export function barChart(c: C, cx: number, cy: number, s = 1) {
  [20, 38, 30, 54].forEach((h, i) => {
    c.fillStyle = i === 3 ? HOT : DIM;
    c.fillRect(cx - 36 * s + i * 19 * s, cy + 28 * s - h * s, 14 * s, h * s);
  });
}

/** Lines of code of uneven length, some indented. */
export function codeRows(c: C, x: number, y: number, w: number, n: number, gap = 14, color = DIM) {
  c.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const v = Math.sin((i + 3) * 12.9898) * 43758.5453;
    c.fillRect(x + (i % 4 === 1 ? 18 : 0), y + i * gap, w * (0.4 + 0.5 * (v - Math.floor(v))), 6);
  }
}

/** A hollow speech bubble with its tail at the bottom left. */
export function speechBubble(c: C, x: number, y: number, w: number, h: number) {
  outline(c, x, y, w, h, 16, 5);
  c.fillStyle = DIM;
  c.beginPath();
  c.moveTo(x + 40, y + h - 2);
  c.lineTo(x + 28, y + h + 26);
  c.lineTo(x + 72, y + h - 2);
  c.closePath();
  c.fill();
}

export function stopSign(c: C, cx: number, cy: number, r: number) {
  c.fillStyle = HOT;
  c.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 8 + (i / 8) * Math.PI * 2;
    c.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  c.closePath();
  c.fill();
  // The word goes over it as a label: cleared here so it can be read.
  erasing(c, () => c.fillRect(cx - r * 0.72, cy - 17, r * 1.44, 34));
}

/** A year of days worked: forty weeks' width of squares, nearly all of them lit. */
export function weekGrid(c: C, x: number, y: number) {
  const CELL = 12, GAP = 3, COLS = 40, ROWS = 9;
  for (let col = 0; col < COLS; col++) {
    for (let row = 0; row < ROWS; row++) {
      const v = Math.sin((col + 1) * 12.9898 + (row + 1) * 78.233) * 43758.5453;
      c.fillStyle = v - Math.floor(v) < 0.82 ? HOT : DIM;
      c.fillRect(x + col * (CELL + GAP), y + row * (CELL + GAP), CELL, CELL);
    }
  }
}

export function ring(c: C, x: number, y: number, r: number, color = HOT, width = 7) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.stroke();
}

export function bigQuestion(c: C, x: number, y: number, size = 200) {
  c.fillStyle = HOT;
  c.font = `700 ${size}px sans-serif`;
  c.textAlign = "center";
  c.fillText("?", x, y);
  c.textAlign = "start";
}

/** A list of tests; `failed` rows carry a cross, the rest a tick. */
export function testList(c: C, x: number, y: number, rows: number, failed: number[] = []) {
  outline(c, x, y, 300, rows * 56 + 24, 12, 5);
  for (let i = 0; i < rows; i++) {
    const rowY = y + 40 + i * 56;
    if (failed.includes(i)) crossMark(c, x + 36, rowY, 0.5, HOT);
    else checkMark(c, x + 36, rowY, 0.5, DIM);
    c.fillStyle = DIM;
    c.fillRect(x + 70, rowY - 4, 190 - (i % 3) * 36, 7);
  }
}

/*
 * The savings video's own drawings (src/decks/savings/deck.json, on /why-incord):
 * the meter under each side of the split, the context window, the agent's backpack
 * and a turn shrunk to a parcel. Listed in deck-draw.ts and the spoken-deck skill.
 */

/** A cost meter, top-left, 26 high: a frame w wide filled to `level` (0 to 1), with ticks above it. */
export function meter(c: C, x: number, y: number, w: number, level: number, color = DIM) {
  outline(c, x, y, w, 26, 8, 4);
  if (level > 0) box(c, x + 8, y + 8, Math.max(6, (w - 16) * Math.min(1, level)), 10, 4, color);
  c.fillStyle = DIM;
  for (let i = 0; i <= 10; i++) c.fillRect(x + 8 + ((w - 20) * i) / 10, y - (i % 5 === 0 ? 12 : 8), 4, i % 5 === 0 ? 8 : 4);
}

/** The context window, top-left: a frame filled from the bottom up to `fill` (0 to 1) with rows of content. */
export function contextBox(c: C, x: number, y: number, w: number, h: number, fill: number, color = DIM) {
  outline(c, x, y, w, h, 12, 5);
  const rows = Math.floor(((h - 26) * Math.min(1, fill)) / 13);
  c.fillStyle = color;
  for (let i = 0; i < rows; i++) {
    const v = Math.sin((i + 7) * 12.9898) * 43758.5453;
    c.fillRect(x + 14, y + h - 20 - i * 13, (w - 28) * (0.45 + 0.55 * (v - Math.floor(v))), 7);
  }
}

/** A backpack, centred, about 110 by 130 at s 1. `bulge` (0 to 1) stuffs it wider and taller, with papers out of the top. */
export function backpack(c: C, cx: number, cy: number, s = 1, bulge = 0) {
  const w = (110 + 60 * bulge) * s;
  const h = (130 + 30 * bulge) * s;
  const x = cx - w / 2;
  const y = cy - h / 2;
  if (bulge > 0) [-0.3, -0.05, 0.2].forEach((f, i) => box(c, cx + f * w, y - (30 + (i % 2) * 16) * bulge * s, 30 * s, 60 * s, 4 * s, i === 1 ? HOT : DIM));
  line(c, [cx - 24 * s, y + 6 * s, cx - 24 * s, y - 16 * s, cx + 24 * s, y - 16 * s, cx + 24 * s, y + 6 * s], 7 * s, DIM);
  box(c, x, y, w, h, 26 * s, DIM);
  const pocketY = y + h * 0.45;
  erasing(c, () => {
    c.beginPath();
    c.roundRect(x + 14 * s, pocketY, w - 28 * s, h * 0.4, 14 * s);
    c.fill();
  });
  box(c, x + 22 * s, pocketY + 8 * s, w - 44 * s, h * 0.4 - 16 * s, 10 * s, DIM);
  line(c, [x + 18 * s, y + h * 0.28, x + w - 18 * s, y + h * 0.28], 5 * s, HOT);
}

/** A small parcel, 56 by 44 at s 1, taped across: one turn, shrunk before it joins the conversation. */
export function parcel(c: C, cx: number, cy: number, s = 1, color = HOT) {
  box(c, cx - 28 * s, cy - 22 * s, 56 * s, 44 * s, 6 * s, color);
  erasing(c, () => {
    c.fillRect(cx - 2.5 * s, cy - 22 * s, 5 * s, 44 * s);
    c.fillRect(cx - 28 * s, cy - 5 * s, 56 * s, 5 * s);
  });
}

/** A wall clock, radius 70 at s 1: twelve ticks and two clay hands at `hours`:`minutes`. */
export function clock(c: C, cx: number, cy: number, s = 1, hours = 3, minutes = 10) {
  ring(c, cx, cy, 70 * s, DIM, 7 * s);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    dot(c, cx + Math.sin(a) * 54 * s, cy - Math.cos(a) * 54 * s, (i % 3 === 0 ? 5 : 3) * s, DIM);
  }
  const hand = (turn: number, len: number, width: number) =>
    line(c, [cx, cy, cx + Math.sin(turn * Math.PI * 2) * len * s, cy - Math.cos(turn * Math.PI * 2) * len * s], width * s, HOT);
  hand(((hours % 12) + minutes / 60) / 12, 30, 8);
  hand(minutes / 60, 46, 5);
  dot(c, cx, cy, 7 * s, HOT);
}

/** A suitcase standing upright, about 100 by 120 at s 1, with a handle and two straps. */
export function suitcase(c: C, cx: number, cy: number, s = 1, color = DIM) {
  const w = 100 * s, h = 110 * s;
  const x = cx - w / 2, y = cy - h / 2 + 10 * s;
  line(c, [cx - 20 * s, y + 2 * s, cx - 20 * s, y - 18 * s, cx + 20 * s, y - 18 * s, cx + 20 * s, y + 2 * s], 7 * s, color);
  box(c, x, y, w, h, 14 * s, color);
  erasing(c, () => {
    c.fillRect(x + w * 0.28, y + 8 * s, 6 * s, h - 16 * s);
    c.fillRect(x + w * 0.72 - 6 * s, y + 8 * s, 6 * s, h - 16 * s);
  });
}

/** The sun, core radius 34 at s 1, with twelve short rays: daylight, outside. */
export function sun(c: C, cx: number, cy: number, s = 1, color = HOT) {
  dot(c, cx, cy, 34 * s, color);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    line(c, [cx + Math.cos(a) * 48 * s, cy + Math.sin(a) * 48 * s, cx + Math.cos(a) * 66 * s, cy + Math.sin(a) * 66 * s], 6 * s, color);
  }
}

export { line as dotLine, box as dotBox };
