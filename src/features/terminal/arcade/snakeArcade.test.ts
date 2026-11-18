// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { HARNESSES } from "../../sessions/model/session";
import { LOGO_CELLS, createSnakeArcade } from "./snakeArcade";

/** Roughly what a normal window gives us: 6px cells, a 192px-tall band. */
const COLS = 172;
const ROWS = 28;
const FRAME_MS = 33;
/** Matches the arcade's own logo lifetime. */
const LOGO_LIFE_MS = 12000;

function run(cols: number, rows: number, ms: number) {
  const arcade = createSnakeArcade();
  arcade.resize(cols, rows);
  const stamp = new Float32Array(cols * rows);
  const playRows = Math.max(8, Math.floor(rows * 0.62));

  let eaten = 0;
  let expired = 0;
  let onBoardFor = 0;
  let peak = 0;

  for (let elapsed = 0; elapsed < ms; elapsed += FRAME_MS) {
    arcade.step(FRAME_MS);
    stamp.fill(0);
    arcade.stamp(stamp, cols, rows);
    for (let i = 0; i < stamp.length; i++) {
      const value = stamp[i] ?? 0;
      if (value > peak) peak = value;
    }

    const pickup = arcade.logoPickup();
    if (pickup) {
      expect(HARNESSES).toContain(pickup.harness);
      expect(pickup.alpha).toBeGreaterThanOrEqual(0);
      expect(pickup.alpha).toBeLessThanOrEqual(1);
      expect(pickup.cells).toBe(LOGO_CELLS);
      expect(pickup.x).toBeGreaterThanOrEqual(0);
      expect(pickup.y).toBeGreaterThanOrEqual(0);
      expect(pickup.x + pickup.cells).toBeLessThanOrEqual(cols);
      expect(pickup.y + pickup.cells).toBeLessThanOrEqual(playRows);
      onBoardFor += FRAME_MS;
    } else if (onBoardFor) {
      // Gone well before its lifetime ran out means the snake got it.
      if (onBoardFor < LOGO_LIFE_MS - FRAME_MS * 2) eaten++;
      else expired++;
      onBoardFor = 0;
    }
  }

  return { eaten, expired, peak };
}

describe("snake arcade", () => {
  it("detours to swallow the provider logos", () => {
    // Logos arrive every 4-10s, so two minutes should clear a good handful.
    const { eaten, expired } = run(COLS, ROWS, 120_000);
    expect(eaten).toBeGreaterThanOrEqual(6);
    expect(expired).toBe(0);
  });

  it("eases the pickup in rather than popping it into place", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    let tracked: { key: string; shownFor: number } | null = null;

    for (let t = 0; t < 120_000; t += FRAME_MS) {
      arcade.step(FRAME_MS);
      const pickup = arcade.logoPickup();
      if (!pickup) {
        tracked = null;
        continue;
      }

      const key = `${pickup.harness}:${pickup.x},${pickup.y}`;
      if (tracked?.key !== key) {
        // First frame of this logo: it starts invisible and fades up.
        expect(pickup.alpha).toBeLessThan(0.2);
        tracked = { key, shownFor: 0 };
        continue;
      }

      tracked.shownFor += FRAME_MS;
      if (tracked.shownFor > 1000) {
        expect(pickup.alpha).toBeCloseTo(1, 5);
        return;
      }
    }

    throw new Error("no logo stayed up long enough to finish fading in");
  });

  it("keeps every stamped cell inside the intensity range", () => {
    const { peak } = run(COLS, ROWS, 30_000);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(1);
  });

  it("skips the logo entirely on grids too small to hold one", () => {
    const arcade = createSnakeArcade();
    arcade.resize(LOGO_CELLS + 2, 6);
    for (let t = 0; t < 60_000; t += FRAME_MS) {
      arcade.step(FRAME_MS);
      expect(arcade.logoPickup()).toBeNull();
    }
  });

  it("survives small and awkward grids", () => {
    for (const [cols, rows] of [
      [8, 4],
      [12, 9],
      [20, 12],
    ] as const) {
      expect(() => run(cols, rows, 10_000)).not.toThrow();
    }
  });

  it("handles being stepped before it has a size", () => {
    const arcade = createSnakeArcade();
    expect(() => {
      arcade.step(FRAME_MS);
      arcade.stamp(new Float32Array(0), 0, 0);
      expect(arcade.logoPickup()).toBeNull();
    }).not.toThrow();
  });

  it("only speaks up on the frame it takes a logo", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    let onBoardFor = 0;
    let showing = false;
    let spoke = 0;

    for (let t = 0; t < 120_000; t += FRAME_MS) {
      arcade.step(FRAME_MS);
      const logo = arcade.logoPickup();
      const bubble = arcade.speechBubble();
      const started = !!bubble && !showing;

      if (logo) {
        onBoardFor += FRAME_MS;
      } else if (onBoardFor) {
        // Gone well before its lifetime ran out means the snake got it, and
        // that is the only thing that should set a line going.
        const eaten = onBoardFor < LOGO_LIFE_MS - FRAME_MS * 2;
        expect(started).toBe(eaten);
        if (eaten) spoke++;
        onBoardFor = 0;
      } else {
        expect(started).toBe(false);
      }

      showing = !!bubble;
    }

    expect(spoke).toBeGreaterThanOrEqual(6);
  });

  it("rides along with the head rather than sitting still", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    const spots = new Set<string>();

    for (let t = 0; t < 120_000; t += FRAME_MS) {
      arcade.step(FRAME_MS);
      const bubble = arcade.speechBubble();
      // Follow a single bubble from the moment it appears until it goes.
      if (!bubble) {
        if (spots.size) break;
        continue;
      }
      spots.add(`${bubble.x},${bubble.y}`);
    }

    // The snake keeps moving for the couple of seconds the line is up.
    expect(spots.size).toBeGreaterThan(5);
  });

  it("never says the same thing twice running", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    const said: string[] = [];

    for (let t = 0; t < 600_000; t += FRAME_MS) {
      arcade.step(FRAME_MS);
      const bubble = arcade.speechBubble();
      if (bubble && bubble.text !== said[said.length - 1])
        said.push(bubble.text);
    }

    expect(said.length).toBeGreaterThan(20);
    for (let i = 1; i < said.length; i++) {
      expect(said[i]).not.toBe(said[i - 1]);
    }
  });

  it("fades the board in instead of painting at full strength", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    expect(arcade.fade()).toBe(0);
    arcade.step(FRAME_MS);
    expect(arcade.fade()).toBeGreaterThan(0);
    expect(arcade.fade()).toBeLessThan(1);
    arcade.step(500);
    expect(arcade.fade()).toBe(1);
  });

  it("reboots cleanly when the window is resized", () => {
    const arcade = createSnakeArcade();
    for (const [cols, rows] of [
      [COLS, ROWS],
      [40, 12],
      [300, 40],
      [COLS, ROWS],
    ] as const) {
      arcade.resize(cols, rows);
      for (let i = 0; i < 400; i++) arcade.step(FRAME_MS);
      const stamp = new Float32Array(cols * rows);
      expect(() => arcade.stamp(stamp, cols, rows)).not.toThrow();
    }
  });

  it("has no sprites of its own — the body is stamped onto the grid", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.step(FRAME_MS);
    expect(arcade.sprites()).toEqual([]);
  });
});

/** Matches mid-mode's player tick. */
const TICK_MS = 38;
const IDLE_PLAY_ROWS = Math.max(8, Math.floor(ROWS * 0.62));
/** Matches the arcade's first pellet when a player takes over. */
const PLAYER_PELLET_AHEAD = 8;

function stampHead(
  arcade: ReturnType<typeof createSnakeArcade>,
  cols: number,
  rows: number,
) {
  const stamp = new Float32Array(cols * rows);
  arcade.stamp(stamp, cols, rows);
  // Pellet is always the brightest cell; the head is next, even while the
  // boot fade is still scaling both down.
  let pelletAt = 0;
  let pellet = -1;
  for (let i = 0; i < stamp.length; i++) {
    const value = stamp[i] ?? 0;
    if (value > pellet) {
      pellet = value;
      pelletAt = i;
    }
  }
  let best = -1;
  let at = 0;
  for (let i = 0; i < stamp.length; i++) {
    if (i === pelletAt) continue;
    const value = stamp[i] ?? 0;
    if (value > best) {
      best = value;
      at = i;
    }
  }
  return { x: at % cols, y: Math.floor(at / cols), value: best };
}

describe("snake player control", () => {
  it("steers the snake instead of thinking for itself", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    expect(arcade.controlled()).toBe(true);

    arcade.steer(0, 1);
    for (let i = 0; i < 5; i++) arcade.step(TICK_MS);

    const head = stampHead(arcade, COLS, ROWS);
    const spawnY = Math.max(1, Math.floor(ROWS / 2));
    const spawnX = Math.max(2, Math.floor(COLS / 4));
    expect(head.x).toBe(spawnX);
    expect(head.y).toBe(spawnY + 5);
  });

  it("ignores a reverse into the body", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    arcade.steer(-1, 0);
    for (let i = 0; i < 5; i++) arcade.step(TICK_MS);

    const head = stampHead(arcade, COLS, ROWS);
    const spawnY = Math.max(1, Math.floor(ROWS / 2));
    const spawnX = Math.max(2, Math.floor(COLS / 4));
    expect(head.x).toBe(spawnX + 5);
    expect(head.y).toBe(spawnY);
  });

  it("ignores steering until someone takes control", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    expect(arcade.controlled()).toBe(false);
    arcade.steer(0, 1);
    expect(arcade.score()).toBe(0);
  });

  it("scores the pellet waiting in front of a fresh player snake", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    expect(arcade.score()).toBe(0);
    for (let i = 0; i < PLAYER_PELLET_AHEAD; i++) arcade.step(TICK_MS);
    expect(arcade.score()).toBe(1);
  });

  it("uses the full board rather than the faded idle strip", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    arcade.steer(0, 1);
    for (let i = 0; i < 6; i++) arcade.step(TICK_MS);

    const head = stampHead(arcade, COLS, ROWS);
    expect(head.y).toBeGreaterThan(IDLE_PLAY_ROWS - 1);
  });

  it("hands the idle brain back when control is released", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    for (let i = 0; i < PLAYER_PELLET_AHEAD; i++) arcade.step(TICK_MS);
    expect(arcade.score()).toBe(1);

    arcade.releaseControl();
    expect(arcade.controlled()).toBe(false);
    expect(arcade.score()).toBe(0);
  });

  it("starts on mid and lets hard outrun low", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    expect(arcade.mode()).toBe("mid");

    const runMode = (mode: "low" | "mid" | "hard") => {
      const next = createSnakeArcade();
      next.resize(COLS, ROWS);
      next.setMode(mode);
      next.takeControl();
      next.step(300);
      return stampHead(next, COLS, ROWS).x;
    };

    const spawnX = Math.max(2, Math.floor(COLS / 4));
    expect(runMode("low")).toBeGreaterThan(spawnX);
    expect(runMode("mid")).toBeGreaterThan(runMode("low"));
    expect(runMode("hard")).toBeGreaterThan(runMode("mid"));
  });

  it("keeps a live game when the pane is resized", () => {
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    for (let i = 0; i < PLAYER_PELLET_AHEAD; i++) arcade.step(TICK_MS);
    expect(arcade.score()).toBe(1);

    arcade.resize(COLS - 40, ROWS + 12);
    expect(arcade.controlled()).toBe(true);
    expect(arcade.score()).toBe(1);
    expect(arcade.mode()).toBe("mid");

    const next = stampHead(arcade, COLS - 40, ROWS + 12);
    expect(next.value).toBeGreaterThan(0);
    expect(next.x).toBeGreaterThanOrEqual(0);
    expect(next.x).toBeLessThan(COLS - 40);
    expect(next.y).toBeGreaterThanOrEqual(0);
    expect(next.y).toBeLessThan(ROWS + 12);
  });
});

/** A seeded stand-in for `Math.random`, so two boards can be fed the same rolls. */
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedMathRandom(seed: number) {
  const next = seededRandom(seed);
  vi.spyOn(Math, "random").mockImplementation(next);
}

/** A player game a few moves in: the first pellet eaten, a turn taken, a logo on the board. */
function playedSnake(cols = COLS, rows = ROWS) {
  const arcade = createSnakeArcade();
  arcade.resize(cols, rows);
  arcade.takeControl();
  for (let i = 0; i < PLAYER_PELLET_AHEAD; i++) arcade.step(TICK_MS);
  arcade.steer(0, 1);
  for (let i = 0; i < 3; i++) arcade.step(TICK_MS);
  arcade.steer(1, 0);
  for (let t = 0; t < 15_000 && !arcade.logoPickup(); t += FRAME_MS) arcade.step(FRAME_MS);
  return arcade;
}

function fullStamp(arcade: ReturnType<typeof createSnakeArcade>, cols = COLS, rows = ROWS) {
  const out = new Float32Array(cols * rows);
  arcade.stamp(out, cols, rows);
  return Array.from(out);
}

describe("snake save and resume", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("carries the same game on in a new board", () => {
    seedMathRandom(7);
    const original = playedSnake();
    const saved = original.snapshot!() as { score: number; logo: unknown; body: unknown[] };
    expect(saved.score).toBeGreaterThanOrEqual(1);
    expect(saved.logo).not.toBeNull();
    // Plain data only: it goes through JSON on its way to localStorage.
    const stored = JSON.parse(JSON.stringify(saved));
    expect(stored).toEqual(saved);

    const resumed = createSnakeArcade();
    resumed.resize(COLS, ROWS);
    resumed.takeControl();
    expect(resumed.restore!(stored)).toBe(true);
    expect(resumed.score()).toBe(original.score());
    expect(resumed.lives()).toBe(original.lives());
    expect(resumed.snapshot!()).toEqual(original.snapshot!());

    // Same rolls for both from here: the resumed board plays out exactly as the original.
    seedMathRandom(99);
    for (let t = 0; t < 2000; t += FRAME_MS) original.step(FRAME_MS);
    seedMathRandom(99);
    for (let t = 0; t < 2000; t += FRAME_MS) resumed.step(FRAME_MS);
    expect(resumed.score()).toBe(original.score());
    expect(resumed.logoPickup()).toEqual(original.logoPickup());
    expect(fullStamp(resumed)).toEqual(fullStamp(original));
  });

  it("keeps steering after a resume, and hands back to the idle brain on release", () => {
    const original = playedSnake();
    const resumed = createSnakeArcade();
    resumed.resize(COLS, ROWS);
    resumed.takeControl();
    expect(resumed.restore!(original.snapshot!())).toBe(true);
    // The board fades back in, so the head is read from the game rather than the stamp.
    const head = () => (resumed.snapshot!() as { body: [number, number][] }).body[0]!;
    const [x, y] = head();
    resumed.steer(0, 1);
    resumed.step(TICK_MS);
    expect(head()).toEqual([x, (y + 1) % ROWS]);

    resumed.releaseControl();
    expect(resumed.controlled()).toBe(false);
    expect(resumed.score()).toBe(0);
    expect(resumed.snapshot!()).toBeNull();
    // Past the fade, the idle snake still moves by itself.
    for (let i = 0; i < 20; i++) resumed.step(FRAME_MS);
    const idle = fullStamp(resumed);
    expect(Math.max(...idle)).toBe(1);
    for (let i = 0; i < 40; i++) resumed.step(FRAME_MS);
    expect(fullStamp(resumed)).not.toEqual(idle);
  });

  it("has nothing to save while idle", () => {
    const arcade = createSnakeArcade();
    expect(arcade.snapshot!()).toBeNull();
    arcade.resize(COLS, ROWS);
    for (let i = 0; i < 40; i++) arcade.step(FRAME_MS);
    expect(arcade.snapshot!()).toBeNull();
    expect(arcade.restore!(playedSnake().snapshot!())).toBe(false);
  });

  it("resumes on a bigger board but not on one too small for it", () => {
    const saved = playedSnake().snapshot!();
    const smaller = createSnakeArcade();
    smaller.resize(COLS - 40, ROWS);
    smaller.takeControl();
    expect(smaller.restore!(saved)).toBe(false);
    const shorter = createSnakeArcade();
    shorter.resize(COLS, ROWS - 4);
    shorter.takeControl();
    expect(shorter.restore!(saved)).toBe(false);

    const bigger = createSnakeArcade();
    bigger.resize(COLS + 40, ROWS + 12);
    bigger.takeControl();
    expect(bigger.restore!(saved)).toBe(true);
    expect(bigger.score()).toBe((saved as { score: number }).score);
  });

  it("turns away garbage and another version, leaving the fresh game as it was", () => {
    const saved = playedSnake().snapshot!() as Record<string, unknown>;
    const arcade = createSnakeArcade();
    arcade.resize(COLS, ROWS);
    arcade.takeControl();
    const fresh = arcade.snapshot!();
    const body = saved.body as number[][];

    for (const bad of [
      null,
      undefined,
      42,
      "snake",
      [],
      {},
      { ...saved, v: 2 },
      { ...saved, v: "1" },
      { ...saved, cols: COLS + 1 },
      { ...saved, body: [] },
      { ...saved, body: "1,2" },
      { ...saved, body: [[0, 0], [0, 0]] },
      { ...saved, body: [[COLS, 0]] },
      { ...saved, body: [[1.5, 0]] },
      { ...saved, body: [[-1, 0]] },
      { ...saved, body: [[0, 0, 0]] },
      { ...saved, dir: [1, 1] },
      { ...saved, dir: [2, 0] },
      { ...saved, pending: [-(saved.dir as number[])[0]!, -(saved.dir as number[])[1]!] },
      { ...saved, pellet: [0, ROWS] },
      { ...saved, score: -1 },
      { ...saved, score: Number.NaN },
      { ...saved, score: "12" },
      { ...saved, score: 1e12 },
      { ...saved, grow: 0.5 },
      { ...saved, tickAcc: Infinity },
      { ...saved, logoTimer: null },
      { ...saved, logo: { harness: "nobody", x: 1, y: 1, age: 0 } },
      { ...saved, logo: { ...(saved.logo as object), x: COLS - 1 } },
      { ...saved, logo: { ...(saved.logo as object), age: -1 } },
      { ...saved, logo: [] },
      { ...saved, body: [...body, body[0]] },
    ]) {
      expect(arcade.restore!(bad)).toBe(false);
    }
    expect(arcade.snapshot!()).toEqual(fresh);
    expect(arcade.score()).toBe(0);
  });
});
