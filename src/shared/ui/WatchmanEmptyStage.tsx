// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Shared empty-window centerpiece shown across Session, Chat, and Design views
 * (after the one-time first-launch Orchestrator intro video has been seen):
 *   1. Compact cursor-reactive dotted "Watchman" wordmark (ported from the
 *      website's Auth-page GhostParticles — ONLY the interactive dotted layer).
 *   2. Directly below it, an animated glowing particle-morphing logo for the
 *      active AI model/provider (logo only — never the brand name text),
 *      smoothly morphing between providers as the user changes models.
 *
 * Fits strictly inside the middle viewport between the top game strip / header
 * and the bottom composer input, never overlapping either.
 */

import { useEffect, useMemo, useRef } from "react";
import {
  generateLogoParticles,
  resolveParticleLogoKind,
  type ParticleLogoKind,
} from "./modelParticleShapes";

// ── 1. Cursor-reactive dotted "Watchman" wordmark (from website GhostParticles) ──
const WORD_VIEW = { w: 720, h: 150 } as const;
const WORD_STEP = 5;
const WORD_DOT_SIZE = 2.15;
const WORD_REPEL_R = 68;
const WORD_REPEL_F = 6.5;
const WORD_SPRING = 0.075;
const WORD_DAMP = 0.81;
const WORD_REST = 0.025;

function WatchmanGhostWordmark({ compact = false }: { compact?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!host || !canvas || !ctx) return;

    let cancelled = false;
    let raf = 0;
    let n = 0;
    let hx = new Float32Array(0);
    let hy = hx;
    let x = hx;
    let y = hx;
    let vx = hx;
    let vy = hx;
    let mx = -1e4;
    let my = -1e4;
    let k = 1;

    const readColor = () => {
      const style = getComputedStyle(document.documentElement);
      return (
        style.getPropertyValue("--color-accent").trim() ||
        style.getPropertyValue("--accent").trim() ||
        "#d97757"
      );
    };

    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!n) return;
      ctx.fillStyle = readColor();
      ctx.globalAlpha = 0.82;
      const d = Math.max(1.2, WORD_DOT_SIZE * k);
      for (let i = 0; i < n; i++) {
        ctx.fillRect(x[i]! * k - d / 2, y[i]! * k - d / 2, d, d);
      }
    };

    const tick = () => {
      let moving = false;
      const r2 = WORD_REPEL_R * WORD_REPEL_R;
      for (let i = 0; i < n; i++) {
        let ax = (hx[i]! - x[i]!) * WORD_SPRING;
        let ay = (hy[i]! - y[i]!) * WORD_SPRING;
        const dx = x[i]! - mx;
        const dy = y[i]! - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < r2 && d2 > 0.01) {
          const dist = Math.sqrt(d2);
          const f = (1 - dist / WORD_REPEL_R) * WORD_REPEL_F;
          ax += (dx / dist) * f;
          ay += (dy / dist) * f;
        }
        vx[i] = (vx[i]! + ax) * WORD_DAMP;
        vy[i] = (vy[i]! + ay) * WORD_DAMP;
        x[i] = x[i]! + vx[i]!;
        y[i] = y[i]! + vy[i]!;
        if (!moving && (Math.abs(vx[i]!) > WORD_REST || Math.abs(vy[i]!) > WORD_REST)) {
          moving = true;
        }
      }
      draw();
      raf = moving ? requestAnimationFrame(tick) : 0;
    };

    const kick = () => {
      if (!raf && n) raf = requestAnimationFrame(tick);
    };

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = host.clientWidth || 260;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(((w * WORD_VIEW.h) / WORD_VIEW.w) * dpr));
      k = (w * dpr) / WORD_VIEW.w;
      draw();
    };

    const sample = async () => {
      const off = document.createElement("canvas");
      off.width = WORD_VIEW.w;
      off.height = WORD_VIEW.h;
      const o = off.getContext("2d", { willReadFrequently: true });
      if (!o) return;
      const font = "700 116px Inter, system-ui, -apple-system, sans-serif";
      try {
        if (document.fonts?.load) await document.fonts.load(font);
      } catch {
        // Fallback system font is ready immediately.
      }
      if (cancelled) return;
      o.font = font;
      o.textAlign = "center";
      o.textBaseline = "middle";
      o.fillStyle = "#fff";
      const measured = o.measureText("Watchman").width || 560;
      const sx = Math.min(1.12, 640 / measured);
      o.setTransform(sx, 0, 0, 1, WORD_VIEW.w / 2, WORD_VIEW.h / 2 + 4);
      o.fillText("Watchman", 0, 0);

      const data = o.getImageData(0, 0, WORD_VIEW.w, WORD_VIEW.h).data;
      const pts: number[] = [];
      for (let py = WORD_STEP / 2; py < WORD_VIEW.h; py += WORD_STEP) {
        for (let px = WORD_STEP / 2; px < WORD_VIEW.w; px += WORD_STEP) {
          if (data[(Math.floor(py) * WORD_VIEW.w + Math.floor(px)) * 4 + 3]! > 128) {
            pts.push(px, py);
          }
        }
      }
      n = pts.length / 2;
      hx = new Float32Array(n);
      hy = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        hx[i] = pts[i * 2]!;
        hy[i] = pts[i * 2 + 1]!;
      }
      x = hx.slice();
      y = hy.slice();
      vx = new Float32Array(n);
      vy = new Float32Array(n);
      resize();
    };

    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const s = rect.width / WORD_VIEW.w;
      mx = (e.clientX - rect.left) / s;
      my = (e.clientY - rect.top) / s;
      kick();
    };
    const onLeave = () => {
      mx = -1e4;
      my = -1e4;
      kick();
    };

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(host);
    void sample();
    if (!reduced) {
      host.addEventListener("pointermove", onMove);
      host.addEventListener("pointerleave", onLeave);
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <div
      ref={hostRef}
      data-watchman-dotted-wordmark
      aria-label="Watchman"
      className={`pointer-events-auto relative shrink-0 select-none ${
        compact ? "w-[min(220px,56vw)]" : "w-[min(270px,64vw)]"
      }`}
      style={{ aspectRatio: `${WORD_VIEW.w} / ${WORD_VIEW.h}` }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="block size-full"
      />
    </div>
  );
}

// ── 2. Morphing glowing particle logo for the active AI company / model ──
const PARTICLE_COUNT = 680;

function isLightTheme(): boolean {
  const root = document.documentElement;
  const theme = root.getAttribute("data-theme") ?? root.className;
  if (/light/i.test(theme)) return true;
  if (/dark/i.test(theme)) return false;
  const bg = getComputedStyle(root).getPropertyValue("--color-background-base").trim();
  if (/^#([fFeEdDcC]{2})/.test(bg)) return true;
  return false;
}

function ModelParticleLogo({
  logoKind,
  compact = false,
}: {
  logoKind: ParticleLogoKind;
  compact?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const kindRef = useRef<ParticleLogoKind>(logoKind);
  kindRef.current = logoKind;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!host || !canvas || !ctx) return;

    const px = new Float32Array(PARTICLE_COUNT);
    const py = new Float32Array(PARTICLE_COUNT);
    const pvx = new Float32Array(PARTICLE_COUNT);
    const pvy = new Float32Array(PARTICLE_COUNT);
    const pr = new Float32Array(PARTICLE_COUNT);
    const pg = new Float32Array(PARTICLE_COUNT);
    const pb = new Float32Array(PARTICLE_COUNT);
    const psize = new Float32Array(PARTICLE_COUNT);
    const palpha = new Float32Array(PARTICLE_COUNT);

    let light = isLightTheme();
    const init = generateLogoParticles(kindRef.current, PARTICLE_COUNT, 0, light);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const d = init[i]!;
      px[i] = d.x;
      py[i] = d.y;
      pr[i] = d.r;
      pg[i] = d.g;
      pb[i] = d.b;
      psize[i] = d.size;
      palpha[i] = d.alpha;
    }

    let mx = -10;
    let my = -10;
    let visible = true;
    let raf = 0;
    const t0 = performance.now();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = host.clientWidth || 200;
      const h = host.clientHeight || 160;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    };

    const renderFrame = (now: number, staticOnly = false) => {
      const w = canvas.width;
      const h = canvas.height;
      if (w <= 1 || h <= 1) return;

      const t = staticOnly ? 0 : (now - t0) / 1000;
      light = isLightTheme();
      const targets = generateLogoParticles(kindRef.current, PARTICLE_COUNT, t, light);

      const cx = w / 2;
      const cy = h / 2;
      const scale = Math.min(w, h) * 0.44;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = light ? "source-over" : "lighter";

      const spring = 0.085;
      const damp = 0.78;
      const repelR = 0.34;
      const repelR2 = repelR * repelR;

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const tgt = targets[i]!;
        if (staticOnly) {
          px[i] = tgt.x;
          py[i] = tgt.y;
          pr[i] = tgt.r;
          pg[i] = tgt.g;
          pb[i] = tgt.b;
          psize[i] = tgt.size;
          palpha[i] = tgt.alpha;
        } else {
          let ax = (tgt.x - px[i]!) * spring;
          let ay = (tgt.y - py[i]!) * spring;

          const dx = px[i]! - mx;
          const dy = py[i]! - my;
          const d2 = dx * dx + dy * dy;
          if (d2 < repelR2 && d2 > 0.0001) {
            const dist = Math.sqrt(d2);
            const force = (1 - dist / repelR) * 0.055;
            ax += (dx / dist) * force;
            ay += (dy / dist) * force;
          }

          pvx[i] = (pvx[i]! + ax) * damp;
          pvy[i] = (pvy[i]! + ay) * damp;
          px[i] = px[i]! + pvx[i]!;
          py[i] = py[i]! + pvy[i]!;

          pr[i] = pr[i]! + (tgt.r - pr[i]!) * 0.12;
          pg[i] = pg[i]! + (tgt.g - pg[i]!) * 0.12;
          pb[i] = pb[i]! + (tgt.b - pb[i]!) * 0.12;
          psize[i] = psize[i]! + (tgt.size - psize[i]!) * 0.14;
          palpha[i] = palpha[i]! + (tgt.alpha - palpha[i]!) * 0.14;
        }

        const sx = cx + px[i]! * scale;
        const sy = cy + py[i]! * scale;
        const radius = Math.max(0.75, psize[i]! * 1.15 * dpr);
        const rInt = Math.round(pr[i]!);
        const gInt = Math.round(pg[i]!);
        const bInt = Math.round(pb[i]!);
        const a = Math.max(0, Math.min(1, palpha[i]!));

        if (tgt.glow > 0.42 && radius > 1.3) {
          ctx.fillStyle = `rgba(${rInt},${gInt},${bInt},${(a * 0.24 * tgt.glow).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, radius * 2.7, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = `rgba(${rInt},${gInt},${bInt},${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
    };

    const loop = (now: number) => {
      if (!visible || document.visibilityState === "hidden") {
        raf = 0;
        return;
      }
      renderFrame(now, false);
      raf = requestAnimationFrame(loop);
    };

    const start = () => {
      if (!raf && visible && document.visibilityState !== "hidden") {
        raf = requestAnimationFrame(loop);
      }
    };

    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const s = Math.min(rect.width, rect.height) * 0.44;
      if (s <= 0) return;
      mx = (e.clientX - (rect.left + rect.width / 2)) / s;
      my = (e.clientY - (rect.top + rect.height / 2)) / s;
    };
    const onLeave = () => {
      mx = -10;
      my = -10;
    };

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      resize();
      if (reduced) renderFrame(t0, true);
    }) : null;
    ro?.observe(host);

    const io = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(([entry]) => {
          visible = Boolean(entry?.isIntersecting);
          if (visible && !reduced) start();
          else {
            cancelAnimationFrame(raf);
            raf = 0;
          }
        })
      : null;
    io?.observe(host);

    const onVis = () => {
      if (document.visibilityState === "visible" && visible && !reduced) start();
    };
    document.addEventListener("visibilitychange", onVis);

    resize();
    if (reduced) {
      renderFrame(t0, true);
    } else {
      host.addEventListener("pointermove", onMove);
      host.addEventListener("pointerleave", onLeave);
      start();
    }

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <div
      ref={hostRef}
      data-model-particle-logo={logoKind}
      aria-hidden="true"
      className={`pointer-events-auto relative min-h-0 w-full max-w-[300px] shrink ${
        compact
          ? "h-[clamp(108px,24vh,190px)]"
          : "h-[clamp(140px,30vh,230px)]"
      }`}
    >
      <canvas ref={canvasRef} className="block size-full" />
    </div>
  );
}

/**
 * Empty-window centerpiece: interactive dotted "Watchman" wordmark on top +
 * morphing animated glowing particle logo for the active AI model/provider below.
 */
export function WatchmanEmptyStage({
  harness,
  model,
  provider,
  compact = false,
  className = "",
}: {
  harness?: string | null;
  model?: string | null;
  provider?: string | null;
  /** Compact sizing for panes that also host the top game strip. */
  compact?: boolean;
  className?: string;
}) {
  const logoKind = useMemo(
    () => resolveParticleLogoKind({ harness, model, provider }),
    [harness, model, provider],
  );

  return (
    <div
      data-watchman-empty-stage
      data-particle-logo-kind={logoKind}
      className={`pointer-events-none flex min-h-0 w-full flex-col items-center justify-center overflow-hidden ${
        compact ? "gap-1 py-1" : "gap-2 py-2"
      } ${className}`}
    >
      <WatchmanGhostWordmark compact={compact} />
      <ModelParticleLogo logoKind={logoKind} compact={compact} />
    </div>
  );
}
