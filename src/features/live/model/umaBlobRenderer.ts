// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Draws Uma's transparent liquid-glass blob directly onto the Watchman Live
 * spatial canvas — matching Watchman's Voice Help liquid-glass blob (`.vh-blob`)
 * with translucent frosted glass tint, specular top-left sheen, glossy eyes,
 * and a voice-reactive glowing mouth. Zero opaque box behind Uma.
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

const ACCENT_RGB: Record<UmaLiveState, [number, number, number]> = {
  idle: [224, 115, 74],
  listening: [52, 211, 153],
  thinking: [251, 191, 36],
  speaking: [242, 128, 76],
};

const STATE_LABEL: Record<UmaLiveState, string> = {
  idle: "Uma · Ready",
  listening: "Uma · Listening",
  thinking: "Uma · Thinking…",
  speaking: "Uma · Speaking",
};

/** Draws Uma's transparent liquid-glass blob (matching Help's `.vh-blob`) into the spatial stage canvas. */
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
  const [r, g, b] = ACCENT_RGB[state];
  const lvl = Math.max(0, Math.min(1, audioLevel));

  ctx.save();
  ctx.translate(x, y);

  const cx = width * 0.5;
  const cy = height * 0.46 + Math.sin(timeSec * 1.75) * 4;
  const baseR = Math.min(width, height) * 0.34;

  // 1. Soft transparent accent aura behind the glass drop.
  const haloR = baseR * (1.5 + lvl * 0.35 + Math.sin(timeSec * 2.1) * 0.04);
  const halo = ctx.createRadialGradient(cx, cy, baseR * 0.25, cx, cy, haloR);
  halo.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.28 + lvl * 0.22).toFixed(3)})`);
  halo.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.08)`);
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
  ctx.fill();

  // 2. Organic morphing liquid-glass drop outline.
  const points = 72;
  const wobbleAmp = state === "speaking" ? 0.075 + lvl * 0.11 : state === "thinking" ? 0.06 : 0.04 + lvl * 0.06;
  const speed = state === "speaking" ? 3.8 : state === "thinking" ? 2.8 : 1.5;

  const traceBlob = () => {
    ctx.beginPath();
    for (let i = 0; i <= points; i++) {
      const theta = (i / points) * Math.PI * 2;
      const wave =
        Math.sin(theta * 3 + timeSec * speed) * wobbleAmp +
        Math.cos(theta * 5 - timeSec * speed * 0.7) * (wobbleAmp * 0.5);
      const rad = baseR * (1 + lvl * 0.14 + wave);
      const px = cx + Math.cos(theta) * rad;
      const py = cy + Math.sin(theta) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  // Transparent liquid-glass fill (matches .vh-blob radial-gradient).
  traceBlob();
  const glassGrad = ctx.createRadialGradient(
    cx - baseR * 0.32,
    cy - baseR * 0.36,
    baseR * 0.06,
    cx,
    cy,
    baseR * 1.18,
  );
  glassGrad.addColorStop(0, "rgba(255, 255, 255, 0.34)");
  glassGrad.addColorStop(0.45, "rgba(255, 255, 255, 0.07)");
  glassGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${(0.28 + lvl * 0.16).toFixed(3)})`);
  ctx.fillStyle = glassGrad;
  ctx.fill();

  // Subtle bottom inner accent glow + crisp translucent glass rim.
  ctx.save();
  traceBlob();
  ctx.clip();
  const bottomGlow = ctx.createRadialGradient(cx, cy + baseR * 0.78, baseR * 0.05, cx, cy + baseR * 0.65, baseR * 0.9);
  bottomGlow.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.38)`);
  bottomGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = bottomGlow;
  ctx.fillRect(cx - baseR * 1.3, cy - baseR * 1.3, baseR * 2.6, baseR * 2.6);

  // Top-left specular light sheen (.vh-blob::before).
  ctx.save();
  ctx.translate(cx - baseR * 0.34, cy - baseR * 0.42);
  ctx.rotate(-0.48);
  const sheen = ctx.createRadialGradient(0, 0, 1, 0, 0, baseR * 0.38);
  sheen.addColorStop(0, "rgba(255, 255, 255, 0.58)");
  sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = sheen;
  ctx.scale(1.5, 0.85);
  ctx.beginPath();
  ctx.arc(0, 0, baseR * 0.28, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.restore();

  // Crisp translucent glass border rim.
  traceBlob();
  ctx.strokeStyle = `rgba(255, 255, 255, ${(0.26 + lvl * 0.22).toFixed(3)})`;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 3. Expressive Help-style glossy white eyes with dark pupils & highlight glint.
  const eyeGap = baseR * 0.25;
  const eyeY = cy - baseR * 0.1;
  const blinkCycle = timeSec % 4.6;
  const blinkScale = blinkCycle > 4.46 ? 0.14 : 1;
  const eyeRx = baseR * 0.165;
  const eyeRy = Math.max(2, baseR * 0.185 * blinkScale);
  const gazeX = state === "thinking" ? -baseR * 0.04 : Math.sin(timeSec * 0.9) * baseR * 0.035;
  const gazeY = state === "thinking" ? -baseR * 0.04 : Math.cos(timeSec * 0.7) * baseR * 0.02;

  for (const sign of [-1, 1]) {
    const ex = cx + sign * eyeGap;
    ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
    ctx.beginPath();
    ctx.ellipse(ex, eyeY, eyeRx, eyeRy, 0, 0, Math.PI * 2);
    ctx.fill();

    if (blinkScale > 0.3) {
      const pupilR = baseR * 0.085;
      const px = ex + gazeX;
      const py = eyeY + gazeY;
      ctx.fillStyle = "#121212";
      ctx.beginPath();
      ctx.arc(px, py, pupilR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(px - pupilR * 0.3, py - pupilR * 0.3, pupilR * 0.34, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 4. Translucent voice-reactive glowing mouth (.vh-mouth).
  const mouthW = baseR * (0.42 + (state === "speaking" ? lvl * 0.14 : 0));
  const mouthH = baseR * (0.24 + (state === "speaking" ? lvl * 0.18 : state === "listening" ? lvl * 0.1 : 0));
  const mouthX = cx - mouthW * 0.5;
  const mouthY = cy + baseR * 0.18;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(mouthX, mouthY, mouthW, mouthH, [mouthH * 0.35, mouthH * 0.35, mouthH * 0.75, mouthH * 0.75]);
  ctx.fillStyle =
    state === "speaking"
      ? `rgba(${r}, ${g}, ${b}, ${(0.42 + lvl * 0.45).toFixed(3)})`
      : "rgba(14, 14, 14, 0.54)";
  ctx.fill();
  ctx.strokeStyle =
    state === "speaking"
      ? `rgba(${r}, ${g}, ${b}, 0.85)`
      : "rgba(255, 255, 255, 0.30)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();

  // 5. Crisp floating status caption underneath.
  ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
  ctx.font = `600 ${Math.max(11, Math.round(width * 0.05))}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(label || STATE_LABEL[state], cx, height - Math.max(8, height * 0.04));

  ctx.restore();
}
