// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The dot field an explanation's scenes are drawn in: one canvas of dots that re-forms from one scene to the next,
 * the dots a new scene shares with the old one staying put, the rest flying to their new places (a spring) and
 * the ones left over scattering and fading. A scene paints a mask on an offscreen canvas (`art/scenes.ts`
 * paintScene): its dim paint gives the theme's quiet dots, its hot paint the accent ones. The pointer pushes the
 * dots aside. With reduced motion a scene is drawn at once, without the flight.
 *
 * Ported from the owner's website (incord-website `src/components/home/session-stops.tsx` createField, which its
 * spoken decks play in), with the colours read from this app's theme (`--color-content`, `--color-accent`) at
 * each scene, so a theme change shows at the next one. Used by `ExplainDeck.tsx`.
 */

export type View = { w: number; h: number };
/** The scenes' own space: every drawing is placed on a 640 by 440 canvas. */
export const FULL_VIEW: View = { w: 640, h: 440 };

/** Fine enough that a face, a laptop or a file reads as what it is. */
const DOT_STEP = 4;
const DOT_SIZE = 2.1;
const DIM_ALPHA = 0.55;
const REPEL_RADIUS = 90;
const REPEL_FORCE = 8;
const SPRING = 0.07;
const DAMPING = 0.8;
const POOL = 11000;
/** The colour a pulse travels in, over the accent. */
const PULSE_ALPHA = 1;

export type Paint = (c: CanvasRenderingContext2D) => void;
export type FieldScene = {
  /** Unique per mask: the sample is kept under it. */
  id: string;
  paint: Paint;
  /** Light travelling along these segments. */
  pulses?: [number, number, number, number][];
};

type Mask = { x: Float32Array; y: Float32Array; hot: Uint8Array; n: number };

/** One number for a place on the grid, to tell whether two scenes share it. */
const cellOf = (x: number, y: number) => Math.round(x) * FULL_VIEW.w + Math.round(y);

function sampleMask(paint: Paint): Mask | null {
  const off = document.createElement("canvas");
  off.width = FULL_VIEW.w;
  off.height = FULL_VIEW.h;
  const o = off.getContext("2d", { willReadFrequently: true });
  if (!o) return null;
  paint(o);
  const data = o.getImageData(0, 0, FULL_VIEW.w, FULL_VIEW.h).data;
  const pts: [number, number, number][] = [];
  for (let py = DOT_STEP / 2; py < FULL_VIEW.h; py += DOT_STEP) {
    for (let px = DOT_STEP / 2; px < FULL_VIEW.w; px += DOT_STEP) {
      const p = (Math.floor(py) * FULL_VIEW.w + Math.floor(px)) * 4;
      if (data[p + 3] > 128) pts.push([px, py, data[p] > 200 ? 1 : 0]);
    }
  }
  // Shuffled so that a change of scene sends dots across the figure, not along it.
  for (let i = pts.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pts[i], pts[j]] = [pts[j], pts[i]];
  }
  const n = Math.min(pts.length, POOL);
  const m: Mask = { x: new Float32Array(n), y: new Float32Array(n), hot: new Uint8Array(n), n };
  for (let i = 0; i < n; i++) [m.x[i], m.y[i], m.hot[i]] = pts[i];
  return m;
}

/** The theme's two dot colours, read from the page's CSS at the time of asking. */
function themeColours(): { dim: string; accent: string } {
  const style = getComputedStyle(document.documentElement);
  return {
    dim: style.getPropertyValue("--color-content").trim() || "#8a8a8a",
    accent: style.getPropertyValue("--color-accent").trim() || "#d97757",
  };
}

/** The dot field on one canvas. Created once per card; driven through `show`. Null where there is no 2D canvas. */
export function createField(canvas: HTMLCanvasElement, host: HTMLElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  let colours = themeColours();

  const x = new Float32Array(POOL), y = new Float32Array(POOL);
  const vx = new Float32Array(POOL), vy = new Float32Array(POOL);
  const tx = new Float32Array(POOL), ty = new Float32Array(POOL);
  const a = new Float32Array(POOL), ta = new Float32Array(POOL);
  const hot = new Uint8Array(POOL);
  const masks = new Map<string, Mask | null>();

  let scene: FieldScene | null = null;
  let k = 1;
  // Without IntersectionObserver (a test page) the field counts as on screen.
  let visible = typeof IntersectionObserver === "undefined";
  let raf = 0;
  let lastStep = 0;
  let mx = -1e4, my = -1e4;

  const place = (next: FieldScene, snap: boolean) => {
    if (!masks.has(next.id)) masks.set(next.id, sampleMask(next.paint));
    const mask = masks.get(next.id);
    if (!mask) return;

    // A dot whose place is in the new scene too stays there, so only what changes moves.
    const placeAt = new Map<number, number>();
    for (let m = 0; m < mask.n; m++) placeAt.set(cellOf(mask.x[m], mask.y[m]), m);
    const taken = new Uint8Array(mask.n);
    const staying = new Uint8Array(POOL);
    for (let i = 0; i < POOL; i++) {
      if (ta[i] !== 1) continue;
      const m = placeAt.get(cellOf(tx[i], ty[i]));
      if (m === undefined || taken[m]) continue;
      taken[m] = 1;
      staying[i] = 1;
      hot[i] = mask.hot[m];
    }

    // Every other place goes to a dot on the move, then to one coming back to life.
    let free = 0;
    const assign = (i: number) => {
      while (free < mask.n && taken[free]) free++;
      if (free === mask.n) return false;
      if (ta[i] === 0 && !snap) {
        x[i] = mask.x[free] + (Math.random() - 0.5) * 30;
        y[i] = mask.y[free] + (Math.random() - 0.5) * 30;
        vx[i] = vy[i] = 0;
      }
      tx[i] = mask.x[free];
      ty[i] = mask.y[free];
      hot[i] = mask.hot[free];
      ta[i] = 1;
      taken[free] = 1;
      return true;
    };
    for (let i = 0; i < POOL; i++) {
      if (ta[i] !== 1 || staying[i]) continue;
      if (assign(i)) staying[i] = 1;
      else {
        // No place left for it: it scatters and fades.
        if (!snap) {
          vx[i] += (Math.random() - 0.5) * 14;
          vy[i] += (Math.random() - 0.5) * 14;
        }
        ta[i] = 0;
      }
    }
    for (let i = 0; i < POOL; i++) {
      if (ta[i] === 0 && !staying[i] && assign(i)) staying[i] = 1;
    }
    if (snap) {
      for (let i = 0; i < POOL; i++) {
        x[i] = tx[i];
        y[i] = ty[i];
        a[i] = ta[i];
      }
    }
  };

  const step = () => {
    const r2 = REPEL_RADIUS * REPEL_RADIUS;
    for (let i = 0; i < POOL; i++) {
      if (ta[i] === 0 && a[i] < 0.01) continue;
      let ax = 0, ay = 0;
      if (ta[i] === 1) {
        ax = (tx[i] - x[i]) * SPRING;
        ay = (ty[i] - y[i]) * SPRING;
        const dx = x[i] - mx, dy = y[i] - my, d2 = dx * dx + dy * dy;
        if (d2 < r2 && d2 > 0.01) {
          const dist = Math.sqrt(d2);
          const f = (1 - dist / REPEL_RADIUS) * REPEL_FORCE;
          ax += (dx / dist) * f;
          ay += (dy / dist) * f;
        }
      }
      vx[i] = (vx[i] + ax) * DAMPING;
      vy[i] = (vy[i] + ay) * DAMPING;
      x[i] += vx[i];
      y[i] += vy[i];
      a[i] += (ta[i] - a[i]) * (ta[i] === 1 ? 0.12 : 0.07);
    }
  };

  const draw = (now: number) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const d = DOT_SIZE * k;
    for (let i = 0; i < POOL; i++) {
      if (a[i] < 0.01) continue;
      const lit = hot[i] === 1;
      ctx.fillStyle = lit ? colours.accent : colours.dim;
      ctx.globalAlpha = a[i] * (lit ? 0.95 : DIM_ALPHA);
      ctx.fillRect(x[i] * k - d / 2, y[i] * k - d / 2, d, d);
    }
    if (scene?.pulses && !reduced) {
      ctx.fillStyle = colours.accent;
      ctx.globalAlpha = PULSE_ALPHA;
      scene.pulses.forEach(([x1, y1, x2, y2], s) => {
        for (let p = 0; p < 2; p++) {
          const t = (now / 1500 + s * 0.31 + p * 0.5) % 1;
          ctx.fillRect((x1 + (x2 - x1) * t) * k - d, (y1 + (y2 - y1) * t) * k - d, d * 2, d * 2);
        }
      });
    }
    ctx.globalAlpha = 1;
  };

  const loop = (now: number) => {
    raf = 0;
    if (!visible) return;
    // A fixed 60 steps a second, so a 120 Hz screen does not run the springs at double speed.
    let budget = Math.min(3, Math.floor((now - lastStep) / (1000 / 60)));
    if (budget > 0) lastStep = now;
    while (budget-- > 0) step();
    draw(now);
    raf = requestAnimationFrame(loop);
  };

  const start = () => {
    if (reduced) {
      draw(performance.now());
      return;
    }
    if (!raf) {
      lastStep = performance.now();
      raf = requestAnimationFrame(loop);
    }
  };

  const resize = () => {
    const w = host.clientWidth;
    if (!w) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(((w * FULL_VIEW.h) / FULL_VIEW.w) * dpr);
    k = (w * dpr) / FULL_VIEW.w;
    if (visible) draw(performance.now());
  };

  const onMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    const s = r.width / FULL_VIEW.w;
    mx = (e.clientX - r.left) / s;
    my = (e.clientY - r.top) / s;
  };
  const onLeave = () => {
    mx = my = -1e4;
  };

  const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
  ro?.observe(host);
  // Masks are sampled only once the card is on screen, so a card scrolled away in a long chat costs nothing.
  const io =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(([e]) => {
          const was = visible;
          visible = e.isIntersecting;
          if (visible && !was) {
            resize();
            if (scene) place(scene, reduced);
            start();
          } else if (!visible) {
            cancelAnimationFrame(raf);
            raf = 0;
          }
        });
  io?.observe(host);
  if (!reduced) {
    host.addEventListener("pointermove", onMove);
    host.addEventListener("pointerleave", onLeave);
  }
  resize();

  return {
    /** Re-forms the dots into `next`. */
    show(next: FieldScene) {
      scene = next;
      colours = themeColours();
      if (!visible) return;
      place(next, reduced);
      start();
    },
    destroy() {
      cancelAnimationFrame(raf);
      visible = false;
      ro?.disconnect();
      io?.disconnect();
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
    },
  };
}
