// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  classifyHandGesture,
  computePinchRatio,
  DwellTracker,
  ensureHandLandmarker,
  getHandTrackerState,
  mapMediaPipeGesture,
  OneEuroFilter2D,
  setHandLandmarkerTestBackend,
  SpatialHandSession,
} from "./mediapipeHandGesture";

afterEach(() => {
  setHandLandmarkerTestBackend(null);
});

/** Builds a clean 21-point synthetic MediaPipe hand landmark skeleton for unit tests. */
function makeHand(opts: {
  indexUp?: boolean;
  middleUp?: boolean;
  ringUp?: boolean;
  pinkyUp?: boolean;
  thumbMode?: "tucked" | "open" | "up" | "down" | "pinch";
  indexTipPos?: { x: number; y: number };
} = {}): NormalizedLandmark[] {
  const lm: NormalizedLandmark[] = Array.from({ length: 21 }, () => ({
    x: 0.5,
    y: 0.6,
    z: 0,
    visibility: 1,
  }));
  // Wrist (0) and MCP knuckles (5, 9, 13, 17)
  lm[0] = { x: 0.5, y: 0.8, z: 0, visibility: 1 };
  lm[5] = { x: 0.44, y: 0.62, z: 0, visibility: 1 };
  lm[9] = { x: 0.5, y: 0.6, z: 0, visibility: 1 };
  lm[13] = { x: 0.55, y: 0.62, z: 0, visibility: 1 };
  lm[17] = { x: 0.6, y: 0.65, z: 0, visibility: 1 };

  const placeFinger = (mcp: number, pip: number, dip: number, tip: number, x: number, up: boolean) => {
    if (up) {
      lm[pip] = { x, y: 0.5, z: 0, visibility: 1 };
      lm[dip] = { x, y: 0.42, z: 0, visibility: 1 };
      lm[tip] = { x, y: 0.34, z: 0, visibility: 1 };
    } else {
      lm[pip] = { x, y: 0.66, z: 0, visibility: 1 };
      lm[dip] = { x, y: 0.72, z: 0, visibility: 1 };
      lm[tip] = { x, y: 0.74, z: 0, visibility: 1 };
    }
  };

  placeFinger(5, 6, 7, 8, 0.44, Boolean(opts.indexUp));
  placeFinger(9, 10, 11, 12, 0.5, Boolean(opts.middleUp));
  placeFinger(13, 14, 15, 16, 0.55, Boolean(opts.ringUp));
  placeFinger(17, 18, 19, 20, 0.6, Boolean(opts.pinkyUp));

  if (opts.indexTipPos) {
    lm[8] = { x: opts.indexTipPos.x, y: opts.indexTipPos.y, z: 0, visibility: 1 };
  }

  // Thumb joints (1, 2, 3, 4)
  lm[1] = { x: 0.43, y: 0.75, z: 0, visibility: 1 };
  lm[2] = { x: 0.4, y: 0.68, z: 0, visibility: 1 };
  const mode = opts.thumbMode ?? "tucked";
  if (mode === "open") {
    lm[3] = { x: 0.34, y: 0.64, z: 0, visibility: 1 };
    lm[4] = { x: 0.28, y: 0.6, z: 0, visibility: 1 };
  } else if (mode === "up") {
    lm[3] = { x: 0.4, y: 0.58, z: 0, visibility: 1 };
    lm[4] = { x: 0.4, y: 0.46, z: 0, visibility: 1 };
  } else if (mode === "down") {
    lm[3] = { x: 0.4, y: 0.78, z: 0, visibility: 1 };
    lm[4] = { x: 0.4, y: 0.9, z: 0, visibility: 1 };
  } else if (mode === "pinch") {
    lm[3] = { x: lm[8]!.x - 0.02, y: lm[8]!.y + 0.03, z: 0, visibility: 1 };
    lm[4] = { x: lm[8]!.x + 0.01, y: lm[8]!.y + 0.01, z: 0, visibility: 1 };
  } else {
    lm[3] = { x: 0.44, y: 0.68, z: 0, visibility: 1 };
    lm[4] = { x: 0.47, y: 0.67, z: 0, visibility: 1 };
  }
  return lm;
}

describe("Module 2 — MediaPipe Hand Landmarker & Spatial Gesture Engine", () => {
  it("falls back cleanly from GPU to CPU delegate when GPU creation fails", async () => {
    const tried: string[] = [];
    setHandLandmarkerTestBackend({
      fetchModel: async () => new Uint8Array([1, 2, 3, 4]),
      create: async ({ delegate }) => {
        tried.push(delegate);
        if (delegate === "GPU") throw new Error("WebGL context lost");
        return {
          detectForVideo: vi.fn(() => ({ landmarks: [] })),
          close: vi.fn(),
        };
      },
    });

    await ensureHandLandmarker();
    expect(tried).toEqual(["GPU", "CPU"]);
    const st = getHandTrackerState();
    expect(st.status).toBe("ready");
    expect(st.delegate).toBe("CPU");
  });

  it("classifies Pointing, Open_Palm, Thumb_Up, Thumb_Down, Closed_Fist, Two_Fingers, Three_Fingers, and Pinch", () => {
    expect(classifyHandGesture(makeHand({ indexUp: true }), false)).toBe("Pointing");
    expect(
      classifyHandGesture(
        makeHand({ indexUp: true, middleUp: true, ringUp: true, pinkyUp: true, thumbMode: "open" }),
        false,
      ),
    ).toBe("Open_Palm");
    expect(classifyHandGesture(makeHand({ thumbMode: "up" }), false)).toBe("Thumb_Up");
    expect(classifyHandGesture(makeHand({ thumbMode: "down" }), false)).toBe("Thumb_Down");
    expect(classifyHandGesture(makeHand({ thumbMode: "tucked" }), false)).toBe("Closed_Fist");
    // Critical real-webcam case: Closed Fist where thumb touches curled index (low pinchRatio!) MUST stay Closed_Fist, NEVER Pinch!
    const fistWithThumbOnIndex = makeHand({ thumbMode: "pinch" });
    expect(computePinchRatio(fistWithThumbOnIndex)).toBeLessThan(0.25);
    expect(classifyHandGesture(fistWithThumbOnIndex, true)).toBe("Closed_Fist");
    const fistSession = new SpatialHandSession(200, 1200, 300);
    const fistFrame = fistSession.update(fistWithThumbOnIndex, 100);
    expect(fistFrame.pinching).toBe(false);
    expect(fistFrame.pinchClick).toBe(false);
    expect(fistFrame.gesture).toBe("Closed_Fist");
    expect(classifyHandGesture(makeHand({ indexUp: true, middleUp: true }), false)).toBe("Two_Fingers");
    expect(
      classifyHandGesture(makeHand({ indexUp: true, middleUp: true, ringUp: true }), false),
    ).toBe("Three_Fingers");
    expect(classifyHandGesture(makeHand({ indexUp: true, thumbMode: "pinch" }), true)).toBe("Pinch");

    // Real human "O" pinch: middle/ring/pinky curled, index bent at PIP toward thumb tip OUT in front
    // of the MCP knuckle (dTip > dMcp * 1.15). MUST detect as Pinch, NEVER killed as Closed_Fist!
    const curvedHumanPinch = makeHand({ thumbMode: "tucked" });
    curvedHumanPinch[6] = { x: 0.42, y: 0.50, z: 0, visibility: 1 };
    curvedHumanPinch[7] = { x: 0.40, y: 0.52, z: 0, visibility: 1 };
    curvedHumanPinch[8] = { x: 0.41, y: 0.55, z: 0, visibility: 1 };
    curvedHumanPinch[3] = { x: 0.42, y: 0.60, z: 0, visibility: 1 };
    curvedHumanPinch[4] = { x: 0.42, y: 0.56, z: 0, visibility: 1 };
    const pinchSession = new SpatialHandSession(200, 1200, 300);
    const pinchFrame = pinchSession.update(curvedHumanPinch, 100);
    expect(pinchFrame.pinching).toBe(true);
    expect(pinchFrame.gesture).toBe("Pinch");
  });

  it("computes normalized pinch ratio, fires a single rising-edge air-pinch click, and debounces held gestures", () => {
    const session = new SpatialHandSession(400, 1200, 300);
    const pointing = makeHand({ indexUp: true, indexTipPos: { x: 0.8, y: 0.25 } });
    const pinched = makeHand({ indexUp: true, thumbMode: "pinch", indexTipPos: { x: 0.8, y: 0.25 } });
    expect(computePinchRatio(pinched)).toBeLessThan(0.2);

    const f1 = session.update(pointing, 100);
    expect(f1.detected).toBe(true);
    expect(f1.pinchClick).toBe(false);
    // Mirrored X: camera x=0.8 -> screen left side (< 0.25)
    expect(f1.cursor!.x).toBeLessThan(0.25);

    const f2 = session.update(pinched, 450);
    expect(f2.pinching).toBe(true);
    expect(f2.pinchClick).toBe(true);

    // Holding pinch does not double-fire
    const f3 = session.update(pinched, 550);
    expect(f3.pinching).toBe(true);
    expect(f3.pinchClick).toBe(false);

    // Holding Open_Palm for >= 400 ms confirms once
    const palm = makeHand({ indexUp: true, middleUp: true, ringUp: true, pinkyUp: true, thumbMode: "open" });
    expect(session.update(palm, 1000).confirmedGesture).toBeNull();
    expect(session.update(palm, 1200).confirmedGesture).toBeNull();
    expect(session.update(palm, 1450).confirmedGesture).toBe("Open_Palm");
    expect(session.update(palm, 1600).confirmedGesture).toBeNull();
  });

  it("tracks 650 ms dwell progress cleanly and enforces re-trigger cooldown", () => {
    const dwell = new DwellTracker(650, 1500);
    expect(dwell.update("x", 0).progress).toBe(0);
    expect(dwell.update("x", 325).progress).toBeCloseTo(0.5, 2);
    const hit = dwell.update("x", 660);
    expect(hit.triggeredId).toBe("x");
    expect(hit.progress).toBe(1);
    // Cooldown prevents accidental immediate re-launch
    expect(dwell.update("x", 1000).triggeredId).toBeNull();
    expect(dwell.update("x", 1000).progress).toBe(0);
  });

  it("smooths cursor jitter via OneEuroFilter2D without lagging large movements", () => {
    const filter = new OneEuroFilter2D();
    const p0 = filter.filter({ x: 0.5, y: 0.5 }, 0);
    expect(p0).toEqual({ x: 0.5, y: 0.5 });
    const jitter = filter.filter({ x: 0.52, y: 0.48 }, 33);
    expect(Math.abs(jitter.x - 0.5)).toBeLessThan(0.018);
  });

  it("uses official MediaPipe GestureRecognizer ML categories and 3D metric worldLandmarks with zero Closed_Fist/Pinch collision", () => {
    expect(mapMediaPipeGesture([{ categoryName: "Open_Palm", score: 0.88 }])).toBe("Open_Palm");
    expect(mapMediaPipeGesture([{ categoryName: "Victory", score: 0.81 }])).toBe("Two_Fingers");
    expect(mapMediaPipeGesture([{ categoryName: "Pointing_Up", score: 0.79 }])).toBe("Pointing");
    expect(mapMediaPipeGesture([{ categoryName: "Thumb_Down", score: 0.84 }])).toBe("Thumb_Down");
    expect(mapMediaPipeGesture([{ categoryName: "Closed_Fist", score: 0.91 }])).toBe("Closed_Fist");
    expect(mapMediaPipeGesture([{ categoryName: "Open_Palm", score: 0.42 }])).toBeNull();
    expect(mapMediaPipeGesture([{ categoryName: "None", score: 0.99 }])).toBeNull();

    // True 3D metric worldLandmarks (meters): palm=0.08m, thumb-index=0.02m -> ratio 0.25 (pinched!)
    const worldPinch = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0, visibility: 1 }));
    worldPinch[0] = { x: 0, y: 0, z: 0, visibility: 1 };
    worldPinch[9] = { x: 0, y: 0.08, z: 0, visibility: 1 };
    worldPinch[4] = { x: 0.01, y: 0.09, z: 0, visibility: 1 };
    worldPinch[8] = { x: 0.03, y: 0.09, z: 0, visibility: 1 };
    const hand = makeHand({ indexUp: true, thumbMode: "open" });
    expect(computePinchRatio(hand, worldPinch)).toBeCloseTo(0.25, 2);

    // ML Closed_Fist strictly suppresses Pinch even when thumb-index 3D distance is tiny!
    const session = new SpatialHandSession(200, 1200, 300);
    const fistFrame = session.update(hand, 100, {
      worldLandmarks: worldPinch,
      cannedGesture: "Closed_Fist",
    });
    expect(fistFrame.pinching).toBe(false);
    expect(fistFrame.gesture).toBe("Closed_Fist");

    // ML None + pinched 3D worldLandmarks enters Pinch cleanly!
    const pinchFrame = session.update(hand, 200, {
      worldLandmarks: worldPinch,
      cannedGesture: null,
    });
    expect(pinchFrame.pinching).toBe(true);
    expect(pinchFrame.gesture).toBe("Pinch");
  });
});
