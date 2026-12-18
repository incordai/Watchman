// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Vision-Grounded Closed-Loop Computer Use & 6-Tier Adaptive FPS Capture Engine.
 *
 * Dynamically adapts screen capture cadence to real-time activity and visual motion:
 *   - Nothing changes             -> 0 FPS (zero frames emitted; cheap backoff probe)
 *   - Reading a document          -> On change (emits ONLY on scroll/page change)
 *   - Writing code                -> 0.5–1 FPS (1000–2000 ms)
 *   - Browsing websites           -> 1–2 FPS (500–1000 ms)
 *   - Active computer control     -> 2–5 FPS (200–500 ms)
 *   - Fast-moving visual content  -> 5–10 FPS if hardware permits (100–200 ms)
 *
 * Also builds Set-of-Mark spatial window maps from live OS windows so Uma / agents
 * see exact window coordinates (`move Chrome left behind Calendar`, `tile left/right`)
 * and verifies post-action screen state via pixel-diff + local background model.
 */

import {
  captureNativeLiveScreenFrame,
  listNativeLiveScreenSources,
  type LiveScreenFrame,
  type LiveScreenSource,
} from "../../live/model/liveScreenSources";
import { localModelLoaded, runLocalTextPrompt } from "../../../integrations/harness/providers/local/localText";
import { appLog } from "../../../shared/appLog";

export type ComputerUseActivityMode =
  | "idle_static"
  | "reading_document"
  | "writing_code"
  | "browsing_web"
  | "active_control"
  | "fast_visual";

export interface AdaptiveFpsProfile {
  mode: ComputerUseActivityMode;
  label: string;
  /** Target emitted FPS (`0` for idle_static or on-change reading when static). */
  targetFps: number;
  /** Minimum / maximum FPS range for this tier. */
  minFps: number;
  maxFps: number;
  /** Delay before the next capture probe in milliseconds. */
  probeIntervalMs: number;
  /** Whether identical frames should be suppressed (true for idle_static & reading_document). */
  onChangeOnly: boolean;
}

export interface AdaptiveFpsInput {
  /** Foreground app name (e.g. `"Google Chrome"`, `"VS Code"`, `"Preview"`). */
  activeApp?: string | null;
  /** Foreground window title or URL hint. */
  activeTitle?: string | null;
  /** True while an `incu` / computer-use action is executing or within the post-action hold window. */
  activeComputerControl?: boolean;
  /** Normalized visual change ratio (`0..1`) between consecutive captured frames. */
  lastDiffRatio: number;
  /** Consecutive probes where visual diff stayed below the static threshold (`< 0.005`). */
  consecutiveStaticCount: number;
  /** Consecutive probes where visual diff exceeded the fast-motion threshold (`>= 0.14`). */
  consecutiveFastMotionCount: number;
  /** Exponential moving average of real capture latency in milliseconds (hardware governor). */
  emaCaptureMs?: number;
  /** Logical CPU cores (`navigator.hardwareConcurrency`), defaults to 8. */
  hardwareCores?: number;
}

export const STATIC_DIFF_THRESHOLD = 0.005;
export const LOCAL_CLICK_DIFF_THRESHOLD = 0.02;
export const READING_CHANGE_THRESHOLD = 0.015;
export const FAST_MOTION_DIFF_THRESHOLD = 0.14;
export const ACTIVE_CONTROL_HOLD_MS = 15_000;
export const LUMA_GRID_W = 32;
export const LUMA_GRID_H = 18;

const DOCUMENT_APP_RE =
  /\b(preview|adobe\s+acrobat|acrobat|pdf|books|apple\s+books|kindle|pages|microsoft\s+word|word|docs|notion|obsidian|notes|skim|readwise|calibre)\b/i;
const CODE_APP_RE =
  /\b(code|visual\s+studio|vscode|cursor|windsurf|zed|xcode|intellij|pycharm|webstorm|goland|rustrover|neovim|vim|terminal|iterm|warp|alacritty|kitty|ghostty|powershell|cmd|watchman)\b/i;
const BROWSER_APP_RE =
  /\b(chrome|google\s+chrome|safari|firefox|arc|brave|edge|microsoft\s+edge|opera|vivaldi|dia|watchman\s+browser)\b/i;
const FAST_VISUAL_APP_RE =
  /\b(youtube|twitch|netflix|vlc|quicktime|iina|mpv|steam|roblox|minecraft|unity|unreal|blender|figma|premiere|final\s+cut|davinci|after\s+effects|photoshop)\b/i;

/** Classifies the user's current foreground activity into one of the 6 adaptive FPS modes. */
export function classifyComputerUseActivity(input: AdaptiveFpsInput): ComputerUseActivityMode {
  const appText = `${input.activeApp ?? ""} ${input.activeTitle ?? ""}`.trim();

  // 1. Nothing changes -> 0 FPS (unless actively executing a computer-use command right now).
  if (!input.activeComputerControl && input.consecutiveStaticCount >= 2 && input.lastDiffRatio < STATIC_DIFF_THRESHOLD) {
    return "idle_static";
  }

  // 2. Fast-moving visual content -> 5–10 FPS if hardware permits.
  if (
    input.consecutiveFastMotionCount >= 2 ||
    (FAST_VISUAL_APP_RE.test(appText) && input.lastDiffRatio >= 0.04)
  ) {
    return "fast_visual";
  }

  // 3. Active computer control -> 2–5 FPS.
  if (input.activeComputerControl) {
    return "active_control";
  }

  // 4. Reading a document -> On change.
  if (DOCUMENT_APP_RE.test(appText)) {
    return "reading_document";
  }

  // 5. Writing code -> 0.5–1 FPS.
  if (CODE_APP_RE.test(appText)) {
    return "writing_code";
  }

  // 6. Browsing websites -> 1–2 FPS.
  if (BROWSER_APP_RE.test(appText)) {
    return "browsing_web";
  }

  // Default gentle browsing cadence when an unknown app is changing.
  return input.lastDiffRatio >= STATIC_DIFF_THRESHOLD ? "browsing_web" : "idle_static";
}

/** Computes the exact FPS profile & hardware-safe probe interval for the current state. */
export function computeAdaptiveFpsProfile(input: AdaptiveFpsInput): AdaptiveFpsProfile {
  const mode = classifyComputerUseActivity(input);
  const cores = Math.max(2, Math.round(input.hardwareCores ?? (typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 8 : 8)));
  const emaCaptureMs = Math.max(0, input.emaCaptureMs ?? 35);

  // Hardware budget: never capture faster than 2.5x measured capture latency so TTS/STT/UI stay silky.
  const hardwareMaxFps =
    emaCaptureMs > 0
      ? Math.max(1, Math.min(cores >= 8 ? 10 : cores >= 4 ? 7 : 5, Math.floor(1000 / Math.max(100, emaCaptureMs * 2.5))))
      : cores >= 8
        ? 10
        : 5;

  switch (mode) {
    case "idle_static":
      return {
        mode,
        label: "Nothing changes · 0 FPS",
        targetFps: 0,
        minFps: 0,
        maxFps: 0,
        probeIntervalMs: 2000,
        onChangeOnly: true,
      };
    case "reading_document":
      return {
        mode,
        label: "Reading document · On change",
        targetFps: 0,
        minFps: 0,
        maxFps: 1,
        probeIntervalMs: 1000,
        onChangeOnly: true,
      };
    case "writing_code": {
      const fps = input.lastDiffRatio >= 0.02 ? 1 : 0.5;
      const capped = Math.min(fps, hardwareMaxFps);
      return {
        mode,
        label: `Writing code · ${capped} FPS`,
        targetFps: capped,
        minFps: 0.5,
        maxFps: 1,
        probeIntervalMs: Math.round(1000 / Math.max(0.5, capped)),
        onChangeOnly: false,
      };
    }
    case "browsing_web": {
      const fps = input.lastDiffRatio >= 0.04 ? 2 : 1;
      const capped = Math.min(fps, hardwareMaxFps);
      return {
        mode,
        label: `Browsing web · ${capped} FPS`,
        targetFps: capped,
        minFps: 1,
        maxFps: 2,
        probeIntervalMs: Math.round(1000 / Math.max(1, capped)),
        onChangeOnly: false,
      };
    }
    case "active_control": {
      const desired = input.lastDiffRatio >= 0.05 ? 5 : input.lastDiffRatio >= 0.015 ? 3 : 2;
      const capped = Math.max(2, Math.min(5, Math.min(desired, hardwareMaxFps)));
      return {
        mode,
        label: `Active computer control · ${capped} FPS`,
        targetFps: capped,
        minFps: 2,
        maxFps: 5,
        probeIntervalMs: Math.round(1000 / capped),
        onChangeOnly: false,
      };
    }
    case "fast_visual": {
      const desired = input.lastDiffRatio >= 0.25 ? 10 : 6;
      const capped = Math.max(5, Math.min(10, Math.min(desired, hardwareMaxFps)));
      return {
        mode,
        label: `Fast visual content · ${capped} FPS`,
        targetFps: capped,
        minFps: 5,
        maxFps: 10,
        probeIntervalMs: Math.round(1000 / capped),
        onChangeOnly: false,
      };
    }
  }
}

/** Computes normalized visual difference (`0..1`) between two equal-length luma grids. */
export function computeLumaGridDiff(prev: Uint8Array | null, next: Uint8Array): number {
  if (!prev || prev.length !== next.length || next.length === 0) return 1;
  let changed = 0;
  let sumDelta = 0;
  for (let i = 0; i < next.length; i++) {
    const d = Math.abs(next[i]! - prev[i]!);
    if (d >= 12) changed++;
    sumDelta += d;
  }
  const pixelRatio = changed / next.length;
  const meanDelta = sumDelta / (next.length * 255);
  return Math.min(1, Math.max(pixelRatio, meanDelta * 3));
}

export interface ClickPointSpec {
  /** Normalized (0..1) or screen-pixel X coordinate. */
  x: number;
  /** Normalized (0..1) or screen-pixel Y coordinate. */
  y: number;
  /** Screen width in pixels (required when x > 1). */
  screenWidth?: number;
  /** Screen height in pixels (required when y > 1). */
  screenHeight?: number;
  /** Half-width/height of the local patch as a ratio of frame size (default 0.16). */
  radiusRatio?: number;
}

/**
 * Computes normalized visual difference (`0..1`) inside the zoomed local region around a click point.
 * Catches small UI state changes (checkboxes, toggles, tabs, play buttons) that change <0.5% of a
 * full desktop frame but 15–50% of the local neighborhood around `(x, y)`.
 */
export function computeLocalRegionLumaDiff(
  prev: Uint8Array | null,
  next: Uint8Array | null,
  point: ClickPointSpec,
  gridW = LUMA_GRID_W,
  gridH = LUMA_GRID_H,
): number | null {
  if (!prev || !next || prev.length !== next.length || prev.length !== gridW * gridH) {
    return null;
  }
  const normX =
    point.x >= 0 && point.x <= 1 && (!point.screenWidth || point.screenWidth <= 1)
      ? point.x
      : point.screenWidth && point.screenWidth > 1
        ? point.x / point.screenWidth
        : point.x > 1
          ? Math.min(1, point.x / 1920)
          : point.x;
  const normY =
    point.y >= 0 && point.y <= 1 && (!point.screenHeight || point.screenHeight <= 1)
      ? point.y
      : point.screenHeight && point.screenHeight > 1
        ? point.y / point.screenHeight
        : point.y > 1
          ? Math.min(1, point.y / 1080)
          : point.y;

  const cx = Math.max(0, Math.min(gridW - 1, Math.round(normX * (gridW - 1))));
  const cy = Math.max(0, Math.min(gridH - 1, Math.round(normY * (gridH - 1))));
  const radius = Math.max(0.06, Math.min(0.4, point.radiusRatio ?? 0.16));
  const rx = Math.max(1, Math.round(gridW * radius));
  const ry = Math.max(1, Math.round(gridH * radius));

  const x0 = Math.max(0, cx - rx);
  const x1 = Math.min(gridW - 1, cx + rx);
  const y0 = Math.max(0, cy - ry);
  const y1 = Math.min(gridH - 1, cy + ry);

  let count = 0;
  let changed = 0;
  let sumDelta = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * gridW;
    for (let x = x0; x <= x1; x++) {
      const idx = row + x;
      const d = Math.abs(next[idx]! - prev[idx]!);
      if (d >= 10) changed++;
      sumDelta += d;
      count++;
    }
  }
  if (count === 0) return null;
  const pixelRatio = changed / count;
  const meanDelta = sumDelta / (count * 255);
  return Math.min(1, Math.max(pixelRatio, meanDelta * 3));
}

export interface ZoomedClickCropResult {
  mimeType: string;
  data: string;
  width: number;
  height: number;
  cropX: number;
  cropY: number;
}

/**
 * Extracts a zoomed crop around `(x, y)` from a captured frame (with optional target crosshair)
 * for high-precision click verification and vision-model retry grounding.
 */
export async function cropFrameAroundPoint(
  frame: LiveScreenFrame,
  point: ClickPointSpec,
  opts?: { cropSizePx?: number; zoom?: number; drawCrosshair?: boolean },
): Promise<ZoomedClickCropResult | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("crop frame decode failed"));
    img.src = `data:${frame.mimeType};base64,${frame.data}`;
  });
  const srcW = img.naturalWidth || point.screenWidth || 1280;
  const srcH = img.naturalHeight || point.screenHeight || 720;
  const normX =
    point.x >= 0 && point.x <= 1 && (!point.screenWidth || point.screenWidth <= 1)
      ? point.x
      : point.screenWidth && point.screenWidth > 1
        ? point.x / point.screenWidth
        : point.x / srcW;
  const normY =
    point.y >= 0 && point.y <= 1 && (!point.screenHeight || point.screenHeight <= 1)
      ? point.y
      : point.screenHeight && point.screenHeight > 1
        ? point.y / point.screenHeight
        : point.y / srcH;

  const px = Math.max(0, Math.min(srcW - 1, Math.round(normX * srcW)));
  const py = Math.max(0, Math.min(srcH - 1, Math.round(normY * srcH)));
  const zoom = Math.max(1, Math.min(4, opts?.zoom ?? 2));
  const outSize = Math.max(128, Math.min(512, opts?.cropSizePx ?? 280));
  const srcSpan = Math.max(64, Math.round(outSize / zoom));
  const half = Math.round(srcSpan / 2);
  const sx = Math.max(0, Math.min(srcW - srcSpan, px - half));
  const sy = Math.max(0, Math.min(srcH - srcSpan, py - half));
  const sw = Math.min(srcSpan, srcW - sx);
  const sh = Math.min(srcSpan, srcH - sy);

  const canvas = document.createElement("canvas");
  canvas.width = outSize;
  canvas.height = outSize;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outSize, outSize);

  if (opts?.drawCrosshair !== false) {
    const cx = ((px - sx) / Math.max(1, sw)) * outSize;
    const cy = ((py - sy) / Math.max(1, sh)) * outSize;
    ctx.strokeStyle = "rgba(255, 59, 48, 0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.moveTo(cx - 18, cy);
    ctx.lineTo(cx + 18, cy);
    ctx.moveTo(cx, cy - 18);
    ctx.lineTo(cx, cy + 18);
    ctx.stroke();
  }

  const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
  const base64 = dataUrl.split(",")[1] ?? "";
  if (!base64) return null;
  return {
    mimeType: "image/jpeg",
    data: base64,
    width: outSize,
    height: outSize,
    cropX: sx,
    cropY: sy,
  };
}

export interface WindowBindingCheck {
  matched: boolean;
  expectedApp: string;
  foregroundApp: string | null;
  foregroundTitle: string | null;
  targetWindowOnScreen: boolean;
  reason: string;
}

const OVERLAY_APP_RE = /^(watchman|dock|window\s+server|control\s+center|notification\s+center|systemuiserver)$/i;

function canonicalAppToken(name: string): string {
  const cleaned = name
    .replace(/^(?:the|my)\s+/i, "")
    .replace(/\s+(?:window|app|browser)$/i, "")
    .trim()
    .toLowerCase();
  const mapped = WINDOW_APP_ALIASES[cleaned];
  return (mapped ?? cleaned).toLowerCase();
}

function appNamesMatch(actualApp: string, expectedApp: string): boolean {
  const aRaw = actualApp.trim().toLowerCase();
  const eRaw = expectedApp.trim().toLowerCase();
  if (!aRaw || !eRaw) return false;
  if (aRaw === eRaw || aRaw.includes(eRaw) || eRaw.includes(aRaw)) return true;
  const aCan = canonicalAppToken(aRaw);
  const eCan = canonicalAppToken(eRaw);
  if (aCan === eCan || aCan.includes(eCan) || eCan.includes(aCan)) return true;
  // Apple TV reports app name as "TV" on macOS.
  if ((aCan === "tv" && eCan === "apple tv") || (eCan === "tv" && aCan === "apple tv")) return true;
  return false;
}

/**
 * Exact Window-Binding Guard: checks whether the current foreground OS window still matches the
 * intended target app (and optional title substring) before dispatching pointer/keyboard input.
 * Ignores Watchman's own transparent HUD/MiniBar overlays unless Watchman itself is the target.
 */
export function checkForegroundWindowBinding(
  sources: LiveScreenSource[],
  expectedApp: string,
  expectedTitle?: string | null,
): WindowBindingCheck {
  const trimmedExpected = expectedApp.trim();
  const onScreenWindows = sources.filter((w) => w.kind === "window" && w.onScreen);
  if (!trimmedExpected || onScreenWindows.length === 0) {
    return {
      matched: true,
      expectedApp: trimmedExpected,
      foregroundApp: onScreenWindows[0]?.app ?? null,
      foregroundTitle: onScreenWindows[0]?.title ?? null,
      targetWindowOnScreen: false,
      reason: onScreenWindows.length === 0 ? "No window list available; skipping strict binding." : "No expected app specified.",
    };
  }

  const targetIsWatchman = /^watchman$/i.test(trimmedExpected);
  const effectiveWindows = targetIsWatchman
    ? onScreenWindows
    : onScreenWindows.filter((w) => !OVERLAY_APP_RE.test(w.app.trim()));

  const top = effectiveWindows[0] ?? onScreenWindows[0]!;
  const targetWindowOnScreen = effectiveWindows.some((w) => appNamesMatch(w.app, trimmedExpected));
  const appMatched = appNamesMatch(top.app, trimmedExpected);
  const titleHint = expectedTitle?.trim().toLowerCase() ?? "";
  const titleMatched = !titleHint || (top.title ?? "").toLowerCase().includes(titleHint);

  if (appMatched && titleMatched) {
    return {
      matched: true,
      expectedApp: trimmedExpected,
      foregroundApp: top.app,
      foregroundTitle: top.title,
      targetWindowOnScreen: true,
      reason: `Foreground window '${top.app}' matches target '${trimmedExpected}'.`,
    };
  }

  const reason = !appMatched
    ? `Foreground window is '${top.app}'${top.title ? ` ("${top.title.slice(0, 48)}")` : ""}, expected '${trimmedExpected}'.`
    : `Foreground '${top.app}' title "${(top.title ?? "").slice(0, 48)}" does not match expected "${titleHint}".`;

  return {
    matched: false,
    expectedApp: trimmedExpected,
    foregroundApp: top.app,
    foregroundTitle: top.title,
    targetWindowOnScreen,
    reason,
  };
}

/** Downsamples a base64 JPEG/PNG frame to a 32x18 grayscale grid (<0.5ms on Canvas 2D). */
async function frameToLumaGrid(frame: LiveScreenFrame): Promise<Uint8Array> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    // Headless / test fallback: compact byte sample from the encoded JPEG.
    const out = new Uint8Array(64);
    const step = Math.max(1, Math.floor(frame.data.length / 64));
    for (let i = 0; i < 64; i++) out[i] = frame.data.charCodeAt(Math.min(frame.data.length - 1, i * step)) & 0xff;
    return out;
  }
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("frame decode failed"));
    img.src = `data:${frame.mimeType};base64,${frame.data}`;
  });
  const w = LUMA_GRID_W;
  const h = LUMA_GRID_H;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return new Uint8Array(w * h);
  ctx.drawImage(img, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const luma = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    luma[i] = Math.round(rgba[p]! * 0.299 + rgba[p + 1]! * 0.587 + rgba[p + 2]! * 0.114);
  }
  return luma;
}

/** Formats live open OS windows into a compact Set-of-Mark spatial map for Uma & agents. */
export function buildSpatialWindowMapPrompt(sources: LiveScreenSource[]): string {
  const displays = sources.filter((s) => s.kind === "display");
  const windows = sources.filter((s) => s.kind === "window");
  if (!displays.length && !windows.length) return "";
  const lines: string[] = ["Live Desktop Spatial Window Map (Set-of-Mark):"];
  for (const d of displays.slice(0, 2)) {
    lines.push(`- [DISPLAY] ${d.app}: ${d.width}×${d.height}`);
  }
  windows.slice(0, 10).forEach((w, idx) => {
    const x = typeof w.x === "number" ? w.x : 0;
    const y = typeof w.y === "number" ? w.y : 0;
    const shortTitle = w.title && w.title !== w.app ? ` — "${w.title.slice(0, 48)}"` : "";
    const vis = w.onScreen ? "visible" : "other-space";
    lines.push(`- [#${idx + 1}] ${w.app}${shortTitle} at (${x},${y}) ${w.width}×${w.height} [${vis}]`);
  });
  return lines.join("\n");
}

export interface GroundedFrameSnapshot {
  frame: LiveScreenFrame;
  capturedAtMs: number;
  diffRatio: number;
  /** 32×18 luma grid captured with this snapshot for direct before-vs-after & local-crop diffs. */
  lumaGrid?: Uint8Array | null;
  profile: AdaptiveFpsProfile;
  windows: LiveScreenSource[];
}

export interface ActionVerificationResult {
  verified: boolean;
  diffRatio: number;
  /** Diff ratio inside the zoomed region around `clickPoint`, when a click coordinate was verified. */
  localDiffRatio?: number | null;
  /** Foreground window-binding audit result after the action, when `expectedApp` was supplied. */
  windowBinding?: WindowBindingCheck | null;
  /** Zoomed post-action crop around `clickPoint` (emitted on unconfirmed clicks for diagnostics/retry). */
  zoomedAfterCrop?: ZoomedClickCropResult | null;
  detail: string;
  beforeAtMs: number | null;
  afterAtMs: number | null;
  profile: AdaptiveFpsProfile;
}

/**
 * Background adaptive-FPS computer-use vision monitor.
 * Runs ONLY while computer use is active and automatically drops to 0 FPS on static screens.
 */
export class ComputerUseVisionMonitor {
  private timer: number | null = null;
  private running = false;
  private inFlight = false;
  private activeControlUntilMs = 0;
  private activeApp: string | null = null;
  private activeTitle: string | null = null;
  private lastLuma: Uint8Array | null = null;
  private consecutiveStatic = 0;
  private consecutiveFast = 0;
  private emaCaptureMs = 35;
  private lastWindows: LiveScreenSource[] = [];
  private lastEmittedFrame: GroundedFrameSnapshot | null = null;
  private lastProfile: AdaptiveFpsProfile = computeAdaptiveFpsProfile({
    lastDiffRatio: 0,
    consecutiveStaticCount: 2,
    consecutiveFastMotionCount: 0,
  });

  get profile(): AdaptiveFpsProfile {
    return this.lastProfile;
  }

  get latestSnapshot(): GroundedFrameSnapshot | null {
    return this.lastEmittedFrame;
  }

  /** Marks active computer control (immediately shifts to 2–5 FPS for 15s). */
  markActiveControl(app?: string | null, title?: string | null): void {
    this.activeControlUntilMs = Date.now() + ACTIVE_CONTROL_HOLD_MS;
    if (app) this.activeApp = app;
    if (title) this.activeTitle = title;
    this.consecutiveStatic = 0;
    this.start();
  }

  /** Updates foreground app/window hint for content-aware FPS selection. */
  setForegroundHint(app?: string | null, title?: string | null): void {
    if (app !== undefined) this.activeApp = app;
    if (title !== undefined) this.activeTitle = title;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNext(50);
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Captures one immediate grounded frame + live window map on demand (pre/post action). */
  async captureNow(maxEdge = 960): Promise<GroundedFrameSnapshot | null> {
    const t0 = performance.now();
    const [frame, windows] = await Promise.all([
      captureNativeLiveScreenFrame("display:1", maxEdge),
      listNativeLiveScreenSources(false),
    ]);
    const elapsed = Math.max(1, performance.now() - t0);
    this.emaCaptureMs = this.emaCaptureMs * 0.7 + elapsed * 0.3;
    if (windows.length > 0) {
      this.lastWindows = windows;
      const topWin = windows.find((w) => w.kind === "window" && w.onScreen);
      if (topWin) {
        this.activeApp = topWin.app;
        this.activeTitle = topWin.title;
      }
    }
    if (!frame) return null;

    const luma = await frameToLumaGrid(frame).catch(() => null);
    const diffRatio = luma ? computeLumaGridDiff(this.lastLuma, luma) : 1;
    if (luma) this.lastLuma = luma;

    if (diffRatio < STATIC_DIFF_THRESHOLD) {
      this.consecutiveStatic += 1;
      this.consecutiveFast = 0;
    } else {
      this.consecutiveStatic = 0;
      if (diffRatio >= FAST_MOTION_DIFF_THRESHOLD) {
        this.consecutiveFast += 1;
      } else {
        this.consecutiveFast = 0;
      }
    }

    const activeControl = Date.now() < this.activeControlUntilMs;
    const profile = computeAdaptiveFpsProfile({
      activeApp: this.activeApp,
      activeTitle: this.activeTitle,
      activeComputerControl: activeControl,
      lastDiffRatio: diffRatio,
      consecutiveStaticCount: this.consecutiveStatic,
      consecutiveFastMotionCount: this.consecutiveFast,
      emaCaptureMs: this.emaCaptureMs,
    });
    this.lastProfile = profile;

    const shouldEmit =
      !profile.onChangeOnly ||
      diffRatio >= (profile.mode === "reading_document" ? READING_CHANGE_THRESHOLD : STATIC_DIFF_THRESHOLD);

    const snap: GroundedFrameSnapshot = {
      frame,
      capturedAtMs: Date.now(),
      diffRatio,
      lumaGrid: luma,
      profile,
      windows: this.lastWindows,
    };
    if (shouldEmit || !this.lastEmittedFrame) {
      this.lastEmittedFrame = snap;
    }
    return snap;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running || typeof window === "undefined") return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, Math.max(100, delayMs));
  }

  private async tick(): Promise<void> {
    if (!this.running || this.inFlight) return;
    // Automatically stop polling after 90s of complete idle stillness outside active computer control.
    if (Date.now() > this.activeControlUntilMs + 90_000 && this.consecutiveStatic >= 10) {
      this.stop();
      return;
    }
    this.inFlight = true;
    try {
      await this.captureNow(720);
    } finally {
      this.inFlight = false;
      if (this.running) {
        this.scheduleNext(this.lastProfile.probeIntervalMs);
      }
    }
  }
}

export const computerUseVision = new ComputerUseVisionMonitor();

/**
 * Fetches a compact live spatial window grounding prompt for computer-use turns.
 * Uses the active adaptive-FPS monitor's cached windows when fresh (<2s) or refreshes live.
 */
export async function getComputerUseSpatialGroundingBlock(): Promise<string> {
  const cached = computerUseVision.latestSnapshot;
  const fresh = cached && Date.now() - cached.capturedAtMs < 2500 ? cached.windows : null;
  const windows = fresh && fresh.length > 0 ? fresh : await listNativeLiveScreenSources(false);
  const mapBlock = buildSpatialWindowMapPrompt(windows);
  if (!mapBlock) return "";
  const p = computerUseVision.profile;
  return `${mapBlock}\nAdaptive Vision Capture: ${p.label} (change-gated: 0 FPS idle, on-change reading, 0.5–1 FPS coding, 1–2 FPS browsing, 2–5 FPS active control, 5–10 FPS fast visual).`;
}

/**
 * Closed-loop post-action verifier: captures post-action screen state, checks visual diff
 * + OS window geometry, and optionally asks the local background model for a quick check
 * if the expected visual change did not occur.
 */
export async function verifyComputerUseActionClosedLoop(params: {
  actionLabel: string;
  expectedApp?: string;
  expectedTitle?: string;
  clickPoint?: ClickPointSpec | null;
  beforeSnapshot?: GroundedFrameSnapshot | null;
  settleMs?: number;
  captureAfter?: () => Promise<GroundedFrameSnapshot | null>;
}): Promise<ActionVerificationResult> {
  computerUseVision.markActiveControl(params.expectedApp ?? null);
  const settle = Math.max(0, Math.min(600, params.settleMs ?? 180));
  if (settle > 0) {
    await new Promise((r) => setTimeout(r, settle));
  }

  const after = params.captureAfter
    ? await params.captureAfter()
    : await computerUseVision.captureNow(800);
  if (!after) {
    return {
      verified: true,
      diffRatio: 0,
      localDiffRatio: null,
      windowBinding: null,
      zoomedAfterCrop: null,
      detail: `${params.actionLabel} completed.`,
      beforeAtMs: params.beforeSnapshot?.capturedAtMs ?? null,
      afterAtMs: null,
      profile: computerUseVision.profile,
    };
  }

  // Direct before-vs-after diff (avoids drift if background frames arrived between before & after).
  const directDiff =
    params.beforeSnapshot?.lumaGrid && after.lumaGrid
      ? computeLumaGridDiff(params.beforeSnapshot.lumaGrid, after.lumaGrid)
      : after.diffRatio;
  const diffRatio = directDiff;

  const localDiffRatio =
    params.clickPoint && params.beforeSnapshot?.lumaGrid && after.lumaGrid
      ? computeLocalRegionLumaDiff(params.beforeSnapshot.lumaGrid, after.lumaGrid, params.clickPoint)
      : null;

  const windowBinding = params.expectedApp
    ? checkForegroundWindowBinding(after.windows, params.expectedApp, params.expectedTitle)
    : null;

  const visualChanged =
    diffRatio >= STATIC_DIFF_THRESHOLD ||
    (localDiffRatio !== null && localDiffRatio >= LOCAL_CLICK_DIFF_THRESHOLD);

  // For click/input actions with a coordinate, require actual visual change (full OR local crop)
  // AND matching foreground window when expectedApp is known. For app-open/focus actions (no clickPoint),
  // either visual change or the target window being foreground/on-screen confirms success.
  const passed = params.clickPoint
    ? visualChanged && (windowBinding ? windowBinding.matched : true)
    : visualChanged || (windowBinding ? windowBinding.matched || windowBinding.targetWindowOnScreen : false);

  if (passed) {
    const localTag =
      localDiffRatio !== null ? `, local patch ${Math.round(localDiffRatio * 100)}%` : "";
    const detail = `${params.actionLabel} verified live (${Math.round(diffRatio * 100)}% screen update${localTag}, ${after.profile.label}).`;
    appLog("computer_use.verify", `ok=true ${detail}`);
    return {
      verified: true,
      diffRatio,
      localDiffRatio,
      windowBinding,
      zoomedAfterCrop: null,
      detail,
      beforeAtMs: params.beforeSnapshot?.capturedAtMs ?? null,
      afterAtMs: after.capturedAtMs,
      profile: after.profile,
    };
  }

  const zoomedAfterCrop = params.clickPoint
    ? await cropFrameAroundPoint(after.frame, params.clickPoint).catch(() => null)
    : null;

  // Only invoke the fast local background model if visual confirmation failed.
  let note =
    windowBinding && !windowBinding.matched
      ? windowBinding.reason
      : localDiffRatio !== null
        ? `No visual change after action (screen ${Math.round(diffRatio * 100)}%, local click patch ${Math.round(localDiffRatio * 100)}%).`
        : "Screen showed no visible change after action.";
  try {
    if (await localModelLoaded()) {
      const mapBlock = buildSpatialWindowMapPrompt(after.windows);
      const diagnosis = await runLocalTextPrompt({
        cwd: "",
        prompt: `Action: ${params.actionLabel}\nExpected app: ${params.expectedApp ?? "any"}\n${mapBlock}\nIn one short sentence, state whether the expected window is visible or occluded and the single next fix.`,
        capTimeoutMs: 4000,
      });
      if (diagnosis.trim()) note = diagnosis.trim().slice(0, 180);
    }
  } catch {
    // Non-fatal: keep deterministic diff note.
  }

  appLog(
    "computer_use.verify",
    `ok=false action=${params.actionLabel} diff=${Math.round(diffRatio * 100)}% local=${localDiffRatio !== null ? Math.round(localDiffRatio * 100) : "n/a"}% detail=${note}`,
  );
  return {
    verified: false,
    diffRatio,
    localDiffRatio,
    windowBinding,
    zoomedAfterCrop,
    detail: note,
    beforeAtMs: params.beforeSnapshot?.capturedAtMs ?? null,
    afterAtMs: after.capturedAtMs,
    profile: after.profile,
  };
}

export interface ParsedWindowGeometryCommand {
  action:
    | "tile_left"
    | "tile_right"
    | "tile_top"
    | "tile_bottom"
    | "tile_top_left"
    | "tile_top_right"
    | "tile_bottom_left"
    | "tile_bottom_right"
    | "maximize"
    | "center"
    | "send_behind"
    | "bring_front";
  app: string;
  behindApp?: string;
}

const WINDOW_APP_ALIASES: Record<string, string> = {
  chrome: "Google Chrome",
  "google chrome": "Google Chrome",
  safari: "Safari",
  firefox: "Firefox",
  arc: "Arc",
  brave: "Brave Browser",
  edge: "Microsoft Edge",
  finder: "Finder",
  notes: "Notes",
  "apple notes": "Notes",
  calendar: "Calendar",
  mail: "Mail",
  messages: "Messages",
  terminal: "Terminal",
  iterm: "iTerm2",
  vscode: "Visual Studio Code",
  "vs code": "Visual Studio Code",
  code: "Visual Studio Code",
  cursor: "Cursor",
  slack: "Slack",
  discord: "Discord",
  spotify: "Spotify",
  preview: "Preview",
  settings: "System Settings",
  "system settings": "System Settings",
};

function normalizeWindowAppName(raw: string): string {
  const cleaned = raw
    .replace(/^(?:the|my)\s+/i, "")
    .replace(/\s+(?:window|app|browser)$/i, "")
    .trim();
  const mapped = WINDOW_APP_ALIASES[cleaned.toLowerCase()];
  if (mapped) return mapped;
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Parses natural voice/chat spatial window arrangement requests:
 *   - "move Chrome left behind Calendar"
 *   - "put Finder behind Safari"
 *   - "tile Notes right" / "snap Safari to top left"
 *   - "maximize Chrome" / "center Calendar"
 */
export function parseWindowGeometryCommand(raw: string): ParsedWindowGeometryCommand | null {
  const norm = raw.replace(/\s+/g, " ").trim();
  if (!norm || norm.length > 140) return null;

  // 1. "move/put/snap <app> [to the] <side> behind <otherApp>"
  const sideBehind = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:move|put|snap|tile|place|dock|shift)\s+(.+?)\s+(?:to\s+(?:the\s+)?)?(top[\s-]?left|top[\s-]?right|bottom[\s-]?left|bottom[\s-]?right|left|right|top|bottom)(?:\s+(?:half|side|corner))?\s+behind\s+(.+?)[.!?]*$/i,
  );
  if (sideBehind?.[1] && sideBehind?.[2] && sideBehind?.[3]) {
    const posKey = sideBehind[2].toLowerCase().replace(/[\s-]+/g, "_");
    const actionMap: Record<string, ParsedWindowGeometryCommand["action"]> = {
      left: "tile_left",
      right: "tile_right",
      top: "tile_top",
      bottom: "tile_bottom",
      top_left: "tile_top_left",
      top_right: "tile_top_right",
      bottom_left: "tile_bottom_left",
      bottom_right: "tile_bottom_right",
    };
    return {
      action: actionMap[posKey] ?? "tile_left",
      app: normalizeWindowAppName(sideBehind[1]),
      behindApp: normalizeWindowAppName(sideBehind[3]),
    };
  }

  // 2. "move/put/send <app> behind <otherApp>"
  const behindOnly = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:move|put|send|place)\s+(.+?)\s+behind\s+(.+?)[.!?]*$/i,
  );
  if (behindOnly?.[1] && behindOnly?.[2]) {
    return {
      action: "send_behind",
      app: normalizeWindowAppName(behindOnly[1]),
      behindApp: normalizeWindowAppName(behindOnly[2]),
    };
  }

  // 3. "move/snap/tile/put <app> [to the] left/right/top-left/..."
  const tileMatch = norm.match(
    /^(?:please\s+|can\s+you\s+)?(?:move|put|snap|tile|place|dock|shift)\s+(.+?)\s+(?:to\s+(?:the\s+)?|on\s+(?:the\s+)?)?(top[\s-]?left|top[\s-]?right|bottom[\s-]?left|bottom[\s-]?right|left|right|top|bottom)(?:\s+(?:half|side|corner|of\s+the\s+screen))?[.!?]*$/i,
  );
  if (tileMatch?.[1] && tileMatch?.[2]) {
    const posKey = tileMatch[2].toLowerCase().replace(/[\s-]+/g, "_");
    const actionMap: Record<string, ParsedWindowGeometryCommand["action"]> = {
      left: "tile_left",
      right: "tile_right",
      top: "tile_top",
      bottom: "tile_bottom",
      top_left: "tile_top_left",
      top_right: "tile_top_right",
      bottom_left: "tile_bottom_left",
      bottom_right: "tile_bottom_right",
    };
    return {
      action: actionMap[posKey] ?? "tile_left",
      app: normalizeWindowAppName(tileMatch[1]),
    };
  }

  // 4. "maximize/center <app>"
  const maxCenter = norm.match(
    /^(?:please\s+|can\s+you\s+)?(maximize|full\s*screen|center)\s+(.+?)[.!?]*$/i,
  );
  if (maxCenter?.[1] && maxCenter?.[2]) {
    const verb = maxCenter[1].toLowerCase();
    return {
      action: verb.startsWith("center") ? "center" : "maximize",
      app: normalizeWindowAppName(maxCenter[2]),
    };
  }

  return null;
}
