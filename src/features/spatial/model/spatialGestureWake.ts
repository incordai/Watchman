// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 2 — Always-Ready Gesture Wake Sensor (Zero-Button Air Menu Activation)
 *
 * Runs quietly at ultra-low cadence (~5 FPS on a tiny 240×135 offscreen canvas) when
 * Gesture Wake is enabled and the Air Menu is closed. Raising an Open Palm (or holding
 * your open hand steady for ~350 ms) automatically pops open the transparent desktop
 * Spatial Air-HUD over your Mac/Windows screen — ZERO button clicks required!
 *
 * Automatically yields the camera the instant the Air-HUD opens (so Air-HUD gets full
 * 20 FPS tracking with zero double-camera contention) and resumes standby when it closes.
 */

import { appLog } from "../../../shared/appLog";
import {
  classifyHandGesture,
  ensureHandLandmarker,
} from "./mediapipeHandGesture";
import {
  isSpatialHudOpen,
  loadSpatialHudPrefs,
  openSpatialHud,
  subscribeSpatialHudOpenOrPrefs,
} from "./spatialHudCatalog";

const WAKE_INTERVAL_MS = 210; // ~4.7 FPS idle standby (< 2% CPU on Apple Silicon)
const WAKE_HOLD_MS = 340; // Hold Open Palm / raised hand for 340 ms to summon Air Menu
const WAKE_COOLDOWN_MS = 2_400;

let running = false;
let stopImpl: (() => void) | null = null;
let lastWakeAt = 0;

export function isGestureWakeRunning(): boolean {
  return running;
}

/**
 * Starts (or reconciles) the low-CPU background gesture-wake loop.
 * Safe to call repeatedly; pauses automatically whenever the Air-HUD is open,
 * the document is hidden, or `gestureWakeEnabled` is toggled off in preferences.
 */
export function mountSpatialGestureWake(): () => void {
  let disposed = false;

  const stopSensor = () => {
    if (stopImpl) {
      stopImpl();
      stopImpl = null;
    }
    running = false;
  };

  const startSensor = () => {
    if (disposed || running) return;
    const prefs = loadSpatialHudPrefs();
    if (!prefs.gestureWakeEnabled || isSpatialHudOpen()) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;

    running = true;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: number | null = null;
    const abort = new AbortController();

    const video = document.createElement("video");
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.style.cssText =
      "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;";
    document.body.appendChild(video);

    const canvas = document.createElement("canvas");
    canvas.width = 240;
    canvas.height = 135;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const cleanup = () => {
      cancelled = true;
      abort.abort();
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      video.srcObject = null;
      video.remove();
      running = false;
    };
    stopImpl = cleanup;

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: "user",
            width: { ideal: 320 },
            height: { ideal: 180 },
            frameRate: { ideal: 10, max: 15 },
          },
          audio: false,
        });
        if (cancelled) {
          cleanup();
          return;
        }
        video.srcObject = stream;
        await video.play().catch(() => undefined);
      } catch (err) {
        appLog("spatial.wake_camera_unavailable", String(err).slice(0, 120));
        cleanup();
        return;
      }

      let landmarker: Awaited<ReturnType<typeof ensureHandLandmarker>> | null = null;
      try {
        landmarker = await ensureHandLandmarker(abort.signal);
      } catch (err) {
        appLog("spatial.wake_model_failed", String(err).slice(0, 120));
        cleanup();
        return;
      }
      if (cancelled || !ctx) {
        cleanup();
        return;
      }

      appLog("spatial.gesture_wake_ready");
      let lastTs = 0;
      let palmHeldSince = 0;
      let loggedError = false;

      const step = () => {
        if (cancelled) return;
        if (document.hidden || isSpatialHudOpen() || !loadSpatialHudPrefs().gestureWakeEnabled) {
          cleanup();
          return;
        }

        const now = performance.now();
        if (video.readyState >= 2 && video.videoWidth > 0 && now - lastWakeAt >= WAKE_COOLDOWN_MS) {
          try {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const ts = Math.max(lastTs + 1, Math.round(now));
            lastTs = ts;
            const res = landmarker!.detectForVideo(canvas, ts);
            const lm = res.landmarks?.[0] ?? null;
            if (lm && lm.length >= 21) {
              const g = classifyHandGesture(lm, false);
              if (g === "Open_Palm" || g === "Pointing" || g === "Two_Fingers") {
                if (palmHeldSince === 0) {
                  palmHeldSince = now;
                } else if (now - palmHeldSince >= WAKE_HOLD_MS) {
                  palmHeldSince = 0;
                  lastWakeAt = now;
                  appLog("spatial.gesture_wake_triggered", `gesture=${g}`);
                  cleanup();
                  openSpatialHud(null);
                  return;
                }
              } else {
                palmHeldSince = 0;
              }
            } else {
              palmHeldSince = 0;
            }
          } catch (err) {
            if (!loggedError) {
              loggedError = true;
              appLog("spatial.wake_detect_error", String(err).slice(0, 160));
            }
          }
        }

        timer = window.setTimeout(step, WAKE_INTERVAL_MS);
      };

      timer = window.setTimeout(step, WAKE_INTERVAL_MS);
    })();
  };

  const reconcile = () => {
    if (disposed) return;
    const prefs = loadSpatialHudPrefs();
    if (prefs.gestureWakeEnabled && !isSpatialHudOpen() && !document.hidden) {
      startSensor();
    } else {
      stopSensor();
    }
  };

  const unsub = subscribeSpatialHudOpenOrPrefs(reconcile);
  const onVis = () => reconcile();
  document.addEventListener("visibilitychange", onVis);
  // Delay initial boot briefly so Watchman's startup stays instant
  const bootTimer = window.setTimeout(reconcile, 2_500);

  return () => {
    disposed = true;
    window.clearTimeout(bootTimer);
    document.removeEventListener("visibilitychange", onVis);
    unsub();
    stopSensor();
  };
}
