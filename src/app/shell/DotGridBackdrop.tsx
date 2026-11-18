// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { loadBackgroundDots, subscribeBackgroundDots } from "../../features/settings/model/appearance";
import {
  DOT_REGION_TILES,
  DOT_PITCH,
  DOT_SIZE,
  dotGridLayout,
  dotHome,
  dotMask,
  dotRegionAt,
  settleOutside,
  stepDotGrid,
  type DotGrid,
  type DotRegion,
} from "../model/dotGrid";

/** A dot's opacity at rest (the CSS layer's 5% in styles/index.css), and under the pointer. */
const REST_ALPHA = 0.05;
const LIT_ALPHA = 0.6;
/** How much a lit dot grows. */
const SWELL = 1.4;
/** The longest step one frame takes, so a stalled tab doesn't fling the dots. */
const MAX_STEP_S = 1 / 30;
/** The block drawn around the pointer, in CSS px. */
const REGION_PX = DOT_REGION_TILES * DOT_PITCH;

/** The dot tile is the same at every window size; only where it starts changes. */
const MASK = dotMask(dotGridLayout(1, 1));
const BACKDROP_STYLE = {
  "--dot-grid-tile": MASK.image,
  "--dot-grid-pitch": `${MASK.size}px`,
  "--dot-hole-size": `${REGION_PX}px`,
} as CSSProperties;
const CANVAS_STYLE: CSSProperties = { width: REGION_PX, height: REGION_PX };

/**
 * The dot grid across the whole window, in the accent colour (the first child
 * of the app shell in App.tsx; styled by `.dot-grid-backdrop` and
 * `.dot-grid-pointer` in styles/index.css). It is a background, behind every
 * panel, showing through the translucent ones, and takes no pointer events:
 * it follows the pointer from the window's own `pointermove`.
 *
 * The resting dots are a CSS mask on a full-window div. No canvas covers the
 * whole window: a full-window canvas there hid the window's native glass
 * after a fresh load. The dots near the pointer spring away and brighten
 * (model/dotGrid.ts) on a small canvas over a block of whole tiles around
 * the pointer, and the div's mask has a hole of exactly that block, so no
 * dot is drawn twice. Once every dot settles the canvas is hidden, the hole
 * closes and drawing stops; drawing also stops while the window is hidden.
 *
 * Settings › Appearance › Background dots picks Off (nothing rendered),
 * Still (only the CSS dots: no canvas, no pointer listening) or Moving, and
 * applies at once. Reduced motion shows Moving as Still.
 */
/**
 * What the dots never react under: controls, the title bar and tabs, the
 * project rail, the usage footer and the message box.
 */
const HOVER_IGNORED = [
  "button",
  "a[href]",
  "input",
  "textarea",
  "select",
  "summary",
  "label",
  "[contenteditable='true']",
  "[role='button']",
  "[role='tab']",
  "[role='tablist']",
  "[role='menu']",
  "[role='menuitem']",
  "[role='option']",
  "[role='switch']",
  "[role='checkbox']",
  "[data-tauri-drag-region]",
  "[data-usage-footer]",
  "[data-composer]",
  "nav",
  "header",
].join(", ");

export function DotGridBackdrop() {
  const backdropRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mode = useSyncExternalStore(subscribeBackgroundDots, loadBackgroundDots);
  const [reducedMotion] = useState(
    () => (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) || false,
  );
  const still = mode !== "moving" || reducedMotion;
  // Where the dots stop: the top of the usage footer (app/shell/UsageFooter.tsx,
  // `data-usage-footer`), which shows the window's bare glass with no dots on it.
  const floorRef = useRef(Number.POSITIVE_INFINITY);

  useLayoutEffect(() => {
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    const measure = () => {
      const footer = document.querySelector<HTMLElement>("[data-usage-footer]");
      floorRef.current = footer ? footer.getBoundingClientRect().top : Number.POSITIVE_INFINITY;
      backdrop.style.bottom = footer ? `${Math.max(0, window.innerHeight - floorRef.current)}px` : "";
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [mode]);

  useLayoutEffect(() => {
    const backdrop = backdropRef.current;
    const canvas = canvasRef.current;
    const ctx = still ? null : canvas?.getContext("2d");
    if (!backdrop || !canvas || !ctx) return;

    let grid: DotGrid = dotGridLayout(1, 1);
    let region: DotRegion | null = null;
    let shown = false;
    let colour = "";
    let pointer: { x: number; y: number } | null = null;
    let raf = 0;
    let last = 0;

    // The accent, as the theme sets it, read through the canvas's own colour.
    const readColour = () => {
      colour = getComputedStyle(canvas).color;
    };

    // The canvas over the block and the hole in the mask: the same square.
    const place = (next: DotRegion) => {
      region = next;
      canvas.style.transform = `translate(${next.x}px, ${next.y}px)`;
      backdrop.style.setProperty("--dot-hole-x", `${next.x}px`);
      backdrop.style.setProperty("--dot-hole-y", `${next.y}px`);
    };
    const show = (on: boolean) => {
      if (shown === on) return;
      shown = on;
      canvas.hidden = !on;
      backdrop.toggleAttribute("data-hole", on);
    };

    // Every dot in the block: the resting ones as the CSS layer draws them, the moving ones pushed and lit.
    const draw = () => {
      if (!region) return;
      const scale = canvas.width / REGION_PX;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(scale, 0, 0, scale, -region.x * scale, -region.y * scale);
      // Nothing below the footer's top edge, as the CSS layer stops there too.
      ctx.save();
      ctx.beginPath();
      ctx.rect(region.x, region.y, REGION_PX, Math.max(0, floorRef.current - region.y));
      ctx.clip();
      ctx.fillStyle = colour;
      ctx.globalAlpha = REST_ALPHA;
      const c1 = Math.min(grid.cols, region.col + region.tiles);
      const r1 = Math.min(grid.rows, region.row + region.tiles);
      for (let r = region.row; r < r1; r++) {
        for (let c = region.col; c < c1; c++) {
          const i = r * grid.cols + c;
          if (grid.moving.has(i)) continue;
          const home = dotHome(grid, i);
          ctx.fillRect(home.x - DOT_SIZE / 2, home.y - DOT_SIZE / 2, DOT_SIZE, DOT_SIZE);
        }
      }
      for (const i of grid.moving) {
        const home = dotHome(grid, i);
        const glow = grid.glow[i]!;
        const size = DOT_SIZE * (1 + SWELL * glow);
        ctx.globalAlpha = REST_ALPHA + (LIT_ALPHA - REST_ALPHA) * glow;
        ctx.fillRect(home.x + grid.x[i]! - size / 2, home.y + grid.y[i]! - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    };

    const frame = (now: number) => {
      const dt = Math.min((now - last) / 1000, MAX_STEP_S);
      last = now;
      // The block follows the pointer; while it is away the block stays where the dots are settling.
      if (pointer) {
        const next = dotRegionAt(grid, pointer);
        if (!region || next.col !== region.col || next.row !== region.row) place(next);
      }
      stepDotGrid(grid, pointer, dt);
      if (region) settleOutside(grid, region);
      const moving = grid.moving.size > 0;
      if (moving) {
        draw();
        show(true);
      } else {
        show(false);
      }
      raf = moving && !document.hidden ? requestAnimationFrame(frame) : 0;
    };
    const wake = () => {
      if (raf || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };

    const layout = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(REGION_PX * ratio);
      canvas.height = Math.round(REGION_PX * ratio);
      grid = dotGridLayout(window.innerWidth, window.innerHeight);
      const mask = dotMask(grid);
      backdrop.style.setProperty("--dot-grid-x", `${mask.x}px`);
      backdrop.style.setProperty("--dot-grid-y", `${mask.y}px`);
      region = null;
      show(false);
      readColour();
      if (pointer) wake();
    };

    // Over a control, a bar or a panel's chrome the dots stay at rest: they answer only the background.
    const onMove = (event: PointerEvent) => {
      const over = event.target instanceof Element ? event.target.closest(HOVER_IGNORED) : null;
      pointer = over ? null : { x: event.clientX, y: event.clientY };
      wake();
    };
    // The pointer leaving the window (no element to go to) lets the dots settle.
    const onOut = (event: PointerEvent) => {
      if (event.relatedTarget) return;
      pointer = null;
      wake();
    };
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        raf = 0;
      } else {
        wake();
      }
    };
    // The theme or accent changing (a class or style on the root) repaints in the new colour.
    const themeWatch = new MutationObserver(() => {
      readColour();
      if (shown) draw();
    });

    layout();
    window.addEventListener("resize", layout);
    document.addEventListener("visibilitychange", onVisibility);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerout", onOut, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", layout);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerout", onOut);
      themeWatch.disconnect();
      // Switched to Still: the CSS dots stay, whole again.
      backdrop.removeAttribute("data-hole");
    };
    // `mode` too: switching from Off mounts new elements to draw on.
  }, [still, mode]);

  if (mode === "off") return null;
  return (
    <>
      <div ref={backdropRef} className="dot-grid-backdrop" style={BACKDROP_STYLE} aria-hidden="true" />
      {still ? null : (
        <canvas ref={canvasRef} className="dot-grid-pointer" style={CANVAS_STYLE} hidden aria-hidden="true" />
      )}
    </>
  );
}
