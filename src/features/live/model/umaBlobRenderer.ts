// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Draws Uma's transparent liquid-glass WorkBlob directly onto the Watchman Live
 * spatial canvas — matching Company Studio's `WorkBlob` (`blob.css`) 1:1:
 * smooth organic frosted-glass drop, soft accent aura, top-left specular sheen,
 * sleek pure-white vertical pill eyes (no cartoon pupils or mouth), and subtle
 * floating dots while thinking. Zero opaque box behind Uma.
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

// Exact WorkBlob palettes from `features/voice/ui/blob/blob.css` (`--ac`).
const ACCENT_RGB: Record<UmaLiveState, [number, number, number]> = {
  idle: [255, 158, 66],
  listening: [110, 220, 235],
  thinking: [170, 130, 255],
  speaking: [255, 158, 66],
};

const STATE_LABEL: Record<UmaLiveState, string> = {
  idle: "Uma · Ready",
  listening: "Uma · Listening",
  thinking: "Uma · Thinking…",
  speaking: "Uma · Speaking",
};

/** Draws Uma's transparent liquid-glass WorkBlob (matching Company Studio) into the spatial stage canvas. */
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
  const bobAmp = state === "speaking" ? 3.5 + lvl * 2.5 : 4;
  const bobFreq = state === "speaking" ? 2.4 : state === "thinking" ? 1.5 : 1.05;
  const cy = height * 0.45 + Math.sin(timeSec * bobFreq) * bobAmp;
  const size = Math.min(width, height) * 0.68;
  const baseR = size * 0.5;

  // 1. Soft diffused WorkBlob ambient aura (.incord-blob-aura).
  const auraR = baseR * (1.58 + lvl * 0.34 + Math.sin(timeSec * 1.3) * 0.05);
  const aura = ctx.createRadialGradient(cx, cy, baseR * 0.15, cx, cy, auraR);
  aura.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.32 + lvl * 0.2).toFixed(3)})`);
  aura.addColorStop(0.46, `rgba(${r}, ${g}, ${b}, 0.10)`);
  aura.addColorStop(0.75, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = aura;
  ctx.beginPath();
  ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
  ctx.fill();

  // 2. Smooth organic drop silhouette matching `blob.css` `incord-blob-morph` (low-harmonic, never spiky).
  const points = 80;
  const morphSpeed = state === "speaking" ? 2.2 : state === "thinking" ? 1.4 : 0.72;
  const scalePulse = 1 + (state === "speaking" ? lvl * 0.12 : lvl * 0.05);

  const traceBlob = () => {
    ctx.beginPath();
    for (let i = 0; i <= points; i++) {
      const theta = (i / points) * Math.PI * 2;
      // Gentle 2- and 3-lobe CSS border-radius organic asymmetry matching 42% 58% 55% 45% / 48% 42% 58% 52%.
      const wave =
        Math.sin(theta * 2 + timeSec * morphSpeed + 0.6) * 0.055 +
        Math.cos(theta * 3 - timeSec * morphSpeed * 0.8) * (0.032 + lvl * 0.025);
      const rad = baseR * scalePulse * (1 + wave);
      const px = cx + Math.cos(theta) * rad;
      const py = cy + Math.sin(theta) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  // Transparent liquid-glass fill (.incord-blob-body radial-gradient).
  traceBlob();
  const glassGrad = ctx.createRadialGradient(
    cx - baseR * 0.4,
    cy - baseR * 0.56,
    baseR * 0.05,
    cx,
    cy,
    baseR * 1.24,
  );
  glassGrad.addColorStop(0, "rgba(255, 255, 255, 0.30)");
  glassGrad.addColorStop(0.45, "rgba(255, 255, 255, 0.05)");
  glassGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${(0.28 + lvl * 0.14).toFixed(3)})`);
  ctx.fillStyle = glassGrad;
  ctx.fill();

  // Inner bottom accent reflection + top-left specular glass sheen (.incord-blob-body::before).
  ctx.save();
  traceBlob();
  ctx.clip();

  const innerBottom = ctx.createRadialGradient(cx, cy + baseR * 0.92, baseR * 0.05, cx, cy + baseR * 0.72, baseR * 0.95);
  innerBottom.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.40)`);
  innerBottom.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = innerBottom;
  ctx.fillRect(cx - baseR * 1.3, cy - baseR * 1.3, baseR * 2.6, baseR * 2.6);

  ctx.save();
  ctx.translate(cx - baseR * 0.36, cy - baseR * 0.46);
  ctx.rotate(-0.48);
  const sheen = ctx.createRadialGradient(0, 0, 1, 0, 0, baseR * 0.34);
  sheen.addColorStop(0, "rgba(255, 255, 255, 0.52)");
  sheen.addColorStop(0.7, "rgba(255, 255, 255, 0.16)");
  sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = sheen;
  ctx.scale(1.55, 0.92);
  ctx.beginPath();
  ctx.arc(0, 0, baseR * 0.28, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.restore();

  // Crisp 1px translucent glass rim + soft outer accent glow.
  ctx.save();
  ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${(0.45 + lvl * 0.25).toFixed(3)})`;
  ctx.shadowBlur = 18;
  traceBlob();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();

  // 3. Company Studio WorkBlob minimalist pure-white vertical pill eyes (.incord-blob-face / .incord-blob-eye).
  const eyeW = Math.max(4, size * 0.064);
  const baseEyeH =
    state === "thinking"
      ? size * 0.105
      : state === "speaking"
        ? size * (0.145 + lvl * 0.03)
        : size * 0.158;
  const blinkCycle = timeSec % 4.4;
  const blinkScale = blinkCycle > 4.24 ? 0.12 : 1;
  const eyeH = Math.max(2, baseEyeH * blinkScale);
  const eyeGap = size * 0.118;
  const gazeX = state === "thinking" ? -size * 0.035 : Math.sin(timeSec * 0.65) * size * 0.018;
  const gazeY = state === "thinking" ? -size * 0.035 : Math.cos(timeSec * 0.52) * size * 0.012;
  const eyeCenterY = cy - size * 0.03 + gazeY;

  ctx.fillStyle = "#ffffff";
  for (const sign of [-1, 1]) {
    const ex = cx + sign * (eyeGap * 0.5 + eyeW * 0.5) + gazeX - eyeW * 0.5;
    const ey = eyeCenterY - eyeH * 0.5;
    ctx.beginPath();
    ctx.roundRect(ex, ey, eyeW, eyeH, Math.min(5, eyeW * 0.5));
    ctx.fill();
  }

  // 4. Three subtle floating white dots above the eyes while thinking (.incord-blob-dots).
  if (state === "thinking") {
    const dotY = cy - baseR * 0.54;
    for (let i = 0; i < 3; i++) {
      const phase = Math.sin(timeSec * 4.8 - i * 0.85);
      const lift = Math.max(0, phase) * 3.5;
      const alpha = 0.45 + Math.max(0, phase) * 0.55;
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(cx + (i - 1) * 9, dotY - lift, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 5. Crisp floating status caption underneath.
  ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
  ctx.font = `600 ${Math.max(11, Math.round(width * 0.05))}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(label || STATE_LABEL[state], cx, height - Math.max(6, height * 0.03));

  ctx.restore();
}
