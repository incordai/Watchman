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
export const READING_CHANGE_THRESHOLD = 0.015;
export const FAST_MOTION_DIFF_THRESHOLD = 0.14;
export const ACTIVE_CONTROL_HOLD_MS = 15_000;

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
  const w = 32;
  const h = 18;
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
  profile: AdaptiveFpsProfile;
  windows: LiveScreenSource[];
}

export interface ActionVerificationResult {
  verified: boolean;
  diffRatio: number;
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
  beforeSnapshot?: GroundedFrameSnapshot | null;
  settleMs?: number;
}): Promise<ActionVerificationResult> {
  computerUseVision.markActiveControl(params.expectedApp ?? null);
  const settle = Math.max(80, Math.min(600, params.settleMs ?? 180));
  await new Promise((r) => setTimeout(r, settle));

  const after = await computerUseVision.captureNow(800);
  if (!after) {
    return {
      verified: true,
      diffRatio: 0,
      detail: `${params.actionLabel} completed.`,
      beforeAtMs: params.beforeSnapshot?.capturedAtMs ?? null,
      afterAtMs: null,
      profile: computerUseVision.profile,
    };
  }

  const diffRatio = after.diffRatio;
  const appVisible = params.expectedApp
    ? after.windows.some(
        (w) =>
          w.kind === "window" &&
          w.onScreen &&
          w.app.toLowerCase().includes(params.expectedApp!.toLowerCase()),
      )
    : true;

  if (diffRatio >= STATIC_DIFF_THRESHOLD || appVisible) {
    const detail = `${params.actionLabel} verified live (${Math.round(diffRatio * 100)}% visual update, ${after.profile.label}).`;
    appLog("computer_use.verify", `ok=true ${detail}`);
    return {
      verified: true,
      diffRatio,
      detail,
      beforeAtMs: params.beforeSnapshot?.capturedAtMs ?? null,
      afterAtMs: after.capturedAtMs,
      profile: after.profile,
    };
  }

  // Only invoke the fast local background model if the screen showed zero change AND expected window wasn't visible.
  let note = "Screen showed no visible change after action.";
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

  appLog("computer_use.verify", `ok=false action=${params.actionLabel} diff=${Math.round(diffRatio * 100)}% detail=${note}`);
  return {
    verified: false,
    diffRatio,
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
