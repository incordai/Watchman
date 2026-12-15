// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Draws Uma's animated clay-orange icon & breathing blob inside a spatial tile
 * (matching `hang.live`'s dark spatial canvas + audio-reactive ring aesthetic).
 */

export type UmaLiveState = "idle" | "listening" | "thinking" | "speaking";

export interface UmaTileDrawOptions {
  ctx: CanvasRenderingContext2D;
  x: number;
  y: number;
  width: number;
  height: number;
  timeSec: number;
  audioLevel: number;
  state: UmaLiveState;
  label?: string;
}

const PALETTES: Record<UmaLiveState, { core: string; mid: string; glow: string; bgTop: string; bgBottom: string }> = {
  idle: {
    core: "#f28b5b",
    mid: "#d9653b",
    glow: "rgba(224, 115, 74, 0.45)",
    bgTop: "#141114",
    bgBottom: "#0a090c",
  },
  listening: {
    core: "#6ee7b7",
    mid: "#10b981",
    glow: "rgba(16, 185, 129, 0.50)",
    bgTop: "#0d1715",
    bgBottom: "#080d0c",
  },
  thinking: {
    core: "#fbbf24",
    mid: "#ea580c",
    glow: "rgba(251, 191, 36, 0.50)",
    bgTop: "#17120c",
    bgBottom: "#0b0907",
  },
  speaking: {
    core: "#ff9a6c",
    mid: "#e06438",
    glow: "rgba(249, 115, 22, 0.62)",
    bgTop: "#1a110e",
    bgBottom: "#0b0809",
  },
};

const STATE_LABEL: Record<UmaLiveState, string> = {
  idle: "Uma · Ready",
  listening: "Uma · Listening",
  thinking: "Uma · Thinking…",
  speaking: "Uma · Speaking",
};

/** Draws Uma's animated icon/blob tile directly into the spatial stage canvas. */
export function drawUmaBlobTile({
  ctx,
  x,
  y,
  width,
  height,
  timeSec,
  audioLevel,
  state,
  label,
}: UmaTileDrawOptions): void {
  const pal = PALETTES[state];
  const lvl = Math.max(0, Math.min(1, audioLevel));

  ctx.save();
  ctx.translate(x, y);

  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, pal.bgTop);
  bg.addColorStop(1, pal.bgBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const cx = width * 0.5;
  const cy = height * 0.46;
  const baseR = Math.min(width, height) * 0.25;

  const haloR = baseR * (1.55 + lvl * 0.45 + Math.sin(timeSec * 2.1) * 0.05);
  const halo = ctx.createRadialGradient(cx, cy, baseR * 0.2, cx, cy, haloR);
  halo.addColorStop(0, pal.glow);
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
  ctx.fill();

  const points = 64;
  const wobbleAmp = state === "speaking" ? 0.09 + lvl * 0.14 : state === "thinking" ? 0.075 : 0.045 + lvl * 0.07;
  const speed = state === "speaking" ? 4.2 : state === "thinking" ? 3.2 : 1.7;

  ctx.beginPath();
  for (let i = 0; i <= points; i++) {
    const theta = (i / points) * Math.PI * 2;
    const wave =
      Math.sin(theta * 3 + timeSec * speed) * wobbleAmp +
      Math.cos(theta * 5 - timeSec * speed * 0.7) * (wobbleAmp * 0.55);
    const r = baseR * (1 + lvl * 0.14 + wave);
    const px = cx + Math.cos(theta) * r;
    const py = cy + Math.sin(theta) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  const bodyGrad = ctx.createRadialGradient(cx - baseR * 0.28, cy - baseR * 0.3, baseR * 0.1, cx, cy, baseR * 1.25);
  bodyGrad.addColorStop(0, pal.core);
  bodyGrad.addColorStop(1, pal.mid);
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  const eyeOffsetX = baseR * 0.28;
  const eyeY = cy - baseR * 0.04 + (state === "thinking" ? -baseR * 0.08 : 0);
  const blinkCycle = timeSec % 4.6;
  const blinkScale = blinkCycle > 4.46 ? 0.15 : 1;
  const eyeRx = baseR * 0.085;
  const eyeRy = baseR * (state === "speaking" ? 0.115 : 0.105) * blinkScale;

  ctx.fillStyle = "rgba(18, 12, 10, 0.88)";
  for (const sign of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(cx + sign * eyeOffsetX, eyeY, eyeRx, Math.max(1.5, eyeRy), 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const bars = 7;
  const barSpacing = baseR * 0.16;
  const barsY = cy + baseR * 0.56;
  for (let i = 0; i < bars; i++) {
    const dist = Math.abs(i - (bars - 1) / 2);
    const energy = state === "speaking" || state === "listening" ? 0.25 + lvl * 0.95 : 0.12;
    const h = Math.max(
      3,
      baseR * 0.22 * energy * (1 - dist * 0.16) * (0.65 + 0.35 * Math.sin(timeSec * 8 + i * 1.1)),
    );
    const bx = cx + (i - (bars - 1) / 2) * barSpacing;
    ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
    ctx.beginPath();
    ctx.roundRect(bx - 2, barsY - h * 0.5, 4, h, 2);
    ctx.fill();
  }

  ctx.fillStyle = "rgba(255, 255, 255, 0.80)";
  ctx.font = `600 ${Math.max(11, Math.round(width * 0.048))}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(label || STATE_LABEL[state], cx, height - Math.max(12, height * 0.05));

  ctx.restore();
}
