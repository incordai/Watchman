// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  COIN_EDGE_PATH,
  COIN_FACE_PATH,
  COIN_HOVER,
  COIN_SIZE,
  COLLECT_POP_MS,
  COLLECT_POP_PX,
  EXIT_MS,
  PUFF_COUNT,
  PUFF_SIZE,
  STAR_COUNT,
  STAR_EDGE_PATH,
  STAR_FACE_PATH,
  STAR_SIZE,
  coinCollected,
  exitJumpY,
  hitsChevron,
  jumpHeight,
  nextCoinDelay,
  obstacleFromRects,
  pickCoinX,
  RUNNER_FOOT,
  RUNNER_INSET,
  RUNNER_SIZE,
  RUNNER_WIDTH,
  poseAt,
  recoilAlong,
  runnerAnimation,
  scaleTrackX,
  stepAlong,
  runnerTrack,
  spriteClipBottom,
  stunDone,
  stunShake,
  takeoffPuffs,
  stunStars,
  type Coin,
  type Obstacle,
  type RunnerState,
  type RunnerTrack,
} from "../model/composerRunner";
import {
  BUG_PATHS,
  canRestart,
  gameScore,
  jump,
  loadBest,
  newGame,
  saveBest,
  standX,
  stepGame,
  type RunnerGame,
} from "../model/runnerGame";
import { counter, PIXEL_ROWS, pixelTextSvg } from "../model/pixelText";
import {
  frameIndex,
  frameRect,
  kaiBackgroundPosition,
  type KaiAnimation,
} from "../../terminal/arcade/spritePet";
import { petSheetStyle } from "../../terminal/arcade/pets";
import { usePet, usePetSize } from "../../terminal/ui/usePet";

type Props = {
  boxRef: RefObject<HTMLElement | null>;
  busy: boolean;
  enabled?: boolean;
  onExited: () => void;
};

type LiveCoin = Coin & {
  el: HTMLDivElement;
  collectedAt: number | null;
};

const COIN_SVG = `<svg viewBox="0 0 8 8" width="${COIN_SIZE}" height="${COIN_SIZE}" shape-rendering="crispEdges" fill="#e8b923" aria-hidden="true"><path class="composer-coin-face" d="${COIN_FACE_PATH}"/><path class="composer-coin-edge" d="${COIN_EDGE_PATH}"/></svg>`;
/** One puff of a jump's rocket smoke (`model/composerRunner.ts` takeoffPuffs): a blocky pixel cloud. */
const PUFF_SVG = `<svg viewBox="0 0 6 6" width="${PUFF_SIZE}" height="${PUFF_SIZE}" shape-rendering="crispEdges" fill="#e8e4dc" aria-hidden="true"><path d="M2 0h2v1h1v1h1v2h-1v1h-1v1h-2v-1h-1v-1h-1v-2h1v-1h1z"/></svg>`;
const STAR_SVG = `<svg viewBox="0 0 8 8" width="${STAR_SIZE}" height="${STAR_SIZE}" shape-rendering="crispEdges" fill="#f4e27a" aria-hidden="true"><path class="composer-coin-face" d="${STAR_FACE_PATH}"/><path class="composer-coin-edge" d="${STAR_EDGE_PATH}"/></svg>`;
const GEOMETRY_SAMPLE_MS = 100;

/** The jump game's bugs (`runnerGame.ts`), drawn like the coins. */
const BUG_COLORS = { beetle: "#e5484d", cactus: "#46a758" } as const;
const bugSvg = (kind: keyof typeof BUG_COLORS, size: number) =>
  `<svg viewBox="0 0 8 8" width="${size}" height="${size}" shape-rendering="crispEdges" fill="${BUG_COLORS[kind]}" aria-hidden="true"><path d="${BUG_PATHS[kind]}"/></svg>`;
/** The invisible tap target around Kai, running or playing, a little bigger than his sprite. */
// Functions, not constants: the pet's size can change while the app runs
// (`model/composerRunner.ts` `applyPetSize`).
const mascotTapPx = () => RUNNER_SIZE + 12;
/** How long a lost game waits for a restart before the mascot goes back to running. */
export const GAME_OVER_IDLE_MS = 5_000;
/** How far the "SPACE TO PLAY" hint's bottom sits above the input box. */
export const HINT_GAP_PX = 3;

/**
 * Where the hint's top goes for a ledge whose top is `trackTop`: its bottom
 * just above the input box, at the box's right end (the owner, 2026-10-24: it
 * floated over the transcript at Kai's head height). The hint is pixel text of
 * a fixed height (`pixelText.ts` PIXEL_ROWS at the default scale 2), so nothing
 * is measured per frame. Desktop and phone share it: the phone's composer
 * renders this same runner, with "TAP TO PLAY". The score takes the same spot
 * while playing (`showHud`; the owner, 2026-10-25: it floated up at Kai's
 * head height after the hint had moved down), in pixel text of the same height.
 */
export function hintTopPx(trackTop: number): number {
  return trackTop - PIXEL_ROWS * 2 - HINT_GAP_PX;
}
/** The hint, in the pixel font (`model/pixelText.ts`), and what it says to a screen reader. */
const HINT_KEYS = "SPACE TO PLAY";
const HINT_TAP = "TAP TO PLAY";
const HINT_KEYS_LABEL = "Press Space to play";
const HINT_TAP_LABEL = "Tap the mascot to play";
/** A finished game's score blinks at this pace. */
const BLINK_MS = 400;

/**
 * The live runners' layers, oldest first. A Space pressed outside any text
 * field (nothing focused, or the conversation) goes to the newest one that is
 * showing: every chat box gets the game, whether or not it keeps the cursor
 * (the Chat page and the console don't).
 */
const liveRunners: HTMLElement[] = [];

function frontRunner(): HTMLElement | null {
  for (let i = liveRunners.length - 1; i >= 0; i--) {
    if (liveRunners[i].style.display !== "none") return liveRunners[i];
  }
  return null;
}

/** Controls Space already means something on: it presses them. */
const PRESSABLE = "button, a[href], summary, [role='button'], [role='menuitem'], [role='tab'], [role='switch'], [role='checkbox']";

function editable(el: Element): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT")
  );
}

function typedText(el: HTMLElement): string {
  return el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el.textContent ?? "");
}

/**
 * Whether a key pressed at `target` is this game's. In a text field only its
 * own chat box, empty, counts: a Space in words is a space. On a control,
 * Space presses it. Anywhere else it is the game's when `target` is in this
 * session's pane, or, outside every pane (nothing focused, the Chat page),
 * when this is the front runner (`front`).
 */
export function keysForGame(target: EventTarget | null, box: HTMLElement, front: boolean): boolean {
  if (!(target instanceof Element)) return false;
  if (editable(target)) return box.contains(target) && typedText(target).trim() === "";
  if (target.closest(PRESSABLE)) return false;
  const pane = box.closest("[data-session-drop]");
  if (pane?.contains(target)) return true;
  if (target.closest("[data-session-drop]")) return false;
  return front;
}

/**
 * Kai (`terminal/arcade/spritePet.ts`) running the composer's top ledge while
 * a turn is live. Space (in an empty chat box) or a tap on him turns the run
 * into a jump game (`model/runnerGame.ts`): Space or ↑ jumps, a tap on him
 * jumps, Esc or typing a message ends it, and so does the turn ending. A
 * hint over the ledge says how to start. Rendered by `Composer.tsx` while a
 * turn runs and the runner is on (Settings, `loadComposerRunner`).
 *
 * His animation follows the run (`runnerAnimation`): running either way,
 * jumping in the air and on the hop away, sad when he bonks the chevron or
 * crashes in the game. The frames are stepped here, in the runner's own
 * animation loop, so they stop with it; `ui/KaiSprite.tsx` is the same art as
 * a self-driven component.
 *
 * He runs under reduced motion too, as the game always did: there he used to
 * stand still, meditating, so on the owner's phone (reduced motion on, see
 * 5f5d69b) he never ran by himself and stood still after a lost game (the
 * owner, 2026-10-25: "it does not auto run on idle"). The runner has its own
 * switch in Settings (`loadComposerRunner`) for anyone who wants him gone.
 */
export function ComposerRunner({
  boxRef,
  busy,
  enabled = true,
  onExited,
}: Props) {
  const layerRef = useRef<HTMLDivElement>(null);
  const spriteRef = useRef<HTMLDivElement>(null);
  const kaiRef = useRef<HTMLDivElement>(null);
  const coinsRef = useRef<HTMLDivElement>(null);
  const starsRef = useRef<HTMLDivElement>(null);
  const tapRef = useRef<HTMLDivElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const pet = usePet();
  // Re-rendered on a new pet size so the sprite's frame (below) is redrawn at
  // it; the frame loop reads the live sizes from `composerRunner.ts`.
  usePetSize();
  const busyRef = useRef(busy);
  const enabledRef = useRef(enabled);
  const onExitedRef = useRef(onExited);
  const wakeRef = useRef(() => {});
  busyRef.current = busy;
  enabledRef.current = enabled;
  onExitedRef.current = onExited;
  // Looked up once mounted: a runner that mounts with the app (a turn already
  // running when it opens) renders before the shell is in the document.
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setHost(runnerHost()), []);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const sprite = spriteRef.current;
    const kai = kaiRef.current;
    const coinLayer = coinsRef.current;
    const starLayer = starsRef.current;
    const tap = tapRef.current;
    const hint = hintRef.current;
    const hud = hudRef.current;
    if (!layer || !sprite || !kai || !coinLayer || !starLayer || !tap || !hint || !hud) return;

    let along = 0;
    let facing: 1 | -1 = 1;
    let prevWidth = 0;
    let last = performance.now();
    let raf = 0;
    let parked = false;
    let coinId = 0;
    let nextCoinAt = last + nextCoinDelay(true);
    let exiting = false;
    let exitAt = 0;
    let frozenX = 0;
    let finished = false;
    let stunning = false;
    let stunAt = 0;
    let hitAlong = 0;
    let hitFacing: 1 | -1 = 1;
    let geometryAt = -Infinity;
    let geometryBox: HTMLElement | null = null;
    let cachedTrack: RunnerTrack | null = null;
    let cachedObstacle: Obstacle | null = null;
    const coins: LiveCoin[] = [];
    let learned = false;
    const starEls = Array.from({ length: STAR_COUNT }, () => {
      const el = document.createElement("div");
      el.className = "absolute top-0 left-0";
      el.style.width = `${STAR_SIZE}px`;
      el.style.height = `${STAR_SIZE}px`;
      el.style.opacity = "0";
      el.style.filter = "drop-shadow(0 1px 0 rgba(0,0,0,0.45))";
      el.style.transform =
        "translate3d(var(--star-x, -64px), var(--star-y, -64px), 0)";
      el.innerHTML = STAR_SVG;
      starLayer.append(el);
      return el;
    });
    // A jump's rocket smoke, in the same effects layer as the stars.
    const puffEls = Array.from({ length: PUFF_COUNT }, () => {
      const el = document.createElement("div");
      el.className = "absolute top-0 left-0";
      el.dataset.puff = "";
      el.style.width = `${PUFF_SIZE}px`;
      el.style.height = `${PUFF_SIZE}px`;
      el.style.opacity = "0";
      el.style.transform =
        "translate3d(var(--puff-x, -64px), var(--puff-y, -64px), 0) scale(var(--puff-scale, 1))";
      el.innerHTML = PUFF_SVG;
      starLayer.append(el);
      return el;
    });
    let airborne = false;
    let takeoffAt = -Infinity;
    let takeoffX = 0;
    /**
     * Where Kai's feet are this frame, from the game or the run: the frame they
     * leave the ledge starts a puff of smoke at the spot (`takeoffPuffs`), which
     * stays behind on the ledge while he climbs, as a rocket's would.
     */
    const placePuffs = (boxLeft: number, boxTop: number, x: number, up: boolean, now: number) => {
      if (up && !airborne) {
        takeoffAt = now;
        takeoffX = x;
      }
      airborne = up;
      const poses = takeoffPuffs(now - takeoffAt);
      for (let i = 0; i < puffEls.length; i++) {
        const el = puffEls[i];
        const puff = poses[i];
        if (!puff) {
          el.style.opacity = "0";
          continue;
        }
        el.style.setProperty("--puff-x", `${Math.round(boxLeft + takeoffX + puff.dx - PUFF_SIZE / 2)}px`);
        el.style.setProperty("--puff-y", `${Math.round(boxTop + puff.dy - PUFF_SIZE)}px`);
        el.style.setProperty("--puff-scale", String(puff.scale));
        el.style.opacity = String(puff.opacity);
      }
    };

    // Not `visibility: hidden`: the sprites' looping CSS animations would
    // keep running behind it.
    const showLayer = (shown: boolean) => {
      layer.style.display = shown ? "" : "none";
    };
    showLayer(false);

    /** Where Kai's frame starts: centred on `x`, his feet (not the frame's empty bottom) on the rim. */
    const spriteLeft = (boxLeft: number, x: number) => boxLeft + x - RUNNER_WIDTH / 2;
    const spriteTop = (boxTop: number, y: number) => boxTop - RUNNER_SIZE - y + 1 + RUNNER_FOOT;

    const placeSprite = (
      boxLeft: number,
      boxTop: number,
      x: number,
      y: number,
      shakeX = 0,
      shakeY = 0,
    ) => {
      sprite.style.setProperty(
        "--runner-x",
        `${Math.round(spriteLeft(boxLeft, x) + shakeX)}px`,
      );
      sprite.style.setProperty(
        "--runner-y",
        `${Math.round(spriteTop(boxTop, y) + shakeY)}px`,
      );
      sprite.style.setProperty("--runner-clip", `${spriteClipBottom(y)}px`);
    };

    // Kai's frame: which animation, since when, and the position last drawn,
    // so the element is only written when the frame changes.
    let kaiAnimation: KaiAnimation | null = null;
    let kaiSince = 0;
    let kaiPosition = "";
    /** Shows the frame of `state`'s animation for `now`. */
    const showKai = (state: RunnerState, now: number) => {
      const animation = runnerAnimation(state);
      if (animation !== kaiAnimation) {
        kaiAnimation = animation;
        kaiSince = now;
        kai.dataset.kaiAnimation = animation;
      }
      const index = frameIndex(animation, now - kaiSince);
      const position = kaiBackgroundPosition(frameRect(animation, index));
      if (position === kaiPosition) return;
      kaiPosition = position;
      kai.style.backgroundPosition = position;
    };

    const hideStars = () => {
      for (const el of starEls) el.style.opacity = "0";
    };

    const placeStars = (
      boxLeft: number,
      boxTop: number,
      x: number,
      y: number,
      elapsed: number,
      shakeX = 0,
      shakeY = 0,
    ) => {
      const left = spriteLeft(boxLeft, x) + shakeX;
      const top = spriteTop(boxTop, y) + shakeY;
      const poses = stunStars(elapsed);
      for (let i = 0; i < starEls.length; i++) {
        const el = starEls[i];
        const star = poses[i];
        if (!star) {
          el.style.opacity = "0";
          continue;
        }
        el.style.setProperty(
          "--star-x",
          `${Math.round(left + star.dx)}px`,
        );
        el.style.setProperty(
          "--star-y",
          `${Math.round(top + star.dy)}px`,
        );
        el.style.opacity = String(star.opacity);
      }
    };

    const endStun = () => {
      stunning = false;
      sprite.classList.remove("mascot-stunned");
      hideStars();
    };

    const clearCoins = () => {
      for (const coin of coins) coin.el.remove();
      coins.length = 0;
    };

    // The jump game (`runnerGame.ts`): null while the mascot just runs.
    let game: RunnerGame | null = null;
    let best = 0;
    const pieces = new Map<number, HTMLDivElement>();

    const clearPieces = () => {
      for (const el of pieces.values()) el.remove();
      pieces.clear();
    };

    /** Draws the game's bugs and coins, adding and dropping elements as they come and go. */
    const drawPieces = (track: RunnerTrack, current: RunnerGame) => {
      const seen = new Set<number>();
      for (const bug of current.bugs) {
        seen.add(bug.id);
        let el = pieces.get(bug.id);
        if (!el) {
          el = document.createElement("div");
          el.className = "absolute top-0 left-0";
          el.style.filter = "drop-shadow(0 1px 0 rgba(0,0,0,0.45))";
          el.innerHTML = bugSvg(bug.kind, bug.size);
          coinLayer.append(el);
          pieces.set(bug.id, el);
        }
        el.style.transform = `translate3d(${Math.round(track.left + bug.x)}px, ${Math.round(track.top - bug.size + 1)}px, 0)`;
      }
      for (const coin of current.pickups) {
        if (coin.taken) continue;
        seen.add(coin.id);
        let el = pieces.get(coin.id);
        if (!el) {
          el = document.createElement("div");
          el.className = "absolute top-0 left-0";
          el.style.filter = "drop-shadow(0 1px 0 rgba(0,0,0,0.45))";
          el.innerHTML = COIN_SVG;
          coinLayer.append(el);
          pieces.set(coin.id, el);
        }
        el.style.transform = `translate3d(${Math.round(track.left + coin.x - COIN_SIZE / 2)}px, ${Math.round(track.top - coin.height - COIN_SIZE / 2)}px, 0)`;
      }
      for (const [id, el] of pieces) {
        if (seen.has(id)) continue;
        el.remove();
        pieces.delete(id);
      }
    };

    let hudText = "";
    /** The score as an arcade counter in pixel letters; redrawn only when it changes. */
    const showHud = (track: RunnerTrack, text: string | null, dim = false) => {
      hud.style.display = text ? "" : "none";
      if (!text) return;
      if (text !== hudText) {
        hudText = text;
        hud.dataset.text = text;
        hud.innerHTML = pixelTextSvg(text);
      }
      hud.style.opacity = dim ? "0.3" : "";
      // Exactly where the hint sits (`placeHint`): just above the input box, at its right end.
      hud.style.transform = `translate3d(${Math.round(track.left + track.width - RUNNER_INSET)}px, ${Math.round(hintTopPx(track.top))}px, 0) translateX(-100%)`;
    };

    // A phone has no Space: the hint there says to tap the mascot.
    const touch = window.matchMedia("(pointer: coarse)").matches;
    hint.innerHTML = pixelTextSvg(touch ? HINT_TAP : HINT_KEYS);
    hint.setAttribute("aria-label", touch ? HINT_TAP_LABEL : HINT_KEYS_LABEL);
    liveRunners.push(layer);
    const front = () => frontRunner() === layer;

    /** The invisible tap target, always just around the mascot. */
    const placeTap = (left: number, top: number, width: number, height: number) => {
      tap.style.display = "";
      tap.style.left = `${Math.round(left)}px`;
      tap.style.top = `${Math.round(top)}px`;
      tap.style.width = `${Math.round(width)}px`;
      tap.style.height = `${Math.round(height)}px`;
    };
    const hideTap = () => {
      tap.style.display = "none";
    };

    /** "SPACE TO PLAY" over the ledge's right end, while Space would start the game here. */
    const placeHint = (track: RunnerTrack | null) => {
      const box = boxRef.current;
      const shown = track && box && (touch || keysForGame(document.activeElement ?? document.body, box, front()));
      hint.style.display = shown ? "" : "none";
      if (!shown) return;
      hint.style.transform = `translate3d(${Math.round(track.left + track.width - RUNNER_INSET)}px, ${Math.round(hintTopPx(track.top))}px, 0) translateX(-100%)`;
    };

    const setPlaying = (on: boolean) => {
      layer.dataset.playing = on ? "true" : "false";
      if (on) hint.style.display = "none";
    };

    const startGame = () => {
      const track = cachedTrack;
      if (!track || track.width <= 0) return;
      clearCoins();
      clearPieces();
      endStun();
      best = loadBest();
      game = newGame(track.width);
      setPlaying(true);
    };

    /** Back to the plain run, from where the mascot stood; a run in progress still counts for the best. */
    const stopGame = () => {
      if (!game) return;
      if (!game.over) best = saveBest(gameScore(game));
      along = Math.max(0, game.x - RUNNER_INSET);
      facing = 1;
      game = null;
      setPlaying(false);
      clearPieces();
      endStun();
      hud.style.display = "none";
    };

    const press = () => {
      if (!busyRef.current || exiting || finished) return;
      if (!game) startGame();
      else if (game.over) {
        if (canRestart(game)) startGame();
      } else jump(game);
    };

    // A tap on the mascot starts, a tap above the box jumps. Focus stays where it was (the chat box).
    const onTap = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      press();
    };
    // Window-wide and first in line, so the chat box never sees a Space that was a jump.
    const onKey = (event: KeyboardEvent) => {
      const box = boxRef.current;
      if (!box || !busyRef.current || !enabledRef.current || exiting || finished) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      const ours = keysForGame(event.target, box, front());
      if (game) {
        if (ours && (event.key === " " || event.key === "ArrowUp")) {
          event.preventDefault();
          event.stopPropagation();
          press();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          stopGame();
        } else if (!ours || event.key.length === 1) {
          // Typing a message, or a key meant elsewhere: the game steps aside and the key goes through.
          stopGame();
        }
        return;
      }
      if (ours && event.key === " " && !event.repeat) {
        event.preventDefault();
        event.stopPropagation();
        startGame();
      }
    };
    // Text going into the chat box ends the game, as a typed letter does on a
    // desktop (`onKey`). A phone's keyboard reports its keys as "Unidentified",
    // so there the game went on while the owner typed (2026-10-24); the box's
    // own input event is what every keyboard sends.
    const onInput = (event: Event) => {
      const box = boxRef.current;
      if (game && box && event.target instanceof Node && box.contains(event.target)) stopGame();
    };
    tap.addEventListener("pointerdown", onTap);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("input", onInput, true);
    setPlaying(false);

    /** One frame of the game: Kai stands at his spot and the bugs come to him. */
    const playFrame = (current: RunnerGame, dt: number, track: RunnerTrack, now: number) => {
      current.x = standX(track.width);
      const step = stepGame(current, dt, track.width);
      if (step.crashed) {
        best = saveBest(gameScore(current));
        sprite.classList.add("mascot-stunned");
      }
      const score = gameScore(current);
      let shake = { x: 0, y: 0 };
      if (current.over && !stunDone(current.overForMs)) {
        shake = stunShake(current.overForMs);
        placeStars(track.left, track.top, current.x, current.y, current.overForMs, shake.x, shake.y);
      } else {
        sprite.classList.remove("mascot-stunned");
        hideStars();
      }
      drawPieces(track, current);
      placeSprite(track.left, track.top, current.x, current.y, shake.x, shake.y);
      placePuffs(track.left, track.top, current.x, current.y > 0.5, now);
      // Sad from the crash until a jump starts the next game.
      showKai({ exiting: false, hurt: current.over, airborne: current.y > 0.5, facing: 1, still: false }, now);
      // Only around the pet, as while it just runs: a tap on it jumps, and
      // everything else — the transcript above the box — stays clickable and
      // scrollable. A strip the box's width and the jump's height used to sit
      // over the terminal's bottom and take every click and scroll (2026-10-22).
      placeTap(
        track.left + current.x - mascotTapPx() / 2,
        track.top - current.y - RUNNER_SIZE / 2 - mascotTapPx() / 2,
        mascotTapPx(),
        mascotTapPx(),
      );
      // An arcade counter: "HI 00085 00051", or just the score before there is a best.
      // A finished game's score blinks until the next jump starts another.
      const high = Math.max(best, score);
      showHud(
        track,
        best > 0 ? `HI ${counter(high)} ${counter(score)}` : counter(score),
        current.over && Math.floor(current.overForMs / BLINK_MS) % 2 === 1,
      );
    };

    const apply = (now: number) => {
      const dt = Math.min(now - last, 48);
      last = now;

      const box = boxRef.current;
      if (!enabledRef.current) {
        stopGame();
        showLayer(false);
        endStun();
        if (!busyRef.current && !finished) {
          finished = true;
          clearCoins();
          onExitedRef.current();
        }
        // A pane in a background tab is disabled and stops re-rendering, so
        // `busy` can't change until the tab is shown. Draw no frames until
        // a prop does.
        parked = true;
        return;
      }
      if (!box || document.hidden) {
        showLayer(false);
        return;
      }

      // Reading layout every animation frame forces WebKit to flush changes
      // when a new transcript block arrives. The runner can animate from the
      // last measured track while geometry is refreshed at a lower rate.
      if (box !== geometryBox || now - geometryAt >= GEOMETRY_SAMPLE_MS) {
        const shell = box.closest("[data-composer]");
        const review = shell?.querySelector("[data-session-review]");
        const queue = shell?.querySelector("[data-message-queue-card]");
        const ledge = review ?? queue;
        cachedTrack = runnerTrack(
          box.getBoundingClientRect(),
          ledge?.getBoundingClientRect() ?? null,
        );
        const pane = box.closest("[data-session-drop]");
        const button = pane?.querySelector("[data-jump-to-bottom]");
        cachedObstacle = obstacleFromRects(
          {
            left: cachedTrack.left,
            right: cachedTrack.left + cachedTrack.width,
            top: cachedTrack.top,
            bottom: cachedTrack.top + 8,
            width: cachedTrack.width,
          },
          button?.getBoundingClientRect() ?? null,
        );
        geometryBox = box;
        geometryAt = now;
      }
      const track = cachedTrack;
      if (!track) return;
      if (track.width <= 0) {
        showLayer(false);
        return;
      }
      showLayer(true);

      const insetTrack = Math.max(0, track.width - RUNNER_INSET * 2);
      if (prevWidth > 0 && prevWidth !== track.width) {
        const prevInset = Math.max(0, prevWidth - RUNNER_INSET * 2);
        along = scaleTrackX(along, prevInset, insetTrack);
        hitAlong = scaleTrackX(hitAlong, prevInset, insetTrack);
        frozenX = scaleTrackX(frozenX, prevWidth, track.width);
        for (const coin of coins) {
          coin.x = scaleTrackX(coin.x, prevWidth, track.width);
        }
      }
      prevWidth = track.width;

      if (game) {
        // A lost game nobody restarts goes back to the plain run after a
        // while, instead of waiting on the game-over screen for the rest of
        // the turn (the owner, 2026-10-24).
        if (game.over && game.overForMs >= GAME_OVER_IDLE_MS) stopGame();
      }
      if (game) {
        if (busyRef.current) {
          playFrame(game, dt, track, now);
          return;
        }
        // The turn is over: the game ends with it, and the mascot hops away as always.
        stopGame();
      }

      if (busyRef.current) {
        if (exiting) {
          exiting = false;
          learned = false;
          endStun();
        }
        finished = false;
        if (!stunning) {
          const stepped = stepAlong(along, facing, dt, insetTrack);
          along = stepped.along;
          facing = stepped.facing;
        }
      } else if (!exiting && !finished) {
        exiting = true;
        exitAt = now;
        hideTap();
        placeHint(null);
        endStun();
        frozenX = poseAt(along, facing, track.width, null, []).x;
        for (const coin of coins) {
          if (coin.collectedAt == null) coin.collectedAt = now;
        }
      }

      if (exiting) {
        const t = Math.min(1, (now - exitAt) / EXIT_MS);
        const y = exitJumpY(t);
        placeSprite(track.left, track.top, frozenX, y);
        showKai({ exiting: true, hurt: false, airborne: y > 0.5, facing: 1, still: false }, now);
        for (const coin of [...coins]) {
          const pop = Math.min(1, (now - (coin.collectedAt ?? now)) / COLLECT_POP_MS);
          coin.el.style.opacity = String(1 - pop);
          if (pop >= 1) {
            coin.el.remove();
            coins.splice(coins.indexOf(coin), 1);
          }
        }
        if (t >= 1 && !finished) {
          finished = true;
          clearCoins();
          onExitedRef.current();
        }
        return;
      }

      const obstacle = cachedObstacle;
      if (stunning) {
        along = recoilAlong(hitAlong, hitFacing, now - stunAt, insetTrack);
        facing = hitFacing;
        if (stunDone(now - stunAt)) {
          learned = true;
          endStun();
        }
      }

      for (const coin of coins) {
        if (
          coin.collectedAt == null &&
          (coin.x < RUNNER_INSET || coin.x > track.width - RUNNER_INSET)
        ) {
          coin.collectedAt = now;
        }
      }
      // Keep grabbed coins in the pose so the hop finishes instead of snapping
      // back to the rim the frame they are collected. Skip the chevron hop
      // until the mascot has bonked it once this turn.
      const pose = poseAt(
        along,
        facing,
        track.width,
        learned ? obstacle : null,
        stunning ? [] : coins,
      );
      if (
        !stunning &&
        hitsChevron(pose.x, pose.y, pose.facing, obstacle, learned)
      ) {
        stunning = true;
        stunAt = now;
        hitAlong = along;
        hitFacing = facing;
        sprite.classList.add("mascot-stunned");
      }
      const shake = stunning ? stunShake(now - stunAt) : { x: 0, y: 0 };
      if (stunning) {
        placeStars(
          track.left,
          track.top,
          pose.x,
          pose.y,
          now - stunAt,
          shake.x,
          shake.y,
        );
      } else {
        hideStars();
      }
      const hasLive = coins.some((coin) => coin.collectedAt == null);

      if (!stunning && !hasLive && now >= nextCoinAt) {
        const x = pickCoinX(track.width, pose.x, obstacle);
        if (x != null) {
          const el = document.createElement("div");
          el.className = "absolute top-0 left-0";
          el.style.width = `${COIN_SIZE}px`;
          el.style.height = `${COIN_SIZE}px`;
          el.style.transform =
            "translate3d(var(--coin-x, -64px), var(--coin-y, -64px), 0)";
          el.style.filter = "drop-shadow(0 1px 0 rgba(0,0,0,0.45))";
          el.innerHTML = COIN_SVG;
          coinLayer.append(el);
          coins.push({
            id: ++coinId,
            x,
            height: COIN_HOVER,
            el,
            collectedAt: null,
          });
        } else {
          nextCoinAt = now + 2000;
        }
      }

      for (const coin of [...coins]) {
        if (
          !stunning &&
          coin.collectedAt == null &&
          coinCollected(pose, coin)
        ) {
          coin.collectedAt = now;
          nextCoinAt = now + nextCoinDelay(false);
        }

        const bob =
          coin.collectedAt == null ? Math.sin(now / 180) * 2 : 0;
        const pop =
          coin.collectedAt == null
            ? 0
            : Math.min(1, (now - coin.collectedAt) / COLLECT_POP_MS);
        coin.el.style.setProperty(
          "--coin-x",
          `${Math.round(track.left + coin.x - COIN_SIZE / 2)}px`,
        );
        coin.el.style.setProperty(
          "--coin-y",
          `${Math.round(track.top - coin.height - COIN_SIZE / 2 - bob - COLLECT_POP_PX * pop)}px`,
        );
        coin.el.style.opacity = String(1 - pop);
        if (pop >= 1) coin.el.remove();
        if (pop >= 1 && jumpHeight(pose.x, null, [coin]) <= 0.5) {
          coins.splice(coins.indexOf(coin), 1);
        }
      }

      placeSprite(track.left, track.top, pose.x, pose.y, shake.x, shake.y);
      placePuffs(track.left, track.top, pose.x, pose.airborne, now);
      showKai(
        { exiting: false, hurt: stunning, airborne: pose.airborne, facing: pose.facing, still: false },
        now,
      );
      // On a touch screen, around the sprite's centre so a tap on the mascot
      // starts the game. Not with a mouse: Space starts it there, and the
      // target would take clicks meant for what the mascot runs over.
      if (touch) {
        placeTap(
          track.left + pose.x - mascotTapPx() / 2,
          track.top - pose.y - RUNNER_SIZE / 2 - mascotTapPx() / 2,
          mascotTapPx(),
          mascotTapPx(),
        );
      } else hideTap();
      placeHint(track);
    };

    apply(last);
    const tick = (now: number) => {
      apply(now);
      if (!parked) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    wakeRef.current = () => {
      if (!parked) return;
      parked = false;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    return () => {
      cancelAnimationFrame(raf);
      tap.removeEventListener("pointerdown", onTap);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("input", onInput, true);
      liveRunners.splice(liveRunners.indexOf(layer), 1);
      stopGame();
      clearCoins();
      showLayer(false);
    };
  }, [boxRef, host]);

  useEffect(() => wakeRef.current(), [busy, enabled]);

  if (!host) return null;
  return createPortal(
    <div
      ref={layerRef}
      data-composer-runner=""
      className="pointer-events-none fixed inset-0 z-40 overflow-visible"
      style={{ display: "none" }}
    >
      <div ref={coinsRef} aria-hidden className="absolute inset-0" />
      <div
        ref={tapRef}
        aria-hidden
        className="pointer-events-auto absolute top-0 left-0 cursor-pointer touch-none"
        style={{ display: "none" }}
      />
      <div
        ref={hintRef}
        role="note"
        className="absolute top-0 left-0 text-content/35"
        style={{ display: "none" }}
      />
      <div
        ref={hudRef}
        aria-hidden
        className="absolute top-0 left-0 text-content/70 drop-shadow-[0_1px_0_rgba(0,0,0,0.45)]"
        style={{ display: "none" }}
      />
      <div
        ref={spriteRef}
        aria-hidden
        className="absolute top-0 left-0 origin-bottom drop-shadow-[0_1px_0_rgba(0,0,0,0.45)] will-change-transform"
        style={{
          width: RUNNER_WIDTH,
          height: RUNNER_SIZE,
          transform: "translate3d(var(--runner-x, -64px), var(--runner-y, -64px), 0)",
          clipPath: "inset(0 0 var(--runner-clip, 0px) 0)",
        }}
      >
        {/* The picked pet (Ravi by default); `showKai` above picks the animation and steps the frames. */}
        <div ref={kaiRef} className="size-full" style={petSheetStyle(pet)} />
      </div>
      <div ref={starsRef} aria-hidden className="absolute inset-0" />
    </div>,
    host,
  );
}

/**
 * Where the runner's layer lives: in the app shell (`App.tsx`, marked
 * `data-app-shell`), beside the phone's side menu, its scrims and the footer.
 * The shell is `isolate`, so it is the stacking context all of those are
 * layered in, and only a layer inside it can sit under them: on <body>, and
 * then in `#root` around the shell, the runner's z-index was compared with
 * the shell as a whole (z-index auto) and Kai drew over the side menu at any
 * value above 0 (the owner, 2026-10-24 and 2026-10-25). Inside, its z-40, or
 * 20 on a phone (`app/mobile/phone.css`), ranks it under the footer (30), the
 * scrims (40, 49) and the drawer (50), and over the transcript; popovers,
 * dialogs and toasts portal to <body> (`shared/lib/layers.ts`), over the
 * whole app. Outside the app (tests, other windows) it is `#root` or <body>.
 */
export function runnerHost(): HTMLElement {
  return (
    document.querySelector<HTMLElement>("[data-app-shell]") ??
    document.getElementById("root") ??
    document.body
  );
}
