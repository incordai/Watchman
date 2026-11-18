// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  bestPlacement,
  collides,
  dropped,
  emptyWell,
  LINE_SCORES,
  lock,
  makeBag,
  pieceCells,
  PIECE_KINDS,
  pieceTint,
  rotate,
  spawn,
  type Piece,
  type PieceKind,
  type Well,
} from "./blocksRules";
import type { ArcadeMode, ArcadeSprite, GridArcade, LogoPickup, SpeechBubble } from "./gridArcade";

const BOOT_FADE_MS = 420;

/** Playing: a standard well. */
const PLAY_WIDTH = 10;
const PLAY_HEIGHT = 20;
/** Rows the score/mode bar covers at the top while playing. */
const HUD_ROWS = 5;
/** Largest block height while playing, in grid cells. */
const MAX_BLOCK = 5;
/** Blocks are drawn this many times wider than tall, so the pieces read broad rather than thin. */
const BLOCK_ASPECT = 2;
/** Playing: the well, a two-block gap and the four-block next-piece preview, in block widths. */
const PLAY_SPAN = PLAY_WIDTH + 6;

/** Idle: blocks are 2 cells tall, and the well stays above the band's fade like the snake does. */
const IDLE_BLOCK = 2;
const IDLE_ROWS_SHARE = 0.62;
/** Idle: how fast a piece falls, and how long a filled-up well stays before starting over. */
const IDLE_FALL_MS = 45;
const IDLE_REST_MS = 1500;

/** Playing: ms per row at level 0, by mode; each level is 15% faster. */
const GRAVITY_MS: Record<ArcadeMode, number> = { low: 700, mid: 450, hard: 250 };
const MIN_GRAVITY_MS = 60;
const LINES_PER_LEVEL = 10;

/** Cleared rows flash this long before they drop out. */
const FLASH_MS = 220;

const SPEECH_FADE_MS = 260;
const SPEECH_HOLD_MS = 1800;

/* Brightness of each thing stamped into the grid (0-1). */
const LOCKED = 0.62;
const ACTIVE = 1;
const GHOST = 0.22;
const WALL = 0.3;
const PREVIEW = 0.5;
const FLASH = 1;

type Speech = { text: string; age: number };

/**
 * Where the well is drawn and how big its blocks are, in grid cells. A block
 * is `blockW` wide and `blockH` tall — wider than tall by `BLOCK_ASPECT`,
 * unless the pane is too narrow for that.
 */
export function blocksLayout(cols: number, rows: number, player: boolean) {
  if (player) {
    const avail = Math.max(0, rows - HUD_ROWS - 1);
    const blockH = Math.max(1, Math.min(MAX_BLOCK, Math.floor(avail / PLAY_HEIGHT)));
    const blockW = Math.max(1, Math.min(blockH * BLOCK_ASPECT, Math.floor((cols - 2) / PLAY_SPAN)));
    return {
      blockW,
      blockH,
      width: PLAY_WIDTH,
      height: PLAY_HEIGHT,
      // The well and its preview are centred together, so the wider well still fits.
      left: Math.max(1, Math.floor((cols - PLAY_SPAN * blockW) / 2)),
      top: HUD_ROWS + Math.max(0, Math.floor((avail - PLAY_HEIGHT * blockH) / 2)),
    };
  }
  const blockH = IDLE_BLOCK;
  const blockW = IDLE_BLOCK * BLOCK_ASPECT;
  // As wide as the band, like the maze games fill it.
  const width = Math.max(PLAY_WIDTH, Math.floor(cols / blockW));
  const height = Math.max(4, Math.floor((rows * IDLE_ROWS_SHARE) / blockH));
  return { blockW, blockH, width, height, left: Math.max(0, Math.floor((cols - width * blockW) / 2)), top: 0 };
}

const clearWords = ["", "", "DOUBLE", "TRIPLE", "FOUR LINES!"];

/** Bump when `snapshot`'s shape changes; `restore` then turns older saves away. */
const SAVE_VERSION = 1;
/** Far past any real score or line count, so a tampered save cannot carry absurd numbers. */
const SAVE_MAX_COUNT = 1_000_000_000;

const isInt = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

const isFiniteIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const savedKind = (value: unknown): PieceKind | null => PIECE_KINDS.find((kind) => kind === value) ?? null;

/** Saved well cells: `size` colour slots, each empty (0) or a piece's tint. */
function savedCells(value: unknown, size: number): Uint8Array | null {
  if (!Array.isArray(value) || value.length !== size) return null;
  if (!value.every((cell) => isInt(cell, 0, PIECE_KINDS.length))) return null;
  return Uint8Array.from(value as number[]);
}

export function createBlocksArcade(random: () => number = Math.random): GridArcade {
  let cols = 0;
  let rows = 0;
  let player = false;
  let mode: ArcadeMode = "mid";

  let well: Well = emptyWell(PLAY_WIDTH, PLAY_HEIGHT);
  let bag: PieceKind[] = [];
  let active: Piece | null = null;
  let next: PieceKind = "T";
  /** Idle: where the current piece is headed. */
  let target: Piece | null = null;

  let fallTimer = 0;
  let over = false;
  let overTimer = 0;
  let flash: { rows: number[]; cells: Uint8Array; age: number } | null = null;

  let score = 0;
  let lines = 0;
  let booted = 0;
  let speech: Speech | null = null;

  const layout = () => blocksLayout(cols, rows, player);

  const draw = (): PieceKind => {
    if (!bag.length) bag = makeBag(random);
    return bag.shift()!;
  };

  const say = (text: string) => {
    if (text) speech = { text, age: 0 };
  };

  /** The next piece enters; if it cannot, the well is full. */
  const enter = () => {
    const kind = next;
    next = draw();
    if (player) {
      const piece = spawn(well, kind);
      if (collides(well, piece)) {
        active = null;
        over = true;
        overTimer = 0;
        say("GAME OVER — ENTER TO PLAY AGAIN");
        return;
      }
      active = piece;
      return;
    }
    // Idle: pick the landing spot now, then fall straight into it from above the top.
    target = bestPlacement(well, kind);
    if (!target) {
      active = null;
      over = true;
      overTimer = 0;
      return;
    }
    active = { ...target, y: Math.min(target.y, -2) };
  };

  const reset = () => {
    const { width, height } = layout();
    well = emptyWell(width, height);
    bag = [];
    next = draw();
    active = null;
    target = null;
    fallTimer = 0;
    over = false;
    overTimer = 0;
    flash = null;
    score = 0;
    lines = 0;
    speech = null;
    enter();
  };

  const boot = () => {
    booted = 0;
    reset();
  };

  const level = () => Math.floor(lines / LINES_PER_LEVEL);
  const gravity = () =>
    player ? Math.max(MIN_GRAVITY_MS, GRAVITY_MS[mode] * Math.pow(0.85, level())) : IDLE_FALL_MS;

  /** Fix the piece in place, clear rows (with a flash), and bring on the next. */
  const settle = (piece: Piece) => {
    const before = well.cells.slice();
    for (const [x, y] of pieceCells(piece)) if (y >= 0) before[y * well.width + x] = 1;
    const { well: after, cleared, toppedOut } = lock(well, piece);
    well = after;
    active = null;
    if (toppedOut) {
      over = true;
      overTimer = 0;
      if (player) say("GAME OVER — ENTER TO PLAY AGAIN");
      return;
    }
    if (cleared.length) {
      flash = { rows: cleared, cells: before, age: 0 };
      if (player) {
        const levelBefore = level();
        lines += cleared.length;
        score += (LINE_SCORES[Math.min(4, cleared.length)] ?? 0) * (levelBefore + 1);
        say(clearWords[cleared.length] ?? "");
      }
      return;
    }
    enter();
  };

  const fall = () => {
    if (!active) return;
    const lower = { ...active, y: active.y + 1 };
    if (collides(well, lower)) settle(active);
    else active = lower;
  };

  const bootAlpha = () => Math.min(1, booted / BOOT_FADE_MS);

  const light = (
    out: Float32Array,
    stampCols: number,
    stampRows: number,
    x: number,
    y: number,
    value: number,
    tints?: Uint8Array,
    tint = 0,
  ) => {
    if (x < 0 || y < 0 || x >= stampCols || y >= stampRows) return;
    const index = y * stampCols + x;
    if ((out[index] ?? 0) < value) {
      out[index] = value;
      if (tints) tints[index] = tint;
    }
  };

  return {
    resize(nextCols: number, nextRows: number) {
      if (nextCols === cols && nextRows === rows) return;
      // A game in progress keeps its well: only where it is drawn changes.
      const keepGame = player && cols > 0;
      cols = nextCols;
      rows = nextRows;
      if (!keepGame) boot();
    },

    takeControl() {
      if (player) return;
      player = true;
      boot();
    },

    releaseControl() {
      if (!player) return;
      player = false;
      boot();
    },

    /** Left/right move, up turns, down drops one row. */
    steer(x: number, y: number) {
      if (!player || over || flash || !active) return;
      if (x !== 0) {
        const moved = { ...active, x: active.x + x };
        if (!collides(well, moved)) active = moved;
      } else if (y < 0) {
        active = rotate(well, active) ?? active;
      } else if (y > 0) {
        const lower = { ...active, y: active.y + 1 };
        if (!collides(well, lower)) {
          active = lower;
          score += 1;
          fallTimer = 0;
        }
      }
    },

    /** Enter / Space: drop the piece the whole way — or start again after a game over. */
    press() {
      if (!player) return;
      if (over) {
        reset();
        return;
      }
      if (flash || !active) return;
      const landed = dropped(well, active);
      score += 2 * (landed.y - active.y);
      settle(landed);
    },

    setMode(nextMode: ArcadeMode) {
      if (mode === nextMode) return;
      mode = nextMode;
      fallTimer = 0;
    },

    mode() {
      return mode;
    },

    controlled() {
      return player;
    },

    score() {
      return score;
    },

    lives() {
      return 0;
    },

    gameOver() {
      return player && over;
    },

    step(dt: number) {
      if (!cols || !rows) return;
      booted += dt;
      if (speech) {
        speech.age += dt;
        if (speech.age >= SPEECH_HOLD_MS + SPEECH_FADE_MS) speech = null;
      }

      if (over) {
        overTimer += dt;
        // Idle starts a fresh well by itself; a player presses Enter.
        if (!player && overTimer >= IDLE_REST_MS) reset();
        return;
      }

      if (flash) {
        flash.age += dt;
        if (flash.age >= FLASH_MS) {
          flash = null;
          enter();
        }
        return;
      }

      fallTimer += dt;
      const tick = gravity();
      // Idle falls fast; cap the catch-up so a long frame never skips a whole drop.
      let steps = 0;
      while (fallTimer >= tick && steps < 4 && !flash && !over) {
        fallTimer -= tick;
        fall();
        steps++;
      }
      if (steps === 4) fallTimer = 0;
    },

    speechBubble(): SpeechBubble | null {
      if (!speech) return null;
      const { blockW, blockH, width, left, top } = layout();
      const fadeIn = Math.min(1, speech.age / SPEECH_FADE_MS);
      const fadeOut = Math.max(0, 1 - (speech.age - SPEECH_HOLD_MS) / SPEECH_FADE_MS);
      return {
        text: speech.text,
        x: left + Math.floor((width * blockW) / 2),
        y: top + blockH * 4,
        alpha: Math.min(fadeIn, fadeOut) * bootAlpha(),
      };
    },

    logoPickup(): LogoPickup | null {
      return null;
    },

    sprites(): ArcadeSprite[] {
      return [];
    },

    fade() {
      return bootAlpha();
    },

    stamp(out: Float32Array, stampCols: number, stampRows: number, tints?: Uint8Array) {
      const { blockW, blockH, width, height, left, top } = layout();
      const fill = (bx: number, by: number, value: number, tint: number) => {
        for (let dy = 0; dy < blockH; dy++) {
          for (let dx = 0; dx < blockW; dx++) {
            light(out, stampCols, stampRows, left + bx * blockW + dx, top + by * blockH + dy, value, tints, tint);
          }
        }
      };

      if (player) {
        // The well's walls and floor, one cell outside it.
        const right = left + width * blockW;
        const floor = top + height * blockH;
        for (let y = top; y <= floor; y++) {
          light(out, stampCols, stampRows, left - 1, y, WALL);
          light(out, stampCols, stampRows, right, y, WALL);
        }
        for (let x = left - 1; x <= right; x++) light(out, stampCols, stampRows, x, floor, WALL);
      }

      // Settled blocks; while rows clear, the full well blinks those rows.
      const cells = flash ? flash.cells : well.cells;
      const blinkOn = flash ? Math.floor(flash.age / 55) % 2 === 0 : false;
      for (let y = 0; y < well.height; y++) {
        const flashing = !!flash && flash.rows.includes(y);
        for (let x = 0; x < well.width; x++) {
          const settled = cells[y * well.width + x] ?? 0;
          if (!settled) continue;
          fill(x, y, flashing ? (blinkOn ? FLASH : LOCKED * 0.5) : LOCKED, settled);
        }
      }

      if (active) {
        const tint = pieceTint(active.kind);
        if (player) {
          for (const [x, y] of pieceCells(dropped(well, active))) if (y >= 0) fill(x, y, GHOST, tint);
        }
        for (const [x, y] of pieceCells(active)) if (y >= 0) fill(x, y, ACTIVE, tint);
      }

      if (player) {
        // The next piece, to the right of the well.
        const preview = spawn(emptyWell(4, 4), next);
        const px = width + 2;
        for (const [x, y] of pieceCells({ ...preview, x: 0, y: 0 })) fill(px + x, 1 + y, PREVIEW, pieceTint(next));
      }

      const alpha = bootAlpha();
      if (alpha >= 0.999) return;
      for (let i = 0; i < out.length; i++) out[i] *= alpha;
    },

    /**
     * The player's well for `arcadeSaves.ts` to keep (taken every few seconds
     * by `ui/TerminalGridBackground.tsx`): settled blocks with their colours,
     * the falling piece, the next piece and what is left of the bag, a row
     * flash under way, the gravity clock, score and lines (which set the
     * level). Null while idle or once the well has filled. Bags drawn after
     * this one are shuffled afresh by `random`, so they are not kept.
     */
    snapshot() {
      if (!player || !cols || over) return null;
      return {
        v: SAVE_VERSION,
        width: well.width,
        height: well.height,
        cells: Array.from(well.cells),
        bag: bag.slice(),
        next,
        active: active ? { kind: active.kind, rotation: active.rotation, x: active.x, y: active.y } : null,
        flash: flash ? { rows: flash.rows.slice(), cells: Array.from(flash.cells), age: flash.age } : null,
        fallTimer,
        score,
        lines,
      };
    },

    /**
     * Puts a `snapshot` back once `takeControl` has started a fresh well
     * (`arcadeSaves.ts`, `resumeArcadeGame`). The save is untrusted: every field
     * is checked, and nothing changes unless all of it holds. The playing well
     * is always 10×20 and only its drawing scales to the pane, so a save of
     * any other size is turned away.
     */
    restore(state: unknown) {
      if (!player || !cols || !isRecord(state) || state.v !== SAVE_VERSION) return false;
      const { width, height } = layout();
      if (state.width !== width || state.height !== height) return false;
      const cells = savedCells(state.cells, width * height);
      if (!cells) return false;
      const nextWell: Well = { width, height, cells };

      // What is left of a seven-piece bag: at most six, none twice.
      if (!Array.isArray(state.bag) || state.bag.length >= PIECE_KINDS.length) return false;
      const nextBag = state.bag.map(savedKind);
      if (nextBag.some((kind) => !kind) || new Set(nextBag).size !== nextBag.length) return false;
      const nextKind = savedKind(state.next);
      if (!nextKind) return false;

      let nextFlash: typeof flash = null;
      if (state.flash !== null) {
        if (!isRecord(state.flash)) return false;
        const { rows: flashRows, cells: flashCells, age } = state.flash;
        const before = savedCells(flashCells, width * height);
        if (!before || !isFiniteIn(age, 0, FLASH_MS)) return false;
        if (!Array.isArray(flashRows) || flashRows.length < 1 || flashRows.length > 4) return false;
        // Rows that cleared: ascending, and full in the well as it was before they went.
        for (let i = 0; i < flashRows.length; i++) {
          const row: unknown = flashRows[i];
          if (!isInt(row, 0, height - 1) || (i > 0 && row <= (flashRows[i - 1] as number))) return false;
          if (!before.subarray(row * width, (row + 1) * width).every((cell) => cell > 0)) return false;
        }
        nextFlash = { rows: flashRows as number[], cells: before, age };
      }

      // A piece is falling unless rows are flashing, when the next waits for them to go.
      let nextActive: Piece | null = null;
      if (state.active !== null) {
        if (nextFlash || !isRecord(state.active)) return false;
        const { kind, rotation, x, y } = state.active;
        const pieceKind = savedKind(kind);
        if (!pieceKind || !isInt(rotation, 0, 3)) return false;
        if (!isInt(x, -4, width) || !isInt(y, -4, height)) return false;
        nextActive = { kind: pieceKind, rotation, x, y };
        if (collides(nextWell, nextActive)) return false;
      } else if (!nextFlash) {
        return false;
      }

      if (!isFiniteIn(state.fallTimer, 0, GRAVITY_MS.low)) return false;
      if (!isInt(state.score, 0, SAVE_MAX_COUNT) || !isInt(state.lines, 0, SAVE_MAX_COUNT)) return false;

      well = nextWell;
      bag = nextBag as PieceKind[];
      next = nextKind;
      active = nextActive;
      target = null;
      flash = nextFlash;
      fallTimer = state.fallTimer;
      over = false;
      overTimer = 0;
      score = state.score;
      lines = state.lines;
      speech = null;
      return true;
    },
  };
}
