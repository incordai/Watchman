"use strict";

// Watchman Whiteboard: the pure half of the drawing animation (page/reveal.mjs). The page imports it as a
// browser module; these tests load the same file. What the page does with it on screen needs a browser.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const REVEAL_FILE = path.join(__dirname, "..", "..", "skills", "debug-board-server", "page", "reveal.mjs");
const load = () => import(pathToFileURL(REVEAL_FILE).href);

// @purity pure
function shape(id, x, y, extra = {}) {
  return { id, type: "rectangle", x, y, width: 100, height: 50, angle: 0, ...extra };
}

// @purity pure
function label(id, containerId, text) {
  return { id, type: "text", x: 0, y: 0, width: 50, height: 25, angle: 0, containerId, text };
}

// @purity pure
function arrow(id, from, to, extra = {}) {
  return {
    id, type: "arrow", x: 0, y: 0, width: 100, height: 0, angle: 0, points: [[0, 0], [100, 0]],
    startBinding: from ? { elementId: from } : null, endBinding: to ? { elementId: to } : null, ...extra,
  };
}

// @purity pure
function stepsOf(part) {
  return part.steps.map((step) => `${step.kind}:${step.id}`);
}

test("reading order: rows from top to bottom, each row from left to right", async () => {
  const { readingOrder } = await load();
  const list = [shape("c", 300, 5), shape("a", 0, 0), shape("d", 0, 200), shape("b", 150, 10), shape("e", 150, 190)];
  assert.deepEqual(readingOrder(list).map((e) => e.id), ["a", "b", "c", "d", "e"]);
  // An arrow counts by its points, not by a stale width.
  const low = arrow("low", null, null, { x: 0, y: 300, width: 0, points: [[0, 0], [0, 100]] });
  assert.deepEqual(readingOrder([low, shape("top", 500, 0)]).map((e) => e.id), ["top", "low"]);
});

test("one part: shapes are traced first, then arrows grow, then text is written", async () => {
  const { revealPlan } = await load();
  const elements = [
    label("lb", "b", "World"), arrow("ab", "a", "b"), shape("b", 300, 0), label("la", "a", "Hello"),
    shape("a", 0, 0), { id: "free", type: "text", x: 0, y: 200, width: 40, height: 25, text: "note" },
    { id: "pic", type: "image", x: 600, y: 0, width: 50, height: 50 },
    shape("tilted", 0, 400, { angle: 0.5 }), { id: "row", type: "line", x: 0, y: 100, width: 400, height: 0, points: [[0, 0], [400, 0]] },
  ];
  const plan = revealPlan(elements);
  assert.equal(plan.length, 1);
  assert.deepEqual(stepsOf(plan[0]), [
    "shape:a", "shape:b", "show:pic", "show:tilted", "line:ab", "line:row", "text:la", "text:lb", "text:free",
  ]);
  assert.equal(plan[0].steps.find((s) => s.id === "la").chars, 5);
});

test("parts follow the drawing order; a label goes with its shape, an arrow with the later of its ends", async () => {
  const { revealPlan } = await load();
  const elements = [
    shape("a", 0, 0), label("la", "a", "A"), shape("b", 200, 0), label("lb", "b", "B"),
    shape("c", 400, 0), label("lc", "c", "C"), arrow("ab", "a", "b"), arrow("bc", "b", "c"),
    // An arrow bound to a shape that is already on the board goes by its own place.
    arrow("old", "boardShape", null, { x: 0, y: 300 }),
  ];
  const plan = revealPlan(elements, 2);
  assert.equal(plan.length, 2);
  assert.deepEqual(stepsOf(plan[0]), ["shape:a", "shape:b", "line:ab", "text:la", "text:lb"]);
  assert.deepEqual(stepsOf(plan[1]), ["shape:c", "line:bc", "line:old", "text:lc"]);
  // More sentences than things to draw: the extra parts are empty, so every sentence is still announced.
  const many = revealPlan([shape("a", 0, 0)], 3);
  assert.deepEqual(many.map(stepsOf), [["shape:a"], [], []]);
});

test("splitEven gives each part its share, larger parts first", async () => {
  const { splitEven } = await load();
  assert.deepEqual(splitEven(7, 3), [3, 2, 2]);
  assert.deepEqual(splitEven(2, 4), [1, 1, 0, 0]);
  assert.deepEqual(splitEven(5, 1), [5]);
  assert.deepEqual(splitEven(0, 2), [0, 0]);
});

test("outlines are closed paths around the shape, starting at its top", async () => {
  const { outlinePoints } = await load();
  assert.deepEqual(outlinePoints({ type: "rectangle", width: 100, height: 50 }), [[0, 0], [100, 0], [100, 50], [0, 50], [0, 0]]);
  assert.deepEqual(outlinePoints({ type: "diamond", width: 100, height: 50 }), [[50, 0], [100, 25], [50, 50], [0, 25], [50, 0]]);
  const ellipse = outlinePoints({ type: "ellipse", width: 100, height: 50 });
  assert.ok(ellipse.length > 16, "an ellipse has many points");
  assert.deepEqual(ellipse[0], [50, 0]);
  assert.deepEqual(ellipse[ellipse.length - 1], ellipse[0]);
  for (const [px, py] of ellipse) {
    assert.ok(Math.abs(((px - 50) / 50) ** 2 + ((py - 25) / 25) ** 2 - 1) < 1e-3, "every point is on the ellipse");
  }
});

test("polylineAt grows a path from its start to its end", async () => {
  const { polylineAt } = await load();
  const path3 = [[0, 0], [100, 0], [100, 100]];
  assert.deepEqual(polylineAt(path3, 0), [[0, 0], [0, 0]]);
  assert.deepEqual(polylineAt(path3, 0.25), [[0, 0], [50, 0]]);
  assert.deepEqual(polylineAt(path3, 0.5), [[0, 0], [100, 0]]);
  assert.deepEqual(polylineAt(path3, 0.75), [[0, 0], [100, 0], [100, 50]]);
  assert.deepEqual(polylineAt(path3, 1), path3);
  assert.notEqual(polylineAt(path3, 1), path3, "a copy, never the element's own points");
  assert.deepEqual(polylineAt([[5, 5], [5, 5]], 0.5), [[5, 5], [5, 5]], "a path of length 0 stays as it is");
});

test("asLinear moves the first point to 0,0 and gives the size of the points", async () => {
  const { asLinear } = await load();
  assert.deepEqual(asLinear(10, 20, [[50, 0], [100, 25], [50, 50]]), {
    x: 60, y: 20, points: [[0, 0], [50, 25], [0, 50]], width: 50, height: 50,
  });
});

test("textAt writes the text letter by letter, never splitting a character", async () => {
  const { textAt } = await load();
  assert.equal(textAt("Hello\nWorld", 0), "");
  assert.equal(textAt("Hello\nWorld", 0.5), "Hello");
  assert.equal(textAt("Hello\nWorld", 1), "Hello\nWorld");
  const face = "a\u{1F600}b";
  assert.equal(textAt(face, 0.67), "a\u{1F600}");
  assert.equal(textAt("", 0.5), "");
});

test("the schedule draws one step after another, scales with the speed, and fits the budget", async () => {
  const { revealPlan, revealSchedule, REVEAL } = await load();
  const plan = revealPlan([shape("a", 0, 0), label("la", "a", "Hi"), shape("b", 200, 0), arrow("ab", "a", "b")]);
  const normal = revealSchedule(plan, { speed: 1, maxTotalMs: 60000 });
  assert.deepEqual(normal.steps.map((s) => s.id), ["a", "b", "ab", "la"]);
  for (let i = 1; i < normal.steps.length; i += 1) assert.equal(normal.steps[i].startMs, normal.steps[i - 1].endMs);
  assert.equal(normal.steps[0].startMs, 0);
  assert.equal(normal.steps[0].endMs, REVEAL.SHAPE_MS);
  assert.equal(normal.steps[2].endMs - normal.steps[2].startMs, REVEAL.LINE_MS);
  assert.equal(normal.steps[3].endMs - normal.steps[3].startMs, REVEAL.TEXT_MIN_MS, "a short text takes the least time");
  assert.equal(normal.totalMs, normal.steps[3].endMs);
  const fast = revealSchedule(plan, { speed: 2, maxTotalMs: 60000 });
  assert.equal(fast.totalMs, normal.totalMs / 2);
  const capped = revealSchedule(plan, { speed: 1, maxTotalMs: 500 });
  assert.equal(capped.totalMs, 500);
  assert.equal(revealSchedule(plan, { speed: 0, maxTotalMs: 60000 }).totalMs, 0, "speed 0: no animation");
  // A diagram takes a few seconds, not more: a big table still fits the default budget.
  const big = revealPlan(Array.from({ length: 400 }, (_, i) => shape(`s${i}`, (i % 10) * 120, Math.floor(i / 10) * 60)));
  assert.equal(revealSchedule(big, { speed: 1 }).totalMs, REVEAL.MAX_TOTAL_MS);
});

test("parts start in order; an empty part still takes a short pause", async () => {
  const { revealPlan, revealSchedule, REVEAL } = await load();
  const timing = revealSchedule(revealPlan([shape("a", 0, 0)], 3), { speed: 1, maxTotalMs: 60000 });
  assert.deepEqual(timing.parts.map((p) => p.startMs), [0, REVEAL.SHAPE_MS, REVEAL.SHAPE_MS + REVEAL.PAUSE_MS]);
  assert.equal(timing.totalMs, REVEAL.SHAPE_MS + 2 * REVEAL.PAUSE_MS);
});

test("progressAt tells how far each step is and which part has started", async () => {
  const { revealPlan, revealSchedule, progressAt, REVEAL } = await load();
  const plan = revealPlan([shape("a", 0, 0), shape("b", 200, 0)], 2);
  const timing = revealSchedule(plan, { speed: 1, maxTotalMs: 60000 });
  const start = progressAt(timing, 0);
  assert.equal(start.part, 0);
  assert.equal(start.progress.get("a"), 0);
  const half = progressAt(timing, REVEAL.SHAPE_MS / 2);
  assert.equal(half.progress.get("a"), 0.5);
  assert.equal(half.progress.get("b"), 0);
  const second = progressAt(timing, REVEAL.SHAPE_MS + 1);
  assert.equal(second.part, 1);
  assert.equal(second.progress.get("a"), 1);
  const end = progressAt(timing, Infinity);
  assert.deepEqual([end.part, end.progress.get("a"), end.progress.get("b"), end.done], [1, 1, 1, true]);
});

test("animationSpeed: default 1, 0 turns it off, reduced motion and a hidden page turn it off", async () => {
  const { animationSpeed, REVEAL } = await load();
  assert.equal(animationSpeed({}), REVEAL.DEFAULT_SPEED);
  assert.equal(REVEAL.DEFAULT_SPEED, 1);
  assert.equal(animationSpeed({ param: "0" }), 0);
  assert.equal(animationSpeed({ param: "2.5" }), 2.5);
  assert.equal(animationSpeed({ param: "fast" }), 1, "a wrong value keeps the default");
  assert.equal(animationSpeed({ param: "-1" }), 1);
  assert.equal(animationSpeed({ param: "1000" }), REVEAL.MAX_SPEED);
  assert.equal(animationSpeed({ reducedMotion: true }), 0);
  assert.equal(animationSpeed({ param: "2", hidden: true }), 0);
});

test("the animation's own elements are marked, so the page never sends them", async () => {
  const { isAnimationTemp, ANIMATION_MARK } = await load();
  assert.equal(isAnimationTemp({ id: "x", customData: { [ANIMATION_MARK]: true } }), true);
  assert.equal(isAnimationTemp({ id: "x", customData: { grwbKind: "claudeItem" } }), false);
  assert.equal(isAnimationTemp({ id: "x" }), false);
});

test("sayDetail: the sentence of a part, numbered from 1, with the job", async () => {
  const { sayDetail, SAY_EVENT } = await load();
  assert.equal(SAY_EVENT, "watchman-whiteboard:say");
  assert.deepEqual(sayDetail(["First the client.", "Then the server."], 1, 7), { text: "Then the server.", part: 2, parts: 2, jobId: 7 });
});
