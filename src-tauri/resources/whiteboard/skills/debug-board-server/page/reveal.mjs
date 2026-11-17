// Watchman Whiteboard: the pure half of the drawing animation (see ../../../UPSTREAM). When an agent draws,
// the page reveals the new Elements like a person at a whiteboard: shapes are traced, then arrows and lines
// grow from start to end, then text is written letter by letter. This file plans and times that; app.js puts
// the frames on screen as local Elements that are never sent (ANIMATION_MARK). No browser or Excalidraw here:
// test/unit/reveal.test.js loads this same file.

export const REVEAL = Object.freeze({
  // Base time of each step at speed 1 (ms). A text takes CHAR_MS a letter, within TEXT_MIN_MS..TEXT_MAX_MS.
  SHAPE_MS: 450,
  SHOW_MS: 150,
  LINE_MS: 350,
  CHAR_MS: 35,
  TEXT_MIN_MS: 150,
  TEXT_MAX_MS: 900,
  // A part of the narration with nothing to draw still takes this long.
  PAUSE_MS: 500,
  // A whole drawing never takes longer: a big table is drawn faster, not longer.
  MAX_TOTAL_MS: 6000,
  // At most this share of the Job timeout, so the reply always comes in time.
  TIMEOUT_SHARE: 0.4,
  DEFAULT_SPEED: 1,
  MAX_SPEED: 10,
  ELLIPSE_STEPS: 32,
  // Two shapes are in one row when the top of the second is at most this far (or half the first one's height) below.
  ROW_MIN_PX: 10,
});

// customData flag of the animation's own Elements: the page never sends them (app.js collectChanges).
export const ANIMATION_MARK = "grwbAnimation";
// The DOM event (on window) and the postMessage type of one part of the narration.
export const SAY_EVENT = "watchman-whiteboard:say";

const TRACED_TYPES = ["rectangle", "ellipse", "diamond"];
const LINEAR_TYPES = ["arrow", "line"];

export function isAnimationTemp(element) {
  return Boolean(element && element.customData && element.customData[ANIMATION_MARK] === true);
}

// The speed of the animation: `param` (the page's #anim= value) or the default; 0 is no animation.
// Reduced motion and a hidden page (timers are slowed there) always give 0.
export function animationSpeed({ param, reducedMotion = false, hidden = false } = {}) {
  if (reducedMotion || hidden) return 0;
  if (param === undefined || param === null || String(param).trim() === "") return REVEAL.DEFAULT_SPEED;
  const value = Number(param);
  if (!Number.isFinite(value) || value < 0) return REVEAL.DEFAULT_SPEED;
  return Math.min(value, REVEAL.MAX_SPEED);
}

// The box of an Element; arrows and lines by their points.
function boxOf(element) {
  if (Array.isArray(element.points) && element.points.length > 0) {
    const xs = element.points.map((p) => element.x + p[0]);
    const ys = element.points.map((p) => element.y + p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), height: Math.max(...ys) - Math.min(...ys) };
  }
  return { x: element.x, y: element.y, height: element.height || 0 };
}

// Rows from top to bottom, each row from left to right.
export function readingOrder(elements) {
  const boxes = new Map(elements.map((element) => [element, boxOf(element)]));
  const byTop = [...elements].sort((a, b) => boxes.get(a).y - boxes.get(b).y);
  const rows = [];
  for (const element of byTop) {
    const row = rows[rows.length - 1];
    const box = boxes.get(element);
    if (row && box.y <= row.top + Math.max(REVEAL.ROW_MIN_PX, row.height / 2)) row.items.push(element);
    else rows.push({ top: box.y, height: box.height, items: [element] });
  }
  return rows.flatMap((row) => row.items.sort((a, b) => boxes.get(a).x - boxes.get(b).x));
}

// `count` things in `parts` parts, as evenly as possible, larger parts first.
export function splitEven(count, parts) {
  const base = Math.floor(count / parts);
  const extra = count % parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
}

function stepOf(element) {
  if (element.type === "text") return { id: element.id, kind: "text", chars: Array.from(String(element.text || "")).length };
  if (LINEAR_TYPES.includes(element.type) && Array.isArray(element.points) && element.points.length >= 2) return { id: element.id, kind: "line" };
  if (TRACED_TYPES.includes(element.type) && !element.angle) return { id: element.id, kind: "shape" };
  return { id: element.id, kind: "show" };
}

// The plan of the reveal: `parts` parts (one per sentence of the narration), each a list of steps
// { id, kind: "shape" | "show" | "line" | "text", chars? }. The things to draw (shapes, free texts, pictures,
// loose lines) go in reading order and are split evenly into the parts; a label goes with its shape (or
// arrow), an arrow between two new shapes with the later of them. In each part: shapes, then lines, then text.
export function revealPlan(elements, parts = 1) {
  const count = Math.max(1, Math.floor(parts) || 1);
  const ids = new Set(elements.map((element) => element.id));
  const labels = new Map();
  const units = [];
  const attached = [];
  for (const element of elements) {
    if (element.type === "text" && element.containerId && ids.has(element.containerId)) {
      if (!labels.has(element.containerId)) labels.set(element.containerId, []);
      labels.get(element.containerId).push(element);
      continue;
    }
    const ends = LINEAR_TYPES.includes(element.type)
      ? [element.startBinding, element.endBinding].map((b) => b && b.elementId).filter((id) => id && ids.has(id))
      : [];
    if (ends.length > 0) attached.push({ element, ends });
    else units.push(element);
  }
  const ordered = readingOrder(units);
  const partOf = new Map();
  const sizes = splitEven(ordered.length, count);
  let next = 0;
  sizes.forEach((size, part) => {
    for (let i = 0; i < size; i += 1) {
      partOf.set(ordered[next].id, part);
      next += 1;
    }
  });
  const plan = Array.from({ length: count }, () => ({ units: [], lines: [] }));
  for (const element of ordered) {
    const part = plan[partOf.get(element.id)];
    part.units.push(element);
    if (stepOf(element).kind === "line") part.lines.push(element);
  }
  for (const { element, ends } of attached) {
    // An end that is itself an arrow goes by that arrow's part, else the first part.
    const part = Math.max(...ends.map((id) => (partOf.has(id) ? partOf.get(id) : 0)));
    partOf.set(element.id, part);
    plan[part].lines.push(element);
  }
  return plan.map(({ units: list, lines }) => {
    const shapes = list.filter((element) => ["shape", "show"].includes(stepOf(element).kind)).map(stepOf);
    const orderedLines = readingOrder(lines);
    const texts = [];
    for (const element of [...list.filter((e) => stepOf(e).kind !== "line"), ...orderedLines]) {
      if (element.type === "text") texts.push(stepOf(element));
      for (const label of labels.get(element.id) || []) texts.push(stepOf(label));
    }
    return { steps: [...shapes, ...orderedLines.map(stepOf), ...texts] };
  });
}

function baseMs(step) {
  if (step.kind === "shape") return REVEAL.SHAPE_MS;
  if (step.kind === "line") return REVEAL.LINE_MS;
  if (step.kind === "text") return Math.min(REVEAL.TEXT_MAX_MS, Math.max(REVEAL.TEXT_MIN_MS, step.chars * REVEAL.CHAR_MS));
  return REVEAL.SHOW_MS;
}

// When each step and each part starts and ends (ms from the start), one step after another, as one hand draws.
// The time scales with 1 / speed and never goes over maxTotalMs. Speed 0: everything at 0 (no animation).
export function revealSchedule(plan, { speed = REVEAL.DEFAULT_SPEED, maxTotalMs = REVEAL.MAX_TOTAL_MS } = {}) {
  const items = [];
  const partMarks = [];
  let sum = 0;
  plan.forEach((part, index) => {
    const startBase = sum;
    if (part.steps.length === 0) sum += REVEAL.PAUSE_MS;
    for (const step of part.steps) {
      const start = sum;
      sum += baseMs(step);
      items.push({ ...step, part: index, startBase: start, endBase: sum });
    }
    partMarks.push({ startBase, endBase: sum });
  });
  const off = !(speed > 0);
  const scaled = !off && sum / speed > maxTotalMs;
  const at = (base) => {
    if (off) return 0;
    return scaled ? (base * maxTotalMs) / sum : base / speed;
  };
  return {
    totalMs: at(sum),
    steps: items.map(({ startBase, endBase, ...step }) => ({ ...step, startMs: at(startBase), endMs: at(endBase) })),
    parts: partMarks.map(({ startBase, endBase }) => ({ startMs: at(startBase), endMs: at(endBase) })),
  };
}

// How far each step is at `ms` (id -> 0..1), the last part that has started, and whether all is drawn.
export function progressAt(schedule, ms) {
  const progress = new Map();
  for (const step of schedule.steps) {
    const length = step.endMs - step.startMs;
    let value;
    if (ms >= step.endMs) value = 1;
    else if (ms <= step.startMs) value = 0;
    else value = (ms - step.startMs) / length;
    progress.set(step.id, value);
  }
  let part = 0;
  schedule.parts.forEach((mark, index) => {
    if (mark.startMs <= ms) part = index;
  });
  return { progress, part, done: ms >= schedule.totalMs };
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

// The outline of a shape as a closed path (relative to its x, y), from its top, clockwise.
export function outlinePoints(shape) {
  const w = shape.width;
  const h = shape.height;
  if (shape.type === "diamond") return [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2], [w / 2, 0]];
  if (shape.type === "ellipse") {
    const n = REVEAL.ELLIPSE_STEPS;
    return Array.from({ length: n + 1 }, (_, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * (i % n)) / n;
      return [round(w / 2 + (w / 2) * Math.cos(a)), round(h / 2 + (h / 2) * Math.sin(a))];
    });
  }
  return [[0, 0], [w, 0], [w, h], [0, h], [0, 0]];
}

// The first `t` (0..1) of a path, by length; the last point is cut in its segment. Always a new list.
export function polylineAt(points, t) {
  const copy = points.map((p) => [p[0], p[1]]);
  if (t >= 1) return copy;
  const lengths = [];
  let total = 0;
  for (let i = 1; i < copy.length; i += 1) {
    const length = Math.hypot(copy[i][0] - copy[i - 1][0], copy[i][1] - copy[i - 1][1]);
    lengths.push(length);
    total += length;
  }
  if (total === 0) return copy;
  if (t <= 0) return [copy[0], [copy[0][0], copy[0][1]]];
  const target = t * total;
  const out = [copy[0]];
  let done = 0;
  for (let i = 1; i < copy.length; i += 1) {
    const length = lengths[i - 1];
    if (done + length >= target) {
      const f = length > 0 ? (target - done) / length : 1;
      out.push([copy[i - 1][0] + (copy[i][0] - copy[i - 1][0]) * f, copy[i - 1][1] + (copy[i][1] - copy[i - 1][1]) * f]);
      return out;
    }
    out.push(copy[i]);
    done += length;
  }
  return out;
}

// A path at (x, y) as an Excalidraw line: its first point at 0,0, and the size of its points.
export function asLinear(x, y, points) {
  const [x0, y0] = points[0];
  const moved = points.map(([px, py]) => [px - x0, py - y0]);
  const xs = moved.map((p) => p[0]);
  const ys = moved.map((p) => p[1]);
  return { x: x + x0, y: y + y0, points: moved, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

// The first `t` (0..1) of a text, by letters (whole characters, never half an emoji).
export function textAt(text, t) {
  const chars = Array.from(String(text || ""));
  if (t >= 1) return chars.join("");
  if (t <= 0) return "";
  return chars.slice(0, Math.floor(t * chars.length)).join("");
}

// What the page announces when part `index` (from 0) of the narration starts: part counts from 1.
export function sayDetail(say, index, jobId) {
  return { text: say[index], part: index + 1, parts: say.length, jobId };
}
