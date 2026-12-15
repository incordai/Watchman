// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Watchman Live — `hang.live`-accurate Jelly Wobble & Mesh Deformation Engine.
 *
 * Ports `moq-dev/hang.live`'s `room/physics.ts` (`Deform`, `repel`) and
 * `room/gl/deformation.glsl` (`applyDeformation`) to 60fps Canvas 2D so dragging
 * or scroll-zooming any video/screen/Uma tile bends its edges, dark outer
 * border, audio ripple ring, and live video texture like genuine rubber jelly
 * anchored at the cursor grab point (`dragPoint` / `zoomCenter`).
 */

export const ZOOM_FALLOFF_DISTANCE = 0.7;
export const ZOOM_DEFORM_STRENGTH = 0.34;
export const DRAG_FALLOFF_DISTANCE = 0.58;
export const DRAG_STRENGTH = 1.65;

const DRAG_THRESHOLD = 0.45;
const ZOOM_THRESHOLD = 0.04;
const SPRING_STIFFNESS = 0.24;
const SPRING_DAMPING = 0.74;
const ZOOM_DAMPING = 0.78;
const REST_EPSILON = 0.01;

export interface JellyDeformState {
  /** Normalized grab point `(0..1, 0..1)` relative to the tile. */
  dragPointX: number;
  dragPointY: number;
  /** Current jelly displacement velocity (in px), oscillating smoothly back to rest. */
  pullX: number;
  pullY: number;
  /** Spring recoil velocity for bouncy jelly snap-back when released or whipped. */
  recoilX: number;
  recoilY: number;
  /** Zoom bulge/pinch deformation (`> 0` expanding, `< 0` contracting). */
  zoomDeform: number;
  /** Normalized zoom origin `(0..1, 0..1)` under the cursor. */
  zoomCenterX: number;
  zoomCenterY: number;
}

export function createJellyDeform(): JellyDeformState {
  return {
    dragPointX: 0.5,
    dragPointY: 0.5,
    pullX: 0,
    pullY: 0,
    recoilX: 0,
    recoilY: 0,
    zoomDeform: 0,
    zoomCenterX: 0.5,
    zoomCenterY: 0.5,
  };
}

/** Feeds live pointer drag delta into the tile's jelly pull vector. */
export function impulseJellyDrag(
  state: JellyDeformState,
  dx: number,
  dy: number,
  normX: number,
  normY: number,
): void {
  state.dragPointX = Math.max(0, Math.min(1, normX));
  state.dragPointY = Math.max(0, Math.min(1, normY));
  state.pullX = Math.max(-140, Math.min(140, state.pullX * 0.55 + dx * 2.2));
  state.pullY = Math.max(-140, Math.min(140, state.pullY * 0.55 + dy * 2.2));
}

/** Feeds scroll-wheel zoom delta into the radial jelly bulge/pinch. */
export function impulseJellyZoom(
  state: JellyDeformState,
  delta: number,
  normX: number,
  normY: number,
): void {
  state.zoomCenterX = Math.max(0, Math.min(1, normX));
  state.zoomCenterY = Math.max(0, Math.min(1, normY));
  state.zoomDeform = Math.max(-1.6, Math.min(1.6, state.zoomDeform + delta));
}

/** Advances the jelly spring oscillation by one 60fps step. */
export function stepJellyDeform(state: JellyDeformState, isDragging: boolean): void {
  if (isDragging) {
    // While held, smoothly decay residual pull so stopping the mouse settles softly.
    state.pullX *= 0.82;
    state.pullY *= 0.82;
    state.recoilX = 0;
    state.recoilY = 0;
  } else {
    // Underdamped harmonic spring so releasing after a drag gives hang.live's unmistakable jelly wobble!
    const ax = -state.pullX * SPRING_STIFFNESS;
    const ay = -state.pullY * SPRING_STIFFNESS;
    state.recoilX = (state.recoilX + ax) * SPRING_DAMPING;
    state.recoilY = (state.recoilY + ay) * SPRING_DAMPING;
    state.pullX += state.recoilX;
    state.pullY += state.recoilY;
    if (
      Math.hypot(state.pullX, state.pullY) < REST_EPSILON &&
      Math.hypot(state.recoilX, state.recoilY) < REST_EPSILON
    ) {
      state.pullX = 0;
      state.pullY = 0;
      state.recoilX = 0;
      state.recoilY = 0;
    }
  }

  state.zoomDeform = Math.abs(state.zoomDeform) > REST_EPSILON ? state.zoomDeform * ZOOM_DAMPING : 0;
}

/** True when the tile's jelly deformation is strong enough to draw via the subdivided mesh. */
export function isJellyActive(state: JellyDeformState): boolean {
  return Math.hypot(state.pullX, state.pullY) > DRAG_THRESHOLD || Math.abs(state.zoomDeform) > ZOOM_THRESHOLD;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Exact JS port of `hang.live`'s `deformation.glsl` `applyDeformation`:
 * maps a normalized `(u, v)` coordinate in `[0, 1]^2` to deformed local tile
 * pixel coordinates `(px, py)` inside `[0..width, 0..height]`.
 */
export function applyHangDeformation(
  u: number,
  v: number,
  width: number,
  height: number,
  state: JellyDeformState,
): { x: number; y: number } {
  let vx = u;
  let vy = v;

  // 1. Radial zoom bulge / contraction around zoomCenter
  if (Math.abs(state.zoomDeform) > 0.001) {
    const fx = vx - state.zoomCenterX;
    const fy = vy - state.zoomCenterY;
    const dist = Math.hypot(fx, fy);
    const falloff = 1 - smoothstep(0, ZOOM_FALLOFF_DISTANCE, dist);
    const k = state.zoomDeform * falloff * ZOOM_DEFORM_STRENGTH;
    vx += fx * k;
    vy += fy * k;
  }

  // 2. Directional drag pull strongest near grab point, trailing smoothly at far corners
  const speed = Math.hypot(state.pullX, state.pullY);
  if (speed > 0.001) {
    const dist = Math.hypot(vx - state.dragPointX, vy - state.dragPointY);
    const falloff = 1 - smoothstep(0, DRAG_FALLOFF_DISTANCE, dist);
    const maxDim = Math.max(1, width, height);
    // Pull near the grab point forward while far edges lag behind (classic elastic jelly bend).
    const lag = (falloff - 0.35) * DRAG_STRENGTH;
    vx += (state.pullX / maxDim) * lag;
    vy += (state.pullY / maxDim) * lag;
  }

  return { x: vx * width, y: vy * height };
}

/**
 * Traces a jelly-deformed rounded rectangle path in local tile coordinates
 * (supports padding `pad` for the dark outer border and expanded audio ripple ring).
 */
export function traceDeformedRoundedRect(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  radius: number,
  pad: number,
  state: JellyDeformState,
): void {
  const x0 = -pad;
  const y0 = -pad;
  const w = width + pad * 2;
  const h = height + pad * 2;
  const r = Math.min(radius + pad * 0.5, w * 0.5, h * 0.5);

  const pts: Array<{ u: number; v: number }> = [];
  const edgeSteps = 6;
  const cornerSteps = 4;

  const pushPx = (px: number, py: number) => {
    pts.push({ u: px / width, v: py / height });
  };

  // Top edge (left -> right)
  for (let i = 0; i <= edgeSteps; i++) {
    pushPx(x0 + r + ((w - 2 * r) * i) / edgeSteps, y0);
  }
  // Top-right corner
  for (let i = 1; i <= cornerSteps; i++) {
    const a = -Math.PI / 2 + ((Math.PI / 2) * i) / cornerSteps;
    pushPx(x0 + w - r + Math.cos(a) * r, y0 + r + Math.sin(a) * r);
  }
  // Right edge (top -> bottom)
  for (let i = 1; i <= edgeSteps; i++) {
    pushPx(x0 + w, y0 + r + ((h - 2 * r) * i) / edgeSteps);
  }
  // Bottom-right corner
  for (let i = 1; i <= cornerSteps; i++) {
    const a = ((Math.PI / 2) * i) / cornerSteps;
    pushPx(x0 + w - r + Math.cos(a) * r, y0 + h - r + Math.sin(a) * r);
  }
  // Bottom edge (right -> left)
  for (let i = 1; i <= edgeSteps; i++) {
    pushPx(x0 + w - r - ((w - 2 * r) * i) / edgeSteps, y0 + h);
  }
  // Bottom-left corner
  for (let i = 1; i <= cornerSteps; i++) {
    const a = Math.PI / 2 + ((Math.PI / 2) * i) / cornerSteps;
    pushPx(x0 + r + Math.cos(a) * r, y0 + h - r + Math.sin(a) * r);
  }
  // Left edge (bottom -> top)
  for (let i = 1; i <= edgeSteps; i++) {
    pushPx(x0, y0 + h - r - ((h - 2 * r) * i) / edgeSteps);
  }
  // Top-left corner
  for (let i = 1; i < cornerSteps; i++) {
    const a = Math.PI + ((Math.PI / 2) * i) / cornerSteps;
    pushPx(x0 + r + Math.cos(a) * r, y0 + r + Math.sin(a) * r);
  }

  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const p = applyHangDeformation(pts[i]!.u, pts[i]!.v, width, height, state);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
}

/**
 * Draws a live video or image element warped across a subdivided `grid x grid`
 * affine triangle mesh matching `hang.live`'s jelly shader deformation.
 */
export function drawDeformedMedia(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  srcW: number,
  srcH: number,
  width: number,
  height: number,
  state: JellyDeformState,
  mirrorX = false,
  grid = 6,
): void {
  if (srcW <= 0 || srcH <= 0) return;

  // Precompute deformed grid vertices
  const cols = grid + 1;
  const verts: Array<{ x: number; y: number; sx: number; sy: number }> = new Array(cols * cols);
  for (let j = 0; j <= grid; j++) {
    const v = j / grid;
    for (let i = 0; i <= grid; i++) {
      const u = i / grid;
      const p = applyHangDeformation(u, v, width, height, state);
      verts[j * cols + i] = {
        x: p.x,
        y: p.y,
        sx: (mirrorX ? 1 - u : u) * srcW,
        sy: v * srcH,
      };
    }
  }

  for (let j = 0; j < grid; j++) {
    for (let i = 0; i < grid; i++) {
      const p00 = verts[j * cols + i]!;
      const p10 = verts[j * cols + i + 1]!;
      const p01 = verts[(j + 1) * cols + i]!;
      const p11 = verts[(j + 1) * cols + i + 1]!;
      drawTexturedTriangle(ctx, source, p00, p10, p11);
      drawTexturedTriangle(ctx, source, p00, p11, p01);
    }
  }
}

function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  a: { x: number; y: number; sx: number; sy: number },
  b: { x: number; y: number; sx: number; sy: number },
  c: { x: number; y: number; sx: number; sy: number },
): void {
  const denom = a.sx * (b.sy - c.sy) + b.sx * (c.sy - a.sy) + c.sx * (a.sy - b.sy);
  if (Math.abs(denom) < 1e-4) return;

  const m11 = (a.x * (b.sy - c.sy) + b.x * (c.sy - a.sy) + c.x * (a.sy - b.sy)) / denom;
  const m12 = (a.y * (b.sy - c.sy) + b.y * (c.sy - a.sy) + c.y * (a.sy - b.sy)) / denom;
  const m21 = (a.x * (c.sx - b.sx) + b.x * (a.sx - c.sx) + c.x * (b.sx - a.sx)) / denom;
  const m22 = (a.y * (c.sx - b.sx) + b.y * (a.sx - c.sx) + c.y * (b.sx - a.sx)) / denom;
  const dx =
    (a.x * (b.sx * c.sy - c.sx * b.sy) +
      b.x * (c.sx * a.sy - a.sx * c.sy) +
      c.x * (a.sx * b.sy - b.sx * a.sy)) /
    denom;
  const dy =
    (a.y * (b.sx * c.sy - c.sx * b.sy) +
      b.y * (c.sx * a.sy - a.sx * c.sy) +
      c.y * (a.sx * b.sy - b.sx * a.sy)) /
    denom;

  // Slightly expand the clip triangle by 0.45px outward from centroid to prevent hairline seams between cells.
  const cx = (a.x + b.x + c.x) / 3;
  const cy = (a.y + b.y + c.y) / 3;
  const expand = (px: number, py: number) => {
    const vx = px - cx;
    const vy = py - cy;
    const len = Math.hypot(vx, vy) || 1;
    return { x: px + (vx / len) * 0.45, y: py + (vy / len) * 0.45 };
  };
  const ea = expand(a.x, a.y);
  const eb = expand(b.x, b.y);
  const ec = expand(c.x, c.y);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(ea.x, ea.y);
  ctx.lineTo(eb.x, eb.y);
  ctx.lineTo(ec.x, ec.y);
  ctx.closePath();
  ctx.clip();
  ctx.transform(m11, m12, m21, m22, dx, dy);
  ctx.drawImage(source, 0, 0);
  ctx.restore();
}
