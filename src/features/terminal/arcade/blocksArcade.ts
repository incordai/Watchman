import {
  bestPlacement,
  collides,
  dropped,
  emptyWell,
  LINE_SCORES,
  lock,
  makeBag,
  pieceCells,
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
  };
}
