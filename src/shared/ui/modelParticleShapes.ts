// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Procedural glowing particle logo shapes for the Watchman empty-window stage.
 * Each provider / AI company resolves to a distinct, recognizable animated
 * particle constellation (zero external images, zero brand-name text) so
 * particles smoothly morph when the user switches models in the composer.
 */

export type ParticleLogoKind =
  | "claude"
  | "openai"
  | "gemini"
  | "grok"
  | "copilot"
  | "cube"
  | "watchman";

export interface TargetDot {
  /** Normalized position in [-1, 1] space (z used for 3D depth/rotation). */
  x: number;
  y: number;
  z: number;
  /** Dot radius multiplier (0.45..2.2). */
  size: number;
  /** RGB tint [r, g, b] in 0..255. */
  r: number;
  g: number;
  b: number;
  /** Base brightness 0.2..1.0. */
  alpha: number;
  /** Optional glow halo intensity 0..1. */
  glow: number;
}

/** Deterministic PRNG (Mulberry32) so particle layouts never flicker across re-renders. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Resolve the active harness, model ID, or provider string into one of the
 * animated particle logo constellations.
 */
export function resolveParticleLogoKind(input: {
  harness?: string | null;
  model?: string | null;
  provider?: string | null;
}): ParticleLogoKind {
  const combined = `${input.model ?? ""} ${input.provider ?? ""} ${input.harness ?? ""}`
    .trim()
    .toLowerCase();

  if (!combined) return "watchman";

  // Model/provider-specific matches take priority over generic harnesses (e.g. Manthan/OpenCode running Claude or Grok)
  if (/(^|[^a-z])(claude|anthropic|opus|sonnet|haiku)([^a-z]|$)/.test(combined)) {
    return "claude";
  }
  if (/(^|[^a-z])(grok|xai|x-ai)([^a-z]|$)/.test(combined)) {
    return "grok";
  }
  if (/(^|[^a-z])(gpt|openai|codex|o1|o3|o4|sora|dall-?e)([^a-z]|$)/.test(combined)) {
    return "openai";
  }
  if (/(^|[^a-z])(gemini|antigravity|agy|google|veo|imagen|nano-?banana)([^a-z]|$)/.test(combined)) {
    return "gemini";
  }
  if (/(^|[^a-z])(copilot|github)([^a-z]|$)/.test(combined)) {
    return "copilot";
  }
  if (/(^|[^a-z])(cursor|incode|opencode|pi)([^a-z]|$)/.test(combined)) {
    return "cube";
  }
  return "watchman";
}

/**
 * Sample `count` particle targets for the requested logo kind at animation time `t` (seconds).
 * Pure and allocation-light; shapes with dynamic motion (spiral rotation, 3D cube tumble,
 * wave flow, ray shimmer) animate smoothly over `t`.
 */
export function generateLogoParticles(
  kind: ParticleLogoKind,
  count: number,
  t = 0,
  lightTheme = false,
): TargetDot[] {
  switch (kind) {
    case "claude":
      return buildClaudeSunburst(count, t, lightTheme);
    case "openai":
      return buildOpenAiSpiral(count, t, lightTheme);
    case "gemini":
      return buildGeminiStar(count, t, lightTheme);
    case "grok":
      return buildGrokOrbit(count, t, lightTheme);
    case "copilot":
      return buildCopilotWaves(count, t, lightTheme);
    case "cube":
      return buildWireframeCube(count, t, lightTheme);
    default:
      return buildWatchmanOrb(count, t, lightTheme);
  }
}

/**
 * Claude — 12 radiating curved/tapered sunburst rays with luminous warm gold-white core
 * fading outward into terracotta/coral stardust (matches reference starburst).
 */
function buildClaudeSunburst(count: number, t: number, light: boolean): TargetDot[] {
  const rand = mulberry32(104729);
  const rays = 12;
  const out: TargetDot[] = [];
  const slowRot = Math.sin(t * 0.28) * 0.06;

  for (let i = 0; i < count; i++) {
    const isHalo = i >= Math.floor(count * 0.88);
    if (isHalo) {
      const ang = rand() * Math.PI * 2 + slowRot;
      const rad = 0.22 + Math.pow(rand(), 0.7) * 0.78;
      out.push({
        x: Math.cos(ang) * rad,
        y: Math.sin(ang) * rad,
        z: 0,
        size: 0.55 + rand() * 0.65,
        r: light ? 204 : 236,
        g: light ? 104 : 138,
        b: light ? 68 : 96,
        alpha: 0.2 + rand() * 0.35,
        glow: 0.25,
      });
      continue;
    }

    const rayIdx = i % rays;
    const u = Math.pow(rand(), 1.15); // denser near bright inner core, airy toward outer tips
    const baseAngle = (rayIdx / rays) * Math.PI * 2 + slowRot;
    // Subtle organic wave along the ray like a glowing solar flare
    const curve = Math.sin(u * 3.6 + rayIdx * 1.1 + t * 0.9) * 0.045 * u;
    const spread = (rand() - 0.5) * (0.045 + u * 0.14);
    const angle = baseAngle + curve + spread;
    const radius = 0.13 + u * 0.82;

    const pulse = 0.88 + 0.12 * Math.sin(t * 2.2 - u * 4.5 + rayIdx * 0.7);
    const hot = 1 - u; // 1 near inner ring, 0 at outer tip
    const r = Math.round(light ? 205 + hot * 40 : 226 + hot * 29);
    const g = Math.round(light ? 95 + hot * 85 : 118 + hot * 124);
    const b = Math.round(light ? 55 + hot * 50 : 78 + hot * 130);

    out.push({
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      z: 0,
      size: (0.65 + hot * 1.35) * (0.75 + rand() * 0.5),
      r,
      g,
      b,
      alpha: Math.min(1, (0.28 + hot * 0.72) * pulse),
      glow: hot * 0.9,
    });
  }
  return out;
}

/**
 * OpenAI / Codex — Luminous multi-arm rotating spiral galaxy with cyan-blue star
 * clusters and warm amber-gold highlights (matches reference galaxy spiral).
 */
function buildOpenAiSpiral(count: number, t: number, light: boolean): TargetDot[] {
  const rand = mulberry32(224737);
  const arms = 4;
  const spin = t * 0.22;
  const out: TargetDot[] = [];

  for (let i = 0; i < count; i++) {
    const arm = i % arms;
    const u = Math.pow(rand(), 0.78);
    const r = 0.06 + u * 0.92;
    const theta = (arm / arms) * Math.PI * 2 + u * 4.4 - spin;
    const scatter = (rand() - 0.5) * (0.08 + u * 0.26);
    const radJitter = (rand() - 0.5) * 0.08;
    const ang = theta + scatter;
    const rr = Math.max(0.03, r + radJitter);

    const isGold = rand() < 0.34;
    const isStar = rand() < 0.1;
    const shimmer = 0.8 + 0.2 * Math.sin(t * 2.5 + i * 0.37);

    let cr: number;
    let cg: number;
    let cb: number;
    if (isGold) {
      cr = light ? 214 : 255;
      cg = light ? 132 : 186;
      cb = light ? 44 : 98;
    } else {
      cr = light ? 36 : 124;
      cg = light ? 142 : 216;
      cb = light ? 218 : 255;
    }

    out.push({
      x: Math.cos(ang) * rr,
      y: Math.sin(ang) * rr,
      z: 0,
      size: isStar ? 1.85 + rand() * 0.75 : 0.55 + rand() * 0.9,
      r: cr,
      g: cg,
      b: cb,
      alpha: Math.min(1, (isStar ? 0.95 : 0.38 + (1 - u) * 0.52) * shimmer),
      glow: isStar ? 0.95 : 0.35,
    });
  }
  return out;
}

/**
 * Gemini / Antigravity — Radiant 4-point astroid star with rotating orbital stardust
 * in sapphire blue, cyan, and soft violet.
 */
function buildGeminiStar(count: number, t: number, light: boolean): TargetDot[] {
  const rand = mulberry32(350377);
  const out: TargetDot[] = [];
  const breathe = 1 + 0.04 * Math.sin(t * 1.4);
  const rot = Math.sin(t * 0.35) * 0.08;

  for (let i = 0; i < count; i++) {
    const mode = i / count;
    let px: number;
    let py: number;
    let hot: number;

    if (mode < 0.68) {
      // 4-point astroid star silhouette: x = cos^3(a), y = sin^3(a)
      const a = rand() * Math.PI * 2;
      const fill = Math.pow(rand(), 0.45);
      const bx = Math.pow(Math.cos(a), 3) * 0.88 * fill * breathe;
      const by = Math.pow(Math.sin(a), 3) * 0.88 * fill * breathe;
      const jitter = (rand() - 0.5) * 0.04;
      px = bx + jitter;
      py = by + jitter;
      hot = 1 - Math.min(1, Math.hypot(px, py));
    } else {
      // Swirling stardust halo around the star
      const a = rand() * Math.PI * 2 + t * 0.25;
      const rad = 0.52 + rand() * 0.42;
      px = Math.cos(a) * rad;
      py = Math.sin(a) * rad * 0.78;
      hot = 0.35;
    }

    const rx = px * Math.cos(rot) - py * Math.sin(rot);
    const ry = px * Math.sin(rot) + py * Math.cos(rot);
    const blend = (Math.sin(Math.atan2(ry, rx) + t * 0.8) + 1) * 0.5;
    const r = Math.round(light ? 55 + blend * 85 : 105 + blend * 100);
    const g = Math.round(light ? 102 + (1 - blend) * 70 : 165 + (1 - blend) * 65);
    const b = Math.round(light ? 215 : 255);

    out.push({
      x: rx,
      y: ry,
      z: 0,
      size: 0.6 + hot * 1.25 + rand() * 0.4,
      r,
      g,
      b,
      alpha: 0.35 + hot * 0.65,
      glow: hot * 0.85,
    });
  }
  return out;
}

/**
 * Grok / xAI — Tilted accretion ring around a dark center with an intersecting
 * crisp orbital circle / slash (matches reference black-hole ring).
 */
function buildGrokOrbit(count: number, t: number, light: boolean): TargetDot[] {
  const rand = mulberry32(479909);
  const out: TargetDot[] = [];
  const tilt = -0.32 + Math.sin(t * 0.5) * 0.04;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);

  for (let i = 0; i < count; i++) {
    const frac = i / count;
    let px: number;
    let py: number;
    let hot: number;

    if (frac < 0.26) {
      // Crisp central circle ring
      const a = (i / Math.max(1, count * 0.26)) * Math.PI * 2 + t * 0.25;
      const rad = 0.46 + (rand() - 0.5) * 0.025;
      px = Math.cos(a) * rad;
      py = Math.sin(a) * rad;
      hot = 0.92;
    } else {
      // Tilted elliptical accretion disk + bright inner rim
      const a = rand() * Math.PI * 2 + t * (0.28 + rand() * 0.14);
      const radialBias = Math.pow(rand(), 1.65);
      const rx = 0.44 + radialBias * 0.56;
      const ry = 0.2 + radialBias * 0.24;
      const ex = Math.cos(a) * rx;
      const ey = Math.sin(a) * ry;
      px = ex * ct - ey * st;
      py = ex * st + ey * ct;
      hot = Math.max(0.2, 1 - radialBias * 0.85);
    }

    const r = light ? Math.round(35 + (1 - hot) * 45) : Math.round(205 + hot * 50);
    const g = light ? Math.round(48 + (1 - hot) * 55) : Math.round(218 + hot * 37);
    const b = light ? Math.round(80 + (1 - hot) * 50) : Math.round(240 + hot * 15);

    out.push({
      x: px,
      y: py,
      z: 0,
      size: 0.55 + hot * 1.05 + rand() * 0.35,
      r,
      g,
      b,
      alpha: 0.22 + hot * 0.78,
      glow: hot * 0.65,
    });
  }
  return out;
}

/**
 * GitHub Copilot — Flowing intertwined harmonic sine-wave particle ribbons
 * drifting smoothly across the viewport (matches reference braided waves).
 */
function buildCopilotWaves(count: number, t: number, light: boolean): TargetDot[] {
  const rand = mulberry32(611953);
  const strands = 5;
  const out: TargetDot[] = [];

  for (let i = 0; i < count; i++) {
    const s = i % strands;
    const x = -0.96 + rand() * 1.92;
    const freq = 1.65 + (s % 3) * 0.32;
    const phase = s * 1.15 + t * (0.65 + s * 0.08);
    const amp = 0.32 + (s % 2) * 0.14;
    const y = Math.sin(x * freq * Math.PI + phase) * amp + Math.cos(x * 1.1 - phase * 0.6) * 0.09;
    const scatter = (rand() - 0.5) * 0.055;

    const edgeFade = 1 - Math.pow(Math.abs(x), 2.4) * 0.75;
    const hot = 0.45 + 0.55 * ((Math.cos(x * 2.2 + phase) + 1) * 0.5);

    out.push({
      x,
      y: y + scatter,
      z: 0,
      size: 0.55 + hot * 0.95 + rand() * 0.35,
      r: light ? Math.round(42 + hot * 35) : Math.round(190 + hot * 65),
      g: light ? Math.round(92 + hot * 65) : Math.round(215 + hot * 40),
      b: light ? Math.round(165 + hot * 65) : Math.round(240 + hot * 15),
      alpha: Math.max(0.15, edgeFade * (0.35 + hot * 0.65)),
      glow: hot * 0.55,
    });
  }
  return out;
}

/**
 * Cursor / Incode / OpenCode / Pi — 3D rotating wireframe particle cube
 * tumbling smoothly in perspective projection (matches video 00:10 cube).
 */
function buildWireframeCube(count: number, t: number, light: boolean): TargetDot[] {
  const rand = mulberry32(746773);
  const verts: readonly [number, number, number][] = [
    [-1, -1, -1],
    [1, -1, -1],
    [1, 1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
  ];
  const edges: readonly [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  const ay = t * 0.48;
  const ax = 0.46 + Math.sin(t * 0.32) * 0.22;
  const cy = Math.cos(ay), sy = Math.sin(ay);
  const cx = Math.cos(ax), sx = Math.sin(ax);
  const scale = 0.58;
  const out: TargetDot[] = [];

  for (let i = 0; i < count; i++) {
    const [a, b] = edges[i % edges.length]!;
    const u = rand();
    const va = verts[a]!;
    const vb = verts[b]!;
    let px = (va[0] + (vb[0] - va[0]) * u) * scale + (rand() - 0.5) * 0.045;
    let py = (va[1] + (vb[1] - va[1]) * u) * scale + (rand() - 0.5) * 0.045;
    let pz = (va[2] + (vb[2] - va[2]) * u) * scale + (rand() - 0.5) * 0.045;

    // Rotate Y then X
    const x1 = px * cy - pz * sy;
    const z1 = px * sy + pz * cy;
    const y2 = py * cx - z1 * sx;
    const z2 = py * sx + z1 * cx;

    const persp = 2.6 / (2.6 - z2);
    const depthAlpha = Math.max(0.24, Math.min(1, 0.55 + z2 * 0.45));

    out.push({
      x: x1 * persp,
      y: y2 * persp,
      z: z2,
      size: (0.65 + rand() * 0.75) * (0.75 + depthAlpha * 0.5),
      r: light ? 52 : 244,
      g: light ? 60 : 240,
      b: light ? 78 : 236,
      alpha: depthAlpha * 0.92,
      glow: depthAlpha * 0.65,
    });
  }
  return out;
}

/**
 * Watchman / Incord Local / Manthan — Warm clay-accent double orbital ring
 * with a pulsing central watch-iris constellation.
 */
function buildWatchmanOrb(count: number, t: number, light: boolean): TargetDot[] {
  const rand = mulberry32(882377);
  const out: TargetDot[] = [];

  for (let i = 0; i < count; i++) {
    const frac = i / count;
    let px: number;
    let py: number;
    let hot: number;

    if (frac < 0.35) {
      // Glowing inner eye/core
      const a = rand() * Math.PI * 2 + t * 0.35;
      const rad = Math.pow(rand(), 0.7) * 0.28;
      px = Math.cos(a) * rad;
      py = Math.sin(a) * rad;
      hot = 1 - rad / 0.3;
    } else if (frac < 0.7) {
      // Orbit 1
      const a = rand() * Math.PI * 2 + t * 0.32;
      const ex = Math.cos(a) * 0.84;
      const ey = Math.sin(a) * 0.34;
      const ang = 0.45;
      px = ex * Math.cos(ang) - ey * Math.sin(ang) + (rand() - 0.5) * 0.04;
      py = ex * Math.sin(ang) + ey * Math.cos(ang) + (rand() - 0.5) * 0.04;
      hot = 0.72;
    } else {
      // Orbit 2
      const a = rand() * Math.PI * 2 - t * 0.28;
      const ex = Math.cos(a) * 0.84;
      const ey = Math.sin(a) * 0.34;
      const ang = -0.45;
      px = ex * Math.cos(ang) - ey * Math.sin(ang) + (rand() - 0.5) * 0.04;
      py = ex * Math.sin(ang) + ey * Math.cos(ang) + (rand() - 0.5) * 0.04;
      hot = 0.65;
    }

    out.push({
      x: px,
      y: py,
      z: 0,
      size: 0.6 + hot * 1.15 + rand() * 0.35,
      r: light ? 196 : 228,
      g: light ? 96 : 132,
      b: light ? 60 : 94,
      alpha: 0.3 + hot * 0.7,
      glow: hot * 0.8,
    });
  }
  return out;
}
