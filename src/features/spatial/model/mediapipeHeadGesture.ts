// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * On-device Head-Nod (Yes) & Head-Shake (No) Detector powered by MediaPipe FaceLandmarker.
 *
 * Reuses the exact `/mediapipe-wasm/vision` WASM already bundled in Watchman (zero extra WASM,
 * single ~3.6 MB `face_landmarker.task` cached offline in CacheStorage, CPU delegate on WebKit).
 *
 * Used inside the Spatial Air-HUD for hands-free, zero-pointer-precision confirmation & cycling:
 *   - Head Shake Left/Right (`Shake_No`) -> advance blinking focus to the next open app or next sub-menu item
 *   - Head Nod Up/Down (`Nod_Yes`) -> confirm closing the blinking app or opening the blinking sub-menu item
 */

import {
  FaceLandmarker,
  FilesetResolver,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import { appLog } from "../../../shared/appLog";

const VISION_WASM_BASE = "/mediapipe-wasm/vision";
const CACHE_NAME = "watchman-mediapipe-vision-v1";

export const FACE_LANDMARKER_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
export const FACE_LANDMARKER_APPROX_MB = 3.6;

export type HeadGestureKind = "Nod_Yes" | "Shake_No";

export interface FaceLandmarkerLike {
  detectForVideo(
    image: HTMLVideoElement | HTMLCanvasElement,
    timestampMs: number,
  ): {
    faceLandmarks?: NormalizedLandmark[][];
    facialTransformationMatrixes?: Array<{ data?: readonly number[] }>;
  };
  close(): void;
}

let activeFaceLandmarker: FaceLandmarkerLike | null = null;
let faceInitInFlight: Promise<FaceLandmarkerLike> | null = null;

function isWebKitEngine(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
}

async function fetchFaceModelBytes(signal?: AbortSignal): Promise<Uint8Array> {
  let cache: Cache | null = null;
  try {
    if (typeof caches !== "undefined") cache = await caches.open(CACHE_NAME);
  } catch {
    cache = null;
  }
  const cached = cache ? await cache.match(FACE_LANDMARKER_MODEL_URL).catch(() => undefined) : undefined;
  if (cached) {
    return new Uint8Array(await cached.arrayBuffer());
  }
  const resp = await fetch(FACE_LANDMARKER_MODEL_URL, { signal });
  if (!resp.ok) {
    throw new Error(`Failed to download face_landmarker.task (${resp.status})`);
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());
  if (cache) {
    try {
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      await cache.put(
        FACE_LANDMARKER_MODEL_URL,
        new Response(copy, {
          headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.byteLength) },
        }),
      );
    } catch {
      // ignore CacheStorage quota errors
    }
  }
  return bytes;
}

export async function ensureFaceLandmarker(signal?: AbortSignal): Promise<FaceLandmarkerLike> {
  if (activeFaceLandmarker) return activeFaceLandmarker;
  if (faceInitInFlight) return faceInitInFlight;

  const boot = (async () => {
    const bytes = await fetchFaceModelBytes(signal);
    const vision = await FilesetResolver.forVisionTasks(VISION_WASM_BASE);
    const delegates: Array<"GPU" | "CPU"> = isWebKitEngine() ? ["CPU"] : ["GPU", "CPU"];
    let lastErr: unknown = null;
    for (const delegate of delegates) {
      try {
        const instance = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetBuffer: new Uint8Array(bytes),
            delegate,
          },
          runningMode: "VIDEO",
          numFaces: 1,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: 0.5,
          minFacePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        activeFaceLandmarker = instance;
        appLog("spatial.face_landmarker_ready", `delegate=${delegate}`);
        return instance;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? "FaceLandmarker failed"));
  })();

  faceInitInFlight = boot;
  try {
    return await boot;
  } finally {
    if (faceInitInFlight === boot) faceInitInFlight = null;
  }
}

export interface HeadPoseAngles {
  /** Normalized horizontal yaw (>0 right, <0 left). */
  yaw: number;
  /** Normalized vertical pitch (>0 down, <0 up). */
  pitch: number;
}

/**
 * Extracts exact 3D head yaw & pitch (in radians) from MediaPipe FaceLandmarker's official
 * 4×4 column-major `facialTransformationMatrixes` rotation matrix.
 *
 * Column 2 of the upper-left 3×3 rotation sub-matrix `(m[8], m[9], m[10])` is the face's
 * forward normal vector in metric 3D camera space:
 *   - `yaw   = atan2(m[8], m[10])`                     (left/right head turn, radians)
 *   - `pitch = atan2(-m[9], hypot(m[8], m[10]))`       (up/down head nod, radians)
 *
 * Completely invariant to 16:9 camera aspect ratio, camera distance, and slouching!
 */
export function extractHeadPoseFromMatrix(
  matrix?: { data?: readonly number[] } | null,
): HeadPoseAngles | null {
  const m = matrix?.data;
  if (!m || m.length < 16) return null;
  const r02 = m[8]!;
  const r12 = m[9]!;
  const r22 = m[10]!;
  if (!Number.isFinite(r02) || !Number.isFinite(r12) || !Number.isFinite(r22)) return null;
  if (Math.hypot(r02, r12, r22) < 0.25) return null;
  return {
    yaw: Math.atan2(r02, r22),
    pitch: Math.atan2(-r12, Math.hypot(r02, r22)),
  };
}

/**
 * Computes true anatomical head yaw & pitch from MediaPipe 468/478-point face landmarks
 * around the real neck/ear pivot axis:
 *   - `#1` nose tip
 *   - `#234` left ear/cheek tragus, `#454` right ear/cheek tragus (pivot axis for BOTH pitch & yaw!)
 *   - `#10` forehead top, `#152` chin bottom (scale normalization `faceH`)
 *
 * Why ear-pivot beats forehead/chin midpoint for nodding:
 *   During a real nod, forehead + nose + chin all move down together, so `(nose.y - faceMidY)`
 *   barely changes (~0.05). Meanwhile the ears sit on the neck's pitch pivot axis, so
 *   `(nose.y - earMidY) / faceH` swings 3–4× more strongly on a real nod while staying
 *   invariant to whole-body slouching or camera distance!
 */
export function extractHeadPose(lm: readonly NormalizedLandmark[]): HeadPoseAngles | null {
  if (lm.length < 264) return null;
  const nose = lm[1]!;
  const forehead = lm[10]!;
  const chin = lm[152]!;
  const faceH = Math.max(0.06, Math.abs(chin.y - forehead.y));

  if (lm.length >= 455 && lm[234] && lm[454]) {
    const leftEar = lm[234]!;
    const rightEar = lm[454]!;
    const earMidX = (leftEar.x + rightEar.x) * 0.5;
    const earMidY = (leftEar.y + rightEar.y) * 0.5;
    const earDist = Math.max(0.06, Math.hypot(rightEar.x - leftEar.x, rightEar.y - leftEar.y));
    return {
      yaw: (nose.x - earMidX) / earDist,
      pitch: (nose.y - earMidY) / faceH,
    };
  }

  const leftEye = lm[33]!;
  const rightEye = lm[263]!;
  const eyeMidX = (leftEye.x + rightEye.x) * 0.5;
  const eyeDist = Math.max(0.04, Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y));
  const faceMidY = (forehead.y + chin.y) * 0.5;
  return {
    yaw: (nose.x - eyeMidX) / eyeDist,
    pitch: (nose.y - faceMidY) / faceH,
  };
}

interface PoseSample {
  t: number;
  yaw: number;
  pitch: number;
}

/**
 * Pure deterministic Head-Nod (Yes ↕️) & Head-Shake (No ↔️) oscillation classifier.
 * Detects deliberate down-up nods and left-right shakes inside a 1.1s sliding window
 * with strict axis dominance and cooldown so normal head turns never false-trigger.
 */
export class HeadNodShakeDetector {
  private samples: PoseSample[] = [];
  private lastFiredAt = 0;

  constructor(
    private readonly windowMs = 1_250,
    private readonly cooldownMs = 1_400,
    private readonly shakeThreshold = 0.18,
    private readonly nodThreshold = 0.13,
    private readonly minGestureSpanMs = 300,
  ) {}

  reset(): void {
    this.samples = [];
  }

  /** Returns live peak-to-peak spans for diagnostics in watchman.log. */
  getDebugSpans(): { yawSpan: number; pitchSpan: number; sampleCount: number } {
    if (this.samples.length === 0) return { yawSpan: 0, pitchSpan: 0, sampleCount: 0 };
    let minY = Infinity;
    let maxY = -Infinity;
    let minP = Infinity;
    let maxP = -Infinity;
    for (const s of this.samples) {
      if (s.yaw < minY) minY = s.yaw;
      if (s.yaw > maxY) maxY = s.yaw;
      if (s.pitch < minP) minP = s.pitch;
      if (s.pitch > maxP) maxP = s.pitch;
    }
    return {
      yawSpan: maxY - minY,
      pitchSpan: maxP - minP,
      sampleCount: this.samples.length,
    };
  }

  private countExtremaCrossings(values: readonly number[], halfSpan: number): number {
    if (values.length < 4 || halfSpan <= 0) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const thresh = halfSpan * 0.36;
    let lastSign = 0;
    let flips = 0;
    for (const v of values) {
      const delta = v - mean;
      const sign = delta >= thresh ? 1 : delta <= -thresh ? -1 : 0;
      if (sign !== 0 && sign !== lastSign) {
        if (lastSign !== 0) flips += 1;
        lastSign = sign;
      }
    }
    return flips;
  }

  /** Detects a single clean down-and-return nod (start near neutral -> dip down -> return up) without false-firing on a one-way look down. */
  private hasReturnCycle(values: readonly number[], span: number): boolean {
    if (values.length < 4 || span <= 0) return false;
    const start = values[0]!;
    const end = values[values.length - 1]!;
    let maxDev = 0;
    let peakIdx = 0;
    for (let i = 1; i < values.length - 1; i++) {
      const dev = Math.abs(values[i]! - start);
      if (dev > maxDev) {
        maxDev = dev;
        peakIdx = i;
      }
    }
    if (peakIdx === 0 || maxDev < span * 0.65) return false;
    // Must return at least 45% of the way back toward the starting head position (rules out one-way looks!)
    const endDev = Math.abs(end - start);
    return endDev <= maxDev * 0.55;
  }

  update(pose: HeadPoseAngles | null, nowMs: number): HeadGestureKind | null {
    if (!pose) {
      this.samples = [];
      return null;
    }

    this.samples.push({ t: nowMs, yaw: pose.yaw, pitch: pose.pitch });
    const cutoff = nowMs - this.windowMs;
    while (this.samples.length > 0 && this.samples[0]!.t < cutoff) {
      this.samples.shift();
    }

    if (this.samples.length < 5 || nowMs - this.lastFiredAt < this.cooldownMs) {
      return null;
    }
    const elapsedSpanMs = nowMs - this.samples[0]!.t;
    if (elapsedSpanMs < this.minGestureSpanMs) {
      return null;
    }

    let minY = Infinity;
    let maxY = -Infinity;
    let minP = Infinity;
    let maxP = -Infinity;
    const yaws: number[] = [];
    const pitches: number[] = [];
    for (const s of this.samples) {
      yaws.push(s.yaw);
      pitches.push(s.pitch);
      if (s.yaw < minY) minY = s.yaw;
      if (s.yaw > maxY) maxY = s.yaw;
      if (s.pitch < minP) minP = s.pitch;
      if (s.pitch > maxP) maxP = s.pitch;
    }

    const yawSpan = maxY - minY;
    const pitchSpan = maxP - minP;

    // Head Shake Left-Right (No): deliberate horizontal oscillation (left-right-back)
    if (yawSpan >= this.shakeThreshold && yawSpan >= pitchSpan * 1.35) {
      const flips = this.countExtremaCrossings(yaws, yawSpan * 0.5);
      if (flips >= 2) {
        this.lastFiredAt = nowMs;
        this.samples = [];
        return "Shake_No";
      }
    }

    // Head Nod Up-Down (Yes): clear vertical pitch cycle (either 2+ flips OR a clean down-and-return nod)
    if (pitchSpan >= this.nodThreshold && pitchSpan >= yawSpan * 1.35) {
      const flips = this.countExtremaCrossings(pitches, pitchSpan * 0.5);
      if (flips >= 2 || this.hasReturnCycle(pitches, pitchSpan)) {
        this.lastFiredAt = nowMs;
        this.samples = [];
        return "Nod_Yes";
      }
    }

    return null;
  }
}
