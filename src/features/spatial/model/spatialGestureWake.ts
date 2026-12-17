// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 2 — Always-Ready Gesture Wake & Minimize Sensor (Zero-Button Activation)
 *
 * Runs quietly at low cadence (~6.5 FPS on a crisp 320×180 offscreen canvas) when
 * Hand Gestures are enabled and the Air Menu is closed:
 *   - Raising an Open Palm (or Pointing) for ~320 ms automatically pops open the
 *     transparent desktop Spatial Air-HUD over your screen (and auto-minimizes Watchman
 *     onto the floating bar) — ZERO button clicks required!
 *   - Holding a Closed Fist for ~520 ms while the full Watchman app is visible smoothly
 *     minimizes Watchman onto the floating bar (`goToBar()`)!
 *
 * Automatically yields the camera the instant the Air-HUD opens (zero double-camera
 * contention) and resumes standby immediately when the Air-HUD closes or full app opens.
 */

import { listen } from "@tauri-apps/api/event";
import { isWebClient } from "../../../platform/web/mode";
import { appLog } from "../../../shared/appLog";
import { goToBar } from "../../minibar/model/minibar";
import {
  classifyHandGesture,
  ensureHandLandmarker,
  openSpatialCameraStream,
} from "./mediapipeHandGesture";
import {
  isSpatialHudOpen,
  loadSpatialHudPrefs,
  openSpatialHud,
  SPATIAL_HUD_OPEN_STATE_EVENT,
  subscribeSpatialHudOpenOrPrefs,
} from "./spatialHudCatalog";

const WAKE_IDLE_INTERVAL_MS = 380; // ~2.6 FPS ultra-low-CPU idle standby (keeps Mac well below inmem 40% CPU threshold!)
const WAKE_ACTIVE_INTERVAL_MS = 150; // ~6.5 FPS responsive cadence ONLY while a hand is actually seen
const WAKE_HOLD_MS = 320; // Hold Open Palm / Pointing for 320 ms to summon Air Menu
const MINIMIZE_HOLD_MS = 520; // Hold Closed Fist for 520 ms while full app visible to minimize to bar
const WAKE_COOLDOWN_MS = 2_000;
const MAX_MISSED_FRAMES = 2; // Tolerate up to 2 transient frame drops without resetting hold!

let running = false;
let stopImpl: (() => void) | null = null;
let lastActionAt = 0;

export function isGestureWakeRunning(): boolean {
  return running;
}

/**
 * Starts (or reconciles) the low-CPU background gesture-wake loop.
 * Safe to call repeatedly; pauses automatically whenever the Air-HUD is open
 * or `gestureWakeEnabled` is toggled off in preferences.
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
    canvas.width = 256;
    canvas.height = 144;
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
        stream = await openSpatialCameraStream();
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
      let wakeHeldSince = 0;
      let wakeMisses = 0;
      let fistHeldSince = 0;
      let fistMisses = 0;
      let loggedError = false;

      const step = () => {
        if (cancelled) return;
        // Keep watching even when Watchman is minimized to the floating bar (`document.hidden` is true on macOS when minimized!)
        if (isSpatialHudOpen() || !loadSpatialHudPrefs().gestureWakeEnabled) {
          cleanup();
          return;
        }

        const now = performance.now();
        let handSeen = false;
        if (video.readyState >= 2 && video.videoWidth > 0 && now - lastActionAt >= WAKE_COOLDOWN_MS) {
          try {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const ts = Math.max(lastTs + 1, Math.round(now));
            lastTs = ts;
            const res = landmarker!.detectForVideo(canvas, ts);
            const lm = res.landmarks?.[0] ?? null;
            if (lm && lm.length >= 21) {
              handSeen = true;
              const g = classifyHandGesture(lm, false);
              if (g === "Open_Palm" || g === "Pointing" || g === "Two_Fingers") {
                wakeMisses = 0;
                fistHeldSince = 0;
                fistMisses = 0;
                if (wakeHeldSince === 0) {
                  wakeHeldSince = now;
                } else if (now - wakeHeldSince >= WAKE_HOLD_MS) {
                  wakeHeldSince = 0;
                  lastActionAt = now;
                  appLog("spatial.gesture_wake_triggered", `gesture=${g}`);
                  cleanup();
                  openSpatialHud(null);
                  return;
                }
              } else if (g === "Closed_Fist" && !document.hidden && !isWebClient()) {
                // Holding a Closed Fist while full Watchman app is visible minimizes it to the floating bar!
                fistMisses = 0;
                wakeHeldSince = 0;
                wakeMisses = 0;
                if (fistHeldSince === 0) {
                  fistHeldSince = now;
                } else if (now - fistHeldSince >= MINIMIZE_HOLD_MS) {
                  fistHeldSince = 0;
                  lastActionAt = now;
                  appLog("spatial.gesture_minimize_app", "gesture=Closed_Fist");
                  void goToBar().catch(() => undefined);
                }
              } else {
                wakeMisses += 1;
                if (wakeMisses > MAX_MISSED_FRAMES) wakeHeldSince = 0;
                fistMisses += 1;
                if (fistMisses > MAX_MISSED_FRAMES) fistHeldSince = 0;
              }
            } else {
              wakeMisses += 1;
              if (wakeMisses > MAX_MISSED_FRAMES) wakeHeldSince = 0;
              fistMisses += 1;
              if (fistMisses > MAX_MISSED_FRAMES) fistHeldSince = 0;
            }
          } catch (err) {
            if (!loggedError) {
              loggedError = true;
              appLog("spatial.wake_detect_error", String(err).slice(0, 160));
            }
          }
        }

        timer = window.setTimeout(step, handSeen ? WAKE_ACTIVE_INTERVAL_MS : WAKE_IDLE_INTERVAL_MS);
      };

      timer = window.setTimeout(step, WAKE_IDLE_INTERVAL_MS);
    })();
  };

  const reconcile = () => {
    if (disposed) return;
    const prefs = loadSpatialHudPrefs();
    if (prefs.gestureWakeEnabled && !isSpatialHudOpen()) {
      startSensor();
    } else {
      stopSensor();
    }
  };

  const unsub = subscribeSpatialHudOpenOrPrefs(reconcile);
  let unlistenClosed: (() => void) | null = null;
  let unlistenOpenState: (() => void) | null = null;
  if (!isWebClient() && typeof window !== "undefined") {
    void listen("spatial-hud:closed", () => {
      window.setTimeout(reconcile, 250);
    }).then(
      (fn) => (disposed ? fn() : (unlistenClosed = fn)),
      () => undefined,
    );
    void listen<boolean>(SPATIAL_HUD_OPEN_STATE_EVENT, ({ payload }) => {
      if (!payload) window.setTimeout(reconcile, 250);
    }).then(
      (fn) => (disposed ? fn() : (unlistenOpenState = fn)),
      () => undefined,
    );
  }
  const bootTimer = window.setTimeout(reconcile, 1_500);

  return () => {
    disposed = true;
    window.clearTimeout(bootTimer);
    unsub();
    unlistenClosed?.();
    unlistenOpenState?.();
    stopSensor();
  };
}
