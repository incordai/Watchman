// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import {
  LUMA_GRID_H,
  LUMA_GRID_W,
  buildSpatialWindowMapPrompt,
  checkForegroundWindowBinding,
  classifyComputerUseActivity,
  computeAdaptiveFpsProfile,
  computeLocalRegionLumaDiff,
  computeLumaGridDiff,
  parseWindowGeometryCommand,
  verifyComputerUseActionClosedLoop,
  type GroundedFrameSnapshot,
} from "./computerUseVision";
import {
  callIncuTool,
  getLastVisualVerification,
  setComputerUseVisionTestHooks,
  setIncuTestDriver,
} from "./incuClient";
import {
  getLastVisualGuidance,
  normalizeGuidanceCues,
  setVisualGuidanceTestDriver,
} from "./visualGuidance";

describe("6-tier adaptive FPS computer-use vision scheduler", () => {
  it("drops to 0 FPS when nothing changes", () => {
    const profile = computeAdaptiveFpsProfile({
      activeApp: "Google Chrome",
      lastDiffRatio: 0.001,
      consecutiveStaticCount: 3,
      consecutiveFastMotionCount: 0,
    });
    expect(profile.mode).toBe("idle_static");
    expect(profile.targetFps).toBe(0);
    expect(profile.onChangeOnly).toBe(true);
  });

  it("uses on-change mode when reading a document", () => {
    const profile = computeAdaptiveFpsProfile({
      activeApp: "Preview",
      activeTitle: "Q4_Report.pdf",
      lastDiffRatio: 0.01,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(profile.mode).toBe("reading_document");
    expect(profile.targetFps).toBe(0);
    expect(profile.onChangeOnly).toBe(true);
  });

  it("runs at 0.5–1 FPS when writing code", () => {
    const slowCode = computeAdaptiveFpsProfile({
      activeApp: "Visual Studio Code",
      activeTitle: "main.ts",
      lastDiffRatio: 0.01,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(slowCode.mode).toBe("writing_code");
    expect(slowCode.targetFps).toBe(0.5);

    const activeCode = computeAdaptiveFpsProfile({
      activeApp: "Cursor",
      lastDiffRatio: 0.04,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(activeCode.mode).toBe("writing_code");
    expect(activeCode.targetFps).toBe(1);
  });

  it("runs at 1–2 FPS when browsing websites", () => {
    const browse = computeAdaptiveFpsProfile({
      activeApp: "Google Chrome",
      activeTitle: "Hacker News",
      lastDiffRatio: 0.02,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(browse.mode).toBe("browsing_web");
    expect(browse.targetFps).toBe(1);

    const scrolling = computeAdaptiveFpsProfile({
      activeApp: "Safari",
      lastDiffRatio: 0.06,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    });
    expect(scrolling.mode).toBe("browsing_web");
    expect(scrolling.targetFps).toBe(2);
  });

  it("boosts to 2–5 FPS during active computer control", () => {
    const active = computeAdaptiveFpsProfile({
      activeApp: "Notes",
      activeComputerControl: true,
      lastDiffRatio: 0.08,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
      emaCaptureMs: 30,
      hardwareCores: 10,
    });
    expect(active.mode).toBe("active_control");
    expect(active.targetFps).toBeGreaterThanOrEqual(2);
    expect(active.targetFps).toBeLessThanOrEqual(5);
  });

  it("scales to 5–10 FPS on fast-moving visual content only if hardware permits", () => {
    const fastHw = computeAdaptiveFpsProfile({
      activeApp: "YouTube",
      lastDiffRatio: 0.3,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 3,
      emaCaptureMs: 25,
      hardwareCores: 12,
    });
    expect(fastHw.mode).toBe("fast_visual");
    expect(fastHw.targetFps).toBe(10);

    const constrainedHw = computeAdaptiveFpsProfile({
      activeApp: "YouTube",
      lastDiffRatio: 0.3,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 3,
      emaCaptureMs: 85,
      hardwareCores: 4,
    });
    expect(constrainedHw.mode).toBe("fast_visual");
    expect(constrainedHw.targetFps).toBe(5);
  });

  it("computes luma diff accurately for static vs changed frames", () => {
    const a = new Uint8Array(64).fill(100);
    const b = new Uint8Array(64).fill(100);
    expect(computeLumaGridDiff(a, b)).toBe(0);
    b.fill(200, 0, 32);
    expect(computeLumaGridDiff(a, b)).toBeGreaterThan(0.4);
  });
});

describe("Set-of-Mark spatial window grounding & geometry commands", () => {
  it("formats live windows with coordinates and visibility", () => {
    const prompt = buildSpatialWindowMapPrompt([
      { id: "display:1", kind: "display", app: "Entire Screen", title: "1920 × 1080", x: 0, y: 0, width: 1920, height: 1080, onScreen: true },
      { id: "window:101", kind: "window", app: "Google Chrome", title: "YouTube", x: 0, y: 28, width: 960, height: 1052, onScreen: true },
      { id: "window:202", kind: "window", app: "Calendar", title: "Calendar", x: 960, y: 28, width: 960, height: 1052, onScreen: true },
    ]);
    expect(prompt).toContain("[#1] Google Chrome");
    expect(prompt).toContain("(0,28) 960×1052");
    expect(prompt).toContain("[#2] Calendar");
  });

  it("parses spatial window arrangement commands including behind-another-window", () => {
    expect(parseWindowGeometryCommand("move Chrome left behind Calendar")).toEqual({
      action: "tile_left",
      app: "Google Chrome",
      behindApp: "Calendar",
    });
    expect(parseWindowGeometryCommand("put Finder behind Safari")).toEqual({
      action: "send_behind",
      app: "Finder",
      behindApp: "Safari",
    });
    expect(parseWindowGeometryCommand("tile Notes right")).toEqual({
      action: "tile_right",
      app: "Notes",
    });
    expect(parseWindowGeometryCommand("maximize Chrome")).toEqual({
      action: "maximize",
      app: "Google Chrome",
    });
    expect(classifyComputerUseActivity({ activeApp: "Safari", lastDiffRatio: 0.02, consecutiveStaticCount: 0, consecutiveFastMotionCount: 0 })).toBe("browsing_web");
  });
});

function makeSnap(
  luma: Uint8Array,
  windows: GroundedFrameSnapshot["windows"],
  capturedAtMs = Date.now(),
): GroundedFrameSnapshot {
  return {
    frame: {
      sourceId: "display:1",
      mimeType: "image/jpeg",
      data: "",
    },
    capturedAtMs,
    diffRatio: 0,
    lumaGrid: luma,
    profile: computeAdaptiveFpsProfile({
      activeApp: windows.find((w) => w.kind === "window")?.app ?? "Google Chrome",
      activeComputerControl: true,
      lastDiffRatio: 0.05,
      consecutiveStaticCount: 0,
      consecutiveFastMotionCount: 0,
    }),
    windows,
  };
}

describe("Doppio Upgrade #2: before/after local-crop verification & exact window-binding guard", () => {
  afterEach(() => {
    setComputerUseVisionTestHooks(null);
    setIncuTestDriver(null, null);
    setVisualGuidanceTestDriver(null);
  });

  it("detects localized click changes in zoomed click patch even when full-screen diff is tiny", () => {
    const before = new Uint8Array(LUMA_GRID_W * LUMA_GRID_H).fill(80);
    const after = new Uint8Array(before);
    // Flip a tiny 2x1 pixel region around center (x=16, y=9) -> <0.35% of full 576-cell grid
    after[9 * LUMA_GRID_W + 16] = 240;
    after[9 * LUMA_GRID_W + 17] = 240;

    const fullDiff = computeLumaGridDiff(before, after);
    const localDiff = computeLocalRegionLumaDiff(before, after, {
      x: 960,
      y: 540,
      screenWidth: 1920,
      screenHeight: 1080,
      radiusRatio: 0.08,
    });
    expect(fullDiff).toBeLessThan(0.01);
    expect(localDiff).not.toBeNull();
    expect(localDiff!).toBeGreaterThan(0.04);
  });

  it("ignores transparent Watchman overlay when checking foreground window binding & matches aliases", () => {
    const sources: GroundedFrameSnapshot["windows"] = [
      { id: "display:1", kind: "display", app: "Entire Screen", title: "1920 × 1080", x: 0, y: 0, width: 1920, height: 1080, onScreen: true },
      { id: "window:1", kind: "window", app: "Watchman", title: "Spatial HUD", x: 0, y: 0, width: 1920, height: 1080, onScreen: true },
      { id: "window:2", kind: "window", app: "Google Chrome", title: "X / Home", x: 0, y: 28, width: 1400, height: 900, onScreen: true },
    ];
    const ok = checkForegroundWindowBinding(sources, "chrome");
    expect(ok.matched).toBe(true);
    expect(ok.foregroundApp).toBe("Google Chrome");

    const appleTvOk = checkForegroundWindowBinding(
      [{ id: "window:3", kind: "window", app: "TV", title: "Apple TV", x: 0, y: 28, width: 1400, height: 900, onScreen: true }],
      "Apple TV",
    );
    expect(appleTvOk.matched).toBe(true);

    const hijacked = checkForegroundWindowBinding(
      [
        { id: "window:9", kind: "window", app: "Messages", title: "SMS", x: 100, y: 100, width: 600, height: 500, onScreen: true },
        { id: "window:2", kind: "window", app: "Google Chrome", title: "X", x: 0, y: 28, width: 1400, height: 900, onScreen: true },
      ],
      "Google Chrome",
    );
    expect(hijacked.matched).toBe(false);
    expect(hijacked.foregroundApp).toBe("Messages");
    expect(hijacked.targetWindowOnScreen).toBe(true);
  });

  it("flags an unconfirmed click when neither screen nor local patch changes", async () => {
    const identical = new Uint8Array(LUMA_GRID_W * LUMA_GRID_H).fill(110);
    const chromeWin: GroundedFrameSnapshot["windows"] = [
      { id: "display:1", kind: "display", app: "Entire Screen", title: "1920 × 1080", x: 0, y: 0, width: 1920, height: 1080, onScreen: true },
      { id: "window:2", kind: "window", app: "Google Chrome", title: "Apple TV", x: 0, y: 28, width: 1400, height: 900, onScreen: true },
    ];
    const before = makeSnap(identical, chromeWin, 1000);
    const after = makeSnap(new Uint8Array(identical), chromeWin, 1200);

    const res = await verifyComputerUseActionClosedLoop({
      actionLabel: "click (Google Chrome)",
      expectedApp: "Google Chrome",
      clickPoint: { x: 0.5, y: 0.5 },
      beforeSnapshot: before,
      settleMs: 0,
      captureAfter: async () => after,
    });
    expect(res.verified).toBe(false);
    expect(res.localDiffRatio).toBe(0);
    expect(res.windowBinding?.matched).toBe(true);
  });

  it("Exact Window-Binding Guard blocks click if focus stays hijacked, and auto-refocuses when possible", async () => {
    const calls: string[] = [];
    const hijackedWindows: GroundedFrameSnapshot["windows"] = [
      { id: "display:1", kind: "display", app: "Entire Screen", title: "1920 × 1080", x: 0, y: 0, width: 1920, height: 1080, onScreen: true },
      { id: "window:9", kind: "window", app: "Messages", title: "Popup", x: 0, y: 0, width: 600, height: 400, onScreen: true },
    ];
    const targetWindows: GroundedFrameSnapshot["windows"] = [
      { id: "display:1", kind: "display", app: "Entire Screen", title: "1920 × 1080", x: 0, y: 0, width: 1920, height: 1080, onScreen: true },
      { id: "window:2", kind: "window", app: "Google Chrome", title: "YouTube", x: 0, y: 0, width: 1400, height: 900, onScreen: true },
    ];

    // Case 1: Focus remains hijacked after 1 re-focus attempt -> blocked cleanly, click never dispatched!
    setIncuTestDriver(async (tool) => {
      calls.push(tool);
      return { ok: true, content: [{ type: "text", text: "ok" }] };
    }, null);
    const flat = new Uint8Array(LUMA_GRID_W * LUMA_GRID_H).fill(90);
    setComputerUseVisionTestHooks({
      listWindows: async () => hijackedWindows,
      captureBefore: async () => makeSnap(flat, hijackedWindows),
      captureAfter: async () => makeSnap(flat, hijackedWindows),
      settleMs: 0,
    });

    const blocked = await callIncuTool("click", { app: "Google Chrome", x: 500, y: 300 });
    expect(blocked.ok).toBe(false);
    expect(blocked.text).toContain("Blocked click");
    expect(blocked.text).toContain("Messages");
    expect(calls).not.toContain("click");

    // Case 2: Re-focus restores Google Chrome, click executes, and unconfirmed visual click surfaces telemetry!
    calls.length = 0;
    let refocused = false;
    setIncuTestDriver(async (tool) => {
      calls.push(tool);
      if (tool === "open_app" || tool === "focus_window") refocused = true;
      return { ok: true, content: [{ type: "text", text: "clicked" }] };
    }, null);
    setComputerUseVisionTestHooks({
      listWindows: async () => (refocused ? targetWindows : hijackedWindows),
      captureBefore: async () => makeSnap(flat, hijackedWindows),
      captureAfter: async () => makeSnap(new Uint8Array(flat), targetWindows),
      settleMs: 0,
    });

    const unconfirmed = await callIncuTool("click", { app: "Google Chrome", x: 500, y: 300 });
    expect(unconfirmed.ok).toBe(true);
    expect(calls).toContain("click");
    expect(unconfirmed.text).toContain("[visual_verify: unconfirmed");
    expect(getLastVisualVerification()?.verified).toBe(false);
  });

  it("Doppio Upgrade #3: click-through visual guidance normalizes cues and routes guide_highlight / guide_clear", async () => {
    const cues = normalizeGuidanceCues(
      [
        { x: 960, y: 540, label: "Play Severance" },
        { x: 0.25, y: 0.75, badge: "B", label: "Search Movies" },
      ],
      1920,
      1080,
    );
    expect(cues).toHaveLength(2);
    expect(cues[0]!.nx).toBeCloseTo(0.5, 2);
    expect(cues[0]!.ny).toBeCloseTo(0.5, 2);
    expect(cues[0]!.badge).toBe("A");
    expect(cues[1]!.nx).toBeCloseTo(0.25, 2);
    expect(cues[1]!.badge).toBe("B");

    const shownPayloads: unknown[] = [];
    let clearedCount = 0;
    setVisualGuidanceTestDriver({
      show: async (p) => {
        shownPayloads.push(p);
        return true;
      },
      clear: async () => {
        clearedCount += 1;
        return true;
      },
    });

    const hl = await callIncuTool("guide_highlight", {
      headline: "Apple TV Suggestions",
      cues: [
        { x: 300, y: 400, badge: "A", label: "Movie A" },
        { x: 700, y: 400, badge: "B", label: "Movie B" },
      ],
      ttlMs: 8000,
    });
    expect(hl.ok).toBe(true);
    expect(shownPayloads).toHaveLength(1);
    expect(getLastVisualGuidance()?.cues).toHaveLength(2);

    const clr = await callIncuTool("guide_clear", {});
    expect(clr.ok).toBe(true);
    expect(clearedCount).toBe(1);
    expect(getLastVisualGuidance()).toBeNull();
  });
});
