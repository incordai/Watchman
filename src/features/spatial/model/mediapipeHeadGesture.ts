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
  ): { faceLandmarks?: NormalizedLandmark[][] };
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
 * Computes scale-invariant head yaw & pitch from key MediaPipe 468-point face landmarks:
 *   - `#1` nose tip
 *   - `#33` left eye outer corner, `#263` right eye outer corner
 *   - `#10` forehead top, `#152` chin bottom
 */
export function extractHeadPose(lm: readonly NormalizedLandmark[]): HeadPoseAngles | null {
  if (lm.length < 264) return null;
  const nose = lm[1]!;
  const leftEye = lm[33]!;
  const rightEye = lm[263]!;
  const forehead = lm[10]!;
  const chin = lm[152]!;

  const eyeMidX = (leftEye.x + rightEye.x) * 0.5;
  const eyeDist = Math.max(0.04, Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y));
  const faceMidY = (forehead.y + chin.y) * 0.5;
  const faceH = Math.max(0.06, Math.abs(chin.y - forehead.y));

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
    private readonly windowMs = 1_100,
    private readonly cooldownMs = 1_500,
    private readonly shakeThreshold = 0.26,
    private readonly nodThreshold = 0.19,
    private readonly minGestureSpanMs = 360,
  ) {}

  reset(): void {
    this.samples = [];
  }

  private countExtremaCrossings(values: readonly number[], halfSpan: number): number {
    if (values.length < 4 || halfSpan <= 0) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const thresh = halfSpan * 0.42;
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

    // Head Shake Left-Right (No): strong deliberate horizontal oscillation with >= 2 side flips
    if (yawSpan >= this.shakeThreshold && yawSpan >= pitchSpan * 1.5) {
      const flips = this.countExtremaCrossings(yaws, yawSpan * 0.5);
      if (flips >= 2) {
        this.lastFiredAt = nowMs;
        this.samples = [];
        return "Shake_No";
      }
    }

    // Head Nod Up-Down (Yes): clear deliberate vertical pitch cycle with >= 2 vertical flips
    if (pitchSpan >= this.nodThreshold && pitchSpan >= yawSpan * 1.5) {
      const flips = this.countExtremaCrossings(pitches, pitchSpan * 0.5);
      if (flips >= 2) {
        this.lastFiredAt = nowMs;
        this.samples = [];
        return "Nod_Yes";
      }
    }

    return null;
  }
}
