// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 2 — Strict 1-Gesture-1-Task Standby Sensor (Zero-Loop Activation)
 *
 * Runs quietly at ultra-low cadence (~2.6 FPS on a tiny 256×144 canvas so Mac stays
 * well below `inmem`'s 40% CPU threshold!) when Hand Gestures are enabled and the
 * Air Menu is closed.
 *
 * STRICT 1 GESTURE = 1 TASK (zero overloading, zero accidental app hijacks):
 *   - 🪷 Open_Palm / Open Lotus (held 600 ms while minimized on MiniBar) → ONLY opens Air Menu over desktop
 *     (NEVER fires while full Watchman app is open so talking/typing with your hands never minimizes Watchman!)
 *   - 👎 Thumb_Down (held 1100 ms while full Watchman app is open) → ONLY minimizes app to bar
 *
 * ANTI-LOOP RESET:
 *   - After any trigger or after Air Menu closes, your hand MUST leave the frame
 *     (no hand seen for >= 1.2 s) AND a 4.0 s cooldown must pass before standby can
 *     trigger again — preventing the menu from endlessly re-opening while your hand lowers!
 */

import { listen } from "@tauri-apps/api/event";
import { isWebClient } from "../../../platform/web/mode";
import { appLog } from "../../../shared/appLog";
import { goToBar } from "../../minibar/model/minibar";
import {
  classifyHandGesture,
  ensureHandLandmarker,
  isOpenLotusPose,
  mapMediaPipeGesture,
  openSpatialCameraStream,
} from "./mediapipeHandGesture";
import {
  isSpatialHudOpen,
  isSpatialHudOpenCrossWindow,
  loadSpatialHudPrefs,
  openSpatialHud,
  SPATIAL_HUD_OPEN_STATE_EVENT,
  SPATIAL_HUD_PREFS_EVENT,
  subscribeSpatialHudOpenOrPrefs,
} from "./spatialHudCatalog";

const WAKE_IDLE_INTERVAL_MS = 380; // ~2.6 FPS ultra-low-CPU idle standby
const WAKE_ACTIVE_INTERVAL_MS = 160; // ~6.2 FPS responsive cadence ONLY while a hand is present
const OPEN_PALM_HOLD_MINIBAR_MS = 600; // Deliberate 0.6s Open Lotus / Palm on MiniBar -> open Air Menu
const MINIMIZE_THUMB_DOWN_HOLD_MS = 1_100; // Deliberate 1.1s Thumb Down -> minimize full app to bar
const ACTION_COOLDOWN_MS = 4_000; // Prevent immediate re-trigger right after close/minimize
const HAND_CLEAR_RESET_MS = 1_200; // Hand must lower/leave frame for 1.2s after close before re-waking
const MAX_MISSED_FRAMES = 1;

let running = false;
let stopImpl: (() => void) | null = null;
let lastActionAt = 0;
let requireHandClearUntilReady = false;

export function isGestureWakeRunning(): boolean {
  return running;
}

export function mountSpatialGestureWake(): () => void {
  let disposed = false;

  const stopSensor = () => {
    if (stopImpl) {
      stopImpl();
      stopImpl = null;
    }
    running = false;
  };

  const isThisWindowActive = (): boolean => {
    if (typeof document !== "undefined" && document.hidden) return false;
    return true;
  };

  const startSensor = () => {
    if (disposed || running) return;
    if (!isThisWindowActive()) return;
    const prefs = loadSpatialHudPrefs();
    if (!prefs.gestureWakeEnabled || isSpatialHudOpen() || isSpatialHudOpenCrossWindow()) return;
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
    canvas.width = 320;
    canvas.height = 180;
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

      const isMiniBarWindow =
        typeof window !== "undefined" &&
        (window.location.pathname.toLowerCase().includes("minibar") ||
          window.location.href.toLowerCase().includes("minibar"));
      appLog("spatial.gesture_wake_ready", `win=${isMiniBarWindow ? "minibar" : "main"}`);
      let lastTs = 0;
      let palmHeldSince = 0;
      let palmMisses = 0;
      let thumbDownHeldSince = 0;
      let thumbDownMisses = 0;
      let noHandSince = 0;
      let lastDiagAt = 0;
      let loggedError = false;

      const step = () => {
        if (cancelled) return;
        if (
          !isThisWindowActive() ||
          isSpatialHudOpen() ||
          isSpatialHudOpenCrossWindow() ||
          !loadSpatialHudPrefs().gestureWakeEnabled
        ) {
          cleanup();
          return;
        }

        const now = performance.now();
        let handSeen = false;
        if (video.readyState >= 2 && video.videoWidth > 0) {
          try {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const ts = Math.max(lastTs + 1, Math.round(now));
            lastTs = ts;
            const res = landmarker!.detectForVideo(canvas, ts);
            const lm = res.landmarks?.[0] ?? null;
            const worldLm = res.worldLandmarks?.[0] ?? null;
            if (lm && lm.length >= 21) {
              handSeen = true;
              noHandSince = 0;

              // Wait until user has lowered their hand & cooldown elapsed after any prior action/close
              if (!requireHandClearUntilReady && now - lastActionAt >= ACTION_COOLDOWN_MS) {
                // Google MediaPipe official GestureRecognizer (default 0.52 score calibration) +
                // true 3D Open Lotus support on MiniBar so BOTH flat Open Palm and blooming Open Lotus
                // open Air Menu reliably while talking hands inside the open app NEVER minimize Watchman!
                const mlTop = res.gestures?.[0]?.[0];
                const mlGesture =
                  res.gestures !== undefined ? mapMediaPipeGesture(res.gestures[0], 0.52) : null;
                const lotus = isMiniBarWindow && mlGesture === null && isOpenLotusPose(lm, worldLm);
                const g =
                  res.gestures !== undefined
                    ? (mlGesture ?? (lotus ? "Open_Palm" : "None"))
                    : classifyHandGesture(lm, false);
                if (now - lastDiagAt >= 4_000) {
                  lastDiagAt = now;
                  appLog(
                    "spatial.wake_hand_seen",
                    `win=${isMiniBarWindow ? "minibar" : "main"} ml=${mlTop?.categoryName ?? "none"} score=${(mlTop?.score ?? 0).toFixed(2)} lotus=${lotus ? 1 : 0} g=${g}`,
                  );
                }
                if (g === "Open_Palm" && isMiniBarWindow) {
                  // STRICT 1-GESTURE-1-TASK: Open Lotus / Open Palm opens the transparent desktop Air Menu
                  // ONLY when Watchman is minimized on MiniBar (so gesturing while talking inside the open
                  // Watchman app NEVER hijacks or minimizes your workspace!). Voice "open items" still works anywhere.
                  palmMisses = 0;
                  thumbDownHeldSince = 0;
                  thumbDownMisses = 0;
                  if (palmHeldSince === 0) {
                    palmHeldSince = now;
                  } else if (now - palmHeldSince >= OPEN_PALM_HOLD_MINIBAR_MS) {
                    palmHeldSince = 0;
                    lastActionAt = now;
                    requireHandClearUntilReady = true;
                    appLog("spatial.gesture_wake_triggered", "gesture=Open_Palm");
                    cleanup();
                    openSpatialHud(null);
                    return;
                  }
                } else if (g === "Thumb_Down" && !isMiniBarWindow && !document.hidden && !isWebClient()) {
                  // STRICT 1-GESTURE-1-TASK: ONLY deliberate 👎 Thumb Down (held 950 ms) minimizes
                  // full Watchman to bar — NEVER Closed_Fist, which falsely triggers when resting a hand!
                  thumbDownMisses = 0;
                  palmHeldSince = 0;
                  palmMisses = 0;
                  if (thumbDownHeldSince === 0) {
                    thumbDownHeldSince = now;
                  } else if (now - thumbDownHeldSince >= MINIMIZE_THUMB_DOWN_HOLD_MS) {
                    thumbDownHeldSince = 0;
                    lastActionAt = now;
                    requireHandClearUntilReady = true;
                    appLog("spatial.gesture_minimize_app", "gesture=Thumb_Down");
                    void goToBar().catch(() => undefined);
                  }
                } else {
                  palmMisses += 1;
                  if (palmMisses > MAX_MISSED_FRAMES) palmHeldSince = 0;
                  thumbDownMisses += 1;
                  if (thumbDownMisses > MAX_MISSED_FRAMES) thumbDownHeldSince = 0;
                }
              }
            } else {
              palmHeldSince = 0;
              palmMisses = 0;
              thumbDownHeldSince = 0;
              thumbDownMisses = 0;
              if (requireHandClearUntilReady) {
                if (noHandSince === 0) noHandSince = now;
                else if (now - noHandSince >= HAND_CLEAR_RESET_MS) {
                  requireHandClearUntilReady = false;
                }
              }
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
    if (
      isThisWindowActive() &&
      prefs.gestureWakeEnabled &&
      !isSpatialHudOpen() &&
      !isSpatialHudOpenCrossWindow()
    ) {
      startSensor();
    } else {
      stopSensor();
    }
  };

  const onHudClosed = () => {
    // Require hand to clear + cooldown after closing Air Menu so lowering your hand never re-opens it!
    lastActionAt = performance.now();
    requireHandClearUntilReady = true;
    window.setTimeout(reconcile, 350);
  };

  const onVisibilityOrFocus = () => {
    if (typeof document !== "undefined" && document.hidden) {
      stopSensor();
      return;
    }
    window.setTimeout(reconcile, 300);
  };

  const unsub = subscribeSpatialHudOpenOrPrefs(reconcile);
  let unlistenClosed: (() => void) | null = null;
  let unlistenOpenState: (() => void) | null = null;
  let unlistenPrefs: (() => void) | null = null;
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onVisibilityOrFocus);
  }
  if (!isWebClient() && typeof window !== "undefined") {
    void listen("spatial-hud:closed", onHudClosed).then(
      (fn) => (disposed ? fn() : (unlistenClosed = fn)),
      () => undefined,
    );
    void listen<boolean>(SPATIAL_HUD_OPEN_STATE_EVENT, ({ payload }) => {
      if (payload) stopSensor();
      else onHudClosed();
    }).then(
      (fn) => (disposed ? fn() : (unlistenOpenState = fn)),
      () => undefined,
    );
    void listen(SPATIAL_HUD_PREFS_EVENT, () => {
      reconcile();
    }).then(
      (fn) => (disposed ? fn() : (unlistenPrefs = fn)),
      () => undefined,
    );
  }
  const bootTimer = window.setTimeout(reconcile, 600);

  return () => {
    disposed = true;
    window.clearTimeout(bootTimer);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", onVisibilityOrFocus);
    }
    unsub();
    unlistenClosed?.();
    unlistenOpenState?.();
    unlistenPrefs?.();
    stopSensor();
  };
}
