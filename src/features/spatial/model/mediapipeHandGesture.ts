// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 2 — Google AI Edge / MediaPipe Official GestureRecognizer & 3D World-Space Spatial Engine
 *
 * Runs `@mediapipe/tasks-vision` official ML-trained `GestureRecognizer` (`gesture_recognizer.task`,
 * ~8.0 MB, CORS-verified `Access-Control-Allow-Origin: *`, cached offline in `CacheStorage`) using
 * locally hosted `/mediapipe-wasm/vision/vision_wasm_internal.{js,wasm}` (zero CDN scripts, zero JSPI
 * requirement — works natively on macOS WKWebView, Windows WebView2, and modern browsers).
 *
 * Single official MediaPipe model outputs ALL three signals in one pass:
 *   - ML-trained canned gestures (`Open_Palm`, `Closed_Fist`, `Pointing_Up`, `Victory`, `Thumb_Up`,
 *     `Thumb_Down`, `None`) with confidence threshold — eliminating fragile 2D angle heuristics
 *   - 21 normalized 3D landmarks (`landmarks`) for mirrored One-Euro smoothed fingertip cursor (`#8`)
 *   - 21 true metric 3D world landmarks (`worldLandmarks`, in meters) for aspect-ratio-free,
 *     camera-distance-invariant 3D Pinch detection (`#4` thumb tip ↔ `#8` index tip)
 */

import {
  FilesetResolver,
  GestureRecognizer,
  type Category,
  type Landmark,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import { appLog } from "../../../shared/appLog";

const VISION_WASM_BASE = "/mediapipe-wasm/vision";
const CACHE_NAME = "watchman-mediapipe-vision-v1";

export const HAND_LANDMARKER_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";
export const HAND_LANDMARKER_APPROX_MB = 8.0;

export type VisionDelegate = "GPU" | "CPU";
export type HandTrackerStatus = "idle" | "downloading" | "loading" | "ready" | "error";

export type SpatialGestureKind =
  | "None"
  | "Pointing"
  | "Pinch"
  | "Open_Palm"
  | "Thumb_Up"
  | "Thumb_Down"
  | "Closed_Fist"
  | "Two_Fingers"
  | "Three_Fingers";

export interface HandTrackerState {
  status: HandTrackerStatus;
  delegate: VisionDelegate | null;
  progressPct: number;
  cached: boolean;
  error: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface HandFrameObservation {
  detected: boolean;
  /** Mirrored normalized cursor position in [0, 1] × [0, 1] (top-left origin). */
  cursor: Point2D | null;
  /** Raw unsmoothed mirrored index tip. */
  rawTip: Point2D | null;
  /** Normalized thumb-index pinch ratio relative to palm scale (lower = closer). */
  pinchRatio: number;
  pinching: boolean;
  /** True on the exact rising edge of a pinch gesture (one crisp air-click). */
  pinchClick: boolean;
  gesture: SpatialGestureKind;
  /** Debounced gesture that has been held steady long enough to trigger an action. */
  confirmedGesture: SpatialGestureKind | null;
  landmarks: NormalizedLandmark[] | null;
}

export interface HandDetectResult {
  landmarks?: NormalizedLandmark[][];
  worldLandmarks?: Landmark[][];
  gestures?: Category[][];
}

export interface HandLandmarkerLike {
  detectForVideo(
    image: HTMLVideoElement | HTMLCanvasElement,
    timestampMs: number,
  ): HandDetectResult;
  close(): void;
}

export interface HandLandmarkerTestBackend {
  fetchModel?: (url: string) => Promise<Uint8Array>;
  create: (params: { delegate: VisionDelegate; modelBytes: Uint8Array }) => Promise<HandLandmarkerLike>;
}

const listeners = new Set<() => void>();
let state: HandTrackerState = {
  status: "idle",
  delegate: null,
  progressPct: 0,
  cached: false,
  error: "",
};

let activeLandmarker: { instance: HandLandmarkerLike; delegate: VisionDelegate } | null = null;
let initInFlight: Promise<{ instance: HandLandmarkerLike; delegate: VisionDelegate }> | null = null;
let testBackend: HandLandmarkerTestBackend | null = null;

function emitState(patch: Partial<HandTrackerState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function getHandTrackerState(): HandTrackerState {
  return state;
}

export function subscribeHandTrackerState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests only: injects a mock MediaPipe HandLandmarker backend and resets singleton state. */
export function setHandLandmarkerTestBackend(backend: HandLandmarkerTestBackend | null): void {
  testBackend = backend;
  try {
    activeLandmarker?.instance.close();
  } catch {
    // ignore close error in tests
  }
  activeLandmarker = null;
  initInFlight = null;
  emitState({
    status: "idle",
    delegate: null,
    progressPct: 0,
    cached: false,
    error: "",
  });
}

async function openVisionCache(): Promise<Cache | null> {
  try {
    if (typeof caches === "undefined") return null;
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

export async function refreshCachedHandModel(): Promise<boolean> {
  const cache = await openVisionCache();
  if (!cache) return false;
  const hit = await cache.match(HAND_LANDMARKER_MODEL_URL).catch(() => undefined);
  const cached = Boolean(hit);
  emitState({ cached });
  return cached;
}

async function fetchHandModelBytes(signal?: AbortSignal): Promise<Uint8Array> {
  if (testBackend?.fetchModel) {
    return testBackend.fetchModel(HAND_LANDMARKER_MODEL_URL);
  }
  const cache = await openVisionCache();
  const cached = cache ? await cache.match(HAND_LANDMARKER_MODEL_URL).catch(() => undefined) : undefined;
  if (cached) {
    const bytes = new Uint8Array(await cached.arrayBuffer());
    emitState({ status: "loading", progressPct: 100, cached: true, error: "" });
    return bytes;
  }

  emitState({ status: "downloading", progressPct: 0, error: "" });
  const resp = await fetch(HAND_LANDMARKER_MODEL_URL, { signal });
  if (!resp.ok) {
    throw new Error(`Failed to download hand_landmarker.task (${resp.status} ${resp.statusText})`);
  }
  const totalBytes = Number(resp.headers.get("content-length") || 0) || HAND_LANDMARKER_APPROX_MB * 1024 * 1024;
  let bytes: Uint8Array;
  if (resp.body) {
    const reader = resp.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastReport = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        const now = Date.now();
        if (now - lastReport > 100) {
          lastReport = now;
          emitState({
            status: "downloading",
            progressPct: Math.min(99, Math.round((received / Math.max(1, totalBytes)) * 100)),
          });
        }
      }
    }
    bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await resp.arrayBuffer());
  }

  if (cache) {
    try {
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      await cache.put(
        HAND_LANDMARKER_MODEL_URL,
        new Response(copy, {
          headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.byteLength) },
        }),
      );
    } catch {
      // CacheStorage quota full or private mode — still usable in memory.
    }
  }

  emitState({ status: "loading", progressPct: 100, cached: true, error: "" });
  return bytes;
}

async function createRealHandLandmarker(
  modelBytes: Uint8Array,
  delegate: VisionDelegate,
): Promise<HandLandmarkerLike> {
  const vision = await FilesetResolver.forVisionTasks(VISION_WASM_BASE);
  const recognizer = await GestureRecognizer.createFromOptions(vision, {
    baseOptions: {
      modelAssetBuffer: modelBytes,
      delegate,
    },
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
    cannedGesturesClassifierOptions: {
      scoreThreshold: 0.5,
      maxResults: 1,
    },
  });
  return {
    detectForVideo(image, timestampMs) {
      const res = recognizer.recognizeForVideo(image, timestampMs);
      return {
        landmarks: res.landmarks,
        worldLandmarks: res.worldLandmarks,
        gestures: res.gestures,
      };
    },
    close() {
      recognizer.close();
    },
  };
}

/**
 * Opens the user's webcam safely on macOS WKWebView & Windows WebView2.
 * macOS FaceTime/Continuity cameras throw `OverconstrainedError: Invalid constraint`
 * when given strict `facingMode` or `frameRate.max` constraints, so we try gentle ideal
 * dimensions first and fall back immediately to plain `{ video: true, audio: false }`.
 */
export async function openSpatialCameraStream(): Promise<MediaStream> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera API unavailable");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 360 } },
      audio: false,
    });
  } catch {
    return await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: false,
    });
  }
}

/** Detects Apple WebKit (Safari / macOS WKWebView) where MediaPipe GPU video textures silently fail. */
function isWebKitEngine(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
}

/** Ensures the MediaPipe `HandLandmarker` is loaded (CPU-first on macOS WebKit for reliability, GPU-first elsewhere). */
export async function ensureHandLandmarker(
  signal?: AbortSignal,
  opts?: { forceCpu?: boolean },
): Promise<HandLandmarkerLike> {
  if (activeLandmarker && (!opts?.forceCpu || activeLandmarker.delegate === "CPU")) {
    return activeLandmarker.instance;
  }
  if (opts?.forceCpu && activeLandmarker && activeLandmarker.delegate !== "CPU") {
    disposeHandLandmarker();
  }
  if (initInFlight) {
    const existing = await initInFlight;
    if (!opts?.forceCpu || existing.delegate === "CPU") return existing.instance;
  }

  const boot = (async () => {
    const bytes = await fetchHandModelBytes(signal);
    const preferCpuOnly = Boolean(opts?.forceCpu) || (!testBackend && isWebKitEngine());
    const delegates: VisionDelegate[] = preferCpuOnly ? ["CPU"] : ["GPU", "CPU"];
    let lastError: unknown = null;
    for (const delegate of delegates) {
      try {
        emitState({ status: "loading", delegate, error: "" });
        // Pass a fresh copy per delegate attempt because WASM transfer may detach or consume the buffer.
        const attemptBytes = new Uint8Array(bytes);
        const instance = testBackend
          ? await testBackend.create({ delegate, modelBytes: attemptBytes })
          : await createRealHandLandmarker(attemptBytes, delegate);
        activeLandmarker = { instance, delegate };
        emitState({ status: "ready", delegate, progressPct: 100, cached: true, error: "" });
        appLog("spatial.hand_landmarker_ready", `delegate=${delegate}`);
        return activeLandmarker;
      } catch (err) {
        lastError = err;
        if (signal?.aborted) throw err;
        appLog("spatial.hand_landmarker_delegate_failed", `delegate=${delegate} error=${String(err).slice(0, 160)}`);
      }
    }
    const message = lastError instanceof Error ? lastError.message : String(lastError ?? "HandLandmarker failed");
    emitState({ status: "error", error: message });
    throw lastError instanceof Error ? lastError : new Error(message);
  })();

  initInFlight = boot;
  try {
    const loaded = await boot;
    return loaded.instance;
  } finally {
    if (initInFlight === boot) initInFlight = null;
  }
}

export function disposeHandLandmarker(): void {
  try {
    activeLandmarker?.instance.close();
  } catch {
    // ignore close errors
  }
  activeLandmarker = null;
  initInFlight = null;
  emitState({ status: "idle", delegate: null });
}

/* -------------------------------------------------------------------------- */
/*  One-Euro 2D Filter (low-latency, jitter-free air cursor smoothing)        */
/* -------------------------------------------------------------------------- */

function smoothingAlpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / Math.max(1e-4, dtSec));
}

export class OneEuroFilter2D {
  private lastT: number | null = null;
  private xPrev = 0;
  private yPrev = 0;
  private dxPrev = 0;
  private dyPrev = 0;

  constructor(
    private readonly minCutoff = 1.6,
    private readonly beta = 0.08,
    private readonly dCutoff = 1.0,
  ) {}

  reset(): void {
    this.lastT = null;
  }

  filter(raw: Point2D, timestampMs: number): Point2D {
    if (this.lastT === null) {
      this.lastT = timestampMs;
      this.xPrev = raw.x;
      this.yPrev = raw.y;
      this.dxPrev = 0;
      this.dyPrev = 0;
      return { x: raw.x, y: raw.y };
    }
    const dt = Math.max(0.008, (timestampMs - this.lastT) / 1000);
    this.lastT = timestampMs;

    const aD = smoothingAlpha(this.dCutoff, dt);
    const dx = (raw.x - this.xPrev) / dt;
    const dy = (raw.y - this.yPrev) / dt;
    const edx = aD * dx + (1 - aD) * this.dxPrev;
    const edy = aD * dy + (1 - aD) * this.dyPrev;
    this.dxPrev = edx;
    this.dyPrev = edy;

    const speed = Math.hypot(edx, edy);
    const cutoff = this.minCutoff + this.beta * speed * 10;
    const a = smoothingAlpha(cutoff, dt);
    this.xPrev = a * raw.x + (1 - a) * this.xPrev;
    this.yPrev = a * raw.y + (1 - a) * this.yPrev;

    return {
      x: Math.max(0, Math.min(1, this.xPrev)),
      y: Math.max(0, Math.min(1, this.yPrev)),
    };
  }
}

/* -------------------------------------------------------------------------- */
/*  21-Landmark Geometry: Pinch Ratio & Deterministic Gesture Classifier      */
/* -------------------------------------------------------------------------- */

export interface SpatialGestureGuideItem {
  id: SpatialGestureKind | "Pinch_Drag_Center" | "Nod_Yes" | "Shake_No";
  emoji: string;
  label: string;
  standbyAction: string;
  menuAction: string;
  voiceEquivalent: string;
}

/** Single source of truth for Settings › Gestures and General gesture icons guide (strict 1 Gesture = 1 Task — zero gesture overlap). */
export const SPATIAL_GESTURE_GUIDE: readonly SpatialGestureGuideItem[] = [
  {
    id: "Open_Palm",
    emoji: "🪷",
    label: "Open Lotus (Open Palm)",
    standbyAction: "Hold ~0.6 s while minimized on MiniBar to bloom open the transparent Air Menu (disabled inside open Watchman app so hand movement while talking never minimizes Watchman)",
    menuAction: "Does nothing while Air Menu is already open (no accidental repeats)",
    voiceEquivalent: "“Open items” / “Show menu”",
  },
  {
    id: "Two_Fingers",
    emoji: "✌️",
    label: "Victory / Peace Sign (Smart Close)",
    standbyAction: "—",
    menuAction:
      "Hold ~0.85 s (away from icons): 0 apps open → close Air Menu · 1 app → close it · 2+ apps → blink windows so Head Shake No / Nod Yes picks which to close",
    voiceEquivalent: "“Close” / “Close app” / “Close <app>” / “Close menu”",
  },
  {
    id: "Pointing",
    emoji: "☝️",
    label: "Index Point (Open Sub-Menu)",
    standbyAction: "— (never accidentally opens Air Menu)",
    menuAction: "Point with your index finger and hold steady over an app icon to open its sub-menu beside the rail (never launches app directly)",
    voiceEquivalent: "Say any app name (“X”, “Instagram”, “TikTok”, “Notepad”, “Projects”)",
  },
  {
    id: "Pinch_Drag_Center",
    emoji: "🤏",
    label: "Pinch & Drag to Center (Open App)",
    standbyAction: "—",
    menuAction: "Pinch any app icon with thumb + index, drag it into the center ring around Uma, and release to launch that app’s main page directly",
    voiceEquivalent: "“Open X” → “Yes”",
  },
  {
    id: "Thumb_Down",
    emoji: "👎",
    label: "Thumb Down (Minimize)",
    standbyAction: "Hold ~1.1 s while full Watchman app is open to minimize onto the floating MiniBar",
    menuAction: "Minimize the last opened corner app into the Air Menu dock (or minimize Watchman to bar when 0 apps open)",
    voiceEquivalent: "“Minimize” / “Minimize app”",
  },
  {
    id: "Nod_Yes",
    emoji: "↕️",
    label: "Head Nod (Yes)",
    standbyAction: "—",
    menuAction: "Nod down and back up (after Uma asks) to confirm closing the blinking window or launching the blinking sub-menu option",
    voiceEquivalent: "“Yes” / “Confirm”",
  },
  {
    id: "Shake_No",
    emoji: "↔️",
    label: "Head Shake (No / Next)",
    standbyAction: "—",
    menuAction: "Shake left-right to move the blinking highlight to the next open window or next sub-menu option (A → B → C → D)",
    voiceEquivalent: "“No” / “Next” / “Skip”",
  },
];

/**
 * Maps Google MediaPipe GestureRecognizer's ML canned category to Watchman's SpatialGestureKind.
 * Returns `null` when the model returns `"None"` or confidence is below `minScore`.
 */
export function mapMediaPipeGesture(
  categories?: readonly { categoryName: string; score: number }[] | null,
  minScore = 0.52,
): SpatialGestureKind | null {
  const top = categories?.[0];
  if (!top || top.score < minScore) return null;
  switch (top.categoryName) {
    case "Open_Palm":
      return "Open_Palm";
    case "Closed_Fist":
      return "Closed_Fist";
    case "Pointing_Up":
      return "Pointing";
    case "Thumb_Up":
      return "Thumb_Up";
    case "Thumb_Down":
      return "Thumb_Down";
    case "Victory":
      return "Two_Fingers";
    default:
      return null;
  }
}

function dist2D(a: NormalizedLandmark, b: NormalizedLandmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(a: Landmark, b: Landmark): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** 3D cosine similarity at the PIP joint (`mcp -> pip` vs `pip -> tip`): ~1.0 when straight, <0.45 when curled. */
function jointStraightness(
  mcp: NormalizedLandmark,
  pip: NormalizedLandmark,
  tip: NormalizedLandmark,
): number {
  const v1x = pip.x - mcp.x;
  const v1y = pip.y - mcp.y;
  const v1z = (pip.z ?? 0) - (mcp.z ?? 0);
  const v2x = tip.x - pip.x;
  const v2y = tip.y - pip.y;
  const v2z = (tip.z ?? 0) - (pip.z ?? 0);
  const m1 = Math.hypot(v1x, v1y, v1z);
  const m2 = Math.hypot(v2x, v2y, v2z);
  if (m1 < 1e-4 || m2 < 1e-4) return 0;
  return (v1x * v2x + v1y * v2y + v1z * v2z) / (m1 * m2);
}

/**
 * Computes thumb-tip (#4) to index-tip (#8) distance normalized by palm scale (#0 ↔ #9).
 * Uses MediaPipe's true 3D metric `worldLandmarks` (in meters) whenever available so 16:9
 * webcam aspect ratio and camera distance NEVER distort pinch accuracy!
 */
export function computePinchRatio(
  lm: readonly NormalizedLandmark[],
  worldLm?: readonly Landmark[] | null,
): number {
  if (worldLm && worldLm.length >= 21) {
    const palmScale3D = Math.max(0.04, dist3D(worldLm[0]!, worldLm[9]!));
    return dist3D(worldLm[4]!, worldLm[8]!) / palmScale3D;
  }
  if (lm.length < 21) return 1;
  const palmScale = Math.max(0.04, dist2D(lm[0]!, lm[9]!));
  return dist2D(lm[4]!, lm[8]!) / palmScale;
}

function isFingerExtended(
  lm: readonly NormalizedLandmark[],
  tipIdx: number,
  pipIdx: number,
  mcpIdx: number,
): boolean {
  const wrist = lm[0]!;
  const tip = lm[tipIdx]!;
  const pip = lm[pipIdx]!;
  const mcp = lm[mcpIdx]!;
  // Hybrid 3D joint-angle + wrist-distance check: stays rock-solid even when hand tilts toward the camera.
  const cosAngle = jointStraightness(mcp, pip, tip);
  const dTip = dist2D(wrist, tip);
  const dPip = dist2D(wrist, pip);
  const dMcp = dist2D(wrist, mcp);
  if (cosAngle > 0.62 && dTip > dPip * 1.02) return true;
  return dTip > dPip * 1.07 && dTip > dMcp * 1.15;
}

function isThumbExtended(lm: readonly NormalizedLandmark[]): boolean {
  const palmScale = Math.max(0.04, dist2D(lm[0]!, lm[9]!));
  const tipToIndexMcp = dist2D(lm[4]!, lm[5]!);
  const tipToPinkyMcp = dist2D(lm[4]!, lm[17]!);
  return tipToIndexMcp > palmScale * 0.48 && tipToPinkyMcp > palmScale * 0.65;
}

/**
 * Returns true when ALL four fingers (index, middle, ring, pinky) are curled into a fist.
 * Critical separation between `Closed_Fist` (✊) and `Pinch` (🤏):
 * When making a fist, the thumb naturally rests close to the curled index tip (`pinchRatio < 0.34`),
 * which previously caused a closed fist to misclassify as a Pinch click. Checking `isClosedFistPose`
 * first guarantees a clenched fist NEVER triggers Pinch and cleanly classifies as `Closed_Fist`
 * (or `Thumb_Up` / `Thumb_Down` if the thumb is extended vertically).
 */
export function isClosedFistPose(lm: readonly NormalizedLandmark[]): boolean {
  if (lm.length < 21) return false;
  const indexUp = isFingerExtended(lm, 8, 6, 5);
  const middleUp = isFingerExtended(lm, 12, 10, 9);
  const ringUp = isFingerExtended(lm, 16, 14, 13);
  const pinkyUp = isFingerExtended(lm, 20, 18, 17);
  if (indexUp || middleUp || ringUp || pinkyUp) return false;

  const wrist = lm[0]!;
  // Every one of the 4 fingers must genuinely be tucked tightly into a clenched fist —
  // prevents a relaxed/reaching hand or pinch-prep hand from ever accidentally closing the Air Menu!
  const fingers: ReadonlyArray<[number, number, number]> = [
    [8, 6, 5],
    [12, 10, 9],
    [16, 14, 13],
    [20, 18, 17],
  ];
  let tightCount = 0;
  for (const [tipIdx, pipIdx, mcpIdx] of fingers) {
    const tip = lm[tipIdx]!;
    const pip = lm[pipIdx]!;
    const mcp = lm[mcpIdx]!;
    const cosF = jointStraightness(mcp, pip, tip);
    const dTip = dist2D(wrist, tip);
    const dPip = dist2D(wrist, pip);
    const dMcp = dist2D(wrist, mcp);
    // A finger is clenched in a fist ONLY if its tip is actually folded down close to the
    // palm/knuckle (`dTip <= dMcp * 1.15`). A real human 2-finger "O" pinch bends the index
    // PIP joint (`cosF < 0.25`) while reaching OUT past the knuckle (`dTip > dMcp * 1.18`),
    // so checking `dTip <= dMcp * 1.15` prevents a real pinch from EVER being killed as a fist!
    const foldedIntoPalm = dTip <= dMcp * 1.15 && (dTip <= dPip * 1.05 || cosF < 0.25);
    if (foldedIntoPalm) tightCount++;
  }
  return tightCount === 4;
}

/**
 * Detects a natural blooming "Open Lotus" pose (all 5 fingers spread & slightly cupped upward
 * toward the camera, like blooming a hand open) in addition to a flat vertical Open Palm.
 * Uses true 3D metric `worldLandmarks` whenever available so 16:9 webcam aspect ratio never skews it.
 */
export function isOpenLotusPose(
  lm: readonly NormalizedLandmark[],
  worldLm?: readonly Landmark[] | null,
): boolean {
  if (worldLm && worldLm.length >= 21) {
    const wrist = worldLm[0]!;
    const palmCenter: Landmark = {
      x: (wrist.x + worldLm[5]!.x + worldLm[9]!.x + worldLm[13]!.x + worldLm[17]!.x) / 5,
      y: (wrist.y + worldLm[5]!.y + worldLm[9]!.y + worldLm[13]!.y + worldLm[17]!.y) / 5,
      z: (wrist.z + worldLm[5]!.z + worldLm[9]!.z + worldLm[13]!.z + worldLm[17]!.z) / 5,
      visibility: 1,
    };
    const palmScale = Math.max(0.04, dist3D(wrist, worldLm[9]!));
    const tips = [worldLm[4]!, worldLm[8]!, worldLm[12]!, worldLm[16]!, worldLm[20]!];
    const spreadOut = tips.filter((t) => dist3D(palmCenter, t) > palmScale * 0.72).length;
    if (spreadOut < 5) return false;
    const thumbIndexGap = dist3D(worldLm[4]!, worldLm[8]!);
    const indexPinkySpan = dist3D(worldLm[8]!, worldLm[20]!);
    return thumbIndexGap > palmScale * 0.52 && indexPinkySpan > palmScale * 0.85;
  }
  if (lm.length < 21) return false;
  const wrist = lm[0]!;
  const palmCenter: NormalizedLandmark = {
    x: (wrist.x + lm[5]!.x + lm[9]!.x + lm[13]!.x + lm[17]!.x) / 5,
    y: (wrist.y + lm[5]!.y + lm[9]!.y + lm[13]!.y + lm[17]!.y) / 5,
    z: 0,
    visibility: 1,
  };
  const palmScale = Math.max(0.04, dist2D(wrist, lm[9]!));
  const tips = [lm[4]!, lm[8]!, lm[12]!, lm[16]!, lm[20]!];
  const spreadOut = tips.filter((t) => dist2D(palmCenter, t) > palmScale * 0.72).length;
  if (spreadOut < 5) return false;
  // Adjacent fingertips must be clearly separated (rules out a closed fist or 2-finger pinch!)
  const thumbIndexGap = dist2D(lm[4]!, lm[8]!);
  const indexPinkySpan = dist2D(lm[8]!, lm[20]!);
  return thumbIndexGap > palmScale * 0.52 && indexPinkySpan > palmScale * 0.85;
}

/**
 * Classifies 21-point MediaPipe hand landmarks into crisp, deterministic spatial gestures.
 * Zero extra model download needed — runs in < 0.05 ms per frame!
 */
export function classifyHandGesture(
  lm: readonly NormalizedLandmark[],
  pinching: boolean,
): SpatialGestureKind {
  if (lm.length < 21) return "None";
  const fistPose = isClosedFistPose(lm);
  if (pinching && !fistPose) return "Pinch";

  const indexUp = isFingerExtended(lm, 8, 6, 5);
  const middleUp = isFingerExtended(lm, 12, 10, 9);
  const ringUp = isFingerExtended(lm, 16, 14, 13);
  const pinkyUp = isFingerExtended(lm, 20, 18, 17);
  const thumbUp = isThumbExtended(lm);

  const fourUpCount = Number(indexUp) + Number(middleUp) + Number(ringUp) + Number(pinkyUp);

  if ((indexUp && middleUp && ringUp && pinkyUp && thumbUp) || isOpenLotusPose(lm)) {
    return "Open_Palm";
  }

  if (fourUpCount === 0) {
    const thumbTip = lm[4]!;
    const thumbIp = lm[3]!;
    const thumbMcp = lm[2]!;
    const palmScale = Math.max(0.04, dist2D(lm[0]!, lm[9]!));
    const dy = thumbTip.y - thumbMcp.y;
    const clearVertical = Math.abs(dy) > palmScale * 0.42;
    if (clearVertical && thumbTip.y < thumbIp.y && dy < 0) {
      return "Thumb_Up";
    }
    if (clearVertical && thumbTip.y > thumbIp.y && dy > 0) {
      return "Thumb_Down";
    }
    return "Closed_Fist";
  }

  if (indexUp && !middleUp && !ringUp && !pinkyUp) {
    return "Pointing";
  }
  if (indexUp && middleUp && !ringUp && !pinkyUp) {
    // Require BOTH index & middle fingertips to stand clearly ABOVE their PIP knuckles in a V/peace sign
    // (geometrically impossible when reaching, pointing 1 finger, or pinching!)
    const indexStanding = lm[8]!.y < lm[6]!.y - 0.015;
    const middleStanding = lm[12]!.y < lm[10]!.y - 0.015;
    if (indexStanding && middleStanding) {
      return "Two_Fingers";
    }
    return "Pointing";
  }
  if (indexUp && middleUp && ringUp && !pinkyUp) {
    return "Three_Fingers";
  }
  if (fourUpCount === 4) {
    return "Open_Palm";
  }
  return "Pointing";
}

/* -------------------------------------------------------------------------- */
/*  Stateful Air-Cursor, Pinch Hysteresis, Gesture Debounce & Dwell Tracker   */
/* -------------------------------------------------------------------------- */

const PINCH_ENTER_RATIO = 0.46;
const PINCH_EXIT_RATIO = 0.62;
// True 3D metric worldLandmarks (in meters): pointing naturally sits around 0.42–0.58 while
// deliberate thumb+index fingertip contact sits at 0.14–0.32 — keeping Pointing & Pinch 100% separate!
const PINCH_3D_ENTER_RATIO = 0.34;
const PINCH_3D_EXIT_RATIO = 0.48;
const PINCH_PRELOCK_RATIO = 0.46;
const CURSOR_DEADZONE = 0.0075;
const MISSING_HAND_GRACE_MS = 220;
const GESTURE_VOTE_WINDOW = 5;
const ACTIONABLE_GESTURES = new Set<SpatialGestureKind>([
  "Open_Palm",
  "Thumb_Up",
  "Thumb_Down",
  "Closed_Fist",
  "Two_Fingers",
  "Three_Fingers",
]);

export class SpatialHandSession {
  // Lower minCutoff (0.9) + beta (0.04) keeps hovering rock-solid while preserving snappy large sweeps.
  private readonly smoother = new OneEuroFilter2D(0.9, 0.04, 1.0);
  private pinching = false;
  private lastPinchClickAt = 0;

  private lastStableCursor: Point2D | null = null;
  private lastSeenAt = 0;
  private gestureHistory: SpatialGestureKind[] = [];

  private heldGesture: SpatialGestureKind = "None";
  private heldSince = 0;
  private lastGestureFiredAt = 0;
  private lastFiredKind: SpatialGestureKind = "None";

  constructor(
    private readonly gestureHoldMs = 480,
    private readonly gestureCooldownMs = 1350,
    private readonly pinchCooldownMs = 450,
  ) {}

  reset(): void {
    this.smoother.reset();
    this.pinching = false;
    this.lastStableCursor = null;
    this.lastSeenAt = 0;
    this.gestureHistory = [];
    this.heldGesture = "None";
    this.heldSince = 0;
  }

  private stabilizeGesture(raw: SpatialGestureKind): SpatialGestureKind {
    // Pinch & Pointing respond immediately; other static hold gestures use 5-frame majority voting
    // so a single noisy frame never resets the hold timer!
    if (raw === "Pinch") {
      this.gestureHistory = [raw];
      return raw;
    }
    this.gestureHistory.push(raw);
    if (this.gestureHistory.length > GESTURE_VOTE_WINDOW) {
      this.gestureHistory.shift();
    }
    if (this.gestureHistory.length < 3) return raw;
    const counts = new Map<SpatialGestureKind, number>();
    let best: SpatialGestureKind = raw;
    let bestCount = 0;
    for (const g of this.gestureHistory) {
      const c = (counts.get(g) ?? 0) + 1;
      counts.set(g, c);
      if (c > bestCount) {
        bestCount = c;
        best = g;
      }
    }
    return bestCount >= Math.ceil(this.gestureHistory.length / 2) ? best : raw;
  }

  /**
   * Maps camera-space hand landmarks (with subtle edge margin expansion so reaching icons
   * feels effortless without stretching your arm off-camera) into mirrored HUD coordinates.
   * When `extra` supplies official MediaPipe `GestureRecognizer` `worldLandmarks` and ML
   * `cannedGesture`, those take precedence over 2D geometry heuristics for rock-solid accuracy.
   */
  update(
    landmarks: readonly NormalizedLandmark[] | null,
    nowMs: number,
    extra?: {
      worldLandmarks?: readonly Landmark[] | null;
      cannedGesture?: SpatialGestureKind | null;
    },
  ): HandFrameObservation {
    if (!landmarks || landmarks.length < 21) {
      // 220 ms persistence grace prevents single-frame CPU tracking blips from vanishing
      // the cursor or resetting the user's dwell progress ring mid-hover.
      if (this.lastStableCursor && this.lastSeenAt > 0 && nowMs - this.lastSeenAt <= MISSING_HAND_GRACE_MS) {
        return {
          detected: true,
          cursor: this.lastStableCursor,
          rawTip: this.lastStableCursor,
          pinchRatio: 1,
          pinching: this.pinching,
          pinchClick: false,
          gesture: this.heldGesture,
          confirmedGesture: null,
          landmarks: null,
        };
      }
      this.smoother.reset();
      this.pinching = false;
      this.lastStableCursor = null;
      this.gestureHistory = [];
      this.heldGesture = "None";
      return {
        detected: false,
        cursor: null,
        rawTip: null,
        pinchRatio: 1,
        pinching: false,
        pinchClick: false,
        gesture: "None",
        confirmedGesture: null,
        landmarks: null,
      };
    }

    this.lastSeenAt = nowMs;
    const indexTip = landmarks[8]!;
    const thumbTip = landmarks[4]!;
    const pinchRatio = computePinchRatio(landmarks, extra?.worldLandmarks);
    // While actively pinching (or closing into a pinch), track the thumb-index midpoint so
    // curling the index finger downward toward the thumb never jerks the cursor off the icon!
    const trackX = this.pinching ? (indexTip.x + thumbTip.x) * 0.5 : indexTip.x;
    const trackY = this.pinching ? (indexTip.y + thumbTip.y) * 0.5 : indexTip.y;
    // Expand [0.15..0.85] -> [0..1] so gentle wrist motion reaches both inner icon arcs comfortably!
    const mirroredX = 1 - trackX;
    const expand = (v: number) => Math.max(0, Math.min(1, (v - 0.15) / 0.7));
    const rawTip: Point2D = { x: expand(mirroredX), y: expand(trackY) };

    const filtered = this.smoother.filter(rawTip, nowMs);

    // Micro-deadzone + Pre-Pinch stabilization:
    //   - Ignore tiny <0.0075 tremor when hovering still
    //   - Once actively pinching (`this.pinching === true`), move at FULL 1.0× speed so
    //     Pinch-and-Drag-to-Center tracks your hand smoothly all the way to the center!
    //   - Only damp gently right BEFORE the fingers close (`!this.pinching && pinchRatio < 0.56`).
    let cursor = filtered;
    if (this.lastStableCursor) {
      const dx = filtered.x - this.lastStableCursor.x;
      const dy = filtered.y - this.lastStableCursor.y;
      const dist = Math.hypot(dx, dy);
      if (dist < CURSOR_DEADZONE) {
        cursor = this.lastStableCursor;
      } else if (!this.pinching && pinchRatio < PINCH_PRELOCK_RATIO) {
        cursor = {
          x: this.lastStableCursor.x + dx * 0.45,
          y: this.lastStableCursor.y + dy * 0.45,
        };
      }
    }
    this.lastStableCursor = cursor;

    const mlGesture = extra?.cannedGesture;
    const hasMlModel = extra !== undefined && "cannedGesture" in extra;
    const has3DWorld = Boolean(extra?.worldLandmarks && extra.worldLandmarks.length >= 21);
    const enterRatio = has3DWorld ? PINCH_3D_ENTER_RATIO : PINCH_ENTER_RATIO;
    const exitRatio = has3DWorld ? PINCH_3D_EXIT_RATIO : PINCH_EXIT_RATIO;
    // Any confident ML non-pinch gesture (Closed_Fist, Open_Palm, Thumb_Up, Thumb_Down, Victory)
    // strictly suppresses Pinch. When ML explicitly says Pointing_Up, also suppress Pinch unless
    // fingertips are unmistakably touching (< 0.28) so aiming at icons NEVER accidentally starts drag!
    const suppressPinch =
      mlGesture === "Closed_Fist" ||
      mlGesture === "Open_Palm" ||
      mlGesture === "Thumb_Up" ||
      mlGesture === "Thumb_Down" ||
      mlGesture === "Two_Fingers" ||
      (mlGesture === "Pointing" && pinchRatio > 0.28) ||
      (!hasMlModel && isClosedFistPose(landmarks));

    let pinchClick = false;
    if (suppressPinch) {
      this.pinching = false;
    } else if (!this.pinching && pinchRatio <= enterRatio) {
      this.pinching = true;
      if (nowMs - this.lastPinchClickAt >= this.pinchCooldownMs) {
        this.lastPinchClickAt = nowMs;
        pinchClick = true;
      }
    } else if (this.pinching && pinchRatio >= exitRatio) {
      this.pinching = false;
    }

    let rawGesture: SpatialGestureKind;
    if (this.pinching) {
      rawGesture = "Pinch";
    } else if (mlGesture) {
      // Trust Google MediaPipe's ML-trained GestureRecognizer directly!
      rawGesture = mlGesture;
    } else if (hasMlModel) {
      // ML classifier returned "None" (hand is pointing forward at screen, relaxed, or moving).
      // Only classify as "Pointing" when ONLY the index finger is clearly extended (so relaxed/moving
      // hands NEVER accidentally trigger Pointing dwell or Open_Palm/Two_Fingers/Thumb_Down!).
      const indexUp = isFingerExtended(landmarks, 8, 6, 5);
      const middleUp = isFingerExtended(landmarks, 12, 10, 9);
      const ringUp = isFingerExtended(landmarks, 16, 14, 13);
      const pinkyUp = isFingerExtended(landmarks, 20, 18, 17);
      rawGesture = indexUp && !middleUp && !ringUp && !pinkyUp ? "Pointing" : "None";
    } else {
      rawGesture = classifyHandGesture(landmarks, this.pinching);
    }
    const gesture = this.stabilizeGesture(rawGesture);

    let confirmedGesture: SpatialGestureKind | null = null;
    if (ACTIONABLE_GESTURES.has(gesture)) {
      if (gesture !== this.heldGesture) {
        this.heldGesture = gesture;
        this.heldSince = nowMs;
      } else if (nowMs - this.heldSince >= this.gestureHoldMs) {
        const cooledDown =
          gesture !== this.lastFiredKind || nowMs - this.lastGestureFiredAt >= this.gestureCooldownMs;
        if (cooledDown) {
          confirmedGesture = gesture;
          this.lastFiredKind = gesture;
          this.lastGestureFiredAt = nowMs;
        }
      }
    } else {
      this.heldGesture = "None";
      this.heldSince = nowMs;
      if (nowMs - this.lastGestureFiredAt >= this.gestureCooldownMs * 0.5) {
        this.lastFiredKind = "None";
      }
    }

    return {
      detected: true,
      cursor,
      rawTip,
      pinchRatio,
      pinching: this.pinching,
      pinchClick,
      gesture,
      confirmedGesture,
      landmarks: [...landmarks],
    };
  }
}

export interface DwellResult {
  hoveredId: string | null;
  progress: number;
  triggeredId: string | null;
}

/** Tracks pointing dwell duration over a target tile so zero-voice hold-to-open feels crisp. */
export class DwellTracker {
  private currentId: string | null = null;
  private enteredAt = 0;
  private lastTriggeredId: string | null = null;
  private lastTriggeredAt = 0;

  constructor(
    private dwellMs = 650,
    private readonly retriggerCooldownMs = 1800,
  ) {}

  setDwellMs(ms: number): void {
    this.dwellMs = Math.max(250, Math.min(2000, ms));
  }

  reset(): void {
    this.currentId = null;
    this.enteredAt = 0;
  }

  update(hoveredId: string | null, nowMs: number, disabled = false): DwellResult {
    if (!hoveredId || disabled) {
      this.currentId = null;
      this.enteredAt = 0;
      return { hoveredId, progress: 0, triggeredId: null };
    }

    if (
      hoveredId === this.lastTriggeredId &&
      nowMs - this.lastTriggeredAt < this.retriggerCooldownMs
    ) {
      return { hoveredId, progress: 0, triggeredId: null };
    }

    if (hoveredId !== this.currentId) {
      this.currentId = hoveredId;
      this.enteredAt = nowMs;
      return { hoveredId, progress: 0, triggeredId: null };
    }

    const elapsed = Math.max(0, nowMs - this.enteredAt);
    const progress = Math.min(1, elapsed / this.dwellMs);
    if (progress >= 1) {
      this.lastTriggeredId = hoveredId;
      this.lastTriggeredAt = nowMs;
      this.enteredAt = nowMs;
      return { hoveredId, progress: 1, triggeredId: hoveredId };
    }
    return { hoveredId, progress, triggeredId: null };
  }
}
