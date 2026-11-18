// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import { HARNESS_ICONS, MONOCHROME_HARNESSES } from "../../sessions/ui/HarnessIcon";
import { MASCOT_GRID, PROJECT_MASCOTS } from "../../projects/model/projectMascots";
import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import {
  ARCADE_MODES,
  type ArcadeMode,
  type ArcadeSprite,
  type GridArcade,
} from "../arcade/gridArcade";
import {
  GRID_GAMES,
  SLIDE_HOLD_MS,
  stepSlider,
  swipeHeading,
  type GridGame,
} from "../arcade/gridGames";
import { drawSpeechBubble } from "../../sessions/model/speechBubble";
import { parseCssRgb, slotRgb, type Rgb } from "../arcade/arcadePalette";
import {
  ARCADE_COLOUR_MODES,
  hexRgb,
  loadArcadeColours,
  paletteFor,
  rgbHex,
  saveArcadeColours,
  type ArcadeColourMode,
  type ArcadeColours,
} from "../arcade/arcadeColourMode";
import {
  clearArcadeSave,
  keepArcadeGame,
  loadArcadeSave,
  resumeArcadeGame,
} from "../arcade/arcadeSaves";
import { setPlayingGame, type PlayingGame } from "../arcade/arcadePlaying";
import { openGameWindow } from "../../game-window/model/gameWindow";
import { isWebClient } from "../../../platform/web/mode";
import { ArrowLeft, ExternalLink, RotateCcw, Settings } from "../../../shared/ui/icons";
import { PlayGhost } from "./PlayGhost";
import { Popover } from "../../../shared/ui/Popover";
import { CodePuzzle } from "./CodePuzzle";

type SlideInfo = Pick<GridGame, "id" | "label" | "playLabel" | "lives">;

/**
 * The code puzzle (CodePuzzle.tsx) rides the same track as the canvas games,
 * one slide after them. It is a DOM panel, not a GridArcade, so it has no
 * board: the strip only gives it the pane, Escape, and the slide dots.
 */
const CODE_SLIDE = GRID_GAMES.length;
const CODE_SLIDE_INFO: SlideInfo = {
  id: "code",
  label: "code",
  playLabel:
    "Code puzzle. Drag or click the piece that completes the code. Escape to go back to work.",
  lives: false,
};
const SLIDES: readonly SlideInfo[] = [...GRID_GAMES, CODE_SLIDE_INFO];

const CELL = 6;
const GAP = 1;
const PITCH = CELL + GAP;
const BORDER_OPACITY = 0.06;
const PEAK_OPACITY = 0.72;
const LOGO_OPACITY = 0.7;
const BUBBLE_OPACITY = 0.9;
const PAC_OPACITY = 0.92;
const GHOST_OPACITY = 0.8;
/** Sprites sit inside their corridor rather than spilling over the walls. */
const SPRITE_SCALE = 0.8;
/** How hard the bubble chases its speaker; sprites move cell by cell. */
const BUBBLE_EASE = 0.2;
const FRAME_MS = 33;
/** How often a game in play is saved (`arcade/arcadeSaves.ts`), besides on leaving. */
const AUTOSAVE_MS = 3_000;
/** The colour modes as the settings menu names them. */
const COLOUR_LABEL: Record<ArcadeColourMode, string> = { colour: "colour", mono: "b&w", pick: "pick" };
/** A square icon button in the game bar; larger where a finger, not a pointer, presses it. */
const ICON_ACTION =
  "flex size-7 cursor-pointer items-center justify-center border border-content/20 bg-background-base/70 text-content/70 hover:border-content/40 hover:text-content [@media(hover:none)]:size-9";
const HEADING: Record<string, { x: number; y: number }> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  w: { x: 0, y: -1 },
  a: { x: -1, y: 0 },
  s: { x: 0, y: 1 },
  d: { x: 1, y: 0 },
};

type Board = {
  game: GridGame;
  arcade: GridArcade;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  bubbleAt: { x: number; y: number } | null;
};

/**
 * Mascot art, traced once over its 8×8 box so each frame is a single fill.
 * Traced on first paint rather than at import, so nothing needs a canvas
 * around just to pull this module in.
 */
const mascotPaths = new Map<string, { rest: Path2D; talk: Path2D }>();

function mascotArt(name: string) {
  const cached = mascotPaths.get(name);
  if (cached) return cached;
  const mascot = PROJECT_MASCOTS.find((it) => it.name === name);
  if (!mascot) return null;
  const art = {
    rest: new Path2D(mascot.restPath),
    talk: new Path2D(mascot.talkPath),
  };
  mascotPaths.set(name, art);
  return art;
}

function parseRgb(value: string, fallback: string) {
  const match = value.match(/\d+/g);
  if (!match || match.length < 3) return fallback;
  return `${match[0]}, ${match[1]}, ${match[2]}`;
}

function parseContentRgb() {
  return parseRgb(getComputedStyle(document.body).color, "235, 238, 241");
}

function parseSurfaceRgb() {
  return parseRgb(
    getComputedStyle(document.body).backgroundColor,
    "20, 22, 25",
  );
}

/**
 * The owner's accent and the theme's, resolved by the browser through a
 * hidden probe so any CSS form of either (hex, hsl) reads as channels.
 */
function readAccents(): { accent: Rgb | null; themeAccent: Rgb | null } {
  const probe = document.createElement("span");
  probe.hidden = true;
  document.body.append(probe);
  probe.style.color = "var(--user-accent-color, var(--color-accent))";
  const accent = parseCssRgb(getComputedStyle(probe).color);
  probe.style.color = "var(--color-accent)";
  const themeAccent = parseCssRgb(getComputedStyle(probe).color);
  probe.remove();
  return { accent, themeAccent };
}

/** The games' colours under the owner's choice (`arcade/arcadeColourMode.ts`). */
function readArcadePalette(colours: ArcadeColours) {
  const { accent, themeAccent } = readAccents();
  return paletteFor(colours, accent, themeAccent);
}

/**
 * Where the colour input opens: the colour picked, else the accent the games
 * use now; undefined when neither can be read, and the input opens on its own.
 */
function pickerStart(colours: ArcadeColours): string | undefined {
  if (hexRgb(colours.picked)) return colours.picked;
  const { accent, themeAccent } = readAccents();
  const start = accent ?? themeAccent;
  return start ? rgbHex(start) : undefined;
}

/** A wedge-mouthed circle facing its heading; `mouth` 1 closes it out entirely. */
function drawPacman(
  ctx: CanvasRenderingContext2D,
  sprite: ArcadeSprite,
  fill: string,
) {
  const px = sprite.cx * PITCH + CELL / 2;
  const py = sprite.cy * PITCH + CELL / 2;
  const radius = (sprite.size * PITCH * SPRITE_SCALE) / 2;
  const facing = Math.atan2(sprite.dy, sprite.dx);
  const mouth = sprite.mouth * Math.PI;

  ctx.fillStyle = fill;
  ctx.beginPath();
  if (mouth <= 0.01) {
    ctx.arc(px, py, radius, 0, Math.PI * 2);
  } else {
    ctx.moveTo(px, py);
    ctx.arc(px, py, radius, facing + mouth, facing - mouth + Math.PI * 2);
    ctx.closePath();
  }
  ctx.fill();
}

/** The mascot's own pixel art, scaled up out of its 8×8 box. */
function drawGhost(
  ctx: CanvasRenderingContext2D,
  sprite: ArcadeSprite,
  fill: string,
) {
  const span = sprite.size * PITCH * SPRITE_SCALE;
  const left = sprite.cx * PITCH + CELL / 2 - span / 2;
  const top = sprite.cy * PITCH + CELL / 2 - span / 2;
  const unit = span / MASCOT_GRID;

  ctx.fillStyle = fill;
  if (sprite.eyes) {
    // Eaten: only the eyes float home, leaning the way they're headed.
    const lean = {
      x: Math.sign(sprite.dx) * unit * 0.6,
      y: Math.sign(sprite.dy) * unit * 0.6,
    };
    for (const offset of [2, 5]) {
      ctx.fillRect(
        left + offset * unit + lean.x,
        top + 3 * unit + lean.y,
        unit,
        unit * 1.5,
      );
    }
    return;
  }

  const art = sprite.mascot ? mascotArt(sprite.mascot) : null;
  if (!art) return;
  ctx.save();
  ctx.translate(left, top);
  ctx.scale(unit, unit);
  ctx.fill(sprite.frame === "talk" ? art.talk : art.rest);
  ctx.restore();
}

/** The slide showing the game `id`, or the first slide when there is none. */
function slideOf(id: string | undefined): number {
  const index = SLIDES.findIndex((slide) => slide.id === id);
  return index < 0 ? 0 : index;
}

type Props = {
  /**
   * The session whose empty pane holds the strip (`sessions/ui/EmptySession.tsx`).
   * While a game is played, its tab names that game (`arcade/arcadePlaying.ts`).
   */
  sessionId?: string;
  /**
   * Set in the game window (`game-window/ui/GameWindow.tsx`): the board fills
   * the window, plays `initialGame` from the start, never slides on its own,
   * and Escape pauses it there instead of handing back to a strip.
   */
  detached?: { initialGame: string };
  /** Called with the game on show, whenever that changes. */
  onGameShown?: (game: PlayingGame) => void;
};

export function TerminalGridBackground({ sessionId, detached, onGameShown }: Props) {
  const isDetached = detached != null;
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const boardsRef = useRef<Board[] | null>(null);
  const indexRef = useRef(0);
  const playingRef = useRef(false);
  const scoreRef = useRef(0);
  const livesRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [score, setScore] = useState(0);
  const [lives, setLives] = useState(3);
  const [mode, setMode] = useState<ArcadeMode>("mid");
  const [slide, setSlide] = useState<{ index: number; dir: 1 | -1 }>(() => ({
    index: slideOf(detached?.initialGame),
    dir: 1,
  }));
  const [hovered, setHovered] = useState(false);
  /** How the games are coloured (top bar), and the palette that paints them. */
  const [colours, setColours] = useState<ArcadeColours>(loadArcadeColours);
  const coloursRef = useRef(colours);
  coloursRef.current = colours;
  const paletteRef = useRef<string[]>([]);
  /** The game bar's settings menu (colours), anchored to its icon. */
  const settingsRef = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** A finger on a canvas game: where it last steered from, and whether it has swiped. */
  const touchRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

  indexRef.current = slide.index;
  playingRef.current = playing;

  const onCode = slide.index === CODE_SLIDE;
  const game = SLIDES[slide.index] ?? SLIDES[0]!;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const boards: Board[] = [];
    for (let i = 0; i < GRID_GAMES.length; i++) {
      const canvas = canvasRefs.current[i];
      const ctx = canvas?.getContext("2d");
      const spec = GRID_GAMES[i];
      if (!canvas || !ctx || !spec) return;
      boards.push({
        game: spec,
        arcade: spec.create(),
        canvas,
        ctx,
        bubbleAt: null,
      });
    }
    boardsRef.current = boards;

    const logos = Object.fromEntries(
      HARNESSES.map((harness) => {
        const image = new Image();
        image.src = HARNESS_ICONS[harness];
        return [harness, image];
      }),
    ) as Record<HarnessId, HTMLImageElement>;
    const tintCanvas = document.createElement("canvas");
    const tintCtx = tintCanvas.getContext("2d");

    let raf = 0;
    let cols = 0;
    let rows = 0;
    let rgb = parseContentRgb();
    let surfaceRgb = parseSurfaceRgb();
    paletteRef.current = readArcadePalette(coloursRef.current);
    let lastFrame = 0;
    let lastSave = 0;
    /** Keeps the game being played, so leaving or closing never loses it. */
    const keepCurrent = () => {
      const board = boards[indexRef.current];
      if (board && playingRef.current) keepArcadeGame(board.game.id, board.arcade);
    };

    const layout = () => {
      const { width, height } = root.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;

      const dpr = window.devicePixelRatio || 1;
      const nextCols = Math.ceil(width / PITCH);
      const nextRows = Math.ceil(height / PITCH);

      for (const board of boards) {
        board.canvas.width = Math.floor(width * dpr);
        board.canvas.height = Math.floor(height * dpr);
        board.canvas.style.width = `${width}px`;
        board.canvas.style.height = `${height}px`;
        board.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        board.arcade.resize(nextCols, nextRows);
      }

      cols = nextCols;
      rows = nextRows;
    };

    const paint = (board: Board, width: number, height: number) => {
      const { ctx, arcade } = board;
      const dim = arcade.controlled() ? 1 : board.game.idleDim;
      const stamp = new Float32Array(cols * rows);
      const tints = new Uint8Array(cols * rows);
      arcade.stamp(stamp, cols, rows, tints);

      const fade = arcade.fade();
      ctx.clearRect(0, 0, width, height);
      ctx.lineWidth = 1;
      ctx.strokeStyle = `rgba(${rgb}, ${BORDER_OPACITY * fade})`;

      const peak = PEAK_OPACITY * dim;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const px = x * PITCH;
          const py = y * PITCH;
          const fillOpacity = (stamp[y * cols + x] ?? 0) * peak;
          if (fillOpacity > 0.02) {
            ctx.fillStyle = `rgba(${slotRgb(tints[y * cols + x] ?? 0, paletteRef.current, rgb)}, ${fillOpacity})`;
            ctx.fillRect(px, py, CELL, CELL);
          }
          ctx.strokeRect(px + 0.5, py + 0.5, CELL - 1, CELL - 1);
        }
      }

      const pickup = arcade.logoPickup();
      const logo = pickup ? logos[pickup.harness] : null;
      if (pickup && logo?.complete && logo.naturalWidth) {
        const span = pickup.cells * PITCH - GAP;
        const dx = pickup.x * PITCH;
        const dy = pickup.y * PITCH;
        ctx.globalAlpha = pickup.alpha * LOGO_OPACITY * dim;
        if (MONOCHROME_HARNESSES.has(pickup.harness) && tintCtx) {
          const size = Math.max(1, Math.ceil(span));
          if (tintCanvas.width !== size || tintCanvas.height !== size) {
            tintCanvas.width = size;
            tintCanvas.height = size;
          } else {
            tintCtx.clearRect(0, 0, size, size);
          }
          tintCtx.globalCompositeOperation = "source-over";
          tintCtx.drawImage(logo, 0, 0, size, size);
          tintCtx.globalCompositeOperation = "source-in";
          tintCtx.fillStyle = `rgb(${rgb})`;
          tintCtx.fillRect(0, 0, size, size);
          ctx.drawImage(tintCanvas, dx, dy, span, span);
        } else {
          ctx.drawImage(logo, dx, dy, span, span);
        }
        ctx.globalAlpha = 1;
      }

      for (const sprite of arcade.sprites()) {
        const opacity =
          sprite.alpha *
          dim *
          (sprite.kind === "pacman" ? PAC_OPACITY : GHOST_OPACITY);
        if (opacity <= 0.02) continue;
        const fill = `rgba(${slotRgb(sprite.tint ?? 0, paletteRef.current, rgb)}, ${opacity})`;
        if (sprite.kind === "pacman") drawPacman(ctx, sprite, fill);
        else drawGhost(ctx, sprite, fill);
      }

      const bubble = arcade.speechBubble();
      if (!bubble) {
        board.bubbleAt = null;
        return;
      }

      const target = { x: bubble.x * PITCH, y: bubble.y * PITCH };
      // Ease towards the speaker, but snap when they wrap through a tunnel
      // so the bubble doesn't sail across the whole canvas to catch up.
      const wrapped =
        board.bubbleAt && Math.abs(target.x - board.bubbleAt.x) > width / 3;
      board.bubbleAt =
        !board.bubbleAt || wrapped
          ? target
          : {
              x: board.bubbleAt.x + (target.x - board.bubbleAt.x) * BUBBLE_EASE,
              y: board.bubbleAt.y + (target.y - board.bubbleAt.y) * BUBBLE_EASE,
            };

      drawSpeechBubble(
        ctx,
        bubble.text,
        board.bubbleAt.x,
        board.bubbleAt.y,
        CELL,
        { width, height },
        bubble.alpha * BUBBLE_OPACITY * dim,
        { fg: `rgb(${rgb})`, bg: `rgb(${surfaceRgb})` },
      );
    };

    const draw = (time: number) => {
      if (document.hidden) {
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(draw);
      if (time - lastFrame < FRAME_MS) return;
      const dt = lastFrame ? time - lastFrame : FRAME_MS;
      lastFrame = time;

      const { width, height } = root.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;

      const current = indexRef.current;
      const controlled = playingRef.current;

      for (let i = 0; i < boards.length; i++) {
        const board = boards[i];
        if (!board) continue;
        // A live game only ticks the board you're on; idle keeps neighbours
        // moving so a slide doesn't reveal a frozen frame.
        if (controlled && i !== current) continue;
        board.arcade.step(dt);
        paint(board, width, height);
      }

      const active = boards[current];
      if (!active || !controlled) return;

      const nextScore = active.arcade.score();
      if (nextScore !== scoreRef.current) {
        scoreRef.current = nextScore;
        setScore(nextScore);
      }
      const nextLives = active.arcade.lives();
      if (nextLives !== livesRef.current) {
        livesRef.current = nextLives;
        setLives(nextLives);
      }
      if (time - lastSave >= AUTOSAVE_MS) {
        lastSave = time;
        keepCurrent();
      }
    };

    layout();
    raf = requestAnimationFrame(draw);

    const onVisible = () => {
      // Hiding the window (another app, a minimise) is often the last chance before it closes.
      if (document.hidden) {
        keepCurrent();
        return;
      }
      if (raf) return;
      lastFrame = 0;
      raf = requestAnimationFrame(draw);
    };
    window.addEventListener("pagehide", keepCurrent);
    document.addEventListener("visibilitychange", onVisible);

    const resizeObserver = new ResizeObserver(layout);
    resizeObserver.observe(root);

    const themeObserver = new MutationObserver(() => {
      rgb = parseContentRgb();
      surfaceRgb = parseSurfaceRgb();
      paletteRef.current = readArcadePalette(coloursRef.current);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class"],
    });

    return () => {
      // Leaving the empty session (another tab, a new turn) keeps the game for next time.
      keepCurrent();
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", keepCurrent);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      boardsRef.current = null;
    };
  }, []);

  /** Shows the board's own score and lives in the top bar, as they are now. */
  const syncHud = useCallback((arcade: GridArcade | undefined) => {
    scoreRef.current = arcade?.score() ?? 0;
    livesRef.current = arcade?.lives() ?? 0;
    setScore(scoreRef.current);
    setLives(livesRef.current);
  }, []);

  // A board left mid-game carries on from its save (`arcade/arcadeSaves.ts`), in the mode it was played.
  const takeControl = useCallback(() => {
    const board = boardsRef.current?.[indexRef.current];
    const save = board ? loadArcadeSave(board.game.id) : null;
    const savedMode = ARCADE_MODES.find((id) => id === save?.mode);
    const playMode = savedMode ?? mode;
    board?.arcade.setMode(playMode);
    board?.arcade.takeControl();
    if (board && resumeArcadeGame(board.game.id, board.arcade, save) && savedMode) setMode(savedMode);
    syncHud(board?.arcade);
    setPlaying(true);
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  }, [mode, syncHud]);
  // Where the play button sits: the pointer over the band, else the middle.
  const [aim, setAim] = useState<{ x: number; y: number } | null>(null);
  const aimAt = useCallback((event: { clientX: number; clientY: number; currentTarget: Element }) => {
    const box = event.currentTarget.getBoundingClientRect();
    setAim({ x: event.clientX - box.left, y: event.clientY - box.top });
  }, []);
  const takeControlRef = useRef(takeControl);
  takeControlRef.current = takeControl;

  /** Restart: this game's save is dropped and a fresh one begins. Other games keep theirs. */
  const restart = useCallback(() => {
    const board = boardsRef.current?.[indexRef.current];
    if (!board) return;
    clearArcadeSave(board.game.id);
    // A game takes control only from idle, so it is let go first to start over.
    board.arcade.releaseControl();
    board.arcade.setMode(mode);
    board.arcade.takeControl();
    syncHud(board.arcade);
  }, [mode, syncHud]);

  const pickColours = useCallback((next: ArcadeColours) => {
    setColours(next);
    saveArcadeColours(next);
  }, []);

  useEffect(() => {
    paletteRef.current = readArcadePalette(colours);
  }, [colours]);

  const pickMode = useCallback((next: ArcadeMode) => {
    const board = boardsRef.current?.[indexRef.current];
    board?.arcade.setMode(next);
    setMode(next);
  }, []);

  const releaseControl = useCallback(() => {
    const board = boardsRef.current?.[indexRef.current];
    // Kept before letting go: releasing hands the board back to its idle brain.
    if (board) keepArcadeGame(board.game.id, board.arcade);
    board?.arcade.releaseControl();
    setSettingsOpen(false);
    scoreRef.current = 0;
    setScore(0);
    setPlaying(false);
  }, []);

  /**
   * Moves the game to its own window (`src-tauri/src/game_window.rs`): let go
   * here first, which saves it, so the window resumes this very game.
   */
  const detach = useCallback(() => {
    const id = SLIDES[indexRef.current]?.id;
    if (!id) return;
    releaseControl();
    void openGameWindow(id).catch((error: unknown) => {
      console.warn("Could not open the game window", error);
    });
  }, [releaseControl]);

  // The game window plays its game from the start; after the boards exist,
  // and again when StrictMode builds them a second time.
  const initialGame = detached?.initialGame;
  useEffect(() => {
    if (initialGame !== undefined) takeControlRef.current();
  }, [initialGame]);

  // The game window's page has nothing else to focus: coming back to the
  // window puts the keys back on the game.
  useEffect(() => {
    if (!isDetached) return;
    const onFocus = () => {
      const root = rootRef.current;
      const active = document.activeElement;
      if (!root || !playingRef.current) return;
      if (active instanceof Node && root.contains(active)) return;
      root.focus();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isDetached]);

  // Names the game in this session's tab while it is played (display only).
  const gameId = game.id;
  const gameLabel = game.label;
  useEffect(() => {
    if (!sessionId || !playing) return;
    setPlayingGame(sessionId, { id: gameId, label: gameLabel });
    return () => setPlayingGame(sessionId, null);
  }, [sessionId, playing, gameId, gameLabel]);

  useEffect(() => {
    onGameShown?.({ id: gameId, label: gameLabel });
  }, [onGameShown, gameId, gameLabel]);

  /** A game with a pointer (chess) takes a click or tap as the grid cell under it. */
  const pointAt = useCallback((clientX: number, clientY: number) => {
    const arcade = boardsRef.current?.[indexRef.current]?.arcade;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!arcade?.pointAt || !rect) return;
    arcade.pointAt(
      Math.floor((clientX - rect.left) / PITCH),
      Math.floor((clientY - rect.top) / PITCH),
    );
  }, []);

  const showGame = useCallback((next: number) => {
    if (next === indexRef.current) return;
    setSlide({
      index: next,
      dir: next > indexRef.current ? 1 : -1,
    });
  }, []);

  useEffect(() => {
    if (isDetached || playing || hovered || SLIDES.length < 2) return;

    const id = window.setInterval(() => {
      if (document.hidden) return;
      setSlide((current) =>
        stepSlider(current.index, current.dir, SLIDES.length),
      );
    }, SLIDE_HOLD_MS);
    return () => window.clearInterval(id);
  }, [isDetached, playing, hovered, slide.index]);

  useEffect(() => {
    if (!playing) return;

    const root = rootRef.current;
    root?.focus();
    // Canvas games keep the wheel; the code puzzle may need to scroll.
    const onWheel = (event: WheelEvent) => {
      if (indexRef.current !== CODE_SLIDE) event.preventDefault();
    };
    root?.addEventListener("wheel", onWheel, { passive: false });

    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) {
        return;
      }
      const active = document.activeElement;
      if (
        active !== root &&
        !(active instanceof Node && root?.contains(active))
      ) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        releaseControl();
        return;
      }
      // The code puzzle takes its own keys (Tab, Enter on a piece).
      if (indexRef.current === CODE_SLIDE) return;
      const arcade = boardsRef.current?.[indexRef.current]?.arcade;
      if ((event.key === "Enter" || event.key === " ") && arcade?.press) {
        event.preventDefault();
        event.stopPropagation();
        arcade.press();
        return;
      }
      const heading = HEADING[event.key] ?? HEADING[event.key.toLowerCase()];
      if (!heading) return;
      event.preventDefault();
      event.stopPropagation();
      boardsRef.current?.[indexRef.current]?.arcade.steer(heading.x, heading.y);
    };

    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      root?.removeEventListener("wheel", onWheel);
    };
  }, [playing, releaseControl]);

  return (
    <div
      ref={rootRef}
      tabIndex={playing ? 0 : -1}
      // A touch never leaves, so only a mouse holds the idle slider still.
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setHovered(false);
      }}
      // Touch plays a canvas game the way keys do: a swipe is an arrow
      // (`swipeHeading`), a tap is Enter — or, in chess, the square tapped.
      // The code puzzle handles its own pointers (CodePuzzle.tsx).
      onPointerDown={(event) => {
        if (!playing) return;
        if (event.target instanceof Element && event.target.closest("button")) return;
        rootRef.current?.focus();
        if (event.pointerType === "mouse") {
          if (event.button === 0) pointAt(event.clientX, event.clientY);
          return;
        }
        if (indexRef.current === CODE_SLIDE) return;
        touchRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      }}
      onPointerMove={(event) => {
        const touch = touchRef.current;
        if (!touch || touch.id !== event.pointerId) return;
        const heading = swipeHeading(event.clientX - touch.x, event.clientY - touch.y);
        if (!heading) return;
        // Steering re-anchors where the finger is, so one long drag can turn twice.
        touchRef.current = { id: touch.id, x: event.clientX, y: event.clientY, moved: true };
        boardsRef.current?.[indexRef.current]?.arcade.steer(heading.x, heading.y);
      }}
      onPointerUp={(event) => {
        const touch = touchRef.current;
        touchRef.current = null;
        if (!touch || touch.id !== event.pointerId || touch.moved) return;
        const arcade = boardsRef.current?.[indexRef.current]?.arcade;
        if (arcade?.pointAt) pointAt(event.clientX, event.clientY);
        else arcade?.press?.();
      }}
      onPointerCancel={() => {
        touchRef.current = null;
      }}
      aria-label={playing ? game.playLabel : undefined}
      className={
        playing
          ? // A finger on a canvas game steers it instead of scrolling the page.
            `absolute inset-0 z-20 overflow-hidden bg-background-base outline-none ${onCode ? "" : "touch-none select-none"}`
          : isDetached
            ? "group absolute inset-0 overflow-hidden bg-background-base outline-none"
            : // A third of the empty session above its docked input (`EmptySession.tsx`):
              // 1.2x the old 12rem strip in a typical window, shrinking in a short one.
              "group pointer-events-auto absolute inset-x-0 top-0 z-0 h-[clamp(6rem,32%,24rem)]"
      }
    >
      <div
        className={
          playing || isDetached
            ? "absolute inset-0 overflow-hidden"
            : "absolute inset-0 overflow-hidden [mask-image:linear-gradient(to_bottom,#000_65%,transparent_100%)]"
        }
      >
        <div
          className={`flex h-full motion-reduce:transition-none ${
            playing ? "" : "transition-transform duration-700 ease-in-out"
          }`}
          style={{ transform: `translateX(-${slide.index * 100}%)` }}
        >
          {GRID_GAMES.map((item, i) => (
            <div
              key={item.id}
              className="relative h-full w-full min-w-full shrink-0"
            >
              <canvas
                ref={(el) => {
                  canvasRefs.current[i] = el;
                }}
                className="absolute inset-0 h-full w-full"
                aria-hidden
              />
            </div>
          ))}
          <div className="relative h-full w-full min-w-full shrink-0">
            <CodePuzzle active={playing && onCode} onExit={releaseControl} />
          </div>
        </div>
      </div>

      {playing && onCode ? null : playing ? (
        <>
        {/* One line at every width, a narrow pane or a phone alike: the score on the left,
            the difficulty, the settings menu and the actions on the right. */}
        <div
          data-game-bar
          className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 px-3 py-2 font-mono text-[11px] tracking-[0.14em] text-content/50"
        >
          <span className="min-w-0 truncate whitespace-nowrap">
            score {score}
            {game.lives ? (
              <span className="ml-3 text-content/35">
                {lives > 0 ? "•".repeat(lives) : "game over"}
              </span>
            ) : null}
          </span>
          <div className="pointer-events-auto flex shrink-0 items-center gap-1">
            {ARCADE_MODES.map((id) => {
              const on = mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  tabIndex={-1}
                  aria-pressed={on}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickMode(id)}
                  className={`cursor-pointer border px-2 py-1 ${
                    on
                      ? "border-content/40 bg-content/10 text-content"
                      : "border-content/10 text-content/40 hover:border-content/25 hover:text-content/70"
                  }`}
                >
                  {id}
                </button>
              );
            })}
            {/* The actions are icons at every width, so the bar never wraps; their names are the
                tooltip and what a screen reader says. */}
            <button
              ref={settingsRef}
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setSettingsOpen((open) => !open)}
              aria-label="Game settings"
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              title="Game settings"
              className={`${ICON_ACTION} ml-1 ${settingsOpen ? "border-content/40 bg-content/10 text-content" : ""}`}
            >
              <Settings aria-hidden className="size-4" />
            </button>
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={restart}
              aria-label="Restart this game"
              title="Restart: drop this game's save and start over"
              className={ICON_ACTION}
            >
              <RotateCcw aria-hidden className="size-4" />
            </button>
            {!isDetached && !isWebClient() ? (
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={detach}
                aria-label="Play in its own window"
                title="Detach: play in its own window"
                className={ICON_ACTION}
              >
                <ExternalLink aria-hidden className="size-4" />
              </button>
            ) : null}
            <button
              type="button"
              tabIndex={-1}
              onClick={releaseControl}
              aria-label={isDetached ? "Stop playing" : "Back to work"}
              title={isDetached ? "Stop playing" : "Back to work"}
              className={ICON_ACTION}
            >
              <ArrowLeft aria-hidden className="size-4" />
            </button>
          </div>
        </div>
        {settingsOpen ? (
          // How every game is coloured (arcade/arcadeColourMode.ts), remembered on this machine.
          <Popover
            anchor={settingsRef}
            align="end"
            onDismiss={() => setSettingsOpen(false)}
            role="dialog"
            aria-label="Game settings"
            className="min-w-44 p-1 font-mono text-[11px] tracking-[0.14em]"
          >
            <div className="px-2 pb-1 pt-1.5 text-content/40">colours</div>
            <div role="radiogroup" aria-label="Game colours" className="flex flex-col">
              {ARCADE_COLOUR_MODES.map((id) => {
                const on = colours.mode === id;
                const row = `flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left ${
                  on ? "bg-content/10 text-content" : "text-content/60 hover:bg-content/5 hover:text-content"
                }`;
                const content = (
                  <>
                    <span aria-hidden className="w-2 text-content/60">
                      {on ? "•" : ""}
                    </span>
                    <span className="flex-1">{COLOUR_LABEL[id]}</span>
                    {id === "pick" && hexRgb(colours.picked) ? (
                      <span
                        aria-hidden
                        className="inline-block size-2.5 border border-content/20"
                        style={{ backgroundColor: colours.picked }}
                      />
                    ) : null}
                  </>
                );
                if (id !== "pick") {
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => pickColours({ ...colours, mode: id })}
                      className={row}
                    >
                      {content}
                    </button>
                  );
                }
                // A label around the colour input: a click opens the system colour picker.
                return (
                  <label key={id} className={`relative ${row}`}>
                    {content}
                    <input
                      type="color"
                      role="radio"
                      aria-checked={on}
                      aria-label="Pick the games' colour"
                      defaultValue={pickerStart(colours)}
                      onClick={() => pickColours({ ...colours, mode: "pick" })}
                      onChange={(event) => pickColours({ mode: "pick", picked: event.target.value })}
                      className="absolute inset-0 cursor-pointer opacity-0"
                    />
                  </label>
                );
              })}
            </div>
          </Popover>
        ) : null}
        {/* Where there is no hover there are no arrow keys either: say what a finger does. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 hidden text-center font-mono text-[10px] tracking-[0.14em] text-content/40 [@media(hover:none)]:block">
          {GRID_GAMES[slide.index]?.touchLabel}
        </div>
        </>
      ) : (
        <>
          {/* Shown on hover; a touch screen has no hover, so there it always shows,
              and so does the game window, which has nothing else to click. */}
          {/* The play button is a magnet (the owner, 2026-10-28): it follows the
              cursor, or jumps to a finger, so a click or tap anywhere on the
              band plays. The slide dots below stay above it and clickable. */}
          <div
            data-play-area
            onPointerMove={(event) => aimAt(event)}
            onPointerDown={(event) => aimAt(event)}
            onPointerLeave={() => setAim(null)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              if (event.target === event.currentTarget) takeControl();
            }}
            className={`absolute inset-0 z-10 cursor-pointer transition-opacity duration-200 ${
              isDetached
                ? "pointer-events-auto opacity-100"
                : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
            }`}
          >
            {/* The play button is a see-through pixel ghost (the owner,
                2026-10-28): no round button, no text on the pane; the name is
                for screen readers and the tooltip. */}
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Take a rest: play ${game.label}`}
              title={`Play ${game.label}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={takeControl}
              style={aim ? { left: aim.x, top: aim.y } : { left: "50%", top: "50%" }}
              className="absolute block -translate-x-1/2 -translate-y-1/2 cursor-pointer transition-[left,top,transform] duration-100 ease-out hover:scale-110"
            >
              <PlayGhost />
            </button>
          </div>
          {SLIDES.length > 1 ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-1.5 z-10 flex justify-center">
              {SLIDES.map((item, i) => {
                const on = i === slide.index;
                return (
                  <button
                    key={item.id}
                    type="button"
                    tabIndex={-1}
                    aria-label={item.label}
                    aria-pressed={on}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => showGame(i)}
                    className="pointer-events-auto flex h-4 w-4 cursor-pointer items-center justify-center [@media(hover:none)]:h-8 [@media(hover:none)]:w-8"
                  >
                    <span
                      className={`block h-1.5 w-1.5 ${
                        on
                          ? "bg-content/45"
                          : "bg-content/15 hover:bg-content/30"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
